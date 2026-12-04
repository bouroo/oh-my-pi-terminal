import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PtySession } from "../pty";
import { buildSpawnCommand, quoteArg } from "../spawn";
import { planRestore, startupAction } from "../startup";
import { listSessions, sessionIdFromFile, TitleWatcher } from "../titleWatcher";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
}

interface PtyRun {
  output: string;
  exited: boolean;
  code?: number;
  pty: PtySession;
}

function runPty(command: string, cwd: string, minOutput: number, settleMs: number): Promise<PtyRun> {
  return new Promise((resolve, reject) => {
    const run: PtyRun = { output: "", exited: false, pty: new PtySession() };
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(run);
    };
    const timer = setTimeout(() => {
      run.pty.dispose();
      reject(new Error(`timed out waiting for '${command}'`));
    }, 60_000);
    run.pty.spawn({
      command,
      profile: "",
      cwd,
      cols: 100,
      rows: 30,
      onData: (data) => {
        run.output += data;
        if (settleMs > 0 && run.output.length >= minOutput) setTimeout(finish, settleMs);
      },
      onExit: (code) => {
        run.exited = true;
        run.code = code;
        finish();
      },
    });
  });
}

async function main() {
  assert(quoteArg("/a b/c") === '"/a b/c"', "quoteArg should wrap spaces in double quotes");
  const spawn = buildSpawnCommand("omp");
  if (process.platform !== "win32") {
    assert(spawn.args[0] === "-l" && spawn.args[2] === "omp", "unix spawn should use login shell");
  }
  console.log("spawn helpers OK");
  assert(startupAction("restore", 3) === "restore", "restore setting should restore");
  assert(startupAction(undefined, 3) === "restore", "unset setting should restore");
  assert(startupAction("new", 3) === "new", "new setting should start fresh");
  assert(startupAction("ask", 2) === "ask", "ask with saved sessions should prompt");
  assert(startupAction("ask", 0) === "new", "ask with nothing saved should not prompt");
  const tabs = { list: [{ id: "a", title: "1" }, { id: "b", title: "2" }], active: "b", counter: 5 };
  assert(planRestore(tabs, "restore").reopen.length === 2, "restore should reopen both tabs");
  assert(planRestore(tabs, "restore").active === "b", "restore should reuse saved active tab");
  assert(planRestore(tabs, "new").reopen.length === 0, "new should reopen nothing");
  assert(planRestore(tabs, "new").forget === true, "new should forget the saved tab list");
  assert(planRestore(tabs, "ask", "New Session").reopen.length === 0, "New Session answer should not reopen");
  assert(planRestore(tabs, "ask", "New Session").forget === true, "New Session answer should forget saved tabs");
  assert(planRestore(tabs, "ask", "Restore").reopen.length === 2, "Restore answer should reopen saved tabs");
  assert(planRestore(tabs, "ask", undefined).reopen.length === 2, "dismissed prompt should keep sessions");
  assert(planRestore(undefined, "new").forget === false, "nothing saved means nothing to forget");
  console.log("startup decisions OK");

  // Title isolation: each tab's watcher reads only its own transcript.
  const bucket = fs.mkdtempSync(path.join(os.tmpdir(), "omp-titles-"));
  try {
    const idA = "11111111-1111-4111-8111-111111111111";
    const idB = "22222222-2222-4222-8222-222222222222";
    const write = (id: string, title: string) => {
      const file = path.join(bucket, `2026-12-04T00-00-00-000Z_${id}.jsonl`);
      fs.writeFileSync(file, JSON.stringify({ type: "title", title }) + "\n" + JSON.stringify({ type: "session", id }) + "\n");
      return file;
    };
    const fileA = write(idA, "Alpha topic");
    const seen: string[] = [];
    const watcher = new TitleWatcher(bucket, idA, (t) => seen.push(t));
    watcher.start();
    assert(seen.at(-1) === "Alpha topic", "watcher should read its own session title");
    // Another tab's session becomes the bucket's newest; this tab must not retitle.
    write(idB, "Beta topic");
    const fileB = path.join(bucket, `2026-12-04T00-00-00-000Z_${idB}.jsonl`);
    const future = new Date(Date.now() + 10_000);
    fs.utimesSync(fileB, future, future);
    await new Promise((r) => setTimeout(r, 500));
    assert(seen.every((t) => t === "Alpha topic"), `other tab's title leaked in: ${seen.join(", ")}`);
    // Own transcript's title update still lands.
    fs.writeFileSync(fileA, JSON.stringify({ type: "title", title: "Alpha renamed" }) + "\n");
    await new Promise((r) => setTimeout(r, 500));
    assert(seen[seen.length - 1] === ("Alpha renamed" as string), "own title update should retitle the tab");
    watcher.stop();
    const listed = listSessions(bucket);
    assert(listed.length === 2 && listed[0].id === idB, "history lists sessions newest first");
    assert(listed[1].title === "Alpha renamed", "history reads session titles");
    assert(sessionIdFromFile(path.basename(fileA)) === idA, "session id parsed from file name");
    assert(sessionIdFromFile("2026-12-04T00-00-00-000Z_not-a-uuid.jsonl") === undefined, "non-uuid stem rejected");
    assert(listSessions(path.join(bucket, "missing")).length === 0, "missing bucket lists nothing");
    console.log("title isolation + history listing OK");
  } finally {
    fs.rmSync(bucket, { recursive: true, force: true });
  }

  const exe = process.env.OMP_PATH ?? "omp";
  const guard = setTimeout(() => {
    console.error("FAIL: smoke test timed out (180s)");
    process.exit(1);
  }, 180_000);

  try {
    const version = await runPty(`${exe} --version`, os.tmpdir(), 1, 0);
    assert(version.exited && version.code === 0, `omp --version exited with ${version.code}`);
    assert(/\d+\.\d+/.test(version.output), `expected version output, got: ${version.output.slice(0, 100)}`);
    console.log("pty spawn/exit OK:", version.output.trim().slice(0, 60));
    version.pty.dispose();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-pty-"));
    const tui = await runPty(`${exe} --session-dir ${quoteArg(dir)}`, dir, 200, 2000);
    try {
      assert(tui.output.length > 50, "omp TUI produced no output");
      assert(!tui.exited, "omp TUI exited immediately (bad --session-dir flag?)");
      assert(!/unknown|unrecognized|error:/i.test(tui.output.slice(0, 400)), `omp rejected the command: ${tui.output.slice(0, 200)}`);
      tui.pty.resize(120, 40);
      tui.pty.write("\x03");
      console.log("omp TUI OK:", tui.output.length, "chars rendered");
    } finally {
      tui.pty.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    console.log("PASS");
  } finally {
    clearTimeout(guard);
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message ?? err);
  process.exit(1);
});