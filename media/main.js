(() => {
const vscode = acquireVsCodeApi();
window.addEventListener("error", (e) => {
  vscode.postMessage({ type: "webviewError", text: `${e.message} @ ${e.filename}:${e.lineno}` });
});
window.addEventListener("unhandledrejection", (e) => {
  vscode.postMessage({ type: "webviewError", text: `unhandled rejection: ${e.reason}` });
});
const tabsEl = document.getElementById("tabs");
const termsEl = document.getElementById("terms");
const searchBar = document.getElementById("searchbar");
const searchInput = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");
const historyBtn = document.getElementById("history-btn");
let dragId = null;

const tabs = new Map();
let activeId = null;
let fontSize = 12;
let fontFamily = "Menlo, Monaco, 'Courier New', monospace";

function a11yPrefs() {
  return {
    screenReaderMode: document.body.classList.contains("vscode-using-screen-reader"),
    cursorBlink: !document.body.classList.contains("vscode-reduce-motion"),
  };
}

const ANSI_KEYS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
const THEME_MAP = {
  background: ["--vscode-terminal-background", "--vscode-editor-background"],
  foreground: ["--vscode-terminal-foreground", "--vscode-editor-foreground"],
  cursor: ["--vscode-terminalCursor-foreground", "--vscode-terminal-foreground", "--vscode-editor-foreground"],
  cursorAccent: ["--vscode-terminal-background", "--vscode-editor-background"],
  selectionBackground: ["--vscode-terminal-selectionBackground", "--vscode-terminal-inactiveSelectionBackground"],
};
for (const key of ANSI_KEYS) {
  const cap = key[0].toUpperCase() + key.slice(1);
  THEME_MAP[key] = ["--vscode-terminal-ansi" + cap];
  THEME_MAP["bright" + cap] = ["--vscode-terminal-ansiBright" + cap];
}

function resolveColor(cssVar, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
  return v || fallback;
}

function readTheme() {
  const theme = {};
  for (const [key, vars] of Object.entries(THEME_MAP)) {
    for (const name of vars) {
      const value = resolveColor(name, "");
      if (value) {
        theme[key] = value;
        break;
      }
    }
  }
  return theme;
}

function applyTheme() {
  const theme = readTheme();
  for (const t of tabs.values()) {
    t.term.options.theme = theme;
    try { t.term.refresh(0, t.term.rows - 1); } catch (_) {}
  }
  if (theme.background) document.body.style.background = theme.background;
}

const FILE_PATH_RE = /(?<![:\/\w.])((?:[A-Za-z]:[\\/]|[\/~]|\.\.?\/|[\w@-]+\/)[^\s`'"<>()]+?\.([a-zA-Z0-9]{1,16}))(?::(\d+))?(?::(\d+))?(?![a-zA-Z0-9.])/g;

const GENERIC_FONTS = new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy",
  "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded",
  "math", "emoji", "fangsong",
]);

function normalizeFontFamily(raw) {
  const parts = String(raw || "").match(/(?:"[^"]*"|'[^']*'|[^,])+/g);
  if (!parts) return "";
  return parts
    .map((part) => {
      const name = part.trim();
      if (!name) return "";
      if ((name.startsWith("'") && name.endsWith("'")) || (name.startsWith('"') && name.endsWith('"'))) {
        return name;
      }
      if (GENERIC_FONTS.has(name.toLowerCase())) return name;
      return /\s|^[^a-zA-Z_-]/.test(name) ? `'${name.replace(/'/g, "\\'")}'` : name;
    })
    .filter(Boolean)
    .join(", ");
}

function openWithDomMetrics(term, container) {
  // Measure cells via DOM spans instead of OffscreenCanvas: on macOS webviews
  // (e.g. WKWebView), OffscreenCanvas does not resolve user-installed fonts such
  // as MesloLGS Nerd Font, so CharSizeService measures a wider fallback font and
  // DomRenderer pads every cell with extra letter-spacing (breaking text & box drawing).
  const hadOffscreen = "OffscreenCanvas" in globalThis;
  const savedOffscreen = globalThis.OffscreenCanvas;
  if (hadOffscreen) globalThis.OffscreenCanvas = undefined;
  try {
    term.open(container);
  } finally {
    if (hadOffscreen) globalThis.OffscreenCanvas = savedOffscreen;
  }
}

