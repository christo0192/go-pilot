// Locks that survive neither a crash nor a reboot.
//
// A lock names its owner by process number AND start time. After a power cut the
// numbers start again from low values, so the number alone would often belong to
// some other living program and the lock would never be given up.
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDir } from "./paths.mjs";

let counter = 0;

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// A text that is the same for one process during its whole life and different
// for every other process, or null when there is no such process.
export function processStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // The program name may hold spaces and brackets, so count from the last one.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (fields[0] === "Z" || fields[0] === "X") return null;
      let boot = "";
      try { boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(); } catch {}
      return `${boot}:${fields[19]}`;
    } catch { return null; }
  }
  try { process.kill(pid, 0); } catch (err) { if (err.code !== "EPERM") return null; }
  if (process.platform === "win32") return "alive"; // only the unit tests run here
  try {
    return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch { return null; }
}

const fileOf = (name) => join(runDir(), `${name}.lock`);
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };

function ownerIn(text) {
  try {
    const { pid, start } = JSON.parse(text);
    return typeof start === "string" && processStart(pid) === start ? { pid, start } : null;
  } catch { return null; }
}

// The living owner of a lock, or null.
export function lockOwner(name) {
  const text = read(fileOf(name));
  return text === null ? null : ownerIn(text);
}

// Returns true when the lock now belongs to `pid`.
export function tryLock(name, pid = process.pid) {
  const start = processStart(pid);
  if (!start) return false;
  const file = fileOf(name);
  mkdirSync(runDir(), { recursive: true, mode: 0o700 });
  const mine = `${file}.${process.pid}.${++counter}`;
  writeFileSync(mine, JSON.stringify({ pid, start }), { mode: 0o600 });
  try {
    for (let i = 0; i < 5; i += 1) {
      // A link either appears complete or fails: nobody can see a half-written lock.
      try { linkSync(mine, file); return true; } catch (err) { if (err.code !== "EEXIST") throw err; }
      const seen = read(file);
      if (seen === null) continue;
      if (ownerIn(seen)) return false;
      const old = `${mine}.old`;
      try { renameSync(file, old); } catch { continue; }
      // Another process may have replaced the dead lock in between: give it back.
      if (read(old) !== seen) { try { linkSync(old, file); } catch {} }
      rmSync(old, { force: true });
    }
    return false;
  } finally { rmSync(mine, { force: true }); }
}

export function unlock(name, pid = process.pid) {
  if (lockOwner(name)?.pid === pid) rmSync(fileOf(name), { force: true });
}

export function withLockSync(name, fn, waitMs = 3000) {
  const until = Date.now() + waitMs;
  while (!tryLock(name)) {
    if (Date.now() > until) throw Object.assign(new Error("another Go-pilot command is still busy with this session"), { code: "BUSY" });
    sleepSync(15);
  }
  try { return fn(); } finally { unlock(name); }
}

export async function withLock(name, fn, { waitMs, busy }) {
  const until = Date.now() + waitMs;
  while (!tryLock(name)) {
    if (Date.now() > until) throw Object.assign(new Error(busy), { code: "BUSY" });
    await new Promise((done) => setTimeout(done, 100));
  }
  try { return await fn(); } finally { unlock(name); }
}
