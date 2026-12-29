import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownHome } from "./testing.mjs";

ownHome();
const { lockOwner, processStart, tryLock, unlock, withLock } = await import("./locks.mjs");
const { runDir } = await import("./paths.mjs");
const file = (name) => join(runDir(), `${name}.lock`);

test("a lock is held once and given back", () => {
  assert.equal(tryLock("one"), true);
  assert.equal(tryLock("one"), false);
  assert.equal(lockOwner("one").pid, process.pid);
  unlock("one");
  assert.equal(existsSync(file("one")), false);
  assert.deepEqual(readdirSync(runDir()), [], "no helper files stay behind");
});

test("after a reboot the number of a dead owner can belong to a living program: the lock is taken over", { skip: process.platform === "win32" && "start times exist only on Linux and macOS" }, async () => {
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  try {
    mkdirSync(runDir(), { recursive: true });
    writeFileSync(file("stale"), JSON.stringify({ pid: other.pid, start: "earlier-boot:12" }));
    assert.equal(lockOwner("stale"), null);
    assert.equal(tryLock("stale"), true);
    unlock("stale");
    assert.equal(tryLock("alive", other.pid), true);
    assert.equal(tryLock("alive"), false, "a lock of a living program stays");
  } finally { other.kill("SIGKILL"); }
});

test("a lock whose owner is gone, or that cannot be read, is taken over", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.equal(processStart(gone), null);
  for (const text of [JSON.stringify({ pid: gone, start: "x" }), "", "{half"]) {
    mkdirSync(runDir(), { recursive: true });
    writeFileSync(file("dead"), text);
    assert.equal(tryLock("dead"), true, JSON.stringify(text));
    unlock("dead");
  }
});

test("a second command waits, then says what is going on", async () => {
  assert.equal(tryLock("busy"), true);
  await assert.rejects(withLock("busy", () => {}, { waitMs: 150, busy: "still busy" }), /still busy/);
  unlock("busy");
  assert.equal(await withLock("busy", () => 7, { waitMs: 150, busy: "still busy" }), 7);
});
