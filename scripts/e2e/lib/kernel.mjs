// What the kernel killed for memory, read from its own log.
import { run, saveOut } from "./base.mjs";

export function parseKills(text) {
  const kills = [];
  let scope = null;
  for (const line of text.split("\n")) {
    const why = line.match(/oom-kill:constraint=(\w+)/);
    if (why) {
      scope = { global: /global_oom|CONSTRAINT_NONE/.test(line), limitOf: line.match(/oom_memcg=([^,\s]+)/)?.[1] ?? null, victimIn: line.match(/task_memcg=([^,\s]+)/)?.[1] ?? null };
      continue;
    }
    const kill = line.match(/Killed process (\d+) \(([^)]*)\)/);
    if (kill) kills.push({ pid: Number(kill[1]), program: kill[2], ...(scope ?? { global: !/Memory cgroup out of memory/.test(line), limitOf: null, victimIn: null }) });
  }
  return kills;
}
export const outsideSlice = (kills, slice = "gopilot.slice") => kills.filter((k) => k.global || !k.limitOf?.includes(slice));

// Root is needed for the kernel log. On Ubuntu that is sudo; in WSL the Windows side passes a command file (see wsl.ps1).
export function kernelLog(name) {
  const r = run("sudo", ["-n", "dmesg"]);
  if (r.code !== 0) return null;
  const lines = r.out.split("\n").filter((l) => /oom-kill:|Killed process|Out of memory/.test(l));
  saveOut(`kernel-${name}.txt`, `${lines.join("\n")}\n`);
  return lines.join("\n");
}
export function clearKernelLog() { return run("sudo", ["-n", "dmesg", "-C"]).code === 0; }
