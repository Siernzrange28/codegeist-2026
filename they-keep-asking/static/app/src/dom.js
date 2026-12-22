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

module.exports = { face, h };
