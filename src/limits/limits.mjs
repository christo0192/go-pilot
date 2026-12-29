// Memory limits for everything Go-pilot starts.
//
// All of it sits in one systemd slice with a ceiling, and each session (and the
// Herdr server) has its own limit inside that slice. One limit is not enough:
// six builds that each stay under their own limit can still use up all of Linux.
import { readFileSync } from "node:fs";
import { freemem, homedir, totalmem } from "node:os";
import { join } from "node:path";
import { runProgram } from "./run.mjs";

const SLICE = "gopilot.slice";
const MIN_CEILING_MB = 2048;
const MIN_SESSION_MB = 1536;
const SMALLEST_OVERRIDE_MB = 512;
const MB = 1024 * 1024;
const UNIT = /^(?:herdr|s-[a-z0-9][a-z0-9-]{0,31})$/;

const NO_LINUX = "memory limits need Linux, so programs run without them here";
const NO_MANAGER = "this Linux has no systemd user session, so programs run without memory limits";
const NO_CONTROL = "this Linux does not let a user set memory limits, so programs run without them";

// Prints the limit the kernel really applies to the program that runs this.
const SHOW_OWN_LIMIT = 'IFS= read -r line < /proc/self/cgroup; cat "/sys/fs/cgroup${line#0::}/memory.max" 2>/dev/null; true';

export function ceilingFor({ totalMB, availableMB }, usedBySliceMB = 0) {
  const keepForLinux = Math.max(1024, Math.round(totalMB * 0.15));
  // What the slice already uses is missing from "available" but is its own.
  const spare = availableMB + usedBySliceMB - 1000;
  return Math.max(MIN_CEILING_MB, Math.floor(Math.min(totalMB - keepForLinux, spare)));
}

