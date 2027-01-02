import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import { renderHtml } from "./html";
import { listSessions, ompSessionsRoot, TitleWatcher, workspaceBucket } from "./titleWatcher";
import { HostMessage, SessionInfo, WebviewMessage } from "./messages";
import { PtySession } from "./pty";
import { quoteArg } from "./spawn";
import { planRestore, SavedTabs, startupAction } from "./startup";
import { QuitWatcher, TabOutput } from "./tab";

const TABS_KEY = "oh-my-pi.terminalTabs";
const VIEW_ID = "oh-my-pi.terminal";
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const DEFAULT_FONT_SIZE = 12;
const DEFAULT_FONT_FAMILY = "Menlo, Monaco, 'Courier New', monospace";
const TITLE_MAX = 60;
const CTRL_C_RECOVERY_MS = 20;

interface Tab {
  id: string;
  title: string;
  sessionId: string;
  pty: PtySession;
  output: TabOutput;
  quit: QuitWatcher;
  spawned: boolean;
  exited: boolean;
  cols: number;
  rows: number;
  titleWatcher?: TitleWatcher;
  unread?: boolean;
  ctrlTimer?: NodeJS.Timeout;
}
function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function cfg(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("oh-my-pi");
}

function terminalFont(): { size: number; family: string } {
  const t = vscode.workspace.getConfiguration("terminal.integrated");
  const o = cfg();
  const size = o.get<number>("fontSize", 0);
  const family = o.get<string>("fontFamily", "");
  return {
    size: size > 0 ? size : t.get<number>("fontSize", DEFAULT_FONT_SIZE),
    family: family || t.get<string>("fontFamily") || DEFAULT_FONT_FAMILY,
  };
}

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  return p.startsWith("~/") || p.startsWith("~\\") ? path.join(os.homedir(), p.slice(2)) : p;
}

function resolveCwd(): string {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const configured = cfg().get<string>("workingDirectory", "");
  if (configured) {
    const expanded = expandHome(configured);
    const resolved = path.isAbsolute(expanded) || !workspace ? expanded : path.resolve(workspace, expanded);
    if (statIs(resolved, "isDirectory")) return resolved;
  }
  return workspace ?? os.homedir();
}

function statIs(p: string, kind: "isDirectory" | "isFile"): boolean {
  try {
    return fs.statSync(p)[kind]();
  } catch {
    return false;
  }
}

// Reads the active VS Code terminal: current selection, else the whole buffer.
// ponytail: stable API exposes no terminal text, so this round-trips the clipboard;
// switch to the proposed `terminalSelection` API if it ships.
async function terminalContent(): Promise<string> {
  if (!vscode.window.activeTerminal) return "";
  const saved = await vscode.env.clipboard.readText();
  try {
    await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
    let text = await vscode.env.clipboard.readText();
    if (text === saved) {
      await vscode.commands.executeCommand("workbench.action.terminal.selectAll");
      await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
      text = await vscode.env.clipboard.readText();
    }
    return text.trim();
  } finally {
    await vscode.commands.executeCommand("workbench.action.terminal.clearSelection");
    await vscode.env.clipboard.writeText(saved);
  }
}

class TerminalProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private tabs = new Map<string, Tab>();
  private activeId?: string;
  private counter = 0;
  private restored = false;
  private restoring?: Promise<void>;
  private ready = false;
  private pendingSend?: string;
  private globalDisposables: vscode.Disposable[] = [];
  private output = vscode.window.createOutputChannel("Oh My Pi");

  constructor(private context: vscode.ExtensionContext) {
    this.globalDisposables.push(
      vscode.window.onDidChangeActiveColorTheme(() => this.post({ type: "theme" })),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration("oh-my-pi.executablePath") ||
          e.affectsConfiguration("oh-my-pi.profile") ||
          e.affectsConfiguration("oh-my-pi.workingDirectory")
        ) {
          // The new values reach sessions started from now on; running ones keep their process.
          this.notifyNewSettings();
        }
        if (
          e.affectsConfiguration("terminal.integrated.fontSize") ||
          e.affectsConfiguration("terminal.integrated.fontFamily") ||
          e.affectsConfiguration("oh-my-pi.fontSize") ||
          e.affectsConfiguration("oh-my-pi.fontFamily")
        ) {
          this.post({ type: "font", ...terminalFont() });
        }
        if (e.affectsConfiguration("oh-my-pi.autoStart") && cfg().get<boolean>("autoStart", false)) {
          this.reveal();
        }
      })
    );
  }

  // The changed setting applies to new sessions only; a restart is the user's call.
  private notifyNewSettings() {
    const running = [...this.tabs.values()].filter((t) => t.spawned && !t.exited);
    if (!running.length) return;
    const what = running.length === 1 ? "the running session" : `the ${running.length} running sessions`;
    void vscode.window
      .showInformationMessage(
        `Oh My Pi: the new setting applies to new sessions. Restart ${what} to use it.`,
        "Restart Sessions"
      )
      .then((choice) => {
        if (choice === "Restart Sessions") for (const tab of running) this.restartTab(tab);
      });
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
        vscode.Uri.joinPath(this.context.extensionUri, "node_modules", "@xterm"),
      ],
    };
    view.webview.html = renderHtml(view.webview, this.context.extensionUri);
    view.webview.onDidReceiveMessage((m) => this.onMessage(m as WebviewMessage));
    view.onDidChangeVisibility(() => {
      if (view.visible) this.post({ type: "focus" });
    });
    view.onDidDispose(() => {
      this.view = undefined;
      this.ready = false;
    });
  }

  private post(msg: HostMessage) {
    void this.view?.webview.postMessage(msg);
  }

  // The workspace bucket lives under omp's own sessions root so its storage GC
  // and cross-project listings account for the transcripts.
  private sessionRoot(): string {
    return workspaceBucket(ompSessionsRoot(cfg().get<string>("profile", "")), resolveCwd());
  }

  private persist() {
    const saved: SavedTabs = {
      list: [...this.tabs.values()].map((t) => ({ id: t.id, title: t.title, sessionId: t.sessionId })),
      active: this.activeId,
      counter: this.counter,
    };
    void this.context.workspaceState.update(TABS_KEY, saved);
  }

  private sessionInfos(): SessionInfo[] {
    return [...this.tabs.values()].map((t) => ({
      id: t.id,
      title: t.title,
      sessionId: t.sessionId,
      running: t.spawned && !t.exited,
      unread: t.unread,
    }));
  }

  private postSessions() {
    this.post({ type: "sessions", sessions: this.sessionInfos(), active: this.activeId });
  }

  async restore() {
    if (this.restored) return;
    this.restored = true;
    this.restoring ??= this.restoreTabs();
    await this.restoring;
  }

  private async restoreTabs() {
    const saved = this.context.workspaceState.get<SavedTabs>(TABS_KEY);
    const count = saved?.list.length ?? 0;
    const action = startupAction(cfg().get<string>("sessionStartup", "restore"), count);
    const pick = action === "ask"
      ? await vscode.window.showInformationMessage(
          `Oh My Pi: restore ${count} previous session${count > 1 ? "s" : ""}?`,
          "Restore",
          "New Session"
        )
      : undefined;
    const plan = planRestore(saved, action, pick);
    for (const item of plan.reopen) {
      if (!this.tabs.has(item.id)) this.tabs.set(item.id, this.makeTab(item.id, item.title, item.sessionId));
    }
    this.counter = Math.max(this.counter, plan.counter);
    const pickActive = (id?: string) => (id && this.tabs.has(id) ? id : undefined);
    this.activeId = pickActive(this.activeId) ?? pickActive(plan.active) ?? this.tabs.keys().next().value;
    // Session dirs stay on disk so omp history survives; only the tab list is forgotten.
    if (plan.forget) void this.context.workspaceState.update(TABS_KEY, undefined);
  }

  private makeTab(id: string, title: string, sessionId: string = randomUUID()): Tab {
    return {
      id,
      title,
      sessionId,
      pty: new PtySession(),
      output: new TabOutput(),
      quit: new QuitWatcher(),
      spawned: false,
      exited: false,
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
    };
  }

  private async onReady(cols: number, rows: number) {
    await this.restore();
    if (this.tabs.size === 0) this.createTab();
    for (const tab of this.tabs.values()) {
      tab.cols = cols || tab.cols;
      tab.rows = rows || tab.rows;
      this.ensureSpawn(tab);
    }
    this.ready = true;
    this.post({ type: "font", ...terminalFont() });
    this.postSessions();
    for (const tab of this.tabs.values()) {
      // The replay below already carries what the background tab produced.
      tab.output.takePending();
      if (tab.output.scrollback) this.post({ type: "data", id: tab.id, data: tab.output.scrollback });
      if (tab.exited) this.post({ type: "exit", id: tab.id, code: 0 });
    }
    if (this.activeId) this.post({ type: "active", id: this.activeId });
    const pending = this.pendingSend;
    this.pendingSend = undefined;
    if (pending !== undefined) this.send(pending);
  }

  private ensureSpawn(tab: Tab) {
    if (tab.spawned && !tab.exited) {
      tab.pty.resize(tab.cols, tab.rows);
      return;
    }
    tab.spawned = true;
    tab.exited = false;
    // A fresh process cannot answer a quit request meant for the old one.
    tab.quit.reset();
    try {
      fs.mkdirSync(this.sessionRoot(), { recursive: true });
      // All tabs share one session directory so /resume lists every previous session
      // of this workspace. Each tab pins its own session id: omp creates it on first
      // launch and resumes it afterwards, so a reload — or a restart after exit —
      // continues this tab's conversation, never the bucket's newest one.
      const exe = cfg().get<string>("executablePath", "omp") || "omp";
      const command = `${exe} --session-dir ${quoteArg(this.sessionRoot())} --session-id ${tab.sessionId}`;
      tab.pty.spawn({
        command,
        profile: cfg().get<string>("profile", ""),
        cwd: resolveCwd(),
        cols: tab.cols,
        rows: tab.rows,
        onData: (data) => this.onData(tab, data),
        onExit: (code) => this.onExit(tab, code),
      });
      tab.titleWatcher?.stop();
      tab.titleWatcher = new TitleWatcher(this.sessionRoot(), tab.sessionId, (title) => this.applyTitle(tab, title));
      tab.titleWatcher.start();
    } catch (err) {
      tab.spawned = false;
      tab.exited = true;
      // TitleWatcher is created last; stop it too if the spawn failed before it existed.
      tab.titleWatcher?.stop();
      this.onData(tab, `\r\n\x1b[31mFailed to start omp: ${errText(err)}\x1b[0m\r\n`);
      this.post({ type: "exit", id: tab.id, code: 1 });
      this.postSessions();
    }
  }

  private applyTitle(tab: Tab, title: string) {
    if (!title || title === tab.title) return;
    tab.title = title.slice(0, TITLE_MAX);
    this.persist();
    this.postSessions();
  }

  private onData(tab: Tab, data: string) {
    const active = tab.id === this.activeId;
    tab.output.append(data, active);
    if (active) this.post({ type: "data", id: tab.id, data });
    else if (!tab.unread) {
      tab.unread = true;
      this.postSessions();
    }
  }

  private onExit(tab: Tab, code: number) {
    tab.spawned = false;
    tab.exited = true;
    this.stopTab(tab);
    // The user asked omp to quit: close the tab instead of leaving a dead session behind.
    if (tab.quit.requested) {
      this.closeTab(tab.id, { spawnReplacement: false });
      return;
    }
    this.post({ type: "exit", id: tab.id, code });
    this.postSessions();
  }

  private createTab(): Tab {
    const id = randomBytes(4).toString("hex");
    const tab = this.makeTab(id, `Session ${++this.counter}`);
    this.tabs.set(id, tab);
    this.activeId = id;
    this.persist();
    return tab;
  }

  newSession() {
    const tab = this.createTab();
    this.ensureSpawn(tab);
    this.postSessions();
    this.activate(tab.id);
  }

  history() {
    this.post({ type: "history", sessions: listSessions(this.sessionRoot()) });
  }

  // Reopening pins the tab to that session, so it resumes the conversation and
  // owns its title. A session already open in a tab just switches there.
  reopenSession(sessionId: string) {
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId) {
        this.switchTo(tab.id);
        return;
      }
    }
    const entry = listSessions(this.sessionRoot()).find((s) => s.id === sessionId);
    if (!entry) return;
    const tab = this.makeTab(randomBytes(4).toString("hex"), entry.title.slice(0, TITLE_MAX), sessionId);
    this.tabs.set(tab.id, tab);
    this.ensureSpawn(tab);
    this.postSessions();
    this.activate(tab.id);
  }

  switchTo(id: string) {
    if (!this.tabs.has(id) || id === this.activeId) return;
    this.activate(id);
  }

  // Makes a tab the active one and hands the webview what it produced in the background.
  private activate(id: string) {
    this.activeId = id;
    const tab = this.tabs.get(id);
    if (tab) {
      // Output from the background tab was held back so it would not render unseen; show it now.
      const pending = tab.output.takePending();
      if (pending) this.post({ type: "data", id, data: pending });
      if (tab.unread) {
        tab.unread = false;
        this.postSessions();
      }
    }
    this.persist();
    this.post({ type: "active", id });
  }

  // Order comes from the webview; a size mismatch means the drag raced a close, so ignore it.
  private reorder(order: string[]) {
    const next = new Map<string, Tab>();
    for (const id of order) {
      const tab = this.tabs.get(id);
      if (tab) next.set(id, tab);
    }
    if (next.size !== this.tabs.size) return;
    this.tabs = next;
    this.persist();
    this.postSessions();
  }

  private closeTab(id: string, opts: { spawnReplacement?: boolean } = {}) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.stopTab(tab);
    this.tabs.delete(id);
    // ponytail: session files stay on disk so omp history survives; add cleanup if disk usage matters.
    this.post({ type: "removed", id });
    if (this.activeId === id) {
      const next = this.tabs.keys().next().value;
      if (next === undefined) {
        // A quit leaves the panel without a session; nothing takes its place.
        if (opts.spawnReplacement === false) {
          this.activeId = undefined;
          this.persist();
          this.postSessions();
          return;
        }
        const created = this.createTab();
        this.ensureSpawn(created);
        this.activate(created.id);
        this.postSessions();
        return;
      }
      this.activate(next);
      this.postSessions();
      return;
    }
    this.persist();
    this.postSessions();
  }

  private async renameTab(id: string) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const title = await vscode.window.showInputBox({ prompt: "Rename session", value: tab.title });
    const trimmed = title?.trim();
    if (!trimmed) return;
    this.applyTitle(tab, trimmed);
  }
  private stopTab(tab: Tab) {
    clearTimeout(tab.ctrlTimer);
    tab.ctrlTimer = undefined;
    tab.pty.dispose();
    tab.titleWatcher?.stop();
  }

  private restartTab(tab: Tab) {
    this.stopTab(tab);
    tab.spawned = false;
    tab.exited = false;
    tab.output.clear();
    this.post({ type: "clear", id: tab.id });
    this.ensureSpawn(tab);
  }

  restart() {
    const tab = this.activeId ? this.tabs.get(this.activeId) : undefined;
    if (tab) this.restartTab(tab);
  }

  search() {
    this.post({ type: "search" });
  }

  reveal() {
    void vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  }

  private resetIfExited(tab: Tab) {
    if (!tab.exited) return;
    tab.output.clear();
    tab.unread = false;
    this.post({ type: "clear", id: tab.id });
  }

  send(text: string) {
    if (!text) return;
    if (!this.view || !this.ready) {
      this.pendingSend = text;
      this.reveal();
      return;
    }
    // Every tab was closed (e.g. the last one quit with /exit): start a fresh one.
    if (!this.activeId || !this.tabs.get(this.activeId)) {
      const created = this.createTab();
      this.ensureSpawn(created);
      this.activate(created.id);
      this.postSessions();
    }
    const tab = this.tabs.get(this.activeId!);
    if (!tab) return;
    this.resetIfExited(tab);
    this.ensureSpawn(tab);
    tab.quit.feed(text);
    tab.pty.write(text);
  }

  private relativePath(doc: vscode.TextDocument): string {
    const rel = path.relative(resolveCwd(), doc.fileName);
    return rel && !rel.startsWith("..") ? rel : doc.fileName;
  }

  private selectionRef(ed: vscode.TextEditor): string {
    const sel = ed.selection;
    const file = this.relativePath(ed.document);
    return sel.isEmpty
      ? `${file}:${sel.active.line + 1}`
      : `${file}:${sel.start.line + 1}-${sel.end.line + 1}`;
  }

  sendLines() {
    const ed = vscode.window.activeTextEditor;
    if (ed) this.send(this.selectionRef(ed) + "\r");
  }

  sendSelection() {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    const sel = ed.selection;
    this.send(sel.isEmpty ? ed.document.lineAt(sel.active.line).text : ed.document.getText(sel));
  }

  sendFile() {
    const ed = vscode.window.activeTextEditor;
    if (ed) this.send(this.relativePath(ed.document) + "\r");
  }

  addContext() {
    const ed = vscode.window.activeTextEditor;
    // Insert into the omp composer without a trailing Enter, so nothing is submitted.
    if (ed) this.send(this.selectionRef(ed) + " ");
  }

  async addTerminalContext() {
    const text = await terminalContent();
    if (!text) {
      void vscode.window.showInformationMessage("Oh My Pi: no terminal content to add.");
      return;
    }
    // Bracketed paste inserts multiline text into the composer without submitting.
    this.send("\x1b[200~" + text + "\x1b[201~");
  }

  private async openFile(filePath: string, line?: number, col?: number) {
    const expanded = expandHome(filePath);
    let resolved: string | undefined;
    if (path.isAbsolute(expanded) && statIs(expanded, "isFile")) {
      resolved = expanded;
    } else {
      const bases = [resolveCwd(), ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath)];
      for (const base of bases) {
        const candidate = path.resolve(base, expanded);
        if (statIs(candidate, "isFile")) {
          resolved = candidate;
          break;
        }
      }
    }
    if (!resolved) return;
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved));
      const editor = await vscode.window.showTextDocument(doc);
      if (line === undefined || line < 1) return;
      const pos = new vscode.Position(Math.min(line - 1, doc.lineCount - 1), col && col >= 1 ? col - 1 : 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    } catch (err) {
      void vscode.window.showErrorMessage(`Oh My Pi: cannot open ${filePath} — ${errText(err)}`);
    }
  }

  private async onMessage(m: WebviewMessage) {
    try {
      await this.dispatch(m);
    } catch (err) {
      void vscode.window.showErrorMessage(`Oh My Pi: ${errText(err)}`);
    }
  }

  private async dispatch(m: WebviewMessage) {
    switch (m.type) {
      case "ready":
        await this.onReady(m.cols || DEFAULT_COLS, m.rows || DEFAULT_ROWS);
        return;
      case "input": {
        const tab = this.tabs.get(m.id);
        if (!tab) return;
        tab.quit.feed(m.data);
        this.resetIfExited(tab);
        this.ensureSpawn(tab);
        tab.pty.write(m.data);
        // Help recover terminal state after Ctrl+C in nested TUIs.
        if (m.data === "\x03") {
          clearTimeout(tab.ctrlTimer);
          tab.ctrlTimer = setTimeout(() => {
            tab.ctrlTimer = undefined;
            tab.pty.write("\r");
          }, CTRL_C_RECOVERY_MS);
        }
        return;
      }
      case "resize": {
        const tab = this.tabs.get(m.id);
        if (!tab) return;
        tab.cols = m.cols || tab.cols;
        tab.rows = m.rows || tab.rows;
        tab.pty.resize(tab.cols, tab.rows);
        return;
      }
      case "new":
        this.newSession();
        return;
      case "history":
        this.history();
        return;
      case "reopen":
        this.reopenSession(m.sessionId);
        return;
      case "switch":
        this.switchTo(m.id);
        return;
      case "reorder":
        this.reorder(m.order);
        return;
      case "close":
        this.closeTab(m.id);
        return;
      case "rename":
        await this.renameTab(m.id);
        return;
      case "restart": {
        const tab = this.tabs.get(m.id);
        if (tab) this.restartTab(tab);
        return;
      }
      case "openUrl":
        if (/^https?:\/\//.test(m.uri)) void vscode.env.openExternal(vscode.Uri.parse(m.uri));
        return;
      case "openFile":
        await this.openFile(m.path, m.line, m.col);
        return;
      case "webviewError":
        this.output.appendLine(`webview: ${m.text}`);
        return;
    }
  }

  dispose() {
    for (const tab of this.tabs.values()) this.stopTab(tab);
    this.tabs.clear();
    for (const d of this.globalDisposables) d.dispose();
    this.globalDisposables = [];
    this.output.dispose();
  }

  debugState() {
    const tab = this.activeId ? this.tabs.get(this.activeId) : undefined;
    return {
      active: this.activeId,
      sessions: this.tabs.size,
      hasView: !!this.view,
      spawned: !!tab && tab.spawned && !tab.exited,
    };
  }

  // Test hook: types text into the active session as the user would.
  debugInput(text: string) {
    this.send(text);
  }
}

