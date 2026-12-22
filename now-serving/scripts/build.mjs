// Builds the Custom UI from static/app/src into static/app/dist with the webpack that ships inside the Forge CLI.
// Run from an app folder: node scripts/build.mjs [--rehearsal]
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromBundler = createRequire(
  path.join(root, 'node_modules/@forge/cli/node_modules/@forge/bundler/package.json'),
);
const webpack = requireFromBundler('webpack');
const src = path.join(root, 'static/app/src');
const dist = path.join(root, 'static/app/dist');
mkdirSync(dist, { recursive: true });

const base = (name, entry, out, target) => ({
  name,
  mode: 'production',
  target,
  entry,
  devtool: false,
  performance: { hints: false },
  output: { path: out, filename: name === 'backend' ? 'index.js' : 'app.js', publicPath: '' },
  plugins: [new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
});
const run = (config) =>
  new Promise((resolve, reject) => {
    webpack(config, (error, stats) => (error ? reject(error) : resolve(stats)));
  });

const configs = [
  base('ui', path.join(src, 'app.js'), dist, 'web'),
  base('backend', path.join(root, 'src/index.js'), path.join(root, '.cache/build/fn'), 'node22'),
];
// The rehearsal is the same screen in one offline file, fed by scripts/rehearsal-bridge.js.
const rehearsalBridge = path.join(root, 'scripts/rehearsal-bridge.js');
if (existsSync(rehearsalBridge)) {
  const out = path.join(root, '.cache/build/rehearsal');
  configs.push({
    ...base('rehearsal', path.join(src, 'app.js'), out, 'web'),
    resolve: { alias: { [path.join(src, 'bridge.js')]: rehearsalBridge } },
  });
}
let failed = false;
for (const config of configs) {
  const info = (await run(config)).toJson({ all: false, errors: true, warnings: true });
  console.log(`${config.name}: ${info.errors.length} errors, ${info.warnings.length} warnings`);
  info.errors.slice(0, 5).forEach((e) => console.error(e.message));
  failed ||= info.errors.length > 0;
}
if (failed) process.exit(1);
copyFileSync(path.join(src, 'index.html'), path.join(dist, 'index.html'));
copyFileSync(path.join(src, 'styles.css'), path.join(dist, 'styles.css'));
if (existsSync(path.join(src, 'art'))) cpSync(path.join(src, 'art'), path.join(dist, 'art'), { recursive: true });
if (existsSync(rehearsalBridge)) {
  const js = readFileSync(path.join(root, '.cache/build/rehearsal/app.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
  const css = readFileSync(path.join(src, 'styles.css'), 'utf8');
  const html = readFileSync(path.join(src, 'index.html'), 'utf8')
    .replace(/<link rel="stylesheet" href="\.\/styles\.css">/, () => `<style>\n${css}\n</style>`)
    .replace(/<script src="\.\/app\.js" defer><\/script>/, () => `<script defer>\n${js}\n</script>`);
  mkdirSync(path.join(root, 'rehearsal'), { recursive: true });
  writeFileSync(path.join(root, 'rehearsal/index.html'), html);
}
