import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeAccount, ensureFolder } from "../accounts/accounts.mjs";
import { gopilotPaths } from "../accounts/paths.mjs";
import * as checks from "./checks.mjs";
import { main } from "./cli.mjs";
import { parseHealth, windowsHealth } from "./windows.mjs";

const MAC = process.platform === "darwin"; // keeps the main login in the Keychain, so that account is always listed
const EMAIL = "planted.person@example.invalid";
const homes = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
function newHome() {
  const home = mkdtempSync(join(tmpdir(), "gopilot doctor & "));
  homes.push(home);
  return { HOME: home, GOPILOT_SESSION: "running-session" };
}

const answer = (stdout, status = 0) => ({ status, stdout, stderr: "", missing: false, timedOut: false });
const MISSING = { status: null, stdout: "", stderr: "", missing: true, timedOut: false };
const LIMITS = { ensureSlice: () => ({ ok: true, ceilingMB: 6273, reason: null }), memory: () => ({ totalMB: 7940, availableMB: 7000 }) };
const NO_LIMITS = { ...LIMITS, ensureSlice: () => ({ ok: false, ceilingMB: null, reason: "none here" }) };
const ASKS = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } });

// Stands for the programs doctor starts: claude, herdr and the gopilot command.
const programs = ({ claude = "2.1.358 (Claude Code)", herdr = "herdr 0.7.3", login = { loggedIn: true, authMethod: "oauth_token", email: EMAIL }, guard = ASKS, seen = [] } = {}) => (command, args, options) => {
  seen.push({ command, args, options });
  if (args.at(-1) === "_guard") return answer(guard);
  if (command === "claude" && args[0] === "auth") return answer(JSON.stringify(login));
  const text = { claude, herdr }[command];
  return text === undefined || text === null ? MISSING : answer(text);
};

async function doctor(options, argv = []) {
  let text = "";
  const out = { write: (chunk) => { text += chunk; } };
  const code = await main(argv, { stdout: out, stderr: out, checks: () => checks.runChecks(options) });
  return { code, text };
}

test("on a bare machine every failed line says what to do, and nothing crashes", async () => {
  const { code, text } = await doctor({ env: newHome(), run: () => MISSING, limits: NO_LIMITS });
  assert.equal(code, 1);
  const lines = text.split("\n");
  lines.forEach((line, i) => { if (/^(FAILED|CHECK)/.test(line)) assert.match(lines[i + 1], /^ +What to do: \S/, line); });
  assert.match(text, /FAILED {2}Claude Code is not installed/);
  assert.match(text, /No Claude account is signed in\n +What to do: Run: gopilot account add work/);
  assert.doesNotMatch(text, /undefined|null|Error|\bat .*:\d+/);
});

test("--json holds the same checks; other words are wrong usage", async () => {
  const { code, text } = await doctor({ env: newHome(), run: programs(), limits: LIMITS }, ["--json"]);
  const result = JSON.parse(text);
  assert.equal(code, result.ok ? 0 : 1);
  for (const id of ["claude", "herdr", "limits", "linger", "memory", "windows", MAC ? "account:main" : "accounts", "sessions", "guard", "cleanup"]) {
    assert.ok(result.checks.some((check) => check.id === id), id);
  }
  assert.equal((await doctor({}, ["--wrong"])).code, 2);
});

test("a check that breaks is reported without its details, and the others still run", async () => {
  const broken = { ...LIMITS, ensureSlice: () => { throw new Error(EMAIL); } };
  const { code, text } = await doctor({ env: newHome(), run: programs(), limits: broken });
  assert.equal(code, 1);
  assert.match(text, /This check could not run: limits/);
  assert.match(text, /Claude Code 2\.1\.358/);
  assert.ok(!text.includes(EMAIL));
});

test("an old Claude fails, a newer one passes", () => {
  const status = (claude) => checks.checkClaude({ env: {}, run: programs({ claude }) }).status;
  assert.equal(status("2.1.215 (Claude Code)"), "fail");
  assert.equal(status("2.1.358 (Claude Code)"), "ok");
  assert.equal(status("2.2.0 (Claude Code)"), "ok");
  assert.equal(status("2.10.1"), "ok");
  assert.equal(status("garbage"), "fail");
  assert.equal(checks.checkHerdr({ env: {}, run: programs({ herdr: "herdr 0.9.5" }) }).status, "warn");
});

