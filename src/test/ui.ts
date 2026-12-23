import * as assert from "node:assert";
import * as vscode from "vscode";

export async function run(): Promise<void> {
  const id = "KawinV.oh-my-pi-terminal";
  const ext = vscode.extensions.getExtension(id);
  assert.ok(ext, `extension ${id} not found in host`);
  await ext!.activate();
  await vscode.commands.executeCommand("oh-my-pi.open");
  let state: any;
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    state = await vscode.commands.executeCommand("oh-my-pi.debugState");
    if (state?.hasView && state?.active && state?.spawned) break;
  }
  console.log("UI TEST STATE:", JSON.stringify(state));
  assert.ok(state?.hasView, "webview view never resolved");
  assert.ok(state?.active, "no terminal session created");
  assert.ok(state?.spawned, "omp PTY never spawned");
  const first = state.active;
  await vscode.commands.executeCommand("oh-my-pi.newSession");
  let multi: any;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    multi = await vscode.commands.executeCommand("oh-my-pi.debugState");
    if (multi?.sessions === 2 && multi?.spawned) break;
  }
  assert.ok(multi?.sessions === 2, `expected 2 sessions, got ${multi?.sessions}`);
  assert.ok(multi?.active && multi.active !== first, "new session did not become active");
  await vscode.commands.executeCommand("oh-my-pi.restart");
  let restarted: any;
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    restarted = await vscode.commands.executeCommand("oh-my-pi.debugState");
    if (restarted?.spawned) break;
  }
  assert.ok(restarted?.sessions === 2 && restarted?.spawned, "restart did not respawn the active session");
  // /exit quits omp: the tab closes and no replacement session is started.
  // The TUI drops input that arrives while it boots, so let it settle first.
  await new Promise((r) => setTimeout(r, 8000));
  await vscode.commands.executeCommand("oh-my-pi.debugInput", "/exit\r");
  let quit: any;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    quit = await vscode.commands.executeCommand("oh-my-pi.debugState");
    if (quit?.sessions === 1) break;
  }
  assert.ok(quit?.sessions === 1, `quit did not close its tab, or a new session took its place: ${JSON.stringify(quit)}`);
  assert.ok(
    (await vscode.commands.getCommands(true)).includes("oh-my-pi.addTerminalContext"),
    "addTerminalContext command not registered"
  );
  // No VS Code terminal in this host: must warn, not throw.
  await vscode.commands.executeCommand("oh-my-pi.addTerminalContext");
  console.log("UI TEST PASS");
}