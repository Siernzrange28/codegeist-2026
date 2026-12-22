'use strict';

// The answer as a picture: the pipe pieces screwed together, lying on a tape measure at true
// length. Every position comes from the build's own numbers, so the tape is a real check.

const SVG_NS = 'http://www.w3.org/2000/svg';

// pipe.webp is one 24-inch pipe, 2880 x 104: threads on both ends, plain wall between.
const PIPE = { url: './art/pipe.webp', w: 2880, h: 104, end: 74 };
const COUPLING = { url: './art/coupling.webp', w: 268, h: 268, inches: 1.34, tall: 1.28 };
const PIPE_INCHES = 0.84;

function planRun({ build, target16, coupling16, width }) {
  const narrow = width < 640;
  const left = Math.min(44, Math.max(16, width * 0.034)); // the page's own side margin
  const right = Math.max(28, left);
  const longest = Math.max(build ? build.total : 0, target16) / 16;
  const ppi = (width - left - right) / longest;
  // On a phone the pipe is drawn thicker than scale so it still reads as pipe. Length is exact.
  const dia = Math.max(narrow ? 30 : 34, Math.min(narrow ? 56 : 70, PIPE_INCHES * ppi));
  const pieces = [];
  const joints = [];
  let at = 0;
  for (const [i, piece] of (build ? build.pieces : []).entries()) {
    pieces.push({ ...piece, x: left + (at / 16) * ppi, w: (piece.n16 / 16) * ppi });
    at += piece.n16;
    if (i < build.pieces.length - 1) {
      joints.push({ x: left + ((at + coupling16 / 2) / 16) * ppi });
      at += coupling16;
    }
  }
  return {
    width,
    narrow,
    left,
    ppi,
    dia,
    pieces,
    joints,
    endX: left + ((build ? build.total : 0) / 16) * ppi,
    targetX: left + (target16 / 16) * ppi,
  };
}

// Tags sit over their piece; tags that would touch are pushed apart and keep a short leader.
function spreadTags(tags, min, max, gap) {
  const out = tags.map((t) => ({ ...t, x: t.want }));
  for (let pass = 0; pass < 200; pass += 1) {
    let moved = false;
    for (let i = 1; i < out.length; i += 1) {
      const need = (out[i - 1].w + out[i].w) / 2 + gap - (out[i].x - out[i - 1].x);
      if (need > 0.1) {
        out[i - 1].x -= need / 2;
        out[i].x += need / 2;
        moved = true;
      }
    }
    for (const t of out) {
      const x = Math.min(max - t.w / 2, Math.max(min + t.w / 2, t.x));
      if (Math.abs(x - t.x) > 0.1) moved = true;
      t.x = x;
    }
    if (!moved) break;
  }
  return out;
}

// Six long words do not fit over a phone-wide pipe at full size, so the lettering steps down.
function layoutTags(plan, texts) {
  const gap = 4;
  const most = plan.width - 4;
  let font = plan.narrow ? 19 : 23;
  let tags;
  for (;;) {
    const pad = font < 17 ? 10 : 16;
    const least = font < 17 ? 20 : plan.narrow ? 28 : 34;
    tags = plan.pieces.map((p, i) => ({
      text: texts[i],
      want: p.x + p.w / 2,
      w: Math.max(least, texts[i].length * font * 0.56 + pad),
    }));
    const total = tags.reduce((sum, t) => sum + t.w + gap, -gap);
    if (total <= most || font <= 10) break;
    font -= 1;
  }
  return { font, tags: spreadTags(tags, 2, plan.width - 2, gap) };
}

function tapeSteps(ppi, longest = 99) {
  const room = longest < 10 ? 26 : longest < 100 ? 34 : 48;
  const number = [1, 2, 3, 6, 12, 24, 48, 96].find((s) => s * ppi >= room) ?? 192;
  const tick = [1 / 8, 1 / 4, 1 / 2, 1, 2, 3, 6, 12, 24, 48].find((s) => s * ppi >= 6.5) ?? 96;
  return { number, tick };
}

