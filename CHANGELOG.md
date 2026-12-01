# Changelog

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
