# Changelog

## 0.2.0

- Replaced the ACP chat UI with an embedded terminal running the real omp TUI (xterm.js + @lydell/node-pty).
- Multiple sessions as tabs: create, switch, rename, close; background sessions keep running.
- Sessions persist across window reload via per-tab `--session-dir` and `omp --continue`.
- Find bar, clickable URLs and file paths, Shift+Enter newline, middle-click paste, VS Code theme/font integration.
- Editor context menu now sends line references, selections, or file paths to the active terminal.
- Settings: `executablePath` (shell args supported), `profile`, `autoStart`, `workingDirectory`. Removed ACP-only `model`, `approvalMode`, `extraArgs` (pass flags via `executablePath`).

## 0.1.0

- Initial release: ACP chat sidebar for the omp coding agent.
- Streaming replies, thinking blocks, tool-call cards with diffs.
- Multiple sessions per workspace with resume after reload.
- Tool permission prompts, file/selection attachments, slash-command autocomplete.
- Editor context menu: Explain Code, Fix Code, Improve Code, Add to Context.
