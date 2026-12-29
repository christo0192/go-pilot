// gopilot _event <start|prompt|stop|notify|tool|end>, called by Claude's hooks.
//
// These words never change meaning: a running session keeps the settings file it
// was started with, also after an update. Whatever arrives here, the exit code is
// 0 and nothing is printed. Exit code 2 would block the owner's message.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { answered, asked, helpersOnly, nobodyAsks } from "./asking.mjs";
import { hooksLog, stateDir } from "./paths.mjs";
import { CONVERSATION, NAME, now, updateSession } from "./store.mjs";

const WORDS = new Set(["start", "prompt", "stop", "notify", "tool", "end"]);

// The first line makes the kernel stop commands before Claude when memory runs
// out. The second lets the Herdr skill work, while Claude does not see it.
export const ENV_LINES = "{ echo 900 > /proc/$$/oom_score_adj; } 2>/dev/null\nexport HERDR_ENV=1\n";

export function logHook(text) {
  try {
    mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    const line = `${now()} ${text}\n`;
    let size = 0;
    try { size = statSync(hooksLog()).size; } catch {}
    if (size > 200_000) writeFileSync(hooksLog(), line, { mode: 0o600 });
    else appendFileSync(hooksLog(), line, { mode: 0o600 });
  } catch {}
}

export function readStdin(limitMs = 3000) {
  return new Promise((done) => {
    let text = "";
    const finish = () => { clearTimeout(timer); process.stdin.destroy(); done(text); };
    const timer = setTimeout(finish, limitMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (part) => { text += part; }).on("end", finish).on("error", finish);
  });
}

function addEnvLines() {
  const file = process.env.CLAUDE_ENV_FILE;
  if (!file) return;
  let old = "";
  try { old = readFileSync(file, "utf8"); } catch {}
  if (!old.includes(ENV_LINES)) appendFileSync(file, ENV_LINES);
}

// What one event changes in a record.
export function applyEvent(rec, word, input) {
  const id = CONVERSATION.test(input.session_id) ? input.session_id : rec.conversation;
  const other = id !== rec.conversation;
  switch (word) {
    case "start": {
      const fields = { conversation: id, startedAt: now() };
      if (other) fields.turns = 0;
      // Claude also reports a start after it shortened a long conversation, which
      // happens in the middle of its work.
      if (input.source !== "compact") Object.assign(fields, nobodyAsks("idle"));
      if (input.source === "clear") fields.cutOff = false;
      return fields;
    }
    case "prompt":
      // A changed id here means the start event got lost. Claude also sends itself
      // a message when a helper in the background is done.
      return {
        conversation: id, turns: (other ? 0 : rec.turns) + 1, cutOff: false,
        ...(!other && String(input.prompt).startsWith("<task-notification>") ? helpersOnly(rec, "busy") : nobodyAsks("busy")),
      };
    case "stop":
      if (other || rec.turn === "idle") return null;
      return input.hook_event_name === "Stop" ? helpersOnly(rec, "idle") : nobodyAsks("idle");
    case "notify":
      if (other) return null;
      return input.notification_type === undefined || input.notification_type === "permission_prompt" ? asked(rec, input) : null;
    case "tool":
      // A tool has run, or a helper has ended: who did that waits no longer.
      return other ? null : answered(rec, input.agent_id);
    case "end": {
      // "/clear" and "/resume" end one conversation and go on with the next.
      if (input.reason === "clear" || input.reason === "resume") return null;
      const reason = /^[a-z_]{1,40}$/.test(input.reason) ? input.reason : "other";
      const fields = { lastEnd: { reason, exit: null, at: now() } };
      if (reason === "prompt_input_exit") Object.assign(fields, { want: "closed", ...nobodyAsks("idle"), cutOff: false });
      return fields;
    }
    default:
      return null;
  }
}

export async function main([word]) {
  try {
    if (!WORDS.has(word)) { logHook("unknown event word"); return 0; }
    if (word === "start") addEnvLines();
    const text = await readStdin();
    const name = process.env.GOPILOT_SESSION;
    if (!NAME.test(String(name))) { logHook(`${word}: no session name`); return 0; }
    let input;
    try { input = JSON.parse(text); } catch {}
    if (!input || typeof input !== "object" || Array.isArray(input)) { logHook(`${word} ${name}: input not understood`); return 0; }
    if (!updateSession(name, (rec) => applyEvent(rec, word, input))) logHook(`${word} ${name}: no readable record`);
  } catch (err) {
    logHook(`${WORDS.has(word) ? word : "event"}: failed (${/^[A-Z_]+$/.test(err?.code) ? err.code : "error"})`);
  }
  return 0;
}
