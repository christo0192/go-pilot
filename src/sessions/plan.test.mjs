import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeAccounts, fakeLimits, fakeSettings, ownHome } from "./testing.mjs";

const home = ownHome();
const { createSession, getSession, updateSession } = await import("./store.mjs");
const { atWork, endText, endedMain, hasConversation, isRunning, plan, REMOVED } = await import("./plan.mjs");
const { tmpFor } = await import("./paths.mjs");
const accounts = fakeAccounts(home);
const parts = { accounts, settings: fakeSettings, claudeInstalled: () => true };
const project = join(home, "My Shop & 'co' $HOME");
mkdirSync(project, { recursive: true });
const make = (name, more = {}) => { createSession({ name, project, account: "work" }); return updateSession(name, () => more); };
const planned = async (name, limits = fakeLimits()) => {
  const done = await plan(name, process.pid, { ...parts, limits });
  await endedMain([name, "143", String(process.pid)]);
  return done;
};
process.stdout.write = ((write) => (text, ...rest) => (/^\n"|^\nClaude/.test(text) ? true : write.call(process.stdout, text, ...rest)))(process.stdout.write);

test("the command keeps the folder as it is, uses the account and removes other logins", async () => {
  const rec = make("shop"), limits = fakeLimits();
  const { ok, cwd, command } = await planned("shop", limits);
  assert.equal(ok, true);
  assert.equal(cwd, project);
  assert.equal(command[0], "env");
  const unset = command.filter((_, i) => command[i - 1] === "-u");
  assert.deepEqual(unset, REMOVED);
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "HERDR_ENV", "CLAUDE_CONFIG_DIR"]) assert.ok(unset.includes(key), key);
  const text = command.join(" ");
  assert.ok(command.includes(`CLAUDE_CONFIG_DIR=${join(home, "accounts", "work")}`));
  assert.ok(command.includes("GOPILOT_SESSION=shop") && command.includes("DISABLE_AUTOUPDATER=1"));
  assert.ok(command.includes(`TMPDIR=${tmpFor("shop")}`) && command.includes(`CLAUDE_CODE_TMPDIR=${tmpFor("shop")}`));
  assert.match(text, new RegExp(`--unit=gopilot-s-shop claude --session-id ${rec.conversation} --name shop --settings \\S+ --append-system-prompt-file .*testing\\.mjs$`));
  assert.deepEqual(limits.calls, ["s-shop"], "what a killed Claude left running is stopped first");
  if (process.platform !== "win32") assert.equal(statSync(tmpFor("shop")).mode & 0o777, 0o700);
});

test("a missing workflow text does not keep a session from opening", async () => {
  make("textless");
  const done = await plan("textless", process.pid, { ...parts, limits: fakeLimits(), settings: { ...fakeSettings, workflowPath: () => join(home, "gone.md") } });
  await endedMain(["textless", "143", String(process.pid)]);
  assert.equal(done.ok, true);
  assert.ok(!done.command.includes("--append-system-prompt-file"));
});

test("main runs without CLAUDE_CONFIG_DIR", async () => {
  make("plain", { account: "main" });
  const { command } = await planned("plain");
  assert.ok(!command.some((word) => word.startsWith("CLAUDE_CONFIG_DIR=")));
});

test("without Claude on this computer: a sentence, and the session stays open for later", async () => {
  make("early");
  const path = process.env.PATH;
  process.env.PATH = join(home, "empty");
  let done;
  try { done = await plan("early", process.pid, { accounts, settings: fakeSettings, limits: fakeLimits() }); } finally { process.env.PATH = path; }
  assert.equal(done.ok, false);
  assert.match(done.text, /Claude Code was not found.*\n.*gopilot doctor/);
  assert.deepEqual([getSession("early").want, isRunning("early")], ["open", false]);
});

test("which conversation: continue, start again, or stop and say so", async () => {
  const rec = make("talk", { turns: 3 });
  let done = await planned("talk");
  assert.equal(done.ok, false);
  assert.match(done.text, /conversation of "talk" was not found/);
  accounts.addConversation(rec.conversation, '{"type":"custom-title","customTitle":"talk"}\n');
  assert.equal(hasConversation(accounts.projectsDir, rec.conversation), false, "a file with only a title cannot be continued");
  accounts.addConversation(rec.conversation, `{"type":"mode"}\n${" ".repeat(1024 * 1024 - 8)}{"type":"user"}\n`);
  updateSession("talk", () => ({ turn: "busy" }));
  done = await planned("talk");
  assert.ok(done.command.join(" ").includes(`claude --resume ${rec.conversation}`));
  assert.equal(getSession("talk").cutOff, true, "it was in the middle of an answer");
  updateSession("talk", () => ({ turn: "idle", cutOff: false }));
  await planned("talk");
  assert.equal(getSession("talk").cutOff, false);
});