function createTab(id, title) {
  const container = document.createElement("div");
  container.className = "term-container hidden";
  termsEl.appendChild(container);

  const term = new Terminal({
    allowProposedApi: true,
    fontSize,
    fontFamily,
    scrollback: 10000,
    theme: readTheme(),
    ...a11yPrefs(),
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  openWithDomMetrics(term, container);
  // DOM renderer only: the WebGL addon's texture atlas builds a leading-space font
  // string that recent Chromium rejects, falling back to 10px glyphs (xterm.js#6297).

  const search = new SearchAddon.SearchAddon();
  term.loadAddon(search);
  search.onDidChangeResults((r) => {
    if (id !== activeId) return;
    searchResults.textContent = r && r.resultCount > 0 ? (r.resultIndex + 1) + "/" + r.resultCount : "";
  });

  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, uri) => {
    vscode.postMessage({ type: "openUrl", uri });
  }));

  term.registerLinkProvider({
    provideLinks(lineNumber, callback) {
      const line = term.buffer.active.getLine(lineNumber - 1);
      if (!line) { callback(undefined); return; }
      const text = line.translateToString(true);
      const links = [];
      FILE_PATH_RE.lastIndex = 0;
      let m;
      while ((m = FILE_PATH_RE.exec(text)) !== null) {
        const filePath = m[1];
        const startCol = m.index;
        const endCol = startCol + m[0].length;
        const lineNum = m[3] ? parseInt(m[3], 10) : undefined;
        const colNum = m[4] ? parseInt(m[4], 10) : undefined;
        links.push({
          text: m[0],
          range: { start: { x: startCol + 1, y: lineNumber }, end: { x: endCol, y: lineNumber } },
          decorations: { pointerCursor: true, underline: true },
          activate() {
            vscode.postMessage({ type: "openFile", path: filePath, line: lineNum, col: colNum });
          },
        });
      }
      callback(links.length ? links : undefined);
    },
  });

  term.onData((data) => vscode.postMessage({ type: "input", id, data }));

  const tabEl = document.createElement("div");
  tabEl.className = "tab";
  tabEl.setAttribute("role", "tab");
  tabEl.setAttribute("tabindex", "0");
  tabEl.setAttribute("aria-selected", "false");
  tabEl.setAttribute("aria-label", title);
  const statusEl = document.createElement("span");
  statusEl.className = "tab-status";
  statusEl.setAttribute("aria-hidden", "true");
  const titleEl = document.createElement("span");
  titleEl.className = "tab-title";
  titleEl.textContent = title;
  titleEl.title = title;
  const closeBtn = document.createElement("button");
  closeBtn.className = "tab-close";
  closeBtn.title = "Close session";
  closeBtn.setAttribute("aria-label", "Close session");
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    vscode.postMessage({ type: "close", id });
  });
  tabEl.dataset.id = id;
  tabEl.draggable = true;
  tabEl.appendChild(statusEl);
  tabEl.appendChild(titleEl);
  tabEl.appendChild(closeBtn);
  tabEl.addEventListener("click", () => vscode.postMessage({ type: "switch", id }));
  tabEl.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    vscode.postMessage({ type: "close", id });
  });
  tabEl.addEventListener("keydown", (e) => {
    // Keyboard twin of drag: Alt+Shift+Left/Right moves the focused tab.
    if (e.altKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      moveTabBy(id, e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      vscode.postMessage({ type: "switch", id });
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const order = barTabs();
      const i = order.findIndex((t) => t.id === id);
      const next = order[(i + (e.key === "ArrowRight" ? 1 : -1) + order.length) % order.length];
      if (next && next.id !== id) {
        e.preventDefault();
        vscode.postMessage({ type: "switch", id: next.id });
      }
    }
  });
  tabEl.addEventListener("dblclick", () => vscode.postMessage({ type: "rename", id }));
  tabEl.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    showTabCtx(id, e.clientX, e.clientY);
  });
  tabEl.addEventListener("dragstart", (e) => {
    dragId = id;
    e.dataTransfer.effectAllowed = "move";
    tabEl.classList.add("dragging");
  });
  tabEl.addEventListener("dragend", () => {
    tabEl.classList.remove("dragging");
    clearDropMarks();
    if (dragId === null) return;
    dragId = null;
    postOrder();
  });
  tabsEl.appendChild(tabEl);

  const entry = { id, term, fit, search, container, tabEl, titleEl, statusEl };
  tabs.set(id, entry);
  return entry;
}

