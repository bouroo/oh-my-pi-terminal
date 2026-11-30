# Oh My Pi

Chat with the `omp` coding agent inside VS Code, over the Agent Client Protocol (ACP).

## Requirements

- The `omp` CLI installed and on your `PATH`, or set `oh-my-pi.executablePath` to its location.
- VS Code 1.90 or newer.

## Features

- Chat sidebar with streaming agent replies, thinking blocks, and tool-call cards (diffs, output, raw input).
- Multiple sessions per workspace: create, switch, close; sessions resume after window reload.
- Tool permission prompts with allow/reject options.
- Attach the active file or selection with `@`.
- Editor context menu: **Oh My Pi → Explain Code / Fix Code / Improve Code / Add to Context** on a selection.
- Slash-command autocomplete from the agent's available commands.
- Plan display and mode indicator.

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `oh-my-pi.executablePath` | `omp` | Path to the omp executable. |
| `oh-my-pi.model` | `""` | Model passed to `omp --model` (empty = omp default). |
| `oh-my-pi.approvalMode` | `""` | Tool approval mode override: `always-ask`, `always-ask-cached`, `write`, `yolo` (empty = omp setting). |
| `oh-my-pi.extraArgs` | `[]` | Extra CLI args inserted before the `acp` subcommand. |

## Development

```sh
npm install
npm run compile     # type-check and build to out/
npm test            # ACP smoke test against a real omp binary (OMP_PATH to override)
npm run test:ui     # VS Code integration test (VSCODE_EXECUTABLE to override)
```

## License

MIT. See the LICENSE file in the extension package.
