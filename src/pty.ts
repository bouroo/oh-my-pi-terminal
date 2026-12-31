import * as pty from "@lydell/node-pty";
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

export class PtySession {
  private proc: pty.IPty | null = null;
  private disposables: pty.IDisposable[] = [];

  spawn(opts: PtySessionOptions): void {
    this.dispose();
    const { file, args } = buildSpawnCommand(opts.command);
    this.proc = pty.spawn(file, args, {
      name: "xterm-256color",
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      env: buildPtyEnv(opts.profile),
    });
    this.disposables.push(this.proc.onData(opts.onData));
    // Drop the handle as soon as the process dies: its fd is closed, so a later
    // resize() would hit ioctl(2) EBADF. resize/write then no-op until respawn.
    this.disposables.push(
      this.proc.onExit(({ exitCode }) => {
        this.proc = null;
        opts.onExit(exitCode ?? 0);
      }),
    );
  }

  write(data: string): void {
    if (!this.proc) return;
    try {
      this.proc.write(data);
    } catch {
      this.proc = null;
    }
  }

  resize(cols: number, rows: number): void {
    if (!this.proc || cols <= 0 || rows <= 0) return;
    try {
      this.proc.resize(cols, rows);
    } catch {
      // The fd can be closed just before node-pty emits its exit event, so a
      // resize here hits ioctl(TIOCSWINSZ) with a dead fd: EBADF. Drop the
      // handle; the exit event clears the tab and a respawn re-applies the size.
      this.proc = null;
    }
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // already dead
      }
      this.proc = null;
    }
  }
}