// A session whose PTY is gone reads as exited; unread marks output it produced in the background.
function applyStatus(t, s) {
  const running = s.running !== false;
  const state = running ? (s.unread ? "running, new output" : "running") : "exited";
  t.tabEl.classList.toggle("exited", !running);
  t.tabEl.classList.toggle("unread", !!s.unread);
  t.tabEl.setAttribute("aria-label", `${t.titleEl.textContent} (${state})`);
  t.statusEl.title = state;
}

// Tabs in bar order, the cycle and keyboard-reorder order.
function barTabs() {
  return [...tabsEl.children].map((el) => tabs.get(el.dataset.id)).filter(Boolean);
}

function removeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  t.term.dispose();
  t.container.remove();
  t.tabEl.remove();
  tabs.delete(id);
  if (activeId === id) activeId = null;
}

function fitAndNotify(t) {
  try {
    t.fit.fit();
    vscode.postMessage({ type: "resize", id: t.id, cols: t.term.cols, rows: t.term.rows });
  } catch (_) {}
}

// Keep the active tab on screen; the bar scrolls once tabs overflow.
function revealTab(t) {
  if (!t) return;
  const bar = tabsEl.getBoundingClientRect();
  const r = t.tabEl.getBoundingClientRect();
  if (r.left < bar.left) tabsEl.scrollLeft -= bar.left - r.left;
  else if (r.right > bar.right) tabsEl.scrollLeft += r.right - bar.right;
}

function setActive(id) {
  const t = tabs.get(id);
  if (!t) return;
  activeId = id;
  for (const [tid, other] of tabs) {
    other.container.classList.toggle("hidden", tid !== id);
    other.tabEl.classList.toggle("active", tid === id);
    other.tabEl.setAttribute("aria-selected", tid === id ? "true" : "false");
  }
  revealTab(t);
  searchResults.textContent = "";
  requestAnimationFrame(() => {
    fitAndNotify(t);
    focusActive();
  });
}

function postOrder() {
  vscode.postMessage({ type: "reorder", order: [...tabsEl.children].map((el) => el.dataset.id) });
}

function clearDropMarks() {
  tabsEl.querySelectorAll(".drop-before, .drop-after").forEach((el) =>
    el.classList.remove("drop-before", "drop-after"));
}

