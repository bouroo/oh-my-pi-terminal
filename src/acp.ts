import { ChildProcess, spawn } from "child_process";
import { EventEmitter } from "events";
import * as readline from "readline";

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface PermissionRequest {
  sessionId: string;
  toolCall: { toolCallId: string; title?: string; kind?: string; rawInput?: unknown };
  options: PermissionOption[];
}

export type PermissionOutcome =
  | { outcome: { outcome: "selected"; optionId: string } }
  | { outcome: { outcome: "cancelled" } };

interface Pending {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
}

export class AcpClient extends EventEmitter {
  private proc: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private disposed = false;
  private exited = false;
  authMethods: { id: string; name: string }[] = [];
  agentInfo: { name: string; version: string } | undefined;

  constructor(command: string, args: string[], cwd: string) {
    super();
    this.proc = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const rl = readline.createInterface({ input: this.proc.stdout! });
    rl.on("line", (line) => this.onLine(line));
    const errRl = readline.createInterface({ input: this.proc.stderr! });
    errRl.on("line", (line) => this.emit("stderr", line));
    this.proc.stdin!.on("error", (err: NodeJS.ErrnoException) => {
      // EPIPE after child death is already reported by the exit handler.
      if (err.code !== "EPIPE") this.emit("stderr", `stdin: ${err.message}`);
    });
    this.proc.on("error", (err) => {
      this.exited = true;
      this.failAll(err);
      this.emit("fatal", err);
    });
    this.proc.on("exit", (code, signal) => {
      this.exited = true;
      this.failAll(new Error(`omp exited (code ${code ?? signal})`));
      if (!this.disposed) this.emit("exit", code);
    });
  }

  private onLine(line: string) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let msg: any;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method) {
      this.onRequest(msg);
    } else if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) {
        const err = new Error(msg.error.message ?? "ACP error") as Error & { code?: number; data?: unknown };
        err.code = msg.error.code;
        err.data = msg.error.data;
        p.reject(err);
      } else {
        p.resolve(msg.result);
      }
    } else if (msg.method === "session/update") {
      this.emit("update", msg.params);
    } else if (msg.method) {
      this.emit("notification", msg);
    }
  }

  private onRequest(msg: any) {
    if (msg.method === "session/request_permission") {
      this.emit("permission", msg.params as PermissionRequest, (outcome: PermissionOutcome) => {
        this.send({ jsonrpc: "2.0", id: msg.id, result: outcome });
      });
      return;
    }
    this.send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
    });
  }

  private send(obj: unknown) {
    if (this.proc.stdin && !this.proc.stdin.destroyed) {
      this.proc.stdin.write(JSON.stringify(obj) + "\n");
    }
  }

  request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    if (this.disposed || this.exited) {
      return Promise.reject(new Error("omp process is not running"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve, reject };
      if (timeoutMs) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, pending);
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async initialize(): Promise<any> {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      },
      90_000
    );
    this.authMethods = result.authMethods ?? [];
    this.agentInfo = result.agentInfo;
    return result;
  }

  newSession(cwd: string): Promise<{ sessionId: string }> {
    return this.request("session/new", { cwd, mcpServers: [] });
  }

  loadSession(cwd: string, sessionId: string): Promise<unknown> {
    return this.request("session/load", { cwd, sessionId, mcpServers: [] });
  }

  closeSession(sessionId: string): Promise<unknown> {
    return this.request("session/close", { sessionId });
  }

  prompt(sessionId: string, prompt: unknown[]): Promise<{ stopReason: string }> {
    return this.request("session/prompt", { sessionId, prompt });
  }

  cancel(sessionId: string) {
    this.notify("session/cancel", { sessionId });
  }

  authenticate(methodId: string): Promise<unknown> {
    return this.request("authenticate", { methodId }, 120_000);
  }

  private failAll(err: Error) {
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  dispose() {
    this.disposed = true;
    this.failAll(new Error("client disposed"));
    this.proc.kill();
    const escalation = setTimeout(() => {
      if (!this.exited) this.proc.kill("SIGKILL");
    }, 5_000);
    escalation.unref();
  }
}