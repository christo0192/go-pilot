// The safety check that runs before every shell command and every tool of a
// connected service. It asks the owner first when something could be lost,
// go live, or reach other people. It is a seat belt, not a wall. Known and accepted:
// it does not see what a script file does, "curl ... | bash", or a file that is
// overwritten ("> file", truncate, cp /dev/null file).
import { readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { judgeCommand } from "./commands.mjs";
import { judgeMcp } from "./mcp.mjs";
import { realDisk } from "./paths.mjs";

const RULES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "config", "guard.json");
export const loadRules = () => JSON.parse(readFileSync(RULES, "utf8"));

export const SHELL_TOOLS = new Set(["Bash", "PowerShell", "Monitor"]);
const COULD_NOT_READ = "Go-pilot's safety check could not read this. Look at it yourself before you allow it.";

export function contextFor(input, env = process.env) {
  const cwd = input.cwd || process.cwd();
  const own = [env.GOPILOT_SESSION && env.TMPDIR, input.scratchpad_dir].filter(Boolean);
  return {
    cwd,
    env,
    home: env.HOME || homedir(),
    projectDir: env.CLAUDE_PROJECT_DIR || cwd,
    tempRoots: [...own.map((path) => ({ path, own: true })), { path: "/tmp", own: false }],
    disk: realDisk,
    rules: loadRules(),
  };
}

// input = Claude's hook JSON. Returns {ask: true, reason, group} or null.
export function judge(input, ctx = contextFor(input)) {
  const tool = input?.tool_name;
  if (typeof tool !== "string") return { ask: true, reason: COULD_NOT_READ, group: "deletion" };
  let found = null;
  if (SHELL_TOOLS.has(tool)) {
    const command = input.tool_input?.command;
    // Monitor can also watch a web address; that has no command.
    if (typeof command !== "string") return tool === "Monitor" ? null : { ask: true, reason: COULD_NOT_READ, group: "deletion" };
    found = judgeCommand(command, ctx, { ps: tool === "PowerShell" });
  } else if (tool.startsWith("mcp__")) {
    found = judgeMcp(tool, input.tool_input, ctx.rules.mcp);
  }
  return found && { ask: true, reason: `Go-pilot asks first: this ${found.reason}.`, group: found.group };
}

const question = (reason) => JSON.stringify({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason },
});

// Whoever runs a command now, Claude or one of its helpers, has its answer.
async function noLongerAsking(env, agent) {
  const name = env.GOPILOT_SESSION;
  if (!name || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) return;
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  // Loading the session code costs time before every command, so look at the record first.
  if (JSON.parse(readFileSync(join(state, "gopilot", "sessions", `${name}.json`), "utf8")).turn !== "asking") return;
  const [{ updateSession }, { answered }] = await Promise.all([import("../sessions/store.mjs"), import("../sessions/asking.mjs")]);
  updateSession(name, (rec) => answered(rec, agent), 1000);
}

// Always returns 0. A question is the only thing it ever prints.
export async function main() {
  let result = null, input;
  try {
    let text = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) text += chunk;
    input = JSON.parse(text);
    result = judge(input);
  } catch {
    result = { reason: COULD_NOT_READ };
  }
  if (result) writeSync(1, question(result.reason));
  else await noLongerAsking(process.env, input.agent_id).catch(() => {});
  return 0;
}
