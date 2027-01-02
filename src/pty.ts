import { TextDecoder } from "node:util";
import { buildPtyEnv, buildSpawnCommand } from "./spawn";

export interface PtySessionOptions {
  command: string;
  profile: string;
  cwd: string;
  cols: number;
  rows: number;
  onData: (data: string) => void;
  onExit: (code: number) => void;
}

interface Disposable {
  dispose(): void;
}

// The small slice of node-pty we use, so the Bun backend can implement it too.
interface PtyHandle {
  onData(listener: (data: string) => void): Disposable;
  onExit(listener: (code: number) => void): Disposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

// RSCode (and any Bun-hosted extension host) runs on Bun, where @lydell/node-pty
// loads but never delivers data or exit events, so omp never starts. Bun 1.4 has
// a built-in PTY; use it there and node-pty everywhere else.
function runningOnBun(): boolean {
  return typeof (process.versions as { bun?: string }).bun === "string";
}

function spawnNodePty(file: string, args: string[], opts: PtySessionOptions): PtyHandle {
  // Required lazily so a Bun host never loads the native addon it cannot drive.
  const nodePty = require("@lydell/node-pty") as typeof import("@lydell/node-pty");
  const proc = nodePty.spawn(file, args, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.cwd,
    env: buildPtyEnv(opts.profile),
  });
  return {
    onData: (listener) => proc.onData(listener),
    onExit: (listener) => proc.onExit(({ exitCode }) => listener(exitCode ?? 0)),
    write: (data) => proc.write(data),
    resize: (cols, rows) => proc.resize(cols, rows),
    kill: () => proc.kill(),
  };
}

interface BunTerminal {
  write(data: string): void;
  resize(cols: number, rows: number): void;
}
interface BunProcess {
  readonly pid: number;
  readonly terminal: BunTerminal;
  readonly exited: Promise<number>;
  kill(): void;
}
interface BunRuntime {
  spawn(cmd: string[], opts: {
    cwd?: string;
    env?: Record<string, string>;
    terminal: { cols: number; rows: number; data: (terminal: BunTerminal, chunk: Uint8Array) => void };
  }): BunProcess;
}

function spawnBunPty(file: string, args: string[], opts: PtySessionOptions): PtyHandle {
  const bun = (globalThis as unknown as { Bun: BunRuntime }).Bun;
  const decoder = new TextDecoder("utf-8");
  const dataListeners: Array<(data: string) => void> = [];
  const exitListeners: Array<(code: number) => void> = [];
  const proc = bun.spawn([file, ...args], {
    cwd: opts.cwd,
    env: buildPtyEnv(opts.profile),
    terminal: {
      cols: opts.cols,
      rows: opts.rows,
      // The pty delivers bytes; decode as a stream so a split UTF-8 rune survives.
      data: (_terminal, chunk) => {
        const text = decoder.decode(chunk, { stream: true });
        if (text) for (const listener of dataListeners) listener(text);
      },
    },
  });
  void proc.exited.then(
    (code) => {
      for (const listener of exitListeners) listener(code ?? 0);
    },
    () => {
      for (const listener of exitListeners) listener(1);
    },
  );
  const remove = <T,>(list: T[], item: T): Disposable => ({
    dispose: () => {
      const index = list.indexOf(item);
      if (index >= 0) list.splice(index, 1);
    },
  });
  return {
    onData: (listener) => {
      dataListeners.push(listener);
      return remove(dataListeners, listener);
    },
    onExit: (listener) => {
      exitListeners.push(listener);
      return remove(exitListeners, listener);
    },
    write: (data) => proc.terminal.write(data),
    resize: (cols, rows) => proc.terminal.resize(cols, rows),
    kill: () => proc.kill(),
  };
}

export class PtySession {
  private handle: PtyHandle | null = null;
  private disposables: Disposable[] = [];

  spawn(opts: PtySessionOptions): void {
    this.dispose();
    const { file, args } = buildSpawnCommand(opts.command);
    const handle = runningOnBun()
      ? spawnBunPty(file, args, opts)
      : spawnNodePty(file, args, opts);
    this.handle = handle;
    this.disposables.push(handle.onData(opts.onData));
    // Drop the handle as soon as the process dies: its fd is closed, so a later
    // resize() would hit ioctl(2) EBADF. resize/write then no-op until respawn.
    this.disposables.push(
      handle.onExit((code) => {
        this.handle = null;
        opts.onExit(code);
      }),
    );
  }

  write(data: string): void {
    if (!this.handle) return;
    try {
      this.handle.write(data);
    } catch {
      this.handle = null;
    }
  }

  resize(cols: number, rows: number): void {
    if (!this.handle || cols <= 0 || rows <= 0) return;
    try {
      this.handle.resize(cols, rows);
    } catch {
      // The fd can be closed just before the exit event, so a resize here hits
      // ioctl(TIOCSWINSZ) with a dead fd: EBADF. Drop the handle; the exit event
      // clears the tab and a respawn re-applies the size.
      this.handle = null;
    }
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    if (this.handle) {
      try {
        this.handle.kill();
      } catch {
        // already dead
      }
      this.handle = null;
    }
  }
}
