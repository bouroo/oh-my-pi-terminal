import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEBOUNCE_MS = 300;
const READ_BYTES = 4096;

/**
 * omp's sessions root (pi-utils/dirs.ts getSessionsDir): the XDG data root once
 * migrated, else the active profile's agent dir. The workspace bucket lives under
 * it, so transcripts stay where omp's own storage, GC, and listings expect them.
 */
export function ompSessionsRoot(profile: string): string {
  const configDir = process.env.PI_CONFIG_DIR || ".omp";
  if (!profile && (process.platform === "linux" || process.platform === "darwin")) {
    const xdg = process.env.XDG_DATA_HOME;
    if (xdg) {
      const appRoot = path.join(xdg, "omp");
      try {
        if (fs.statSync(appRoot).isDirectory()) return path.join(appRoot, "sessions");
      } catch {
        // not migrated; fall through to the config root
      }
    }
  }
  const root = profile
    ? path.join(os.homedir(), configDir, "profiles", profile)
    : path.join(os.homedir(), configDir);
  return path.join(root, "agent", "sessions");
}

/**
 * The workspace's session bucket under omp's sessions root, keyed by its working
 * directory: /resume stays scoped to this workspace, and two workspaces never
 * list each other's sessions. Hash suffix keeps distinct paths with the same
 * basename apart.
 */
export function workspaceBucket(sessionsRoot: string, cwd: string): string {
  const slug = path.basename(cwd).replace(/[^a-zA-Z0-9._-]+/g, "-") || "workspace";
  const hash = createHash("sha256").update(cwd).digest("hex").slice(0, 8);
  return path.join(sessionsRoot, `vscode-${slug}-${hash}`);
}

export interface SessionEntry {
  id: string;
  title: string;
  mtime: number;
}

/** The workspace's sessions, newest first: what the history list offers to reopen. */
export function listSessions(dir: string): SessionEntry[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SessionEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const file = path.join(dir, name);
    let mtime: number;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      continue;
    }
    const id = sessionIdFromFile(name);
    if (!id) continue;
    out.push({ id, title: readSessionTitle(file) || name.slice(0, -".jsonl".length), mtime });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** omp names transcripts `<timestamp>_<uuid>.jsonl`; the id is what `--session-id` takes. */
export function sessionIdFromFile(name: string): string | undefined {
  const stem = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
  const id = stem.slice(stem.lastIndexOf("_") + 1);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : undefined;
}

/**
 * Watches the bucket but retitles the tab only from its own transcript: another
 * tab's session writing never changes this tab's title. The bucket watch (not a
 * file watch) survives omp rewriting the transcript through a replacement file,
 * and finds the transcript lazily — omp creates it on first write.
 */
export class TitleWatcher {
  private watcher?: fs.FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private file?: string;

  constructor(private dir: string, private sessionId: string, private onTitle: (title: string) => void) {}

  start(): void {
    this.stop();
    try {
      this.watcher = fs.watch(this.dir, () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.read(), DEBOUNCE_MS);
      });
    } catch {
      // dir may not exist yet; a later start re-watches
    }
    this.read();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.watcher?.close();
    this.watcher = undefined;
    this.file = undefined;
  }

  private read(): void {
    if (!this.file) {
      const suffix = `_${this.sessionId}.jsonl`;
      try {
        const name = fs.readdirSync(this.dir).find((f) => f.endsWith(suffix) && sessionIdFromFile(f) === this.sessionId);
        if (name) this.file = path.join(this.dir, name);
      } catch {
        // bucket not created yet
      }
    }
    if (!this.file) return;
    const title = readSessionTitle(this.file);
    if (title) this.onTitle(title);
  }
}

function readSessionTitle(file: string): string {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(READ_BYTES);
      const n = fs.readSync(fd, buf, 0, READ_BYTES, 0);
      const rec = JSON.parse(buf.toString("utf8", 0, n).split("\n")[0]);
      return rec?.type === "title" && typeof rec.title === "string" ? rec.title.trim() : "";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // partial write or missing file; next change retries
    return "";
  }
}