function moveTabBy(id, delta) {
  const order = [...tabsEl.children];
  const from = order.findIndex((el) => el.dataset.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return;
  const el = order[from];
  tabsEl.insertBefore(el, delta < 0 ? order[to] : order[to].nextSibling);
  el.focus();
  revealTab(tabs.get(id));
  postOrder();
}

function cycleTab(delta) {
  const order = barTabs();
  if (order.length < 2) return;
  const i = order.findIndex((t) => t.id === activeId);
  const next = order[(i + delta + order.length) % order.length];
  vscode.postMessage({ type: "switch", id: next.id });
}

function focusActive() {
  const t = tabs.get(activeId);
  if (t) t.term.focus();
}

function pasteClipboard() {
  navigator.clipboard.readText().then((text) => {
    if (text && activeId) vscode.postMessage({ type: "input", id: activeId, data: text });
  }).catch(() => {});
}

function syncTabs(sessions, active) {
  const seen = new Set();
  for (const s of sessions) {
    seen.add(s.id);
    const t = tabs.get(s.id) || createTab(s.id, s.title);
    if (t.titleEl.textContent !== s.title) {
      t.titleEl.textContent = s.title;
      t.titleEl.title = s.title;
    }
    applyStatus(t, s);
    t.sessionId = s.sessionId;
  }
  for (const id of [...tabs.keys()]) {
    if (!seen.has(id)) removeTab(id);
  }
  // Host order wins so a reload or another window's drag shows up here too.
  const want = sessions.map((s) => s.id).join(",");
  const have = [...tabsEl.children].map((el) => el.dataset.id).join(",");
  if (want !== have) for (const s of sessions) tabsEl.appendChild(tabs.get(s.id).tabEl);
  if (active && active !== activeId) setActive(active);
}

const searchFlags = { caseSensitive: false, wholeWord: false, regex: false };

function searchOptions() {
  return {
    ...searchFlags,
    decorations: {
      matchBackground: resolveColor("--vscode-editor-findMatchHighlightBackground", "rgba(234, 92, 0, 0.44)"),
      activeMatchBackground: resolveColor("--vscode-editor-findMatchBackground", "rgba(234, 92, 0, 0.7)"),
      matchOverviewRuler: resolveColor("--vscode-editorOverviewRuler-findMatchForeground", "#d13636"),
      activeMatchColorOverviewRuler: resolveColor("--vscode-editorOverviewRuler-selectionHighlightForeground", "#d13636"),
    },
  };
}

function find(direction) {
  const t = tabs.get(activeId);
  const query = searchInput.value;
  if (!t || !query) {
    searchResults.textContent = "";
    if (t) t.search.clearDecorations();
    return;
  }
  try {
    if (direction === "prev") t.search.findPrevious(query, searchOptions());
    else t.search.findNext(query, searchOptions());
  } catch (_) {
    t.search.clearDecorations();
  }
}

function openSearch() {
  searchBar.classList.remove("hidden");
  searchInput.focus();
  searchInput.select();
}

function closeSearch() {
  searchBar.classList.add("hidden");
  searchInput.value = "";
  searchResults.textContent = "";
  const t = tabs.get(activeId);
  if (t) {
    t.search.clearDecorations();
    t.term.focus();
  }
}

const searchToggles = {};
function bindSearchToggle(btnId, flag) {
  const btn = document.getElementById(btnId);
  searchToggles[flag] = () => {
    searchFlags[flag] = !searchFlags[flag];
    btn.classList.toggle("active", searchFlags[flag]);
    btn.setAttribute("aria-pressed", String(searchFlags[flag]));
    find("next");
  };
  btn.addEventListener("click", searchToggles[flag]);
}
bindSearchToggle("search-case", "caseSensitive");
bindSearchToggle("search-word", "wholeWord");
bindSearchToggle("search-regex", "regex");
document.getElementById("search-prev").addEventListener("click", () => find("prev"));
document.getElementById("search-next").addEventListener("click", () => find("next"));
document.getElementById("search-close").addEventListener("click", closeSearch);
searchInput.addEventListener("input", () => find("next"));
searchInput.addEventListener("keydown", (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    const flag = { c: "caseSensitive", w: "wholeWord", r: "regex" }[e.key.toLowerCase()];
    if (flag) {
      e.preventDefault();
      searchToggles[flag]();
      return;
    }
  }
  if (e.key === "Enter") {
    e.preventDefault();
    find(e.shiftKey ? "prev" : "next");
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeSearch();
  }
  e.stopPropagation();
});

document.getElementById("new").addEventListener("click", () => vscode.postMessage({ type: "new" }));
historyBtn.addEventListener("click", () => {
  const r = historyBtn.getBoundingClientRect();
  vscode.postMessage({ type: "history" });
  historyAnchor = { x: r.left, y: r.bottom };
});
tabsEl.addEventListener("dragover", (e) => {
  if (dragId === null) return;
  const dragged = tabs.get(dragId);
  const target = e.target.closest(".tab");
  if (!dragged || !target || target === dragged.tabEl) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  const r = target.getBoundingClientRect();
  const before = e.clientX < r.left + r.width / 2;
  clearDropMarks();
  target.classList.add(before ? "drop-before" : "drop-after");
  tabsEl.insertBefore(dragged.tabEl, before ? target : target.nextSibling);
});
// Ctrl+PageUp/PageDown cycles tabs, matching VS Code's own tab strip.
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
  if (e.key !== "PageDown" && e.key !== "PageUp") return;
  e.preventDefault();
  e.stopPropagation();
  cycleTab(e.key === "PageDown" ? 1 : -1);
}, true);

