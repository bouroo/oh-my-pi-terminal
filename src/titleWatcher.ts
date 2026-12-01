import * as fs from "fs";
import * as path from "path";

const DEBOUNCE_MS = 300;
const READ_BYTES = 4096;

/** Watches an omp session directory and reports the session topic from its title record. */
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