import { homedir } from "node:os";
import { join } from "node:path";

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
