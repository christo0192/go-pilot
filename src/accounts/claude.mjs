// The only place that starts `claude` for a login or a login check. What Claude
// prints can hold an email, so nothing but two fields ever leaves this file.
import { spawnSync } from "node:child_process";
import { runProgram } from "../limits/run.mjs";

// Each of these would silently win over the login in the account's folder.
export const LOGIN_OVERRIDES = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_FEDERATION_RULE_ID",
  "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE",
  "HERDR_ENV",
];

export function claudeEnv(configDir, env = process.env) {
  const clean = { ...env, DISABLE_AUTOUPDATER: "1" };
  for (const name of LOGIN_OVERRIDES) delete clean[name];
  delete clean.CLAUDE_CONFIG_DIR;
  if (configDir) clean.CLAUDE_CONFIG_DIR = configDir;
  return clean;
}

export function claudeVersion({ env = process.env, run = runProgram } = {}) {
  const result = run("claude", ["--version"], { env, timeoutMs: 20000 });
  return { missing: result.missing, version: result.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null };
}

// -> {checked, loggedIn, authMethod}. checked is false when Claude is missing,
// too slow, or answered something we do not understand.
export function loginStatus(configDir, { env = process.env, run = runProgram, cwd } = {}) {
  const result = run("claude", ["auth", "status"], { env: claudeEnv(configDir, env), timeoutMs: 20000, cwd });
  try {
    const answer = JSON.parse(result.stdout);
    if (typeof answer.loggedIn !== "boolean") throw new Error("unexpected answer");
    const method = answer.authMethod;
    return {
      checked: true,
      loggedIn: answer.loggedIn,
      authMethod: typeof method === "string" && /^[a-z_.]{1,32}$/.test(method) ? method : null,
    };
  } catch {
    return { checked: false, loggedIn: false, authMethod: null };
  }
}

// Claude's own login screen, on the owner's terminal. We see none of it.
export function claudeLogin(configDir, { env = process.env, cwd } = {}) {
  const result = spawnSync("claude", ["auth", "login"], {
    env: claudeEnv(configDir, env), cwd, stdio: "inherit", timeout: 15 * 60 * 1000,
  });
  return !result.error && result.status === 0;
}
