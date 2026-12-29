// Where Go-pilot keeps what belongs to sessions. Read from the environment on
// every call, so tests can point everything at their own temporary folder.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const home = () => process.env.HOME || homedir();

export const stateDir = () => join(process.env.XDG_STATE_HOME || join(home(), ".local", "state"), "gopilot");
export const sessionsDir = () => join(stateDir(), "sessions");
export const hooksLog = () => join(stateDir(), "hooks.log");
export const tmpFor = (name) => join(process.env.XDG_CACHE_HOME || join(home(), ".cache"), "gopilot", "tmp", name);

// Emptied at boot when systemd manages it, so a lock cannot outlive the machine.
export function runDir() {
  const own = process.getuid ? `/run/user/${process.getuid()}` : "";
  const base = process.env.XDG_RUNTIME_DIR || (own && existsSync(own) ? own : "");
  return base
    ? join(base, "gopilot")
    : join(process.env.XDG_CACHE_HOME || join(home(), ".cache"), "gopilot", "run");
}
