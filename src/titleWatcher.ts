import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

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

/** Watches the workspace's omp session directory and reports the newest session topic. */
export class TitleWatcher {
  private watcher?: fs.FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private dir: string, private onTitle: (title: string) => void) {}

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
  }

  private read(): void {
    const title = readSessionTitle(this.dir);
    if (title) this.onTitle(title);
  }
}

function readSessionTitle(dir: string): string {
  try {
    let latest = "";
    let mtime = 0;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const m = fs.statSync(path.join(dir, f)).mtimeMs;
      if (m > mtime) {
        mtime = m;
        latest = f;
      }
    }
    if (!latest) return "";
    const fd = fs.openSync(path.join(dir, latest), "r");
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
