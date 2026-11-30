import { randomBytes } from "crypto";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { AcpClient, PermissionOutcome, PermissionRequest } from "./acp";

interface Attachment {
  kind: "file" | "selection";
  name: string;
  uri: string;
  text?: string;
}

interface SessionState {
  id: string;
  title: string;
  log: any[];
  busy: boolean;
  loaded: boolean;
  mode?: string;
  commands?: any[];
}

const SESSIONS_KEY = "oh-my-pi.sessions";

function workspaceCwd(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.tmpdir();
}

function spawnArgs(): string[] {
  const cfg = vscode.workspace.getConfiguration("oh-my-pi");
  const args: string[] = [...cfg.get<string[]>("extraArgs", [])];
  const model = cfg.get<string>("model", "");
  if (model) args.push("--model", model);
  const approval = cfg.get<string>("approvalMode", "");
  if (approval) args.push("--approval-mode", approval);
  args.push("acp");
  return args;
}

class ChatProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private client?: AcpClient;
  private sessions = new Map<string, SessionState>();
  private activeId?: string;
  private starting = false;
  private replaying?: string;
  private pending?: { text: string; attachment?: Attachment };
  private permissions = new Map<number, { sid: string; req: PermissionRequest; respond: (o: PermissionOutcome) => void }>();
  private nextPermToken = 1;
  private output = vscode.window.createOutputChannel("Oh My Pi");

  constructor(private context: vscode.ExtensionContext) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidDispose(() => {
      this.view = undefined;
    });
    if (this.client && this.activeId) {
      this.postSessions();
      this.postActive();
    } else {
      void this.start();
    }
  }

  private raw(msg: any) {
    void this.view?.webview.postMessage(msg);
  }

  private emit(sid: string, msg: any) {
    const s = this.sessions.get(sid);
    if (s) {
      s.log.push(msg);
      if (s.log.length > 10_000) s.log = s.log.slice(-5_000);
    }
    if (sid === this.activeId) this.raw(msg);
  }

  private persist() {
    void this.context.workspaceState.update(SESSIONS_KEY, {
      list: [...this.sessions.values()].map((s) => ({ id: s.id, title: s.title })),
      active: this.activeId,
    });
  }

  private postSessions() {
    this.raw({
      type: "sessions",
      active: this.activeId,
      sessions: [...this.sessions.values()].map((s) => ({ id: s.id, title: s.title, busy: s.busy })),
    });
  }

  private postActive() {
    const s = this.activeId ? this.sessions.get(this.activeId) : undefined;
    if (!s) return;
    this.raw({ type: "replay", events: s.log });
    this.raw({ type: "state", busy: s.busy });
    this.raw({ type: "mode", mode: s.mode ?? "" });
    this.raw({ type: "commands", commands: s.commands ?? [] });
    this.raw({ type: "clearPermissions" });
    for (const [token, p] of this.permissions) {
      if (p.sid === this.activeId) {
        this.raw({
          type: "permission",
          token,
          title: p.req.toolCall?.title ?? "Tool call",
          kind: p.req.toolCall?.kind ?? "",
          options: p.req.options,
        });
      }
    }
  }

  private async start() {
    if (this.starting) return;
    this.starting = true;
    this.raw({ type: "status", text: "Starting omp…" });
    const exe = vscode.workspace.getConfiguration("oh-my-pi").get<string>("executablePath", "omp");
    const cwd = workspaceCwd();
    const client = new AcpClient(exe, spawnArgs(), cwd);
    this.client = client;
    client.on("stderr", (line: string) => this.output.appendLine(line));
    client.on("update", (params: any) => this.onUpdate(params));
    client.on("permission", (req: PermissionRequest, respond: (o: PermissionOutcome) => void) =>
      this.onPermission(req, respond)
    );
    client.on("exit", (code: number) => this.onDeath(client, `omp exited (code ${code}).`));
    client.on("fatal", (err: Error) => this.onDeath(client, `Failed to run '${exe}': ${err.message}`));
    try {
      await client.initialize();
      this.raw({ type: "status", text: `omp ${client.agentInfo?.version ?? ""} connected` });
      const saved = this.context.workspaceState.get<{ list: { id: string; title: string }[]; active?: string }>(SESSIONS_KEY);
      for (const item of saved?.list ?? []) {
        this.sessions.set(item.id, { id: item.id, title: item.title, log: [], busy: false, loaded: false });
      }
      const want = saved?.active && this.sessions.has(saved.active) ? saved.active : [...this.sessions.keys()][0];
      if (want) {
        this.activeId = want;
        await this.ensureLoaded(want);
      } else {
        await this.createSession();
      }
      this.postSessions();
      this.postActive();
      this.raw({ type: "ready", cwd });
      if (this.pending) {
        const p = this.pending;
        this.pending = undefined;
        void this.send(p.text, p.attachment);
      }
    } catch (err: any) {
      client.dispose();
      if (this.client === client) {
        this.client = undefined;
        this.raw({ type: "error", text: err.message ?? String(err), restart: true });
      }
    } finally {
      this.starting = false;
    }
  }

  private onDeath(client: AcpClient, text: string) {
    if (this.client !== client) return;
    this.client = undefined;
    for (const s of this.sessions.values()) s.busy = false;
    this.clearPermissions();
    this.raw({ type: "state", busy: false });
    this.raw({ type: "error", text, restart: true });
  }

  private async ensureLoaded(sid: string) {
    const s = this.sessions.get(sid);
    if (!s || s.loaded || !this.client) return;
    try {
      this.replaying = sid;
      await this.client.loadSession(workspaceCwd(), sid);
    } catch {
      s.log.push({ type: "error", text: "Could not resume this session." });
    } finally {
      this.replaying = undefined;
      s.loaded = true;
    }
  }

  private async createSession(): Promise<string> {
    const { sessionId } = await this.client!.newSession(workspaceCwd());
    this.sessions.set(sessionId, { id: sessionId, title: "Untitled", log: [], busy: false, loaded: true });
    this.activeId = sessionId;
    this.persist();
    return sessionId;
  }

  async restart() {
    this.client?.dispose();
    this.client = undefined;
    this.sessions.clear();
    this.activeId = undefined;
    this.clearPermissions();
    this.raw({ type: "reset" });
    await this.start();
  }

  async newSession() {
    if (!this.client) {
      await this.restart();
      return;
    }
    try {
      await this.createSession();
      this.postSessions();
      this.postActive();
    } catch (err: any) {
      this.raw({ type: "error", text: err.message ?? String(err) });
    }
  }

  async switchTo(sid: string) {
    if (!this.sessions.has(sid) || sid === this.activeId) return;
    this.activeId = sid;
    await this.ensureLoaded(sid);
    this.persist();
    this.postSessions();
    this.postActive();
  }

  async closeSession(sid: string) {
    if (!this.sessions.has(sid)) return;
    this.clearPermissions(sid);
    try {
      await this.client?.closeSession(sid);
    } catch {
      // ponytail: agent may not know the session (e.g. after restart); local removal is what matters.
    }
    this.sessions.delete(sid);
    if (this.activeId === sid) {
      this.activeId = undefined;
      const next = [...this.sessions.keys()][0];
      if (next) {
        await this.switchTo(next);
      } else {
        await this.createSession();
        this.postSessions();
        this.postActive();
      }
    } else {
      this.persist();
      this.postSessions();
    }
  }

  cancel() {
    const s = this.activeId ? this.sessions.get(this.activeId) : undefined;
    if (this.client && s && s.busy) this.client.cancel(s.id);
    this.clearPermissions(s?.id);
  }

  private selectionAttachment(ed: vscode.TextEditor): Attachment {
    const doc = ed.document;
    const sel = ed.selection;
    const name = path.basename(doc.fileName);
    return {
      kind: "selection",
      name: `${name}:${sel.start.line + 1}-${sel.end.line + 1}`,
      uri: `${doc.uri.toString()}#L${sel.start.line + 1}-${sel.end.line + 1}`,
      text: doc.getText(sel),
    };
  }

  async sendSelection(instruction: string) {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.selection.isEmpty) {
      this.raw({ type: "status", text: "Select code first" });
      return;
    }
    const attachment = this.selectionAttachment(ed);
    await vscode.commands.executeCommand("oh-my-pi.chat.focus");
    if (!this.client || !this.activeId) {
      this.pending = { text: instruction, attachment };
      return;
    }
    await this.send(instruction, attachment);
  }

  async addSelectionToContext() {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.selection.isEmpty) return;
    const attachment = this.selectionAttachment(ed);
    await vscode.commands.executeCommand("oh-my-pi.chat.focus");
    this.raw({ type: "attached", attachment });
  }

  private clearPermissions(sid?: string) {
    for (const [token, p] of [...this.permissions]) {
      if (sid && p.sid !== sid) continue;
      this.permissions.delete(token);
      p.respond({ outcome: { outcome: "cancelled" } });
    }
    if (!sid || sid === this.activeId) this.raw({ type: "clearPermissions" });
  }

  private onPermission(req: PermissionRequest, respond: (o: PermissionOutcome) => void) {
    const token = this.nextPermToken++;
    const sid = req.sessionId;
    this.permissions.set(token, { sid, req, respond });
    if (sid === this.activeId) {
      this.raw({
        type: "permission",
        token,
        title: req.toolCall?.title ?? "Tool call",
        kind: req.toolCall?.kind ?? "",
        options: req.options,
      });
    }
  }

  private onUpdate(params: any) {
    const u = params?.update;
    const sid = params?.sessionId;
    if (!u || !sid || !this.sessions.has(sid)) return;
    const s = this.sessions.get(sid)!;
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        if (u.content?.type === "text") this.emit(sid, { type: "agentChunk", text: u.content.text });
        break;
      case "agent_thought_chunk":
        if (u.content?.type === "text") this.emit(sid, { type: "thoughtChunk", text: u.content.text });
        break;
      case "user_message_chunk":
        if (this.replaying === sid && u.content?.type === "text") this.emit(sid, { type: "user", text: u.content.text });
        break;
      case "tool_call":
        this.emit(sid, {
          type: "tool",
          id: u.toolCallId,
          title: u.title ?? "tool",
          kind: u.kind ?? "other",
          status: u.status ?? "pending",
          content: mapToolContent(u.content),
          locations: u.locations ?? [],
          rawInput: u.rawInput,
        });
        break;
      case "tool_call_update":
        this.emit(sid, {
          type: "toolUpdate",
          id: u.toolCallId,
          title: u.title,
          status: u.status,
          content: u.content ? mapToolContent(u.content) : undefined,
          rawInput: u.rawInput,
        });
        break;
      case "plan":
        this.emit(sid, { type: "plan", entries: u.entries ?? [] });
        break;
      case "current_mode_update":
        s.mode = u.currentModeId;
        this.emit(sid, { type: "mode", mode: u.currentModeId });
        break;
      case "available_commands_update":
        s.commands = u.availableCommands ?? [];
        this.emit(sid, { type: "commands", commands: s.commands });
        break;
    }
  }

  private async send(text: string, attachment?: Attachment) {
    const sid = this.activeId;
    const s = sid ? this.sessions.get(sid) : undefined;
    const client = this.client;
    if (!client || !s || s.busy) return;
    const prompt: unknown[] = [];
    if (attachment) {
      if (attachment.kind === "selection" && attachment.text) {
        prompt.push({
          type: "resource",
          resource: { uri: attachment.uri, mimeType: "text/plain", text: attachment.text },
        });
      } else {
        prompt.push({ type: "resource_link", uri: attachment.uri, name: attachment.name });
      }
    }
    prompt.push({ type: "text", text });
    if (s.title === "Untitled") {
      s.title = text.replace(/\s+/g, " ").slice(0, 40) || "Untitled";
      this.persist();
      this.postSessions();
    }
    this.emit(sid!, { type: "user", text, attachment: attachment?.name });
    s.busy = true;
    this.emit(sid!, { type: "state", busy: true });
    this.postSessions();
    try {
      let result;
      try {
        result = await client.prompt(sid!, prompt);
      } catch (err: any) {
        if (err.code === -32000 && client.authMethods.length > 0) {
          await client.authenticate(client.authMethods[0].id);
          result = await client.prompt(sid!, prompt);
        } else {
          throw err;
        }
      }
      this.emit(sid!, { type: "done", stopReason: result.stopReason });
    } catch (err: any) {
      this.emit(sid!, { type: "error", text: err.message ?? String(err) });
    } finally {
      s.busy = false;
      this.clearPermissions(sid);
      this.emit(sid!, { type: "state", busy: false });
      this.postSessions();
    }
  }

  private async onMessage(m: any) {
    try {
      await this.dispatch(m);
    } catch (err: any) {
      this.output.appendLine(`webview message '${m?.type}' failed: ${err?.stack ?? err}`);
      this.raw({ type: "error", text: err?.message ?? String(err) });
    }
  }

  private async dispatch(m: any) {
    switch (m?.type) {
      case "send": {
        const att = m.attachment;
        const attachment: Attachment | undefined =
          att &&
          (att.kind === "file" || att.kind === "selection") &&
          typeof att.name === "string" &&
          typeof att.uri === "string" &&
          (att.text === undefined || typeof att.text === "string")
            ? att
            : undefined;
        await this.send(String(m.text ?? ""), attachment);
        break;
      }
      case "cancel":
        this.cancel();
        break;
      case "newSession":
        await this.newSession();
        break;
      case "switch":
        await this.switchTo(String(m.id));
        break;
      case "close":
        await this.closeSession(String(m.id));
        break;
      case "restart":
        await this.restart();
        break;
      case "attach": {
        const ed = vscode.window.activeTextEditor;
        if (!ed) {
          this.raw({ type: "status", text: "No active editor to attach" });
          return;
        }
        const doc = ed.document;
        if (!ed.selection.isEmpty) {
          this.raw({ type: "attached", attachment: this.selectionAttachment(ed) });
        } else {
          this.raw({
            type: "attached",
            attachment: { kind: "file", name: path.basename(doc.fileName), uri: doc.uri.toString() },
          });
        }
        break;
      }
      case "openFile": {
        const uri = vscode.Uri.file(String(m.path));
        const doc = await vscode.workspace.openTextDocument(uri);
        const ed = await vscode.window.showTextDocument(doc);
        if (typeof m.line === "number" && m.line > 0) {
          const pos = new vscode.Position(m.line - 1, 0);
          ed.selection = new vscode.Selection(pos, pos);
          ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }
        break;
      }
      case "permissionResponse": {
        const p = this.permissions.get(m.token);
        if (!p) return;
        this.permissions.delete(m.token);
        p.respond(
          m.optionId
            ? { outcome: { outcome: "selected", optionId: String(m.optionId) } }
            : { outcome: { outcome: "cancelled" } }
        );
        break;
      }
    }
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString("hex");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", "main.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", "style.css"));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
</head>
<body>
<header>
  <select id="sessions" title="Sessions"></select>
  <button id="close" class="ghost" title="Close session">✕</button>
  <button id="new" class="ghost" title="New session">New</button>
  <span id="mode" class="badge"></span>
  <span id="status" class="status"></span>
</header>
<div id="transcript"></div>
<div id="permissions"></div>
<div id="commands" class="commands hidden"></div>
<footer>
  <div id="chip" class="chip hidden"></div>
  <div class="inputrow">
    <button id="attach" class="ghost" title="Attach active file or selection">@</button>
    <textarea id="input" rows="1" placeholder="Ask oh-my-pi…"></textarea>
    <button id="send">Send</button>
  </div>
</footer>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  dispose() {
    this.client?.dispose();
    this.output.dispose();
  }

  debugState() {
    return {
      sessionId: this.activeId,
      sessions: this.sessions.size,
      busy: this.activeId ? this.sessions.get(this.activeId)?.busy : false,
      hasView: !!this.view,
      agent: this.client?.agentInfo,
    };
  }
}

