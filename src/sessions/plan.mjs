// What scripts/gopilot-pane.sh runs, and what it says when Claude has ended.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { isFolder } from "./folders.mjs";
import { lockOwner, tryLock, unlock } from "./locks.mjs";
import { loadPart, needPart } from "./parts.mjs";
import { stateDir, tmpFor } from "./paths.mjs";
import { getSession, now, updateSession } from "./store.mjs";

// Everything up to HERDR_ENV would win over the account's own login; it is the
// list of the login check in src/accounts/claude.mjs, and a test compares them.
// The rest would confuse Claude about where it runs.
export const REMOVED = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_FEDERATION_RULE_ID",
  "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE",
  "HERDR_ENV", "CLAUDE_CONFIG_DIR", "CLAUDECODE", "CLAUDE_ENV_FILE",
];

export const runLock = (name) => `run-${name}`;
export const isRunning = (name) => lockOwner(runLock(name)) !== null;

// The window's script holds the lock and lives on for a moment after Claude, to
// report the end. False then; true while Claude runs or is being started.
export function atWork(name, pid = lockOwner(runLock(name))?.pid) {
  if (!pid) return false;
  let list;
  try { list = execFileSync("ps", ["-A", "-ww", "-o", "ppid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }); } catch { return true; }
  return list.split("\n").some((line) => line.includes(` _plan ${name} ${pid}`)
    || (Number.parseInt(line, 10) === pid && line.includes(` --name ${name} `)));
}

// Conversations can be very large, so stop reading at the first message.
function holdsMessage(file) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return false; }
  try {
    const part = Buffer.alloc(1024 * 1024);
    for (let rest = "", size; (size = readSync(fd, part, 0, part.length, null)) > 0;) {
      const text = rest + part.toString("latin1", 0, size);
      if (/"type":\s*"(?:user|assistant)"/.test(text)) return true;
      rest = text.slice(-40);
    }
    return false;
  } finally { closeSync(fd); }
}

// Claude can write a file with only a title in it before the first message.
// Such a conversation cannot be continued by its id.
export const hasConversation = (projectsDir, id) => conversationFiles(projectsDir, id).some(holdsMessage);

function conversationFiles(projectsDir, id) {
  let folders = [];
  try { folders = readdirSync(projectsDir); } catch {}
  return folders.map((folder) => join(projectsDir, folder, `${id}.jsonl`)).filter((file) => existsSync(file));
}

// Can this session start, and how? Changes nothing.
export async function preflight(rec, { accounts } = {}) {
  if (!isFolder(rec.project)) {
    return { ok: false, why: "folder", text: `The folder of "${rec.name}" is not there any more: ${rec.project}\nIf the project moved, run: gopilot open ${rec.name} --folder <new folder>` };
  }
  accounts ??= await needPart("accounts");
  let account;
  try { account = await accounts.resolveAccount(rec.account); } catch (err) {
    return { ok: false, why: "account", text: `"${rec.name}" was not opened, because its account "${rec.account}" cannot be used. ${err.message}\nThe conversation is kept. To go on with another account, run: gopilot move ${rec.name} <account>` };
  }
  const found = hasConversation(account.projectsDir, rec.conversation);
  if (!found && rec.turns > 0) {
    return { ok: false, why: "conversation", text: `The conversation of "${rec.name}" was not found, so it was not opened.\nTo start a new one in the same folder, press n in Home, or run: gopilot new <folder>` };
  }
  // Nor can its id be used for a new one: Claude says it is already in use.
  const taken = !found && conversationFiles(account.projectsDir, rec.conversation).length > 0;
  return { ok: true, account, resume: found, conversation: taken ? randomUUID() : rec.conversation };
}

const NO_CLAUDE = "Claude Code was not found on this computer, so the session did not start. Nothing is lost.\nTo see what is missing, run: gopilot doctor";
const claudeInstalled = () => (process.env.PATH ?? "").split(delimiter).some((folder) => folder && existsSync(join(folder, "claude")));

// The full command for one session. `pid` is the wrapper that will run it.
export async function plan(name, pid, deps = {}) {
  const rec = getSession(name);
  if (!rec) return { ok: false, text: `There is no session called "${name}".` };
  if (rec.want !== "open") return { ok: false, text: `"${name}" is closed. To open it, run: gopilot open ${name}` };
  if (!tryLock(runLock(name), pid)) return { ok: false, text: `"${name}" is already open in another window. To go there, run: gopilot open ${name}` };
  try {
    // Tells the command that opened this window that it has reacted.
    updateSession(name, () => ({ startedAt: null, plannedAt: now() }));
    const limits = deps.limits ?? await loadPart("limits");
    // A command that outlived a killed Claude must not go on beside the new one.
    if (limits) await limits.stopScope(`s-${name}`);
    if (!(deps.claudeInstalled ?? claudeInstalled)()) { unlock(runLock(name), pid); return { ok: false, text: NO_CLAUDE }; }
    const ready = await preflight(rec, deps);
    if (!ready.ok) { unlock(runLock(name), pid); return ready; }
    const settings = deps.settings ?? await needPart("settings");
    const settingsFile = await settings.renderSettings({ stateDir: stateDir() });
    const workflow = await settings.workflowPath();
    const tmp = tmpFor(name);
    mkdirSync(tmp, { recursive: true, mode: 0o700 });
    const scope = limits ? await limits.scopeArgs(`s-${name}`) : [];
    const command = [
      "env", ...REMOVED.flatMap((key) => ["-u", key]),
      ...(ready.account.configDir ? [`CLAUDE_CONFIG_DIR=${ready.account.configDir}`] : []),
      `GOPILOT_SESSION=${name}`, `TMPDIR=${tmp}`, `CLAUDE_CODE_TMPDIR=${tmp}`, "DISABLE_AUTOUPDATER=1",
      ...scope,
      "claude", ready.resume ? "--resume" : "--session-id", ready.conversation, "--name", name,
      "--settings", settingsFile,
      // A missing text must not keep a session from opening.
      ...(existsSync(workflow) ? ["--append-system-prompt-file", workflow] : []),
    ];
    const still = updateSession(name, (r) => ({
      turn: "idle",
      conversation: ready.conversation,
      cutOff: ready.resume && (r.cutOff === true || r.turn !== "idle"),
    }));
    if (still?.want !== "open") { unlock(runLock(name), pid); return { ok: false, text: `"${name}" was closed while it was starting.` }; }
    return { ok: true, cwd: rec.project, command };
  } catch (err) {
    unlock(runLock(name), pid);
    throw err;
  }
}

export async function planMain([name, pid]) {
  let result;
  try { result = await plan(String(name), Number(pid)); }
  catch (err) { result = { ok: false, text: `"${name}" could not be started: ${err.message}.\nTo see what is wrong, run: gopilot doctor` }; }
  const parts = result.ok ? ["ok", result.cwd, ...result.command] : [result.text];
  process.stdout.write(parts.map((part) => `${part}\0`).join(""));
  return 0;
}

export function endText(rec, code) {
  const again = `To open it again, press o in Home, or run: gopilot open ${rec.name}`;
  if (rec.want === "closed") return `"${rec.name}" is closed. Its conversation is kept.\n${again}`;
  if (!rec.startedAt) {
    return `Claude closed before "${rec.name}" had started (code ${code}).\nIf Claude asked "Trust this folder?", choose "Yes" next time. Otherwise the reason is in the lines above.\n${again}`;
  }
  if (code === 137) return `"${rec.name}" was stopped by force. The usual reason is that it needed more memory than one session may use.\nThe conversation is kept. The limit is "sessionMemoryMB" in ~/.config/gopilot/config.json\n${again}`;
  if (code === 129 || code === 143) return `"${rec.name}" was stopped from outside. The conversation is kept.\n${again}`;
  return `Claude ended by itself (code ${code}). The conversation of "${rec.name}" is kept.\n${again}`;
}

export async function endedMain([name, exit, pid]) {
  const code = Number(exit);
  const rec = updateSession(String(name), (r) => {
    const told = r.lastEnd && r.lastEnd.exit === null && r.startedAt && r.lastEnd.at >= r.startedAt;
    // The exit code never closes a session: when Windows shuts down, Claude may
    // end cleanly too. Only the owner's own exit (the end event) or close does.
    return { lastEnd: { reason: told ? r.lastEnd.reason : "other", exit: code, at: now() } };
  });
  if (Number(pid) > 0) unlock(runLock(String(name)), Number(pid));
  if (rec) process.stdout.write(`\n${endText(rec, code)}\n`);
  return 0;
}