export function createLimits({
  run = runProgram,
  platform = process.platform,
  env = process.env,
  uid = process.getuid?.(),
  readText = (path) => readFileSync(path, "utf8"),
  readMemory,
} = {}) {
  let checked; // the answer about this machine does not change while we run

  const childEnv = { ...env };
  if (platform === "linux" && uid !== undefined) {
    // A shell opened by wsl.exe or by Herdr may lack these two.
    childEnv.XDG_RUNTIME_DIR ||= `/run/user/${uid}`;
    childEnv.DBUS_SESSION_BUS_ADDRESS ||= `unix:path=${childEnv.XDG_RUNTIME_DIR}/bus`;
  }
  // Too slow is not the same as "not possible": on a busy machine a wrong "no"
  // here would start a session without any limit. So a slow answer gets a second try.
  const patiently = (command, args, timeoutMs) => {
    const first = run(command, args, { env: childEnv, timeoutMs });
    return first.timedOut ? run(command, args, { env: childEnv, timeoutMs }) : first;
  };
  const systemctl = (args, timeoutMs = 5000) => patiently("systemctl", ["--user", ...args], timeoutMs);

  function memory() {
    if (readMemory) return readMemory();
    if (platform === "linux") {
      try {
        const text = readText("/proc/meminfo");
        const read = (key) => Number(text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, "m"))?.[1]);
        const totalMB = Math.round(read("MemTotal") / 1024);
        const availableMB = Math.round(read("MemAvailable") / 1024);
        if (totalMB > 0 && availableMB >= 0) return { totalMB, availableMB };
      } catch {
        // fall through to what Node reports
      }
    }
    return { totalMB: Math.round(totalmem() / MB), availableMB: Math.round(freemem() / MB) };
  }

  function readSlice() {
    const result = systemctl(["show", SLICE, "-p", "MemoryMax", "-p", "MemoryCurrent", "-p", "TasksCurrent"]);
    if (result.status !== 0) return null;
    const number = (key) => {
      const value = result.stdout.match(new RegExp(`^${key}=(\\d+)$`, "m"))?.[1];
      // systemd writes "no value" as the largest 64-bit number or as words.
      return value === undefined || value.length > 18 ? null : Number(value);
    };
    const usedMB = Math.ceil((number("MemoryCurrent") ?? 0) / MB);
    const tasks = number("TasksCurrent");
    // An ended program can leave file cache behind, so memory alone does not
    // mean "in use"; it does when systemd does not count the programs.
    return { max: number("MemoryMax"), usedMB, inUse: tasks === null ? usedMB > 0 : tasks > 0 };
  }

  // Starts a tiny program in the slice and asks the kernel which limit it got.
  // systemd accepts a limit even where it cannot apply one, so asking is needed.
  function tryScope(extra) {
    const result = patiently("systemd-run", [
      "--user", "--scope", "-q", "--collect", `--slice=${SLICE}`,
      "-p", "MemoryMax=64M", "-p", "MemorySwapMax=0", ...extra,
      "sh", "-c", SHOW_OWN_LIMIT,
    ], 10000);
    return { started: result.status === 0, limited: result.stdout.trim() === String(64 * MB) };
  }

  function ensureSlice() {
    const refuse = (reason) => ({ ok: false, ceilingMB: null, reason });
    if (platform !== "linux") return refuse(NO_LINUX);
    if (checked && !checked.ok) return refuse(checked.reason);

    const slice = readSlice();
    if (!slice) return refuse(NO_MANAGER);

    let ceilingMB = slice.max === null ? null : Math.floor(slice.max / MB);
    // Lowering the ceiling under running programs makes the kernel kill them.
    if (ceilingMB === null || !slice.inUse) {
      const usedMB = slice.inUse ? slice.usedMB : 0;
      ceilingMB = Math.max(ceilingFor(memory(), usedMB), usedMB > 0 ? usedMB + 512 : 0);
      const set = systemctl(["set-property", "--runtime", SLICE, `MemoryMax=${ceilingMB}M`, "MemorySwapMax=0"]);
      if (set.status !== 0) return refuse(NO_CONTROL);
    }

    if (!checked) {
      const withPolicy = tryScope(["-p", "OOMPolicy=continue"]);
      // systemd before 253 refuses OOMPolicy on a scope; plain limits still work.
      const plain = withPolicy.started ? withPolicy : tryScope([]);
      checked = plain.limited
        ? { ok: true, oomPolicy: withPolicy.started }
        : { ok: false, reason: plain.started ? NO_CONTROL : NO_MANAGER };
      if (!checked.ok) return refuse(checked.reason);
    }
    return { ok: true, ceilingMB, reason: null };
  }

  function sessionLimitMB(ceilingMB) {
    let wanted = Math.max(MIN_SESSION_MB, Math.floor(memory().totalMB * 0.3));
    try {
      const config = join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "gopilot", "config.json");
      const own = JSON.parse(readText(config)).sessionMemoryMB;
      if (Number.isInteger(own) && own >= SMALLEST_OVERRIDE_MB) wanted = own;
    } catch {
      // no config file, or not readable: the normal value
    }
    return Math.min(wanted, ceilingMB);
  }

  const scopeName = (unit) => {
    if (!UNIT.test(unit)) throw new Error("not a Go-pilot session name");
    return `gopilot-${unit}.scope`;
  };

  function scopeArgs(unit) {
    const scope = scopeName(unit);
    const slice = ensureSlice();
    if (!slice.ok) return [];
    return [
      "systemd-run", "--user", "--scope", "-q", "--collect",
      `--unit=${scope.slice(0, -".scope".length)}`, `--slice=${SLICE}`,
      "-p", `MemoryMax=${sessionLimitMB(slice.ceilingMB)}M`, "-p", "MemorySwapMax=0",
      ...(checked.oomPolicy ? ["-p", "OOMPolicy=continue"] : []),
    ];
  }

  function scopeActive(unit) {
    const scope = scopeName(unit);
    return platform === "linux" && systemctl(["is-active", "--quiet", scope]).status === 0;
  }

  // true when nothing of this scope runs any more
  function stopScope(unit) {
    const scope = scopeName(unit);
    if (platform !== "linux") return true;
    const alive = () => {
      const state = systemctl(["show", scope, "-p", "ActiveState"]);
      return state.status === 0 && !/^ActiveState=(inactive|failed)$/m.test(state.stdout);
    };
    // Not repeated when it takes long: that means a program ignores it.
    const stop = () => run("systemctl", ["--user", "stop", scope], { env: childEnv, timeoutMs: 5000 });
    if (!alive()) return true;
    stop();
    if (!alive()) return true;
    // A program that ignores the polite request would hold systemd for 90 s.
    systemctl(["kill", "--signal=SIGKILL", scope]);
    stop();
    return !alive();
  }

  return { ensureSlice, scopeArgs, scopeActive, stopScope, memory };
}

const limits = createLimits();
export const { ensureSlice, scopeArgs, scopeActive, stopScope, memory } = limits;