export function activate(context: vscode.ExtensionContext) {
  const provider = new TerminalProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("oh-my-pi.newSession", () => {
      provider.reveal();
      provider.newSession();
    }),
    vscode.commands.registerCommand("oh-my-pi.restart", () => provider.restart()),
    vscode.commands.registerCommand("oh-my-pi.search", () => provider.search()),
    vscode.commands.registerCommand("oh-my-pi.open", () => provider.reveal()),
    vscode.commands.registerCommand("oh-my-pi.sendLines", () => provider.sendLines()),
    vscode.commands.registerCommand("oh-my-pi.sendSelection", () => provider.sendSelection()),
    vscode.commands.registerCommand("oh-my-pi.sendFile", () => provider.sendFile()),
    vscode.commands.registerCommand("oh-my-pi.addContext", () => provider.addContext()),
    vscode.commands.registerCommand("oh-my-pi.addTerminalContext", () => void provider.addTerminalContext()),
    vscode.commands.registerCommand("oh-my-pi.debugState", () => provider.debugState()),
    vscode.commands.registerCommand("oh-my-pi.debugInput", (text: string) => provider.debugInput(text)),
    { dispose: () => provider.dispose() }
  );
  if (cfg().get<boolean>("autoStart", false)) provider.reveal();
}

export function deactivate() {}