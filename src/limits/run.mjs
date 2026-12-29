// Runs another program with a time limit. Never throws, never uses a shell.
import { spawnSync } from "node:child_process";

export function runProgram(command, args = [], { timeoutMs = 5000, env = process.env, input, cwd } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env,
    cwd,
    input: input ?? "",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    status: result.error ? null : result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    missing: result.error?.code === "ENOENT",
    timedOut: result.error?.code === "ETIMEDOUT",
  };
}