test("a file without a message: Claude refuses its id, so the session starts with a new one", async () => {
  for (const name of ["cleared", "early-kill"]) {
    const rec = make(name);
    accounts.addConversation(rec.conversation, '{"type":"mode","mode":"normal"}\n');
    const done = await planned(name);
    const id = getSession(name).conversation;
    assert.notEqual(id, rec.conversation, name);
    assert.ok(done.command.join(" ").includes(`claude --session-id ${id}`), name);
  }
  const rec = make("no-file");
  await planned("no-file");
  assert.equal(getSession("no-file").conversation, rec.conversation, "without a file the id is still free");
});

test("folder gone, account gone, closed or unknown: a sentence, no command", async () => {
  make("moved", { project: join(home, "gone") });
  make("orphan", { account: "old" });
  make("shut", { want: "closed" });
  for (const [name, words] of [["moved", /not there any more.*\n.*gopilot open moved --folder/], ["orphan", /account "old".*\n.*gopilot move orphan/], ["shut", /is closed/], ["nobody", /no session called/]]) {
    const done = await plan(name, process.pid, { ...parts, limits: fakeLimits() });
    assert.equal(done.ok, false, name);
    assert.match(done.text, words);
    assert.equal(isRunning(name), false, `${name}: the lock is given back`);
  }
});

test("the same conversation never opens twice", async () => {
  make("twice");
  const [a, b] = await Promise.all([1, 2].map(() => plan("twice", process.pid, { ...parts, limits: fakeLimits() })));
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.match((a.ok ? b : a).text, /already open in another window/);
  await endedMain(["twice", "0", String(process.pid)]);
  assert.equal(isRunning("twice"), false);
});

test("closing it while it starts wins", async () => {
  make("late");
  const settings = { ...fakeSettings, renderSettings: () => { updateSession("late", () => ({ want: "closed" })); return "/s"; } };
  const done = await plan("late", process.pid, { ...parts, limits: fakeLimits(), settings });
  assert.equal(done.ok, false);
  assert.match(done.text, /closed while it was starting/);
  assert.equal(isRunning("late"), false);
});

test("no exit code closes a session, and the end is told in plain words", async () => {
  const started = { startedAt: "2026-01-01T00:00:00.000Z" };
  for (const [code, want] of [[0, "open"], [137, "open"], [143, "open"], [129, "open"], [1, "open"]]) {
    make(`end-${code}`, started);
    await endedMain([`end-${code}`, String(code)]);
    const rec = getSession(`end-${code}`);
    assert.equal(rec.want, want, `code ${code}`);
    assert.equal(rec.lastEnd.exit, code);
  }
  const rec = { name: "x", want: "open", startedAt: null };
  assert.match(endText(rec, 1), /before "x" had started/);
  assert.match(endText({ ...rec, ...started }, 137), /memory.*\n.*sessionMemoryMB/);
});

test("what the login check ignores is also removed for the session", async (t) => {
  const file = resolve(import.meta.dirname, "../accounts/claude.mjs");
  if (!existsSync(file)) return t.skip("the accounts part is not here yet");
  const { LOGIN_OVERRIDES } = await import(pathToFileURL(file).href);
  assert.deepEqual(LOGIN_OVERRIDES.filter((name) => !REMOVED.includes(name)), []);
});

