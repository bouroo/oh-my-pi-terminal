# Changelog
## 0.5.8
- Fixed the panel swallowing context sends after every session was closed (for example the last tab quit with `/exit`): a send now starts a fresh session instead of doing nothing.
- Fixed failed spawns leaking omp state: an exited session now releases its title watcher, and the Ctrl+C recovery timer no longer fires into a closed or restarted tab.
- Fixed a relative `oh-my-pi.workingDirectory` resolving against the process cwd instead of the workspace root, and `~` expanding to the wrong path; renamed sessions are trimmed and blank names ignored.
- Fixed font and `autoStart` setting changes being skipped when a spawn setting changed in the same event.
- Webview: the Find bar’s advertised Alt+C / Alt+W / Alt+R toggles now work, menus return focus to their opener on Escape/Tab, an empty history menu says so, and the arrow keys move between tabs.
- Fixed Bun’s pty reporting an unhandled rejection on spawn failure; it now reports exit code 1 instead.
- Fixed the `sessionStartup` setting description still naming `omp --continue`.
## 0.5.7

- Fixed user-installed fonts (e.g. `MesloLGS Nerd Font`) rendering with excessive letter-spacing and broken horizontal box-drawing lines on macOS webviews: xterm.js now measures cells via connected DOM spans instead of `OffscreenCanvas`, and unquoted multi-word or leading-digit `fontFamily` values are quoted before applying them.

## 0.5.6

- Fixed omp failing to start in RSCode (and any Bun-hosted extension host): `@lydell/node-pty` loads under Bun but its pty never delivers output or an exit event, so the panel stayed blank. The pty backend now uses Bun's built-in terminal (`Bun.spawn({ terminal })`) when running on Bun and keeps node-pty under Node, behind one interface.

## 0.5.5

- Fixed the `ioctl(2) failed, EBADF` error that could still appear: node-pty closes a pty's fd just before it reports the process exit, so a resize or keystroke landing in that gap called `ioctl` on the dead fd and threw. `resize`/`write` now swallow that failure and no-op until the tab respawns.

## 0.5.4

- Fixed `ioctl(2) failed, EBADF`: a tab that exited kept its pty handle, so the panel's resize observer later called `ioctl` on the closed fd and threw. The handle is now dropped on exit, so resize/write no-op until the tab respawns.
- Releases now publish to the Open VSX Registry (open-vsx.org) as well as the VS Code Marketplace: the same six per-platform `.vsix` files, from the same tag. Open VSX uses Trusted Publishing (OIDC) once a trusted publisher is registered for the repository, and a personal access token (`OVSX_PAT` secret) until then.

## 0.5.3

- `/exit` now closes its tab: the quit command is spotted in the keystrokes (terminal replies such as colour and cursor queries no longer hide it), the tab is removed, and no new omp is started in its place. A session that dies on its own still keeps its tab and the "press any key to restart" hint.
- Background tabs no longer freeze: output produced while a tab was in the background is delivered when you switch to it, so the answer is there without reloading the panel.
- Settings apply on change without killing running sessions: a changed `executablePath`, `profile`, or `workingDirectory` reaches sessions started from then on, while running sessions keep their process until you restart them (the panel offers that as a button). Turning `autoStart` on opens the panel right away instead of waiting for a window restart.

## 0.5.2

- Internal modernization, no behavior change: Node builtin imports use the `node:` protocol and default imports, and caught errors are typed `unknown` through a small message helper.

## 0.5.1

- History button now shows a clock (⏱) instead of ↺, which read as restart — the same glyph the Restart Session action already uses. Monochrome text presentation keeps it on the theme color.

## 0.5.0

- Fixed tab titles following other tabs: every tab now pins its own omp session (`--session-id`), and its title watcher reads only that session's transcript instead of the workspace bucket's newest one. A reload or restart resumes the tab's own conversation by id, not by the shared `--continue` breadcrumb.
- Replaced the tab filter button with a history button (⏱): it lists the workspace's saved sessions newest-first with their age, marks the ones already open, and reopens the picked session in a tab (or switches to its tab). Arrow keys walk the list; Escape closes it.
- The tab and history menus are keyboard-walkable (ArrowUp/ArrowDown, Home/End) with `role="menu"`/`menuitem` and a visible focus ring.

