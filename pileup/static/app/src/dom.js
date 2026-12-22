'use strict';

// Text always goes in as text, so nothing written in a ticket can become markup.
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    // Jira blocks style attributes in the page, so set them the way it allows.
    else if (key === 'style') node.style.cssText = value;
    else if (key in node && typeof value !== 'string') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

const face = (person, size = 44) =>
  person?.avatar && /^https:\/\//.test(person.avatar) && !/default-avatar/.test(person.avatar)
    ? h('img', { class: 'face', src: person.avatar, alt: '', width: String(size), height: String(size) })
    : h('span', { class: 'face blank', style: `width:${size}px;height:${size}px` },
      (person?.name ?? '?').trim().charAt(0).toUpperCase());

// A redraw replaces every button. Whoever was on one with the keyboard stays there.
function keepFocus(root, redraw) {
  const on = document.activeElement;
  if (!on || on === document.body || !root.contains(on)) return redraw();
  const name = (el) => `${el.tagName}|${el.getAttribute('aria-label') ?? el.textContent}`;
  const all = () => [...root.querySelectorAll('button, select, input, textarea, summary, a[href]')];
  const before = all();
  const was = name(on);
  const nth = before.filter((el) => name(el) === was).indexOf(on);
  const at = before.indexOf(on);
  const out = redraw();
  if (root.contains(document.activeElement)) return out;
  const now = all();
  (now.filter((el) => name(el) === was)[nth] ?? now[Math.min(at, now.length - 1)])
    ?.focus({ preventScroll: true });
  return out;
}

module.exports = { face, h, keepFocus };