test("a window stopped from outside reports it, even when its program ends cleanly", { skip: process.platform === "win32" && "the script runs on Linux and macOS" }, async () => {
  for (const signal of ["SIGTERM", "SIGHUP"]) {
    const root = join(home, `stop-${signal}`), ready = join(root, "ready"), log = join(root, "log");
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, "bin"), { recursive: true });
    copyFileSync(resolve(import.meta.dirname, "../../scripts/gopilot-pane.sh"), join(root, "scripts/gopilot-pane.sh"));
    // Stands for bin/gopilot.mjs: plans a program that takes the signal and ends with 0.
    const polite = `process.on("${signal}", () => process.exit(0)); require("fs").writeFileSync(${JSON.stringify(ready)}, ""); setTimeout(() => process.exit(9), 20000);`;
    writeFileSync(join(root, "bin/gopilot.mjs"), `
      import { appendFileSync } from "node:fs";
      const [word, , code] = process.argv.slice(2);
      if (word === "_plan") process.stdout.write(["ok", ${JSON.stringify(root)}, process.execPath, "-e", ${JSON.stringify(polite)}].map((p) => p + "\\0").join(""));
      else appendFileSync(${JSON.stringify(log)}, code);`);
    // Its own group, like in a window: both the script and the program get the signal.
    const child = spawn("bash", [join(root, "scripts/gopilot-pane.sh"), "shop"], { detached: true, stdio: "ignore" });
    const ended = new Promise((done) => child.on("close", done));
    for (let i = 0; i < 200 && !existsSync(ready); i += 1) await new Promise((done) => setTimeout(done, 50));
    process.kill(-child.pid, signal);
    assert.equal(await ended, 143, signal);
    assert.equal(readFileSync(log, "utf8"), "143", signal);
  }
});

test("the window script with its program is at work, without it is not", { skip: process.platform === "win32" && "sessions run on Linux and macOS" }, async () => {
  // Stands for scripts/gopilot-pane.sh: a shell that runs one program and then lives on.
  const child = spawn("bash", ["-c", 'sleep 1; node -e "setTimeout(() => {}, 1500)" -- --name shop --settings x; exec 3>&1; read -r _ || true; sleep 5'], { stdio: ["pipe", "ignore", "ignore"] });
  const seen = async (name, wanted) => {
    for (let i = 0; i < 60; i += 1) { if (atWork(name, child.pid) === wanted) return true; await new Promise((done) => setTimeout(done, 50)); }
    return false;
  };
  try {
    assert.equal(atWork("shop", child.pid), false, "nothing of the session runs yet");
    assert.ok(await seen("shop", true));
    assert.equal(atWork("sho", child.pid), false, "only the whole name counts");
    assert.ok(await seen("shop", false), "the program is gone, the shell is not");
    assert.equal(child.exitCode, null);
  } finally { child.kill("SIGKILL"); }
});

test("the window script passes every word unchanged and reports the end", { skip: process.platform === "win32" && "the script runs on Linux and macOS" }, () => {
  const root = join(home, "Go pilot's copy");
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(resolve(import.meta.dirname, "../../scripts/gopilot-pane.sh"), join(root, "scripts/gopilot-pane.sh"));
  // Stands for bin/gopilot.mjs: plans a program that shows its words and folder.
  const show = "require('fs').writeFileSync(process.env.OUT, JSON.stringify([process.cwd(), ...process.argv.slice(1)])); process.exit(7)";
  writeFileSync(join(root, "bin/gopilot.mjs"), `
    import { appendFileSync } from "node:fs";
    const [word, ...rest] = process.argv.slice(2);
    if (word === "_plan") process.stdout.write((process.env.REFUSE ? [process.env.REFUSE] : ["ok", process.env.DIR, process.execPath, "-e", ${JSON.stringify(show)}, "a b", "$(touch x)", "it's & \\n", ""]).map((p) => p + "\\0").join(""));
    else appendFileSync(process.env.LOG, [word, ...rest.slice(0, 2)].join(" ") + "\\n");`);
  const env = { ...process.env, DIR: project, OUT: join(home, "out"), LOG: join(home, "log") };
  const run = (more = {}) => spawnSync("bash", [join(root, "scripts/gopilot-pane.sh"), "shop"], { env: { ...env, ...more }, encoding: "utf8" });
  let done = run();
  assert.equal(done.status, 7, done.stderr);
  const [cwd, ...words] = JSON.parse(readFileSync(join(home, "out"), "utf8"));
  assert.ok(cwd.endsWith("My Shop & 'co' $HOME"), cwd);
  assert.deepEqual(words, ["a b", "$(touch x)", "it's & \n", ""]);
  assert.equal(readFileSync(join(home, "log"), "utf8"), "_ended shop 7\n");
  done = run({ REFUSE: "The folder is gone." });
  assert.equal(done.status, 4);
  assert.match(done.stdout, /The folder is gone\./);
});
