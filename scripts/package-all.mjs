// Builds one .vsix per platform target, each containing only that target's
// native node-pty binary. The Marketplace serves the right file per user.
//
// Usage:  bun run package:all
// Output: dist/oh-my-pi-terminal-<target>-<version>.vsix (one per target)
//
// @lydell/node-pty ships platform binaries as optionalDependencies. Bun's
// `install --os/--cpu` overrides fetch a foreign platform's binary on this
// host; we prune the rest so each vsix carries only its target.

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const OUT_DIR = "dist";
const TARGETS = [
  "darwin-x64",
  "darwin-arm64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
];

const LYDELL_DIR = join("node_modules", "@lydell");

function ptyVersion() {
  const pkg = JSON.parse(readFileSync(join(LYDELL_DIR, "node-pty", "package.json"), "utf8"));
  return pkg.version;
}

function prunePlatformBinariesExcept(keep) {
  const keepDir = `node-pty-${keep}`;
  for (const name of readdirSync(LYDELL_DIR)) {
    if (name.startsWith("node-pty-") && name !== keepDir) {
      rmSync(join(LYDELL_DIR, name), { recursive: true, force: true });
    }
  }
}

mkdirSync(OUT_DIR, { recursive: true });
let ok = 0;
let failed = null;

for (const target of TARGETS) {
  const [os, cpu] = target.split("-");
  process.stdout.write(`\n=== ${target} ===\n`);
  // --no-save keeps package.json/lock untouched; --os/--cpu pull the foreign
  // platform's optional binary. Bun leaves the host binary in place, so prune.
  execSync(`bun install --os=${os} --cpu=${cpu} --no-save`, { stdio: "inherit" });
  prunePlatformBinariesExcept(target);
  try {
    execSync(`vsce package --target ${target} --out ${OUT_DIR}`, { stdio: "inherit" });
    ok++;
  } catch {
    failed = target;
    process.stderr.write(`\npackaging failed for ${target}\n`);
    break;
  }
}

// Restore the host platform binary for local development.
process.stdout.write("\n=== restoring host binaries ===\n");
execSync("bun install", { stdio: "inherit" });
prunePlatformBinariesExcept(`${process.platform}-${process.arch}`);

if (failed) process.exit(1);
process.stdout.write(`\nPackaged ${ok}/${TARGETS.length} targets (node-pty ${ptyVersion()}).\n`);