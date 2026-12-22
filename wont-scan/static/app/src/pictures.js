// A box with a label, showing what is wrong. Fixed drawings only, never anything typed.
'use strict';

const BOX = '<rect x="4" y="10" width="112" height="72" fill="#c9a574" stroke="#14181c" stroke-width="3"/>';
const bars = (x, y) => [0, 5, 8, 15, 20, 23, 30, 35, 38]
  .map((d, i) => `<rect x="${x + d}" y="${y}" width="${i % 3 === 0 ? 3 : 2}" height="18" fill="#14181c"/>`)
  .join('');
const label = (x, y) =>
  `<rect x="${x}" y="${y}" width="56" height="34" fill="#fff" stroke="#14181c" stroke-width="2"/>${bars(x + 8, y + 8)}`;

const DRAWINGS = {
  creased: `${BOX}${label(32, 30)}<path d="M50 27l10 13-7 9 12 18" fill="none" stroke="#14181c" stroke-width="4"/><path d="M55 27l10 13-7 9 12 18" fill="none" stroke="#fff" stroke-width="3"/>`,
  edge: `<path d="M4 24h80v60H4z" fill="#c9a574" stroke="#14181c" stroke-width="3"/><path d="M84 24l30-14v60L84 84z" fill="#a9834f" stroke="#14181c" stroke-width="3"/><path d="M60 36h24v34H60z" fill="#fff" stroke="#14181c" stroke-width="2"/><path d="M84 36l22-10v34L84 70z" fill="#fff" stroke="#14181c" stroke-width="2"/>${bars(58, 44)}`,
  smudged: `${BOX}${label(32, 30)}<path d="M50 48c6-14 26-14 32-4s-4 20-16 16-22-2-16-12z" fill="#3c4248" opacity="0.85"/>`,
  old: `${BOX}<g transform="rotate(-14 40 40)">${label(14, 22)}</g>${label(52, 40)}`,
  tape: `${BOX}${label(32, 30)}<path d="M12 52L104 32l4 18-92 20z" fill="#d8ecf2" opacity="0.75" stroke="#14181c" stroke-width="2"/>`,
  none: `${BOX}<rect x="32" y="30" width="56" height="34" fill="none" stroke="#14181c" stroke-width="3" stroke-dasharray="7 5"/><text x="60" y="57" font-size="30" font-weight="900" text-anchor="middle" fill="#14181c">?</text>`,
  hazmat: `${BOX}${label(10, 32)}<path d="M92 26l20 20-20 20-20-20z" fill="none" stroke="#14181c" stroke-width="3" stroke-dasharray="6 4"/><text x="92" y="55" font-size="24" font-weight="900" text-anchor="middle" fill="#14181c">?</text>`,
  building: `<path d="M6 82V34l22-18 22 18v48z" fill="#fff" stroke="#14181c" stroke-width="3"/><path d="M70 82V34l22-18 22 18v48z" fill="#fff" stroke="#14181c" stroke-width="3"/><rect x="16" y="52" width="24" height="22" fill="#c9a574" stroke="#14181c" stroke-width="3"/><path d="M80 48l24 26M104 48L80 74" stroke="#14181c" stroke-width="6"/>`,
  broken: `<path d="M4 10h72l8 16 12-8 20 16v48H4z" fill="#c9a574" stroke="#14181c" stroke-width="3"/><path d="M84 26l-10 14 12 8-8 14 6 20" fill="none" stroke="#14181c" stroke-width="4"/><path d="M96 18l6-14 14 12-6 14" fill="#a9834f" stroke="#14181c" stroke-width="3"/>${label(10, 34)}`,
  notruck: `<path d="M4 84h112" stroke="#14181c" stroke-width="3"/><rect x="6" y="8" width="66" height="76" fill="#fff" stroke="#14181c" stroke-width="3"/><path d="M14 38h32v38H14zM46 50h14l6 10v16H46z" fill="none" stroke="#14181c" stroke-width="3" stroke-dasharray="6 4"/><rect x="80" y="52" width="34" height="32" fill="#c9a574" stroke="#14181c" stroke-width="3"/><path d="M80 64h34" stroke="#14181c" stroke-width="2"/>`,
  belt: `<rect x="4" y="26" width="112" height="12" fill="#fff" stroke="#14181c" stroke-width="3"/><rect x="4" y="72" width="112" height="12" fill="#fff" stroke="#14181c" stroke-width="3"/><path d="M16 32h0M40 32h0M64 32h0M88 32h0M16 78h0M40 78h0M64 78h0M88 78h0" stroke="#14181c" stroke-width="6" stroke-linecap="round"/><rect x="72" y="48" width="34" height="24" fill="#c9a574" stroke="#14181c" stroke-width="3"/><path d="M24 14c0 34 18 46 40 46" fill="none" stroke="#14181c" stroke-width="4"/><path d="M56 52l10 8-10 8" fill="none" stroke="#14181c" stroke-width="4"/><path d="M84 6l14 14M98 6L84 20" stroke="#14181c" stroke-width="5"/>`,
  hazlane: `<rect x="4" y="26" width="58" height="56" fill="#c9a574" stroke="#14181c" stroke-width="3"/><path d="M33 34l18 18-18 18-18-18z" fill="#fff" stroke="#14181c" stroke-width="3"/><text x="33" y="61" font-size="22" font-weight="900" text-anchor="middle" fill="#14181c">!</text><path d="M66 54h20" stroke="#14181c" stroke-width="4"/><path d="M80 46l10 8-10 8" fill="none" stroke="#14181c" stroke-width="4"/><rect x="94" y="26" width="22" height="56" fill="#fff" stroke="#14181c" stroke-width="3" stroke-dasharray="6 4"/><path d="M98 40l14 28M112 40L98 68" stroke="#14181c" stroke-width="5"/>`,
};

function picture(problem) {
  const holder = document.createElement('span');
  holder.className = 'picture';
  holder.setAttribute('aria-hidden', 'true');
  holder.innerHTML = `<svg viewBox="0 0 120 92">${DRAWINGS[problem]}</svg>`;
  return holder;
}

module.exports = { picture };
