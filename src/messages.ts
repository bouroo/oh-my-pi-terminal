export interface SessionInfo {
  id: string;
  title: string;
  running: boolean;
  unread?: boolean;
}

/** Messages the webview sends to the extension host. */
export type WebviewMessage =
  | { type: "ready"; cols: number; rows: number }
  | { type: "input"; id: string; data: string }
  | { type: "resize"; id: string; cols: number; rows: number }
  | { type: "new" }
  | { type: "switch"; id: string }
  | { type: "reorder"; order: string[] }
  | { type: "close"; id: string }
  | { type: "rename"; id: string }
  | { type: "restart"; id: string }
  | { type: "openUrl"; uri: string }
  | { type: "openFile"; path: string; line?: number; col?: number }
  | { type: "webviewError"; text: string };

/** Messages the extension host sends to the webview. */
export type HostMessage =
  | { type: "sessions"; sessions: SessionInfo[]; active?: string }
  | { type: "data"; id: string; data: string }
  | { type: "exit"; id: string; code: number }
  | { type: "clear"; id: string }
  | { type: "active"; id: string }
  | { type: "removed"; id: string }
  | { type: "focus" }
  | { type: "theme" }
  | { type: "font"; size: number; family: string }
  | { type: "search" };