## 0.4.0

- Fixed `/resume` showing "No sessions in current folder": tabs now share one per-workspace session directory under omp's own session storage (`~/.omp/agent/sessions/vscode-<workspace>-<hash>/`) instead of isolated per-tab folders in VS Code extension storage, so the picker, all-projects listing, and storage GC see every previous session of the workspace. Each tab still resumes its own last conversation on reload.

## 0.3.2

- Internal refactor with no behavior change: deduplicated session/tab helpers, bounded scrollback trim extracted, single-pass session-title read (file handle now closed on read errors), generated ANSI theme table, shared clipboard-paste and search-toggle paths in the webview.
- Tab-bar check now also covers middle-click paste.

## 0.3.1

- README: added a screenshot of the sessions tab bar and omp TUI; the image ships in the extension package.

## 0.3.0

- Session tabs:
  - Per-tab status dot (running / running with unread output / exited, dimmed italic title), a state-carrying `aria-label`, and a full-title hover tooltip.
  - Drag reorder with a drop-edge indicator, or Alt+Shift+Left/Right on a focused tab; the active tab scrolls into view when the bar overflows.
  - Filter box with a live match count: ArrowUp/ArrowDown walk matches, Enter opens one, Escape returns focus to the terminal.
  - Middle-click closes a tab; the tab right-click menu gains Rename, Restart, Move Left/Right, Close. Ctrl+PageUp/PageDown cycles tabs.
- Added `src/test/tabbar.mjs`, a stub-DOM check of the tab bar wired into `bun run test`.

## 0.2.2

- **Add Terminal Content to Context** now nests under **Oh My Pi** in the VS Code terminal right-click menu, matching the editor menu.
- Added `oh-my-pi.sessionStartup` (`restore` | `new` | `ask`) controlling what the panel opens on start: saved tabs continued with `omp --continue`, a single fresh session, or a prompt.

## 0.2.1

- **Add Terminal Content to Context** moved from the panel's own right-click menu to VS Code's built-in terminal right-click menu, where it reads the real terminal: the selection, or the whole buffer when nothing is selected.

## 0.2.0

- Replaced the ACP chat UI with an embedded terminal running the real omp TUI (xterm.js + @lydell/node-pty).
- Multiple sessions as tabs: create, switch, rename (double-click), close; background sessions keep running.
- Tabs auto-rename to the omp session topic.
- Sessions persist across window reload via per-tab `--session-dir` and `omp --continue`.
- Find bar (case/whole-word/regex), clickable URLs and file paths, Shift+Enter newline, middle-click paste.
- Colors follow the VS Code theme; font follows `terminal.integrated.fontSize`/`fontFamily`, overridable via `oh-my-pi.fontSize`/`fontFamily`. Uses the DOM renderer to avoid the WebGL tiny-glyph bug.
- Editor context menu: Add to Context (insert without submitting), Send Line(s)/Selection/File Path.
- Terminal right-click menu: Add Terminal Content to Context, Copy, Paste, New Session, Restart Session, Find.
- Settings: `executablePath` (shell args supported), `profile`, `autoStart`, `workingDirectory`, `fontSize`, `fontFamily`. Removed ACP-only `model`, `approvalMode`, `extraArgs` (pass flags via `executablePath`).
- Tooling: Bun for install/build/packaging; `bun run package:all` builds all six platform vsix on one host.

## 0.1.0

- Initial release: ACP chat sidebar for the omp coding agent.
- Streaming replies, thinking blocks, tool-call cards with diffs.
- Multiple sessions per workspace with resume after reload.
- Tool permission prompts, file/selection attachments, slash-command autocomplete.
- Editor context menu: Explain Code, Fix Code, Improve Code, Add to Context.
