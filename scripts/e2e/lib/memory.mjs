// Memory as Linux itself reports it.
import { readFileSync } from "node:fs";
import { run, userEnv } from "./base.mjs";

// The owner's PC gives Linux 7,940 MB (measured on a 16 GB Windows runner with WSL's default, E1).
export const OWNER_LINUX_MB = 7940;
export function meminfo() {
  const text = readFileSync("/proc/meminfo", "utf8"), mb = (key) => Math.round(Number(text.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"))?.[1] ?? 0) / 1024);
  return { totalMB: mb("MemTotal"), availableMB: mb("MemAvailable") };
}
export function unitMB(unit) {
  const r = run("systemctl", ["--user", "show", unit, "-p", "MemoryCurrent", "-p", "MemoryMax", "-p", "MemoryPeak"], { env: userEnv() });
  const mb = (key) => { const v = r.out.match(new RegExp(`^${key}=(\\d+)$`, "m"))?.[1]; return v && v.length < 18 ? Math.round(Number(v) / 1048576) : null; };
  return { currentMB: mb("MemoryCurrent"), maxMB: mb("MemoryMax"), peakMB: mb("MemoryPeak") };
}
// Share of the owner's Linux that is left, given what the sessions took from "available".
export function leftOfOwner(before, after) {
  const owner = Math.min(before.totalMB, OWNER_LINUX_MB);
  const startAvailable = before.totalMB <= OWNER_LINUX_MB * 1.05 ? before.availableMB : owner - 667; // 667 MB: what an idle WSL uses itself (E29)
  return Math.round(((startAvailable - (before.availableMB - after.availableMB)) / owner) * 100);
}