const ctxMenu = document.getElementById("ctxmenu");
let ctxReturnFocus = null;
// Close the menu; keyboard dismissal and item activation hand focus back to the opener.
function hideCtx(restoreFocus = false) {
  if (ctxMenu.classList.contains("hidden")) return;
  ctxMenu.classList.add("hidden");
  historyBtn.setAttribute("aria-expanded", "false");
  const back = ctxReturnFocus;
  ctxReturnFocus = null;
  if (restoreFocus && back) back();
}
// Arrow keys walk the menu's items; Escape and outside clicks close it (bound below).
ctxMenu.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    hideCtx(true);
    return;
  }
  const items = [...ctxMenu.children].filter((c) => c.tagName === "BUTTON" && !c.disabled);
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    items[e.key === "Home" ? 0 : items.length - 1].focus();
  }
});
function ctxItem(label, fn, disabled) {
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("role", "menuitem");
  b.textContent = label;
  b.disabled = !!disabled;
  b.addEventListener("click", () => { hideCtx(true); fn(); });
  ctxMenu.appendChild(b);
}
function ctxSep() {
  const d = document.createElement("div");
  d.className = "sep";
  d.setAttribute("role", "separator");
  ctxMenu.appendChild(d);
}
function placeCtx(x, y) {
  ctxMenu.classList.remove("hidden");
  const rect = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = Math.max(0, Math.min(x, window.innerWidth - rect.width - 4)) + "px";
  ctxMenu.style.top = Math.max(0, Math.min(y, window.innerHeight - rect.height - 4)) + "px";
}
function showCtx(x, y) {
  const t = tabs.get(activeId);
  const sel = t ? t.term.getSelection() : "";
  ctxReturnFocus = focusActive;
  ctxMenu.innerHTML = "";
  ctxItem("Copy", () => { if (sel) navigator.clipboard.writeText(sel).catch(() => {}); }, !sel);
  ctxItem("Paste", pasteClipboard);
  ctxSep();
  ctxItem("New Session", () => vscode.postMessage({ type: "new" }));
  ctxItem("Restart Session", () => { if (activeId) vscode.postMessage({ type: "restart", id: activeId }); });
  ctxItem("Find", () => openSearch());
  placeCtx(x, y);
}
function showTabCtx(id, x, y) {
  const t = tabs.get(id);
  if (!t) return;
  if (id !== activeId) vscode.postMessage({ type: "switch", id });
  const order = [...tabsEl.children];
  ctxReturnFocus = () => {
    const current = tabs.get(id);
    if (current) current.tabEl.focus();
    else focusActive();
  };
  ctxMenu.innerHTML = "";
  ctxItem("Rename", () => vscode.postMessage({ type: "rename", id }));
  ctxItem("Restart", () => vscode.postMessage({ type: "restart", id }));
  ctxSep();
  ctxItem("Move Left", () => moveTabBy(id, -1), order[0]?.dataset.id === id);
  ctxItem("Move Right", () => moveTabBy(id, 1), order[order.length - 1]?.dataset.id === id);
  ctxItem("Close", () => vscode.postMessage({ type: "close", id }));
  placeCtx(x, y);
}

let historyAnchor = null;

