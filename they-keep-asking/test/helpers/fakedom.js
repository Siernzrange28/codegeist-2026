'use strict';

// Just enough of a page for the screen code to build its parts in node: elements, text,
// attributes and clicks. Selectors are tag, .class or [attr], one at a time.
class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.style = { cssText: '', setProperty() {}, removeProperty() {} };
    this.dataset = {};
    this.className = '';
    this.value = '';
    this.disabled = false;
  }

  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  addEventListener(name, run) { (this.listeners[name] ??= []).push(run); }
  click() { for (const run of this.listeners.click ?? []) run({ target: this, preventDefault() {} }); }
  focus() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  scrollIntoView() {}
  get isConnected() { return true; }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (n) => names().includes(n),
      add: (n) => { if (!names().includes(n)) this.className = [...names(), n].join(' '); },
      remove: (n) => { this.className = names().filter((x) => x !== n).join(' '); },
    };
  }

  append(...items) {
    for (const item of items) {
      const child = typeof item === 'string' ? new Text(item) : item;
      child.parent = this;
      this.children.push(child);
    }
  }

  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }

  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(value) { this.replaceChildren(String(value)); }

  matches(selector) {
    if (selector === '*') return true;
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector.startsWith('[')) return this.attributes.has(selector.slice(1, -1));
    return this.tagName === selector.toUpperCase();
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c instanceof Node) {
          if (c.matches(selector)) found.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node) { return node === this || this.querySelectorAll('*').includes(node); }
}

class Text {
  constructor(text) { this.text = text; this.parent = null; }
  get textContent() { return this.text; }
}

// Puts a fake page on globalThis. Returns the #app and #announce elements.
function fakePage(hash = '') {
  const app = new Node('main');
  const announce = new Node('p');
  globalThis.document = {
    createElement: (tag) => new Node(tag),
    createElementNS: (_, tag) => new Node(tag),
    body: new Node('body'),
    getElementById: (id) => ({ app, announce }[id] ?? null),
    activeElement: null,
  };
  globalThis.window = { location: { hash } };
  return { app, announce };
}

module.exports = { fakePage };
