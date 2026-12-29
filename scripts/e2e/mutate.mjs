#!/usr/bin/env node
// P7: remove a feature, and the test that guards it must fail. mutate.mjs [mutations/a.json ...]
// Each line {"file","find","replace","test"} is applied alone in a temporary work tree. `test` is a test file, optionally
// followed by "::" and (part of) a test name.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { HERE, REPO, run } from "./lib/base.mjs";
import { mark } from "./lib/marks.mjs";

export function applyMutation(text, mutation) {
  const [find, replace] = [mutation.find, mutation.replace].map((part) => text.includes("\r\n") ? part.replace(/\r?\n/g, "\r\n") : part);
  const count = text.split(find).length - 1;
  return count === 1 ? { text: text.replace(find, () => replace) } : { problem: `"find" occurs ${count} times, must be once` };
}
export function readTap(out) {
  const n = (key) => Number(out.match(new RegExp(`^# ${key} (\\d+)`, "m"))?.[1] ?? 0);
  return { passed: n("pass"), failed: n("fail") + n("cancelled"), skipped: n("skipped") };
}
// The first failing test with its reason, from TAP.
export const whyRed = (out) => out.match(/^ *not ok[\s\S]*?^ *\.\.\.$/m)?.[0].slice(0, 1500) ?? out.slice(-1500);
function runTest(tree, spec) {
  const [file, ...name] = spec.split("::"), pattern = name.join("::").trim();
  const args = ["--test", "--test-reporter=tap", ...(pattern ? ["--test-name-pattern", pattern.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")] : []), file.trim()];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT"));
  const r = run(process.execPath, args, { cwd: tree, env, timeout: 180_000 });
  return { ...readTap(r.out), out: r.out + r.err };
}

export function checkMutations(tree, list, log = console.log) {
  const base = new Map(), shown = new Set(), problems = [];
  for (const m of list) {
    const label = `${m.from ?? ""} ${m.file}: ${JSON.stringify(m.find).slice(0, 70)}`, bad = (why) => { problems.push(`${label}: ${why}`); log(`FAIL ${label}: ${why}`); };
    const file = join(tree, m.file);
    if (!existsSync(file)) { bad("file does not exist"); continue; }
    if (!base.has(m.test)) base.set(m.test, runTest(tree, m.test));
    const before = base.get(m.test);
    if (!before.passed || before.failed) { bad(`its test does not pass unchanged (${before.passed} passed, ${before.failed} failed, ${before.skipped} skipped): ${m.test}`); if (!shown.has(m.test)) { shown.add(m.test); log(whyRed(before.out)); } continue; }
    const original = readFileSync(file, "utf8"), changed = applyMutation(original, m);
    if (changed.problem) { bad(changed.problem); continue; }
    try {
      writeFileSync(file, changed.text);
      // A file that no longer parses fails every test and so proves nothing about this one.
      const syntax = file.endsWith(".mjs") ? run(process.execPath, ["--check", file]) : file.endsWith(".sh") ? run("bash", ["-n", file]) : { code: 0 };
      if (syntax.code !== 0) { bad("the changed file is not valid code"); continue; }
      const after = runTest(tree, m.test);
      if (after.failed) log(`ok   ${label} -> ${after.failed} failed`); else bad(`STILL GREEN without the feature: ${m.test}`);
    } finally { writeFileSync(file, original); }
  }
  return problems;
}

if (process.argv[1] === import.meta.filename) {
  const dir = join(HERE, "mutations"), files = process.argv.slice(2).length ? process.argv.slice(2) : existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => join(dir, f)) : [];
  // The tests of the Windows scripts run them with Windows PowerShell, so those lines are judged on Windows and the rest on Linux.
  const windows = process.platform === "win32";
  const list = files.flatMap((f) => JSON.parse(readFileSync(f, "utf8")).map((m) => ({ ...m, from: basename(f, ".json") })));
  const here = list.filter((m) => /\.(ps1|cmd)$/.test(m.file) === windows);
  const tree = mkdtempSync(join(tmpdir(), "mutate-"));
  rmSync(tree, { recursive: true });
  const made = run("git", ["-C", REPO, "worktree", "add", "--quiet", "--detach", tree, "HEAD"]);
  if (made.code !== 0) { console.error(made.err); process.exit(1); }
  try {
    const packages = new Set(list.map((m) => m.from)), problems = checkMutations(tree, here);
    if (!windows) mark("P7", "packages (a, b, c, d, f) with a mutation list", ["a", "b", "c", "d", "f"].filter((p) => packages.has(p)).length, "=", 5);
    mark("P7", "features checked", here.length, ">=", 1);
    mark("P7", `removed features whose own test noticed, on ${process.platform}`, here.length - problems.length, "=", here.length, "", problems.join(" ; "));
  } finally { run("git", ["-C", REPO, "worktree", "remove", "--force", tree]); }
}
