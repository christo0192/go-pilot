// Real systemd, real kernel. Runs only with GOPILOT_E2E=1, because it uses the
// same gopilot.slice as real sessions. The ceiling is computed from made-up
// small memory figures, so nothing here can exhaust the machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLimits } from "./limits.mjs";
import { runProgram } from "./run.mjs";

const skip = process.platform !== "linux" ? "needs Linux" : process.env.GOPILOT_E2E !== "1" ? "set GOPILOT_E2E=1" : false;
const SMALL = { totalMB: 3000, availableMB: 2900 }; // gives the lowest ceiling, 2048 MB
const env = { ...process.env };
if (!skip) {
  env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
  env.DBUS_SESSION_BUS_ADDRESS ||= `unix:path=${env.XDG_RUNTIME_DIR}/bus`;
}
const limits = createLimits({ readMemory: () => SMALL, env });
const names = ["s-live-a", "s-live-b"];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (check, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (check()) return true;
  return false;
};
const ceilingNow = () => Number(runProgram("systemctl", ["--user", "show", "gopilot.slice", "-p", "MemoryMax", "--value"], { env }).stdout) / 1048576;

// Stands for a build: fills <mb> MB, holds it, then says HOG DONE. The words are
// apart in the code because bash repeats the command when it reports a kill.
const hog = (mb, holdMs) => `${process.execPath} -e "const k=[];for(let i=0;i<${mb};i+=16)k.push(Buffer.alloc(16777216,1));setTimeout(()=>console.log('HOG','DONE'),${holdMs})"`;

function start(unit, script) {
  const [command, ...args] = [...limits.scopeArgs(unit), "bash", "-c", script];
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const out = { text: "", exit: undefined };
  child.stdout.on("data", (d) => (out.text += d));
  child.stderr.on("data", (d) => (out.text += d));
  out.closed = new Promise((done) => child.on("close", (code) => { out.exit = code; done(code); }));
  return out;
}

after(() => { if (!skip) for (const name of names) limits.stopScope(name); });

test("the slice gets its ceiling once, and keeps it while something runs", { skip }, async () => {
  const first = limits.ensureSlice();
  assert.deepEqual(first, { ok: true, ceilingMB: 2048, reason: null });
  assert.equal(ceilingNow(), 2048);
  start(names[0], "sleep 60");
  assert.ok(await until(() => limits.scopeActive(names[0])));
  const other = createLimits({ readMemory: () => ({ totalMB: 9000, availableMB: 8000 }), env });
  assert.equal(other.ensureSlice().ceilingMB, 2048);
  assert.equal(ceilingNow(), 2048);
  assert.equal(limits.stopScope(names[0]), true);
  assert.equal(limits.scopeActive(names[0]), false);
});

test("a session limit stops only the big program", { skip }, async () => {
  const session = start(names[0], `${hog(1800, 500)}; echo hog-exit=$?; echo parent-alive`);
  await session.closed;
  assert.match(session.text, /hog-exit=137/);
  assert.match(session.text, /parent-alive/);
  assert.doesNotMatch(session.text, /^HOG DONE$/m);
});

test("two sessions that are too big together lose a program, not the machine", { skip }, async () => {
  const both = names.map((name) => start(name, `${hog(1200, 6000)}; echo hog-exit=$?; echo parent-alive`));
  await Promise.all(both.map((session) => session.closed));
  // One is enough, but the kernel can pick the second program before the memory
  // of the first is back. Seen in most tries on ubuntu-latest, so not asserted.
  assert.ok(both.some((session) => /hog-exit=137/.test(session.text)));
  for (const session of both) assert.match(session.text, /parent-alive/);
});

test("stopScope ends a program that ignores the polite stop", { skip }, async () => {
  start(names[1], "trap '' TERM HUP INT; while :; do sleep 1; done");
  assert.ok(await until(() => limits.scopeActive(names[1])));
  assert.equal(limits.stopScope(names[1]), true);
  assert.equal(limits.scopeActive(names[1]), false);
});

test("without a user session the answer is empty", { skip }, () => {
  const empty = mkdtempSync(join(tmpdir(), "gopilot-nobus-"));
  try {
    const none = createLimits({ env: { ...process.env, XDG_RUNTIME_DIR: empty, DBUS_SESSION_BUS_ADDRESS: `unix:path=${empty}/bus` } });
    assert.equal(none.ensureSlice().ok, false);
    assert.deepEqual(none.scopeArgs("herdr"), []);
    assert.equal(none.scopeActive("herdr"), false);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
