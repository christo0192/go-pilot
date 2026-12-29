// Every check gives one line: {id, status: ok|warn|fail|skip, text, fix?}
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { accountDir, accountWarnings, listAccounts, readList } from "../accounts/accounts.mjs";
import { claudeVersion, loginStatus } from "../accounts/claude.mjs";
import { gopilotPaths } from "../accounts/paths.mjs";
import { isWsl } from "../accounts/windows.mjs";
import * as limits from "../limits/limits.mjs";
import { runProgram } from "../limits/run.mjs";
import { windowsHealth } from "./windows.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLAUDE_MINIMUM = "2.1.358";
const HERDR_VERSION = "0.7.3";
const INSTALL_AGAIN = "Run the Go-pilot installer again.";
const MIN_DISK_GB = 5;
const MIN_COMMIT_GB = 3;

const ok = (id, text) => ({ id, status: "ok", text });
const warn = (id, text, fix) => ({ id, status: "warn", text, fix });
const fail = (id, text, fix) => ({ id, status: "fail", text, fix });
const skip = (id, text) => ({ id, status: "skip", text });
const gb = (mb) => (mb / 1024).toFixed(1);

export function olderThan(version, minimum) {
  const [a, b] = [version, minimum].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

export function checkClaude({ env, run }) {
  const { missing, version } = claudeVersion({ env, run });
  if (missing) return fail("claude", "Claude Code is not installed", INSTALL_AGAIN);
  if (!version) return fail("claude", "Claude Code does not answer", INSTALL_AGAIN);
  if (olderThan(version, CLAUDE_MINIMUM)) {
    return fail("claude", `Claude Code ${version} is too old (needs ${CLAUDE_MINIMUM}; older ones use about four times the memory)`,
      `${INSTALL_AGAIN} If this line stays, an older copy comes first: "which -a claude" lists all of them.`);
  }
  return ok("claude", `Claude Code ${version}`);
}

export function checkHerdr({ env, run }) {
  const result = run("herdr", ["--version"], { env, timeoutMs: 10000 });
  const version = result.stdout.match(/\d+\.\d+\.\d+/)?.[0];
  if (result.missing) return fail("herdr", "Herdr is not installed", INSTALL_AGAIN);
  if (!version) return fail("herdr", "Herdr does not answer", INSTALL_AGAIN);
  if (version !== HERDR_VERSION) return warn("herdr", `Herdr ${version}; Go-pilot was tested with ${HERDR_VERSION}`, INSTALL_AGAIN);
  return ok("herdr", `Herdr ${version}`);
}

export function checkLimits({ env, limits: use }) {
  const slice = use.ensureSlice();
  if (slice.ok) return ok("limits", `Memory limits work: all sessions together may use ${gb(slice.ceilingMB)} GB`);
  if (process.platform !== "linux") return skip("limits", "Memory limits exist only on Linux; sessions run without them");
  return warn("limits", `No memory limits: ${slice.reason}`, isWsl()
    ? 'In Windows PowerShell run "wsl --update", then "wsl --shutdown", and open Go-pilot again.'
    : "Log in as a normal user on a Linux with systemd, then open Go-pilot again.");
}

function ownName() {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER || "unknown"; // some containers have no entry for the user
  }
}

export function checkLinger({ user = ownName(), folder = "/var/lib/systemd/linger", limitsWork, wsl = isWsl() }) {
  if (!limitsWork) return skip("linger", "Keeping sessions running without a window: not checked, it needs systemd");
  if (existsSync(join(folder, user))) return ok("linger", "Sessions keep running when the window is closed");
  return warn("linger", "Linux may stop the sessions some time after the window is closed",
    wsl ? "In Windows PowerShell run: wsl -u root --exec loginctl enable-linger <your Linux user name>" : "Run: sudo loginctl enable-linger $USER");
}

export function checkMemory({ limits: use }) {
  const { totalMB, availableMB } = use.memory();
  const text = `Memory: ${gb(availableMB)} of ${gb(totalMB)} GB free`;
  if (process.platform === "linux" && availableMB < 1024) return warn("memory", text, "Close a session you do not need (gopilot close <name>).");
  return ok("memory", text);
}

export function wslMemoryLine(totalMB) {
  const suggested = Math.max(4, Math.floor((totalMB / 1024) * 0.75));
  return suggested < Math.floor(totalMB / 1024) ? `memory=${suggested}GB` : null;
}

export async function checkWindows({ limits: use, wsl = isWsl(), health = windowsHealth }) {
  if (!wsl) return skip("windows", "Windows memory and disk: not checked, this is not Windows");
  const found = await health();
  if (!found) return warn("windows", "Windows did not answer within 5 seconds", 'Run "gopilot doctor" once more. If it stays, restart Windows.');
  const text = `Windows: ${found.ramFreeGB} GB memory free, ${found.commitFreeGB} GB left to promise, ${found.diskFreeGB} GB free on C:`;
  const fixes = [];
  if (found.diskFreeGB < MIN_DISK_GB) fixes.push(`Free at least ${MIN_DISK_GB} GB on drive C:.`);
  if (found.commitFreeGB < MIN_COMMIT_GB) {
    const line = wslMemoryLine(use.memory().totalMB);
    fixes.push("Close programs in Windows, first of all Claude sessions that run outside Go-pilot, or restart Windows.");
    if (line) {
      fixes.push(`If it keeps coming back, give Linux less: press Windows+R, type notepad %UserProfile%\\.wslconfig and press Enter. Under the line [wsl2] (add it if missing) put: ${line}. `
        + 'Save, then run "wsl --shutdown" in PowerShell. That closes all sessions; they come back when you open Go-pilot.');
    }
  }
  return fixes.length > 0 ? warn("windows", text, fixes.join(" ")) : ok("windows", text);
}