test("accounts: one line each, no email, and a warning before the year is over", () => {
  const env = newHome();
  const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  for (const [name, addedOn] of [["fresh", day(1)], ["ending", day(345)], ["over", day(400)], ["waiting", null]]) {
    ensureFolder(name, "year", env);
    changeAccount(name, { kind: "year", addedOn }, env);
  }
  const seen = [];
  const result = checks.checkAccounts({ env, run: programs({ seen }) });
  assert.deepEqual(result.map((c) => [c.id, c.status]), [["account:fresh", "ok"], ["account:ending", "warn"], ["account:over", "fail"], ["account:waiting", "fail"], ...(MAC ? [["account:main", "ok"]] : [])]);
  assert.match(result[1].fix, /^Run: gopilot account signin ending$/);
  assert.ok(!JSON.stringify(result).includes(EMAIL));
  assert.ok(seen.some((call) => call.options.env.CLAUDE_CONFIG_DIR === join(gopilotPaths(env).accountsDir, "fresh")), "each account is asked in its own folder");
  assert.equal(checks.checkAccounts({ env, run: programs({ login: { loggedIn: false } }) })[0].status, "fail");
  writeFileSync(gopilotPaths(env).accountsFile, EMAIL);
  const damaged = checks.checkAccounts({ env, run: programs() });
  assert.equal(damaged[0].status, "fail");
  assert.ok(damaged[0].fix && !JSON.stringify(damaged).includes(EMAIL));
});

test("damaged session records are named, their content is not", () => {
  const env = newHome();
  assert.equal(checks.checkRecords({ env }).status, "ok");
  const { sessionsDir } = gopilotPaths(env);
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(sessionsDir, "good.json"), JSON.stringify({ v: 1, name: "good", conversation: "x" }));
  writeFileSync(join(sessionsDir, "bad.json"), `{${EMAIL}`);
  const result = checks.checkRecords({ env });
  assert.equal(result.status, "fail");
  assert.match(result.text, /1 of 2 .*: bad$/);
  assert.ok(!JSON.stringify(result).includes(EMAIL));
});

test("the safety check is tried the way sessions start it, without touching a session", () => {
  const env = newHome();
  const { gopilotLink } = gopilotPaths(env);
  const seen = [];
  assert.match(checks.checkGuard({ env, run: programs({ seen }) }).text, /cannot find the gopilot command/);
  mkdirSync(join(env.HOME, ".local", "bin"), { recursive: true });
  writeFileSync(gopilotLink, "");
  assert.equal(checks.checkGuard({ env, run: programs({ seen }) }).status, "ok");
  assert.equal(seen[1].command, gopilotLink);
  assert.equal("GOPILOT_SESSION" in seen[1].options.env, false);
  for (const guard of ["", "{}", "not json", ASKS.replace("ask", "allow")]) {
    assert.equal(checks.checkGuard({ env, run: programs({ guard }) }).status, "fail", guard);
  }
});

test("a short Windows gets a plain answer and the exact .wslconfig line", async () => {
  const windows = (found, wsl = true) => checks.checkWindows({ limits: LIMITS, wsl, health: async () => found });
  assert.equal((await windows(null, false)).status, "skip");
  assert.equal((await windows(null)).status, "warn");
  assert.equal((await windows({ ramFreeGB: 4, commitFreeGB: 9, diskFreeGB: 40 })).status, "ok");
  const short = await windows({ ramFreeGB: 1, commitFreeGB: 2, diskFreeGB: 1.7 });
  assert.equal(short.status, "warn");
  assert.match(short.fix, /Free at least 5 GB on drive C:/);
  assert.match(short.fix, /\[wsl2\].*memory=5GB\b/);
  assert.equal(checks.wslMemoryLine(4000), null);
});

test("linger is read from systemd's own folder", () => {
  const { HOME: folder } = newHome();
  assert.equal(checks.checkLinger({ user: "someone", folder, limitsWork: true, wsl: true }).status, "warn");
  writeFileSync(join(folder, "someone"), "");
  assert.equal(checks.checkLinger({ user: "someone", folder, limitsWork: true, wsl: true }).status, "ok");
  assert.equal(checks.checkLinger({ user: "someone", folder, limitsWork: false }).status, "skip");
});

test("windowsHealth reads three numbers, and never waits for a Windows that hangs", async () => {
  assert.deepEqual(parseHealth("2147483648 7945689497 1879048192\r\n"), { ramFreeGB: 2, commitFreeGB: 7.4, diskFreeGB: 1.8 });
  assert.equal(parseHealth("Get-CimInstance : Access denied"), null);
  assert.equal(await windowsHealth({ wsl: false }), null);
  // Node stands for powershell.exe.
  const node = (code, timeoutMs = 5000) => windowsHealth({ wsl: true, program: process.execPath, args: ["-e", code], timeoutMs });
  assert.deepEqual(await node("console.log('1073741824 1073741824 1073741824')"), { ramFreeGB: 1, commitFreeGB: 1, diskFreeGB: 1 });
  assert.equal(await windowsHealth({ wsl: true, program: "gopilot-no-such-program" }), null);
  const started = Date.now();
  assert.equal(await node("setTimeout(()=>{},15000)", 300), null);
  assert.ok(Date.now() - started < 5000);
});
