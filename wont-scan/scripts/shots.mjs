// Screenshots of the pretend warehouse in headless Chrome, at phone and desk widths.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = pathToFileURL(path.join(root, 'static/app/dist/index.html')).href;
const out = mkdtempSync('/tmp/x.');
const profile = path.join(out, 'p');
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
const press = (label) => run(`[...document.querySelectorAll('button')]
  .find((b) => b.textContent.includes(${JSON.stringify(label)}))?.click()`);

async function shot(name, width, hash, steps = []) {
  await send('Emulation.setDeviceMetricsOverride',
    { width, height: 844, deviceScaleFactor: 1, mobile: width < 600 });
  await send('Page.navigate', { url: 'about:blank' });
  await send('Page.navigate', { url: `${page}${hash}` });
  await sleep(700);
  for (const step of steps) {
    if (step.startsWith('type:')) {
      await run(`(() => { const i = document.getElementById('who');
        i.value = ${JSON.stringify(step.slice(5))}; i.dispatchEvent(new Event('input')); })()`);
    } else if (step === 'photo') {
      await run(`(async () => { const c = document.createElement('canvas');
        c.width = 3000; c.height = 2000; const g = c.getContext('2d');
        for (let i = 0; i < 4000; i += 1) { g.fillStyle = 'hsl(' + i * 7 + ',60%,50%)';
          g.fillRect((i * 131) % 3000, (i * 71) % 2000, 90, 60); }
        const b = await new Promise((r) => c.toBlob(r, 'image/png'));
        const d = new DataTransfer(); d.items.add(new File([b], 'a.png', { type: 'image/png' }));
        const i = document.getElementById('photo'); i.files = d.files;
        i.dispatchEvent(new Event('change')); })()`);
      await sleep(1500);
    } else if (step === 'under1') {
      await run(`document.querySelectorAll('.figures strong').forEach((n) => {
        n.textContent = 'under 1'; n.className = 'soon'; })`);
    } else if (step === 'badminutes') {
      await run(`(() => { document.getElementById('minutes').value = '0';
        document.querySelector('form.minutes').requestSubmit(); })()`);
    } else await press(step);
    await sleep(500);
  }
  const wide = (await run('document.documentElement.scrollWidth')).result.value;
  if (wide > width) problems.push(`${name}: page is ${wide}px wide at ${width}px`);
  const small = (await run(`[...document.querySelectorAll('button, label.button')]
    .filter((b) => !b.classList.contains('link') && b.getBoundingClientRect().height < 56)
    .map((b) => b.textContent).join()`)).result.value;
  if (small) problems.push(`${name}: under 56px: ${small}`);
  const { data } = await send('Page.captureScreenshot',
    { format: 'png', captureBeyondViewport: true });
  writeFileSync(path.join(out, `${name}.png`), Buffer.from(data, 'base64'));
}

await send('Runtime.enable');
await send('Page.enable');
for (const width of [390, 1280]) {
  await shot(`log-${width}`, width, '#log');
  await shot(`list-${width}`, width, '#list');
  await shot(`detail-${width}`, width, '#list', ['Fernwick Candles']);
  await shot(`told-${width}`, width, '#list', ['Pell and Daughter']);
  await shot(`saved-${width}`, width, '#log', ['Fernwick Candles', 'Creased']);
}
await shot('near-390', 390, '#log', ['type:Fernwik Candles', 'Smudged']);
await shot('empty-390', 390, '');
await shot('photo-390', 390, '#log', ['Fernwick Candles', 'Creased', 'photo', '+', '+']);
await shot('pressed-390', 390, '#list', ['Fernwick Candles', 'I told them']);
await shot('under1-390', 390, '#list', ['Quillby', 'under1']);
await shot('minutes-390', 390, '#list', ['badminutes']);
console.log(out);
console.log(problems.length ? problems.join('\n') : 'no page errors, no sideways scroll');
ws.close();
chrome.kill();
