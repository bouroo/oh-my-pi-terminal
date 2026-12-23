/** Scrollback kept per tab: the host replays it when the webview reloads. */
export const SCROLLBACK_CAP = 200_000;

// Keeps replay bounded without slicing mid-chunk every write: trim only past the cap, back to a line start.
function trim(buffer: string, cap: number): string {
  if (buffer.length <= cap) return buffer;
  const cut = buffer.slice(-cap / 2);
  const nl = cut.indexOf("\n");
  return nl >= 0 ? cut.slice(nl + 1) : cut;
}

/** A tab's terminal output: the scrollback for replay plus what a background tab produced. */
export class TabOutput {
  scrollback = "";
  pending = "";

  constructor(private readonly cap = SCROLLBACK_CAP) {}

  /** Appends pty output. Output from a background tab waits in `pending` until the tab is shown. */
  append(data: string, active: boolean): void {
    this.scrollback = trim(this.scrollback + data, this.cap);
    if (!active) this.pending = trim(this.pending + data, this.cap);
  }

  /** Returns the output gathered while the tab was in the background and clears it. */
  takePending(): string {
    const data = this.pending;
    this.pending = "";
    return data;
  }

  clear(): void {
    this.scrollback = "";
    this.pending = "";
  }
}

// Escape-sequence states: 0 plain text, 1 right after ESC, 2 inside OSC, 3 inside CSI.
const TEXT = 0;
const AFTER_ESC = 1;
const IN_OSC = 2;
const IN_CSI = 3;

/**
 * Spots the /exit command in the keystrokes sent to a session, so a quit closes the tab.
 *
 * The stream carries more than typing: the terminal answers the pty's device queries
 * (color queries, cursor reports) with escape sequences, and those must not count as
 * text the user typed.
 */
export class QuitWatcher {
  private line = "";
  private state = TEXT;
  /** Set once the user submitted /exit; cleared when the session restarts. */
  requested = false;

  /** Feeds a chunk of keystrokes. */
  feed(data: string): void {
    for (const ch of data) {
      if (this.state === AFTER_ESC) {
        this.state = ch === "[" ? IN_CSI : ch === "]" ? IN_OSC : TEXT;
        continue;
      }
      if (this.state === IN_OSC) {
        if (ch === "\x07") this.state = TEXT;
        else if (ch === "\x1b") this.state = AFTER_ESC;
        continue;
      }
      if (this.state === IN_CSI) {
        if (ch >= "@" && ch <= "~") this.state = TEXT;
        continue;
      }
      if (ch === "\x1b") {
        this.state = AFTER_ESC;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (this.line.trim() === "/exit") this.requested = true;
        this.line = "";
      } else if (ch === "\x7f" || ch === "\x08") {
        this.line = this.line.slice(0, -1);
      } else if (ch >= " ") {
        this.line += ch;
      }
    }
  }

  reset(): void {
    this.line = "";
    this.state = TEXT;
    this.requested = false;
  }
}
