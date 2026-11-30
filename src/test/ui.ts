import * as assert from "assert";
import * as vscode from "vscode";

export async function run(): Promise<void> {
  const ext = vscode.extensions.getExtension("bouroo.oh-my-pi-terminal");
  assert.ok(ext, "extension bouroo.oh-my-pi-terminal not found in host");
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
  console.log("UI TEST PASS");
}