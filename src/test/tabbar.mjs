// Tab-bar behavior check: loads media/main.js against a stub DOM and drives its handlers.
// No framework: run `node src/test/tabbar.mjs`.
import assert from "assert";
import fs from "fs";
import vm from "vm";

// Messages cross a vm realm, so compare shapes rather than prototypes.
const same = (actual, expected, msg) => assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected), msg);

const listeners = new Map();
const posted = [];

function el(tag = "div", cls = "") {
  const classes = new Set(cls.split(" ").filter(Boolean));
  const node = {
    tagName: tag.toUpperCase(),
    textContent: "",
    value: "",
    title: "",
    draggable: false,
    dataset: {},
    style: {},
    children: [],
    parent: null,
    attrs: {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, on) => {
        const v = on === undefined ? !classes.has(c) : on;
        if (v) classes.add(c);
        else classes.delete(c);
        return v;
      },
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    appendChild(child) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
      child.parent = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
      child.parent = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      this.children.splice(i < 0 ? this.children.length : i, 0, child);
      return child;
    },
    remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    addEventListener(type, fn) {
      const arr = listeners.get(this) ?? [];
      arr.push([type, fn]);
      listeners.set(this, arr);
    },
    querySelectorAll: () => [],
    focus() {},
    getBoundingClientRect: () => ({ left: 0, right: 100, width: 100, top: 0, bottom: 20, height: 20 }),
    closest: () => null,
  };
  return node;
}

const byId = {};
const hiddenIds = new Set(["tab-filter", "tab-filter-count"]);
for (const id of ["tabs", "terms", "searchbar", "search-input", "search-results", "tab-filter", "tab-search",
  "tab-filter-count", "ctxmenu", "search-case", "search-word", "search-regex", "search-prev", "search-next",
  "search-close", "new"]) {
  byId[id] = el("div", hiddenIds.has(id) ? "hidden" : "");
}
const tabsEl = byId.tabs;

const doc = {
  documentElement: el("html"),
  body: el("body"),
  activeElement: null,
  getElementById: (id) => byId[id] ?? (byId[id] = el()),
  createElement: (tag) => el(tag),
  addEventListener(type, fn) {
    const arr = listeners.get(doc) ?? [];
    arr.push([type, fn]);
    listeners.set(doc, arr);
  },
};

const win = {
  innerWidth: 600,
  innerHeight: 400,
  addEventListener(type, fn) {
    const arr = listeners.get(win) ?? [];
    arr.push([type, fn]);
    listeners.set(win, arr);
  },
  requestAnimationFrame: (fn) => fn(),
};

const ctx = {
  window: win,
  document: doc,
  navigator: { clipboard: { readText: async () => "", writeText: async () => {} } },
  acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
  Terminal: class {
    constructor() { this.options = {}; this.cols = 80; this.rows = 24; }
    loadAddon() {} open() {} onData() {} registerLinkProvider() {} write() {} refresh() {} focus() {}
    dispose() {} getSelection() { return ""; } clear() {}
  },
  FitAddon: { FitAddon: class { fit() {} } },
  SearchAddon: {
    SearchAddon: class { onDidChangeResults() {} findNext() {} findPrevious() {} clearDecorations() {} },
  },
  WebLinksAddon: { WebLinksAddon: class {} },
  ResizeObserver: class { observe() {} },
  MutationObserver: class { observe() {} },
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  requestAnimationFrame: (fn) => fn(),
  setTimeout,
  clearTimeout,
};
ctx.window.window = win;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL("../../media/main.js", import.meta.url), "utf8"), ctx, { filename: "main.js" });

const fire = (target, type, ev = {}) => {
  for (const [t, fn] of listeners.get(target) ?? []) if (t === type) fn(ev);
};
const noop = () => {};
const key = (target, k, extra = {}) =>
  fire(target, "keydown", { key: k, preventDefault: noop, stopPropagation: noop, ...extra });

fire(win, "message", {
  data: {
    type: "sessions",
    sessions: [
      { id: "a", title: "Alpha run", running: true, unread: true },
      { id: "b", title: "Beta build", running: false },
    ],
    active: "a",
  },
});
const tabA = tabsEl.children.find((c) => c.dataset.id === "a");
const tabB = tabsEl.children.find((c) => c.dataset.id === "b");
assert.ok(tabA && tabB, "tabs created");
assert.ok(tabA.classList.contains("active"), "active tab marked");
assert.ok(tabA.classList.contains("unread"), "unread status marked");
assert.ok(!tabB.classList.contains("unread") && tabB.classList.contains("exited"), "exited status marked");
assert.match(tabA.getAttribute("aria-label"), /running/, "aria-label carries state");
assert.strictEqual(tabA.children[1].title, "Alpha run", "title tooltip set");

// Filter narrows, counts, and leaves Escape/focus behavior intact.
byId["tab-filter"].value = "beta";
fire(byId["tab-filter"], "input", {});
assert.ok(tabA.classList.contains("filtered-out") && !tabB.classList.contains("filtered-out"), "filter keeps only matches");
assert.strictEqual(byId["tab-filter-count"].textContent, "1/2", "filter count");
byId["tab-filter"].value = "zzz";
fire(byId["tab-filter"], "input", {});
assert.ok(byId["tab-filter-count"].classList.contains("empty"), "no-match count styled");

// Arrow keys walk matches without leaving the filter.
byId["tab-filter"].value = "beta";
fire(byId["tab-filter"], "input", {});
posted.length = 0;
key(byId["tab-filter"], "ArrowDown");
same(posted.at(-1), { type: "switch", id: "b" }, "arrow-down switches to match");

// Middle-click closes the tab.
posted.length = 0;
fire(tabB, "auxclick", { button: 1, preventDefault: noop });
same(posted.at(-1), { type: "close", id: "b" }, "middle-click closes");

// Keyboard reorder posts the new order.
posted.length = 0;
key(tabA, "ArrowRight", { altKey: true, shiftKey: true });
same(posted.at(-1)?.order, ["b", "a"], "Alt+Shift+Right reorders");
assert.strictEqual(tabsEl.children.at(-1).dataset.id, "a", "moved tab stays attached to the bar");

// Tab context menu offers reorder + close.
fire(tabA, "contextmenu", { preventDefault: noop, stopPropagation: noop, clientX: 5, clientY: 5 });
const labels = byId.ctxmenu.children.map((c) => c.textContent);
for (const want of ["Rename", "Restart", "Move Left", "Move Right", "Close"]) {
  assert.ok(labels.includes(want), `tab menu has ${want}`);
}

// Ctrl+PageDown cycles across every visible tab.
byId["tab-filter"].value = "";
fire(byId["tab-filter"], "input", {});
posted.length = 0;
key(doc, "PageDown", { ctrlKey: true });
assert.strictEqual(posted.at(-1)?.type, "switch", "Ctrl+PageDown switches");

// Middle-click in the terminal pastes the clipboard into the active session.
ctx.navigator.clipboard.readText = async () => "pasted text";
posted.length = 0;
fire(byId.terms, "mousedown", { button: 1, preventDefault: noop });
await new Promise((r) => setTimeout(r, 0));
same(posted.at(-1), { type: "input", id: "a", data: "pasted text" }, "middle-click pastes clipboard");

console.log("TAB BAR OK");
