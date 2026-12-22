// Offline build script using the webpack shipped inside @forge/cli -> @forge/bundler.
// 1. Packages the Custom UI bundle into static/empty-shelf/dist/ (index.html, styles.css, app.js)
// 2. Verifies the Forge backend resolver bundles cleanly into .cache/build/fn/index.js
// 3. Builds the portable dark one-file offline rehearsal artifact at
//    rehearsal/empty-shelf-local-rehearsal.html using the actual CSS + UI code with NO Jira bridge.
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlerDir = path.join(root, 'node_modules/@forge/cli/node_modules/@forge/bundler');
const requireFromBundler = createRequire(path.join(bundlerDir, 'package.json'));
const webpack = requireFromBundler('webpack');

const uiSrcDir = path.join(root, 'static/empty-shelf/src');
const uiDistDir = path.join(root, 'static/empty-shelf/dist');
const fnOutDir = path.join(root, '.cache/build/fn');
const rehearsalCacheDir = path.join(root, '.cache/build/rehearsal');
const rehearsalOutDir = path.join(root, 'rehearsal');
const rehearsalOutFile = path.join(rehearsalOutDir, 'empty-shelf-local-rehearsal.html');

mkdirSync(uiDistDir, { recursive: true });
mkdirSync(fnOutDir, { recursive: true });
mkdirSync(rehearsalCacheDir, { recursive: true });
mkdirSync(rehearsalOutDir, { recursive: true });

copyFileSync(path.join(uiSrcDir, 'index.html'), path.join(uiDistDir, 'index.html'));
copyFileSync(path.join(uiSrcDir, 'styles.css'), path.join(uiDistDir, 'styles.css'));
cpSync(path.join(uiSrcDir, 'art'), path.join(uiDistDir, 'art'), { recursive: true });

const uiConfig = {
  name: 'custom-ui',
  mode: 'production',
  target: 'web',
  entry: path.join(uiSrcDir, 'app.js'),
  devtool: false,
  performance: { hints: false },
  output: {
    path: uiDistDir,
    filename: 'app.js',
    publicPath: '',
  },
  plugins: [new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
};

const backendConfig = {
  name: 'backend',
  mode: 'production',
  target: 'node22',
  entry: path.join(root, 'src/index.js'),
  devtool: false,
  performance: { hints: false },
  output: {
    path: fnOutDir,
    filename: 'index.js',
    library: { type: 'commonjs2' },
  },
};

const rehearsalConfig = {
  name: 'rehearsal',
  mode: 'production',
  target: 'web',
  entry: path.join(uiSrcDir, 'app.js'),
  devtool: false,
  performance: { hints: false },
  resolve: {
    alias: {
      [path.join(uiSrcDir, 'bridge.js')]: path.join(root, 'scripts/rehearsal-bridge.js'),
      [path.join(uiSrcDir, 'bridge')]: path.join(root, 'scripts/rehearsal-bridge.js'),
    },
  },
  output: {
    path: rehearsalCacheDir,
    filename: 'app.js',
    publicPath: '',
  },
  plugins: [new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
};

const run = (config) =>
  new Promise((resolve, reject) => {
    webpack(config, (error, stats) => (error ? reject(error) : resolve(stats)));
  });

let failed = false;
for (const config of [uiConfig, backendConfig, rehearsalConfig]) {
  const stats = await run(config);
  const info = stats.toJson({ all: false, errors: true, warnings: true, assets: true });
  const jsBytes = info.assets.filter((a) => a.name.endsWith('.js')).reduce((s, a) => s + a.size, 0);
  console.log(
    `${config.name}: errors ${info.errors.length}, warnings ${info.warnings.length}, js ${Math.round(jsBytes / 1024)} KiB`,
  );
  for (const err of info.errors.slice(0, 5)) {
    console.error(err.message);
  }
  for (const warn of info.warnings.slice(0, 5)) {
    console.warn('warning:', warn.message);
  }
  failed ||= info.errors.length > 0;
}

if (failed) process.exit(1);

// Assemble single-file offline standalone rehearsal HTML from actual UI HTML + CSS + offline JS bundle.
const srcHtml = readFileSync(path.join(uiSrcDir, 'index.html'), 'utf8');
const srcCss = readFileSync(path.join(uiSrcDir, 'styles.css'), 'utf8');
const rehearsalJs = readFileSync(path.join(rehearsalCacheDir, 'app.js'), 'utf8');
// The rehearsal is one file, so its pictures and font go inside it.
const ART_TYPES = { webp: 'image/webp', woff2: 'font/woff2' };
const inlineArt = (text) =>
  text.replace(/\.\/art\/([\w-]+)\.(webp|woff2)/g, (_, name, ext) => {
    const bytes = readFileSync(path.join(uiSrcDir, 'art', `${name}.${ext}`));
    return `data:${ART_TYPES[ext]};base64,${bytes.toString('base64')}`;
  });
const safeInlineCss = inlineArt(srcCss).replace(/<\/style/gi, '<\\/style');
const safeInlineJs = inlineArt(rehearsalJs).replace(/<\/script/gi, '<\\/script');

const standaloneHtml = srcHtml
  .replace(
    /<title>[^<]*<\/title>/,
    () => '<title>Empty Shelf · Offline Local Rehearsal (Local Simulation Only)</title>',
  )
  .replace(
    /<p class="subtitle" id="pageSub">[^<]*<\/p>/,
    () =>
      '<p class="subtitle" id="pageSub">Bin empty while stock shows 1? Reroute to the next exact fit and log one local count request without auto writing off inventory (offline simulation, not connected to Jira).</p>',
  )
  .replace(
    /<link rel="stylesheet" href="\.\/styles\.css">/,
    () => `<style>\n${safeInlineCss}\n</style>`,
  )
  .replace(
    /<span class="pill pill-neutral" id="syncModePill">[^<]*<\/span>/,
    () => '<span class="pill pill-info" id="syncModePill">Offline local only</span>',
  )
  .replace(
    /<script src="\.\/app\.js" defer><\/script>/,
    () => `<script>\n${safeInlineJs}\n</script>`,
  );

if (
  standaloneHtml.includes('./styles.css') ||
  standaloneHtml.includes('./app.js') ||
  standaloneHtml.includes('@forge/bridge')
) {
  console.error('rehearsal: failed to produce self-contained offline artifact');
  process.exit(1);
}

writeFileSync(rehearsalOutFile, standaloneHtml, 'utf8');
console.log(
  `rehearsal-html: ${path.relative(root, rehearsalOutFile)} (${Math.round(Buffer.byteLength(standaloneHtml) / 1024)} KiB)`,
);
