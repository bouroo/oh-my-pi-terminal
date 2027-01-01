// Tab-bar behavior check: loads media/main.js against a stub DOM and drives its handlers.
// No framework: run `node src/test/tabbar.mjs`.
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

// Messages cross a vm realm, so compare shapes rather than prototypes.
const same = (actual, expected, msg) => assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected), msg);

const listeners = new Map();
const posted = [];
const madeTerms = [];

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
    set innerHTML(v) { if (v === "") { for (const c of this.children) c.parent = null; this.children.length = 0; } },
    get innerHTML() { return ""; },
    contains(other) { return other === this || this.children.some((c) => c.contains(other)); },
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
    focus() { doc.activeElement = this; },
    getBoundingClientRect: () => ({ left: 0, right: 100, width: 100, top: 0, bottom: 20, height: 20 }),
    closest: () => null,
  };
  return node;
}

const byId = {};
const hiddenIds = new Set();
for (const id of ["tabs", "terms", "searchbar", "search-input", "search-results", "history-btn",
  "ctxmenu", "search-case", "search-word", "search-regex", "search-prev", "search-next",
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

const FakeOffscreenCanvas = class {};
let offscreenDuringOpen = [];
const ctx = {
  window: win,
  document: doc,
  OffscreenCanvas: FakeOffscreenCanvas,
  navigator: { clipboard: { readText: async () => "", writeText: async () => {} } },
  acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
  Terminal: class {
    constructor() { this.options = {}; this.cols = 80; this.rows = 24; this.written = []; madeTerms.push(this); }
    loadAddon() {} open() { offscreenDuringOpen.push(ctx.OffscreenCanvas); } onData() {} registerLinkProvider() {} write(d) { this.written.push(d); } refresh() {} focus() {}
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
      { id: "a", title: "Alpha run", running: true, unread: true, sessionId: "11111111-1111-4111-8111-111111111111" },
      { id: "b", title: "Beta build", running: false, sessionId: "22222222-2222-4222-8222-222222222222" },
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

// Output for a background tab lands in that tab's terminal, not the active one.
madeTerms[1].written.length = 0;
madeTerms[0].written.length = 0;
fire(win, "message", { data: { type: "data", id: "b", data: "background output" } });
assert.ok(madeTerms[1].written.includes("background output"), "background output should reach its own terminal");
assert.ok(!madeTerms[0].written.includes("background output"), "background output should not land in the active terminal");

// History button asks the host for the workspace's sessions and lists them as a menu.
posted.length = 0;
fire(byId["history-btn"], "click", {});
same(posted.at(-1), { type: "history" }, "history button requests the session list");
fire(win, "message", {
  data: {
    type: "history",
    sessions: [
      { id: "11111111-1111-4111-8111-111111111111", title: "Alpha run", mtime: Date.now() - 60_000 },
      { id: "33333333-3333-4333-8333-333333333333", title: "Older chat", mtime: Date.now() - 3 * 3_600_000 },
    ],
  },
});
assert.ok(!byId.ctxmenu.classList.contains("hidden"), "history list opens");
const historyItems = byId.ctxmenu.children.filter((c) => c.tagName === "BUTTON");
assert.strictEqual(historyItems.length, 2, "one item per saved session");
assert.match(historyItems[0].textContent, /Alpha run · open — 1m ago/, "open session marked with age");
assert.match(historyItems[1].textContent, /Older chat — 3h ago/, "closed session listed with age");
assert.strictEqual(doc.activeElement, historyItems[0], "first item focused");

// Arrow keys walk the menu; clicking an item reopens that session.
key(byId.ctxmenu, "ArrowDown");
assert.strictEqual(doc.activeElement, historyItems[1], "arrow-down walks the history menu");
posted.length = 0;
fire(historyItems[1], "click", {});
same(posted.at(-1), { type: "reopen", sessionId: "33333333-3333-4333-8333-333333333333" }, "click reopens the session");
assert.ok(byId.ctxmenu.classList.contains("hidden"), "menu closes after pick");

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

// Ctrl+PageDown cycles across every tab.
posted.length = 0;
key(doc, "PageDown", { ctrlKey: true });
assert.strictEqual(posted.at(-1)?.type, "switch", "Ctrl+PageDown switches");

// Middle-click in the terminal pastes the clipboard into the active session.
ctx.navigator.clipboard.readText = async () => "pasted text";
posted.length = 0;
fire(byId.terms, "mousedown", { button: 1, preventDefault: noop });
await new Promise((r) => setTimeout(r, 0));
same(posted.at(-1), { type: "input", id: "a", data: "pasted text" }, "middle-click pastes clipboard");

// OffscreenCanvas is hidden while xterm opens so CharSizeService uses DOM span metrics, then restored.
assert.ok(offscreenDuringOpen.length >= 2, "Terminal.open called for created tabs");
assert.ok(offscreenDuringOpen.every((v) => v === undefined), "OffscreenCanvas must be hidden during term.open()");
assert.strictEqual(ctx.OffscreenCanvas, FakeOffscreenCanvas, "OffscreenCanvas must be restored after term.open()");

// Font family values are normalized so unquoted names with spaces or leading digits stay valid CSS.
fire(win, "message", { data: { type: "font", size: 13, family: "MesloLGS Nerd Font" } });
assert.strictEqual(madeTerms[0].options.fontFamily, "'MesloLGS Nerd Font'", "unquoted multi-word font is quoted");
assert.strictEqual(madeTerms[0].options.fontSize, 13, "font size applied");
fire(win, "message", { data: { type: "font", size: 13, family: "'MesloLGS Nerd Font', Menlo, monospace" } });
assert.strictEqual(madeTerms[0].options.fontFamily, "'MesloLGS Nerd Font', Menlo, monospace", "quoted font list preserved");
fire(win, "message", { data: { type: "font", size: 13, family: "0xProto Nerd Font, monospace" } });
assert.strictEqual(madeTerms[0].options.fontFamily, "'0xProto Nerd Font', monospace", "leading-digit font name quoted");
fire(win, "message", { data: { type: "font", size: 14, family: "   " } });
assert.strictEqual(madeTerms[0].options.fontFamily, "'0xProto Nerd Font', monospace", "whitespace-only font keeps previous value");
assert.strictEqual(madeTerms[0].options.fontSize, 14, "font size still updates when family is blank");

console.log("TAB BAR OK");