function ago(ms) {
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / (60 * 24))}d ago`;
}

// The history list reuses the context menu: same look, keyboard walk, and dismissal.
function showHistory(sessions) {
  const open = new Set([...tabs.values()].map((t) => t.sessionId).filter(Boolean));
  ctxReturnFocus = () => historyBtn.focus();
  ctxMenu.innerHTML = "";
  for (const s of sessions) {
    const label = open.has(s.id) ? `${s.title} · open` : s.title;
    ctxItem(`${label} — ${ago(s.mtime)}`, () => vscode.postMessage({ type: "reopen", sessionId: s.id }));
    ctxMenu.children[ctxMenu.children.length - 1].title = `${s.title}\n${new Date(s.mtime).toLocaleString()}`;
  }
  if (!sessions.length) ctxItem("No saved sessions", () => {}, true);
  const at = historyAnchor ?? { x: 0, y: 0 };
  placeCtx(at.x, at.y);
  historyBtn.setAttribute("aria-expanded", "true");
  const first = [...ctxMenu.children].find((c) => c.tagName === "BUTTON" && !c.disabled);
  if (first) first.focus();
}
termsEl.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  e.stopPropagation();
  showCtx(e.clientX, e.clientY);
});
document.addEventListener("click", (e) => { if (!ctxMenu.contains(e.target)) hideCtx(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideCtx(true); });
window.addEventListener("blur", () => hideCtx());

// Intercept Cmd/Ctrl+F before xterm forwards it to the pty.
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key !== "f" && e.key !== "F") return;
  e.preventDefault();
  e.stopPropagation();
  if (searchBar.classList.contains("hidden")) openSearch();
  else { searchInput.focus(); searchInput.select(); }
}, true);

// Shift+Enter inserts a newline in the omp composer (legacy sequence pi-tui maps to newline).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  if (document.activeElement === searchInput) return;
  if (!activeId) return;
  e.preventDefault();
  e.stopPropagation();
  vscode.postMessage({ type: "input", id: activeId, data: "\x1b[13;2~" });
}, true);

termsEl.addEventListener("auxclick", (e) => {
  if (e.button === 1) e.preventDefault();
});
termsEl.addEventListener("mousedown", (e) => {
  const t = tabs.get(activeId);
  if (e.button === 1) {
    e.preventDefault();
    pasteClipboard();
    return;
  }
  if (t) t.term.focus();
});

window.addEventListener("message", (event) => {
  const msg = event.data;
  switch (msg.type) {
    case "sessions":
      syncTabs(msg.sessions, msg.active);
      break;
    case "history":
      showHistory(msg.sessions);
      break;
    case "data": {
      const t = tabs.get(msg.id) || createTab(msg.id, "Session");
      t.term.write(msg.data);
      break;
    }
    case "exit": {
      const t = tabs.get(msg.id);
      if (t) t.term.write("\r\n\x1b[90m[omp exited — press any key to restart]\x1b[0m\r\n");
      break;
    }
    case "clear": {
      const t = tabs.get(msg.id);
      if (t) t.term.clear();
      break;
    }
    case "active":
      setActive(msg.id);
      break;
    case "removed":
      removeTab(msg.id);
      break;
    case "focus":
      focusActive();
      break;
    case "theme":
      applyTheme();
      break;
    case "font": {
      fontSize = msg.size;
      const nextFamily = normalizeFontFamily(msg.family);
      if (nextFamily) fontFamily = nextFamily;
      for (const t of tabs.values()) {
        t.term.options.fontSize = fontSize;
        t.term.options.fontFamily = fontFamily;
      }
      const t = tabs.get(activeId);
      if (t) fitAndNotify(t);
      break;
    }
    case "search":
      openSearch();
      break;
  }
});

window.addEventListener("focus", () => {
  if (document.activeElement === searchInput) return;
  focusActive();
});

new ResizeObserver(() => {
  const t = tabs.get(activeId);
  if (t) fitAndNotify(t);
}).observe(termsEl);

new MutationObserver(() => {
  const prefs = a11yPrefs();
  for (const t of tabs.values()) {
    t.term.options.screenReaderMode = prefs.screenReaderMode;
    t.term.options.cursorBlink = prefs.cursorBlink;
  }
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });

requestAnimationFrame(() => requestAnimationFrame(() => {
  vscode.postMessage({ type: "ready", cols: 0, rows: 0 });
}));
})();