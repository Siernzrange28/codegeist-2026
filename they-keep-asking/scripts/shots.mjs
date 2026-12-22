// Screenshots of the pretend mode in headless Chrome, at desk and phone widths.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = pathToFileURL(path.join(root, 'static/app/dist/index.html')).href;
const profile = mkdtempSync('/tmp/x.');
const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-first-run',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port;
for (let i = 0; i < 100 && !port; i += 1) {
  await sleep(100);
  try {
    port = readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
  } catch { /* not up yet */ }
}
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json())
  .find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const waiting = new Map();
const problems = [];
ws.addEventListener('message', ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) waiting.get(m.id)?.(m.result);
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.text);
});
const send = (method, params = {}) => new Promise((r) => {
  id += 1;
  waiting.set(id, r);
  ws.send(JSON.stringify({ id, method, params }));
});
const run = (expression) => send('Runtime.evaluate', { expression, returnByValue: true });
const press = (label) =>
  run(`[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))?.click()`);

async function shot(name, width, hash, steps = []) {
  await send('Emulation.setDeviceMetricsOverride',
    { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await send('Page.navigate', { url: 'about:blank' });
  await send('Page.navigate', { url: `${page}${hash}` });
  await sleep(700);
  for (const step of steps) {
    if (step.startsWith('type:')) {
      await run(`document.getElementById('what').value = ${JSON.stringify(step.slice(5))}`);
    } else await press(step);
    await sleep(500);
  }
  const wide = (await run('document.documentElement.scrollWidth')).result.value;
  if (wide > width) problems.push(`${name}: page is ${wide}px wide at ${width}px`);
  const { data } = await send('Page.captureScreenshot',
    { format: 'png', captureBeyondViewport: true });
  writeFileSync(path.join(root, 'docs', `${name}.png`), Buffer.from(data, 'base64'));
}

await send('Runtime.enable');
await send('Page.enable');
const WE = "We don't carry it";
for (const width of [380, 1280]) {
  await shot(`empty-${width}`, width, '');
  await shot(`ask-${width}`, width, '#ask');
  await shot(`answer-${width}`, width, '#ask', ['type:clear strip for shower door', WE]);
  await shot(`list-${width}`, width, '#list');
  await shot(`item-${width}`, width, '#list-p1');
}
await shot('count-380', 380, '#ask', ['type:gas lines', "Couldn't find it", 'Left']);
await shot('maybe-380', 380, '#ask', ['type:towel hooks for the bath', WE]);
await shot('no-380', 380, '#list-p2', ['Say where', 'Save']);
console.log(problems.length ? problems.join('\n') : 'no page errors, no sideways scroll');
ws.close();
chrome.kill();