function mapToolContent(content: any[] | undefined): any[] {
  if (!Array.isArray(content)) return [];
  return content.map((c) => {
    if (c.type === "content" && c.content?.type === "text") return { type: "text", text: c.content.text };
    if (c.type === "diff") return { type: "diff", path: c.path, oldText: c.oldText ?? "", newText: c.newText ?? "" };
    if (c.type === "terminal") return { type: "text", text: "[terminal output]" };
    return { type: "text", text: "" };
  });
}

export function activate(context: vscode.ExtensionContext) {
  const provider = new ChatProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("oh-my-pi.chat", provider),
    vscode.commands.registerCommand("oh-my-pi.newSession", () => provider.newSession()),
    vscode.commands.registerCommand("oh-my-pi.cancel", () => provider.cancel()),
    vscode.commands.registerCommand("oh-my-pi.open", () =>
      vscode.commands.executeCommand("oh-my-pi.chat.focus")
    ),
    vscode.commands.registerCommand("oh-my-pi.explain", () => provider.sendSelection("Explain this code.")),
    vscode.commands.registerCommand("oh-my-pi.fix", () => provider.sendSelection("Fix any bugs in this code.")),
    vscode.commands.registerCommand("oh-my-pi.improve", () => provider.sendSelection("Suggest improvements for this code.")),
    vscode.commands.registerCommand("oh-my-pi.addContext", () => provider.addSelectionToContext()),
    vscode.commands.registerCommand("oh-my-pi.debugState", () => provider.debugState()),
    { dispose: () => provider.dispose() }
  );
}

export function deactivate() {}