'use strict';

// Minimal zero-dependency browserless DOM + SVG harness to execute the real packaged
// static/empty-shelf/dist/app.js + index.html inside Node tests.

class FakeNode {
  constructor(tag, { text = null, ns = null } = {}) {
    this.tagName = tag ? String(tag).toUpperCase() : '#text';
    this.ns = ns;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.type = '';
    this.className = '';
    this._text = text;
  }

  get childNodes() {
    return this.children;
  }

  get textContent() {
    if (this.tagName === '#text') return this._text ?? '';
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(val) {
    if (this.tagName === '#text') {
      this._text = val == null ? '' : String(val);
      return;
    }
    this.children = [];
    if (val != null && String(val) !== '') {
      this.append(new FakeNode(null, { text: String(val) }));
    }
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node == null) continue;
      if (typeof node === 'string') {
        this.append(new FakeNode(null, { text: node }));
        continue;
      }
      node.parentNode = this;
      this.children.push(node);
    }
  }

  setAttribute(name, value) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === 'class') this.className = str;
    if (name === 'id') this.id = str;
    if (name === 'value') this.value = str;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }

  getAttribute(name) {
    if (name === 'class') return this.className;
    if (name === 'id') return this.id ?? null;
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(type, event = {}) {
    const list = this.listeners.get(type) || [];
    for (const fn of list) {
      fn({ target: this, preventDefault: () => {}, ...event });
    }
  }

  click() {
    if (this.disabled) return;
    if (this.tagName === 'INPUT' && this.type === 'checkbox') {
      this.checked = !this.checked;
      this.dispatchEvent('change');
      return;
    }
    this.dispatchEvent('click');
  }

  focus() {}
  scrollIntoView() {}

  matches(selector) {
    const attrMatch = selector.match(/^(\.?[\w-]+)?(?:\[data-([\w-]+)="([^"]*)"\])?(?:\[data-([\w-]+)="([^"]*)"\])?$/);
    if (!attrMatch) return false;
    const [, base, d1, v1, d2, v2] = attrMatch;
    if (base) {
      if (base.startsWith('.')) {
        const cls = base.slice(1);
        if (!this.className.split(/\s+/).includes(cls)) return false;
      } else if (this.tagName !== base.toUpperCase()) {
        return false;
      }
    }
    const checkData = (k, v) => {
      const camel = k.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      return String(this.dataset[camel] ?? '') === v;
    };
    if (d1 && !checkData(d1, v1)) return false;
    if (d2 && !checkData(d2, v2)) return false;
    return true;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.tagName !== '#text') {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createDocumentFromHtml(html) {
  const byId = new Map();
  const root = new FakeNode('html');
  const body = new FakeNode('body');
  root.append(body);

  // Extract every element with an id="..." attribute from index.html
  const re = /<([a-z0-9]+)([^>]*?\bid="([^"]+)"[^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const [, tag, attrs, id] = m;
    const node = new FakeNode(tag);
    node.id = id;
    const valMatch = attrs.match(/\bvalue="([^"]*)"/i);
    if (valMatch) node.value = valMatch[1];
    if (/\bhidden\b/i.test(attrs)) node.hidden = true;
    byId.set(id, node);
    body.append(node);
  }

  return {
    documentElement: root,
    body,
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (ns, tag) => new FakeNode(tag, { ns }),
    createTextNode: (text) => new FakeNode(null, { text }),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
}

module.exports = { FakeNode, createDocumentFromHtml };
