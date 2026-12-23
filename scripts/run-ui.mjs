import { runTests } from "@vscode/test-electron";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const guard = setTimeout(() => {
  console.error("UI TEST FAIL: timed out (300s)");
  process.exit(1);
}, 300_000);

try {
  await runTests({
    vscodeExecutablePath: process.env.VSCODE_EXECUTABLE ?? "/usr/local/bin/code",
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, "out/test/ui.js"),
    launchArgs: [
      "--disable-extensions",
      "--disable-gpu",
      // Without it the CLI detaches and the run reports success without ever running the tests.
      "--verbose",
      "--user-data-dir",
      path.join(os.tmpdir(), "vs-omp-ui-test"),
    ],
  });
  console.log("UI TEST DONE");
} catch (err) {
  console.error("UI TEST FAIL:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  clearTimeout(guard);
}