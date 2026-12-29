#!/usr/bin/env node
// Zero-dep test bucketer. Categorizes *.test.mjs by filename suffix and runs
// only the requested bucket via the built-in `node --test` runner.
//
//   unit         hermetic: no sockets, no external process, no env deps
//   integration  real I/O against an in-process fake / loopback socket
//                 (always runnable — no external service required)
//   live         needs a real external CLI/service; SELF-SKIPS when absent
//   all          everything (equivalent to a bare `node --test`)
//
// Suffix convention:
//   *.live.test.mjs         -> live
//   *.integration.test.mjs  -> integration
//   *.test.mjs (otherwise)  -> unit
//
// Discovery walks the filesystem itself (no shell globs) so the split behaves
// identically on POSIX and Windows, and in locked-down CI.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEARCH_ROOTS = ["src", "bin", "scripts"];
const SKIP_DIRS = new Set(["node_modules", ".git", "deploy"]);

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // root may not exist (e.g. no bin/ tests yet)
  }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, out);
    } else if (e.isFile() && e.name.endsWith(".test.mjs")) {
      out.push(full);
    }
  }
  return out;
}

function bucketOf(file) {
  const name = file.split(sep).pop();
  if (name.endsWith(".live.test.mjs")) return "live";
  if (name.endsWith(".integration.test.mjs")) return "integration";
  return "unit";
}

// The updater runs the unit bucket on the user's own machine, and launchers from
// before December 2026 hand it the real Windows .claude folder. Whatever a test
// forgets to set, it must land in a throwaway home.
export function unitTestEnv(home, env = process.env) {
  const clean = {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_RUNTIME_DIR: join(home, ".run"),
  };
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GOPILOT_SESSION"]) delete clean[name];
  return clean;
}

function main() {
  const bucket = (process.argv[2] || "unit").toLowerCase();
  const VALID = new Set(["unit", "integration", "live", "all"]);
  if (!VALID.has(bucket)) {
    console.error(`unknown bucket "${bucket}". use: ${[...VALID].join(" | ")}`);
    return 2;
  }

  const all = SEARCH_ROOTS.flatMap((r) => walk(join(ROOT, r), []));
  const files = (bucket === "all" ? all : all.filter((f) => bucketOf(f) === bucket)).sort();

  if (files.length === 0) {
    console.log(`no ${bucket} test files found — nothing to run.`);
    return 0;
  }

  console.log(`running ${files.length} ${bucket} test file(s):`);
  for (const f of files) console.log(`  ${f.slice(ROOT.length + 1)}`);

  const home = bucket === "unit" ? mkdtempSync(join(tmpdir(), "gopilot-unit-")) : null;
  try {
    const res = spawnSync(process.execPath, ["--test", ...files], {
      stdio: "inherit",
      cwd: ROOT,
      env: home ? unitTestEnv(home) : process.env,
    });
    return res.status ?? 1;
  } finally {
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
