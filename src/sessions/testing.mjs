// Shared by the tests of sessions and Home: a home folder of their own, and
// stand-ins for the parts that other packages own.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function ownHome(prefix = "gopilot-sessions-") {
  const home = mkdtempSync(join(tmpdir(), prefix));
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "state"), XDG_CACHE_HOME: join(home, "cache"),
    XDG_CONFIG_HOME: join(home, "config"), XDG_RUNTIME_DIR: join(home, "run"), CLAUDE_CONFIG_DIR: join(home, "claude"),
  });
  delete process.env.GOPILOT_SESSION;
  delete process.env.CLAUDE_ENV_FILE;
  process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch {} });
  return home;
}

// Stands for src/accounts/accounts.mjs: two accounts, one projects folder.
export function fakeAccounts(home, names = ["work", "main"]) {
  const projectsDir = join(home, "claude-projects");
  return {
    projectsDir,
    listAccounts: () => names.map((name) => ({ name, signedIn: true })),
    resolveAccount(name = names[0]) {
      if (!names.includes(name)) throw Object.assign(new Error("no such account"), { code: "NO_ACCOUNT" });
      return { name, configDir: name === "main" ? null : join(home, "accounts", name), projectsDir };
    },
    addConversation(id, text = '{"type":"user","message":{}}\n') {
      mkdirSync(join(projectsDir, "-some-folder"), { recursive: true });
      writeFileSync(join(projectsDir, "-some-folder", `${id}.jsonl`), text);
    },
  };
}

// Stands for src/limits/limits.mjs. `calls` records what was asked of it.
export function fakeLimits() {
  const calls = [];
  return {
    calls,
    scopeArgs: (unit) => ["systemd-run", "--user", "--scope", `--unit=gopilot-${unit}`],
    scopeActive: () => false,
    stopScope: (unit) => { calls.push(unit); return true; },
  };
}

// Stands for src/guard/settings.mjs. Any existing file will do as the workflow.
export const fakeSettings = { renderSettings: () => "/state/session-settings.json", workflowPath: () => fileURLToPath(import.meta.url) };