function drawRun(doc, { build, target16, coupling16, width, label, tagText, targetText, exact }) {
  const make = (tag, attrs, text) => {
    const n = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      n.setAttribute(k, typeof v === 'number' ? String(Math.round(v * 100) / 100) : v);
    }
    if (text != null) n.textContent = text;
    return n;
  };
  const plan = planRun({ build, target16, coupling16, width });
  const { narrow, left, ppi, dia } = plan;
  const tagH = narrow ? 28 : 34;
  const pipeY = tagH + (narrow ? 20 : 26);
  const cplH = dia * COUPLING.tall;
  const tapeY = pipeY + dia + (cplH - dia) / 2 + 3;
  const tapeH = narrow ? 50 : 60;
  const height = tapeY + tapeH + 8;
  const svg = make('svg', {
    viewBox: `0 0 ${width} ${Math.round(height)}`,
    width,
    height: Math.round(height),
    class: 'run',
    role: 'img',
    'aria-label': label,
  });

  const defs = make('defs');
  const blade = make('linearGradient', { id: 'blade', x1: 0, y1: 0, x2: 0, y2: 1 });
  for (const [offset, color] of [[0, '#e9b200'], [0.12, '#ffd21f'], [0.55, '#ffcb05'], [1, '#e2a400']]) {
    blade.append(make('stop', { offset, 'stop-color': color }));
  }
  const soft = make('filter', { id: 'soft', x: '-5%', y: '-200%', width: '110%', height: '500%' });
  soft.append(make('feGaussianBlur', { stdDeviation: 5 }));
  const hatch = make('pattern', { id: 'gap', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  hatch.append(make('rect', { width: 4, height: 8, fill: '#c4161c' }));
  defs.append(blade, soft, hatch);
  svg.append(defs);

  // Tape: the hook sits at zero, the blade runs on past the pipe.
  const tape = make('g', { class: 'tape' });
  tape.append(
    make('rect', { x: left, y: tapeY, width: width - left + 40, height: tapeH, fill: 'url(#blade)' }),
    make('rect', { x: left - 5, y: tapeY - 9, width: 5, height: tapeH + 13, rx: 1.5, fill: '#8d9698' }),
    make('rect', { x: left - 5, y: tapeY - 9, width: 1.6, height: tapeH + 13, fill: '#dfe5e6' }),
  );
  const inchesShown = Math.ceil((width - left) / ppi) + 1;
  const { number, tick } = tapeSteps(ppi, inchesShown);
  const marks = [];
  for (let i = 1; i * tick < inchesShown; i += 1) {
    const inch = i * tick;
    const x = left + inch * ppi;
    const whole = Number.isInteger(inch);
    const len = whole ? 0.42 : Number.isInteger(inch * 2) ? 0.3 : Number.isInteger(inch * 4) ? 0.21 : 0.13;
    marks.push(`M${x.toFixed(1)} ${tapeY.toFixed(1)}v${(tapeH * len).toFixed(1)}`);
  }
  tape.append(make('path', { d: marks.join(''), stroke: '#15181a', 'stroke-width': narrow ? 1.1 : 1.4, fill: 'none' }));
  const flagW = Math.max(narrow ? 46 : 58, targetText.length * (narrow ? 12 : 14.5) + 14);
  const flagX = Math.min(width - flagW / 2 - 4, plan.targetX);
  for (let inch = number; inch < inchesShown; inch += number) {
    const x = left + inch * ppi;
    if (Math.abs(x - flagX) < flagW / 2 + (narrow ? 12 : 16) || x > width - 10) continue;
    tape.append(
      make('text', {
        x, y: tapeY + tapeH - (narrow ? 9 : 10), 'text-anchor': 'middle', class: 'tape-no',
        'font-size': narrow ? 17 : 21, fill: inch % 12 === 0 ? '#c4161c' : '#15181a',
      }, String(inch)),
    );
  }
  svg.append(tape);

  if (plan.pieces.length) {
    svg.append(make('rect', {
      x: left + 4, y: pipeY + dia - 4, width: Math.max(1, plan.endX - left - 8), height: 12,
      rx: 6, fill: '#15181a', opacity: 0.45, filter: 'url(#soft)',
    }));
  }

  const crop = (art, sx, sw, x, w, y, h) => {
    const box = make('svg', { x, y, width: w, height: h, viewBox: `${sx} 0 ${sw} ${art.h}`, preserveAspectRatio: 'none' });
    box.append(make('image', { href: art.url, width: art.w, height: art.h, preserveAspectRatio: 'none' }));
    return box;
  };

  const runG = make('g', { class: 'pipe-run' });
  plan.pieces.forEach((p, i) => {
    const g = make('g', { class: 'piece', 'data-label': p.label });
    const scale = dia / PIPE.h;
    const end = p.close ? p.w / 2 : Math.min(PIPE.end * scale, p.w * 0.42); // a close nipple is all thread
    const body = Math.max(0.5, p.w - end * 2);
    const from = PIPE.end + ((i * 613) % 900);
    const bodySrc = Math.min(PIPE.w - PIPE.end - from, body / scale);
    g.append(
      crop(PIPE, from, bodySrc, p.x + end - 0.5, body + 1, pipeY, dia),
      crop(PIPE, 0, PIPE.end, p.x, end, pipeY, dia),
      crop(PIPE, PIPE.w - PIPE.end, PIPE.end, p.x + p.w - end, end, pipeY, dia),
    );
    runG.append(g);
  });
  for (const [i, j] of plan.joints.entries()) {
    // Never wider than what it joins, so a short piece stays in sight.
    const reach = Math.min(plan.pieces[i].w, plan.pieces[i + 1].w) * 0.8;
    const gap = (coupling16 / 16) * ppi;
    // On a short run the pipe is drawn thinner than scale, so the coupling keeps its own shape too.
    const own = Math.min(COUPLING.inches * ppi, Math.max((COUPLING.inches / PIPE_INCHES) * dia, gap + dia * 0.3));
    const cplW = Math.min(Math.max(own, dia * 0.72), gap + reach * 2);
    const g = make('g', { class: 'joint' });
    g.append(make('image', {
      href: COUPLING.url, x: j.x - cplW / 2, y: pipeY + dia / 2 - cplH / 2, width: cplW, height: cplH,
      preserveAspectRatio: 'none',
    }));
    runG.append(g);
  }
  svg.append(runG);

  // What is missing, or too much, between the pipe end and the length asked for.
  if (!exact && plan.pieces.length) {
    const a = Math.min(plan.endX, plan.targetX);
    svg.append(make('rect', {
      x: a, y: pipeY, width: Math.max(5, Math.abs(plan.targetX - plan.endX)), height: dia,
      fill: 'url(#gap)', stroke: '#c4161c', 'stroke-width': 1.5,
    }));
  }

  // The length asked for, marked on the tape where the pipe has to end.
  const flag = make('g', { class: 'target' });
  const color = exact ? '#15181a' : '#c4161c';
  flag.append(
    make('path', { d: `M${plan.targetX.toFixed(1)} ${(pipeY - 8).toFixed(1)}V${(tapeY + tapeH - 14).toFixed(1)}`, stroke: color, 'stroke-width': 2.5 }),
    make('rect', { x: flagX - flagW / 2, y: tapeY + tapeH - (narrow ? 32 : 38), width: flagW, height: narrow ? 32 : 38, fill: color }),
    make('text', {
      x: flagX, y: tapeY + tapeH - (narrow ? 9 : 10), 'text-anchor': 'middle', class: 'tape-no',
      'font-size': narrow ? 21 : 26, fill: '#fff',
    }, targetText),
  );
  svg.append(flag);

  const { font, tags } = layoutTags(plan, plan.pieces.map(tagText));
  const tagsG = make('g', { class: 'run-tags' });
  for (const t of tags) {
    const g = make('g', { class: 'run-tag' });
    g.append(
      make('path', { d: `M${t.x.toFixed(1)} ${tagH}L${t.want.toFixed(1)} ${(pipeY - 2).toFixed(1)}`, stroke: '#15181a', 'stroke-width': 1.5 }),
      make('rect', { x: t.x - t.w / 2, y: 1, width: t.w, height: tagH - 1, rx: 3, fill: '#ffcb05' }),
      make('text', { x: t.x, y: tagH / 2 + font * 0.36, 'text-anchor': 'middle', class: 'tag-no', 'font-size': font, fill: '#15181a' }, t.text),
    );
    tagsG.append(g);
  }
  svg.append(tagsG);
  return { svg, plan, pipeY, parts: { pieces: [...runG.childNodes].slice(0, plan.pieces.length), joints: [...runG.childNodes].slice(plan.pieces.length), tags: [...tagsG.childNodes] } };
}

module.exports = { drawRun, layoutTags, planRun, tapeSteps };
