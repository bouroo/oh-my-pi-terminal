import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { PtySession } from "../pty";
import { buildSpawnCommand, quoteArg } from "../spawn";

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