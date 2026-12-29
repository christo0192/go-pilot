import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// What is at this path, links not followed; undefined when there is nothing.
// Node hides "no such file" itself, but on Linux and macOS not the error for a
// path that goes on below a plain file.
export function entryAt(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === "ENOTDIR") return undefined;
    throw error;
  }
}

export function gopilotPaths(env = process.env) {
  const home = env.HOME || homedir();
  const config = join(env.XDG_CONFIG_HOME || join(home, ".config"), "gopilot");
  return {
    home,
    mainClaude: join(home, ".claude"),
    accountsDir: join(env.XDG_DATA_HOME || join(home, ".local", "share"), "gopilot", "accounts"),
    configDir: config,
    accountsFile: join(config, "accounts.json"),
    sessionsDir: join(env.XDG_STATE_HOME || join(home, ".local", "state"), "gopilot", "sessions"),
    gopilotLink: join(home, ".local", "bin", "gopilot"),
  };
}