export function checkAccounts({ env, run }) {
  try {
    readList(env);
  } catch (error) {
    return [fail("accounts", error.what, error.fix)];
  }
  const accounts = listAccounts(env, (dir, options) => loginStatus(dir, { ...options, run }));
  if (accounts.length === 0) return [warn("accounts", "No Claude account is signed in", "Run: gopilot account add work")];
  const warnings = accountWarnings(env);
  return accounts.map(({ name, signedIn, daysLeft }) => {
    const id = `account:${name}`;
    const known = warnings.find((text) => text.includes(`account "${name}"`) || text.startsWith(`Account "${name}"`));
    if (known) {
      const [text, fix] = known.split(" Run: ");
      return (daysLeft !== null && daysLeft > 0 ? warn : fail)(id, text, `Run: ${fix}`);
    }
    if (name === "main" && !signedIn) return warn(id, 'Account "main" is used by a session but is not signed in', "Run: gopilot account signin main");
    const dir = accountDir(name, env);
    const status = loginStatus(dir, { env, run, cwd: dir ?? undefined });
    if (!status.checked) return warn(id, `Account "${name}" could not be checked: Claude gave no answer`, 'Run "gopilot doctor" once more.');
    if (!status.loggedIn) return fail(id, `Account "${name}" is not signed in`, `Run: gopilot account signin ${name}`);
    return ok(id, `Account "${name}" is signed in${daysLeft === null ? "" : `, ${daysLeft} days left`}`);
  });
}

export function checkRecords({ env }) {
  const { sessionsDir } = gopilotPaths(env);
  let files = [];
  try {
    files = readdirSync(sessionsDir).filter((file) => file.endsWith(".json"));
  } catch (error) {
    if (error.code !== "ENOENT") return fail("sessions", `The session records cannot be read: ${sessionsDir}`, "Check that this folder belongs to you.");
  }
  const damaged = files.filter((file) => {
    try {
      const record = JSON.parse(readFileSync(join(sessionsDir, file), "utf8"));
      return !(record.v === 1 && typeof record.name === "string" && typeof record.conversation === "string");
    } catch {
      return true;
    }
  });
  if (damaged.length === 0) return ok("sessions", `Session records: ${files.length}, all readable`);
  const names = damaged.map((file) => file.slice(0, -".json".length)).join(", ");
  return fail("sessions", `${damaged.length} of ${files.length} session records cannot be read: ${names}`,
    `The conversations are safe. Move those files out of ${sessionsDir}, then open the projects again with: gopilot new <folder>`);
}

// Asks the safety check about a command that must never pass without a question.
export function checkGuard({ env, run }) {
  const { gopilotLink } = gopilotPaths(env);
  const linked = existsSync(gopilotLink);
  const sample = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push --force origin main" }, cwd: REPO };
  // Without the name of a session, so that no running session is marked as asking.
  const own = { ...env };
  delete own.GOPILOT_SESSION;
  // Started exactly as the sessions start it, so a broken link shows up here.
  const [command, ...args] = linked ? [gopilotLink] : [process.execPath, join(REPO, "bin", "gopilot.mjs")];
  const result = run(command, [...args, "_guard"], { env: own, timeoutMs: 10000, input: JSON.stringify(sample) });
  let asks = false;
  try {
    asks = JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision === "ask";
  } catch {
    // no answer
  }
  if (!asks) return fail("guard", "The safety check does not ask before a dangerous command", INSTALL_AGAIN);
  if (!linked) return fail("guard", "The safety check works, but sessions cannot find the gopilot command", INSTALL_AGAIN);
  return ok("guard", "The safety check asks before a dangerous command");
}

export async function runChecks({ env = process.env, run = runProgram, limits: use = limits } = {}) {
  const context = { env, run, limits: use };
  // One broken check must not hide the others.
  const safely = async (id, check) => {
    try {
      return await check();
    } catch (error) {
      return fail(id, `This check could not run: ${id} (${error.code ?? "unexpected problem"})`, INSTALL_AGAIN);
    }
  };
  const limitsCheck = await safely("limits", () => checkLimits(context));
  return [
    await safely("claude", () => checkClaude(context)),
    await safely("herdr", () => checkHerdr(context)),
    limitsCheck,
    await safely("linger", () => checkLinger({ limitsWork: limitsCheck.status === "ok" })),
    await safely("memory", () => checkMemory(context)),
    await safely("windows", () => checkWindows(context)),
    ...[await safely("accounts", () => checkAccounts(context))].flat(),
    await safely("sessions", () => checkRecords(context)),
    await safely("guard", () => checkGuard(context)),
    { id: "cleanup", status: "note", text: 'Conversations started with plain "claude", outside Go-pilot, are deleted by Claude after 30 days; Go-pilot keeps its own for a year' },
  ];
}
