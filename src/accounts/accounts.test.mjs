import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough } from "node:stream";
import { accountWarnings, changeAccount, daysLeft, ensureFolder, listAccounts as realList, removeFolder, resolveAccount } from "./accounts.mjs";
import { LOGIN_OVERRIDES, claudeEnv, loginStatus } from "./claude.mjs";
import { main } from "./cli.mjs";
import { entryAt, gopilotPaths } from "./paths.mjs";

// Made-up values. If one of them shows up anywhere it should not, a test fails.
const TOKEN = "dummy-token-PLANTED-0001";
const MAIN_TOKEN = "dummy-token-PLANTED-MAIN";
const EMAIL = "planted.person@example.invalid";
const posix = process.platform !== "win32";

// Never asks a real Claude about main.
const listAccounts = (env, status = () => ({ loggedIn: false })) => realList(env, status);
const homes = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

function newHome() {
  const home = mkdtempSync(join(tmpdir(), "gopilot accounts & "));
  homes.push(home);
  return { HOME: home, PATH: process.env.PATH };
}
const dirOf = (env, name) => join(gopilotPaths(env).accountsDir, name);
const settingsOf = (env, name) => join(dirOf(env, name), "settings.json");
const mode = (path) => statSync(path).mode & 0o777;

// Stands for Claude Code: signed in when the settings file is valid and has a
// token that is one word. Its real answer holds an email, so this one does too.
function fakeClaude(over = {}) {
  return {
    claudeVersion: () => ({ missing: false, version: "2.1.358" }),
    claudeLogin: () => true,
    loginStatus: (dir) => {
      try {
        const token = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).env?.CLAUDE_CODE_OAUTH_TOKEN ?? "browser";
        return { checked: true, loggedIn: /^\S+$/.test(token), authMethod: "oauth_token" };
      } catch {
        return { checked: true, loggedIn: false, authMethod: null };
      }
    },
    ...over,
  };
}

// Runs the command. `steps` are typed one by one, each after its action.
async function run(env, argv, steps = [], options = {}) {
  const stdin = new PassThrough();
  let text = "";
  const waiting = [...steps];
  const output = { write(chunk) {
    text += chunk;
    if (/\((?:or type q[^)]*)\) $|yes or no: $/.test(text)) {
      const step = waiting.shift();
      if (step === undefined) stdin.end();
      else { step.does?.(); stdin.write(`${step.types ?? ""}\n`); }
    }
    return true;
  } };
  const code = await main(argv, { stdin, stdout: output, stderr: output, env, claude: fakeClaude(), notepad: () => false, wsl: true, ...options });
  return { code, text };
}

const paste = (env, name, token = TOKEN) => ({ does: () => {
  const file = settingsOf(env, name);
  writeFileSync(file, readFileSync(file, "utf8").replace("PASTE-HERE", token));
} });

function filesUnder(dir, skip, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (path === skip) continue;
    if (entry.isDirectory()) filesUnder(path, skip, out);
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

test("a path below a plain file is nothing, not an error", () => {
  const { HOME } = newHome();
  writeFileSync(join(HOME, "file"), "x");
  assert.equal(entryAt(join(HOME, "file", "below")), undefined);
  assert.equal(entryAt(join(HOME, "missing")), undefined);
  assert.ok(entryAt(join(HOME, "file")).isFile());
});

test("without accounts, main is used with its variable unset", () => {
  const env = newHome();
  assert.deepEqual(resolveAccount(undefined, env), { name: "main", configDir: null, projectsDir: join(env.HOME, ".claude", "projects") });
  assert.deepEqual(listAccounts(env), []);
  mkdirSync(join(env.HOME, ".claude"));
  writeFileSync(join(env.HOME, ".claude", ".credentials.json"), "not opened");
  assert.deepEqual(listAccounts(env).map((a) => [a.name, a.signedIn, a.default]), [["main", true, true]]);
});

test("main also counts as signed in when only Claude knows it", () => {
  const env = newHome();
  mkdirSync(join(env.HOME, ".claude"));
  writeFileSync(join(env.HOME, ".claude", "settings.json"), "{}");
  assert.deepEqual(listAccounts(env, () => ({ loggedIn: true })).map((a) => a.name), ["main"]);
  assert.deepEqual(listAccounts(env), []);
});

test("add makes a private folder, checks the login, and becomes the default", async () => {
  const env = newHome();
  const { code, text } = await run(env, ["add", "work"], [paste(env, "work")]);
  assert.equal(code, 0, text);
  const dir = dirOf(env, "work");
  assert.deepEqual(resolveAccount(undefined, env), { name: "work", configDir: dir, projectsDir: join(dir, "projects") });
  assert.equal(readFileSync(join(dir, "CLAUDE.md"), "utf8"), "@~/.claude/CLAUDE.md\n");
  for (const folder of ["projects", "skills", "agents", "commands"]) {
    assert.ok(lstatSync(join(dir, folder)).isSymbolicLink(), folder);
    writeFileSync(join(dir, folder, "probe"), "x");
    assert.ok(existsSync(join(env.HOME, ".claude", folder, "probe")), folder);
  }
  const list = JSON.parse(readFileSync(gopilotPaths(env).accountsFile, "utf8"));
  assert.deepEqual(list, { v: 1, default: "work", accounts: [{ name: "work", kind: "year", addedOn: new Date().toISOString().slice(0, 10) }] });
  assert.match(text, /claude setup-token/);
  assert.match(text, /cannot use the claude\.ai connectors/);
});

test("folders are 700 and files 600 from the moment they are made", { skip: !posix && "Windows has no such modes" }, () => {
  const env = newHome();
  const old = process.umask(0);
  try {
    ensureFolder("work", "year", env);
    changeAccount("work", { kind: "year" }, env);
  } finally {
    process.umask(old);
  }
  const { accountsDir, accountsFile, configDir } = gopilotPaths(env);
  for (const dir of [accountsDir, dirOf(env, "work"), configDir]) assert.equal(mode(dir), 0o700, dir);
  for (const file of [settingsOf(env, "work"), join(dirOf(env, "work"), "CLAUDE.md"), accountsFile]) assert.equal(mode(file), 0o600, file);
  const source = readFileSync(new URL("./accounts.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /chmod/);
});

test("only harmless settings are copied from main", () => {
  const env = newHome();
  mkdirSync(join(env.HOME, ".claude"));
  writeFileSync(join(env.HOME, ".claude", "settings.json"), JSON.stringify({
    env: { CLAUDE_CODE_OAUTH_TOKEN: MAIN_TOKEN }, apiKeyHelper: `echo ${MAIN_TOKEN}`, model: "opus", language: "en", other: MAIN_TOKEN,
    permissions: { allow: ["Bash(ls:*)"] },
  }));
  ensureFolder("work", "year", env);
  ensureFolder("home", "normal", env);
  const work = JSON.parse(readFileSync(settingsOf(env, "work"), "utf8"));
  assert.deepEqual(work, { env: { CLAUDE_CODE_OAUTH_TOKEN: "PASTE-HERE" }, model: "opus", permissions: { allow: ["Bash(ls:*)"] }, language: "en" });
  assert.equal("env" in JSON.parse(readFileSync(settingsOf(env, "home"), "utf8")), false);
});

test("a token or an email reaches no output and no file outside the account folder", async () => {
  const env = newHome();
  mkdirSync(join(env.HOME, ".claude"));
  // main's settings are broken in a way that makes JSON.parse quote them
  writeFileSync(join(env.HOME, ".claude", "settings.json"), `${MAIN_TOKEN} ${EMAIL}`);
  const outputs = [];
  const say = async (...args) => { const r = await run(env, ...args); outputs.push(r.text); return r; };
  await say(["add", "work"], [paste(env, "work", `${TOKEN} broken`), { does: () => writeFileSync(settingsOf(env, "work"), `{"env": ${TOKEN}`) }, { does: () => writeFileSync(settingsOf(env, "work"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } })) }]);
  await say(["add", "wrongplace"], [{ types: TOKEN }, { types: "q" }]);
  assert.match(outputs.at(-1), /Do not paste it in this window/);
  await say(["add", EMAIL]);
  await say(["add", "work", TOKEN]);
  await say(["add", "home", `--${TOKEN}`]);
  await say([TOKEN]);
  await say(["signin", TOKEN]);
  await say(["default", EMAIL]);
  await say(["list"]);
  const listFile = gopilotPaths(env).accountsFile;
  const good = readFileSync(listFile, "utf8");
  writeFileSync(listFile, `${TOKEN} ${EMAIL}`);
  assert.equal((await say(["list"])).code, 1);
  assert.equal((await say(["add", "home"])).code, 1);
  outputs.push(...accountWarnings(env));
  assert.throws(() => resolveAccount("work", env), (error) => { outputs.push(String(error.stack)); return error.code === "NO_ACCOUNT"; });
  writeFileSync(listFile, good);
  for (const file of filesUnder(env.HOME, dirOf(env, "work"))) if (!file.endsWith(join(".claude", "settings.json"))) outputs.push(readFileSync(file, "utf8"));
  const everything = outputs.join("\n");
  assert.ok(everything.length > 2000);
  for (const secret of [TOKEN, MAIN_TOKEN, EMAIL]) assert.ok(!everything.includes(secret), "a planted value was shown or stored");
});

test("the real program's answer is reduced to two fields, also on errors", { skip: !posix && "the stand-in is a shell script" }, () => {
  const env = newHome();
  const bin = join(env.HOME, "bin");
  mkdirSync(bin);
  env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  // Stands for `claude auth status`; prints an email and the variables it was given.
  const stand = (body) => { writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "${EMAIL} ${TOKEN}" >&2\n${body}\n`); chmodSync(join(bin, "claude"), 0o755); };
  stand(`echo '{"loggedIn":true,"authMethod":"oauth_token","email":"${EMAIL}"}'`);
  assert.deepEqual(loginStatus(dirOf(env, "work"), { env }), { checked: true, loggedIn: true, authMethod: "oauth_token" });
  stand(`echo '{"loggedIn":true,"authMethod":"${EMAIL}"}'`);
  assert.equal(loginStatus(null, { env }).authMethod, null);
  stand(`echo '${EMAIL} is not json'; exit 1`);
  assert.deepEqual(loginStatus(null, { env }), { checked: false, loggedIn: false, authMethod: null });
  env.PATH = join(env.HOME, "nothing-here");
  assert.equal(loginStatus(null, { env }).checked, false);
});

test("Claude is started without anything that would win over the account's login", () => {
  const noisy = Object.fromEntries(LOGIN_OVERRIDES.map((name) => [name, "x"]));
  const work = claudeEnv("/a/work", { ...noisy, CLAUDE_CONFIG_DIR: "/other", KEEP: "1" });
  assert.deepEqual(work, { KEEP: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CONFIG_DIR: "/a/work" });
  assert.equal("CLAUDE_CONFIG_DIR" in claudeEnv(null, { CLAUDE_CONFIG_DIR: "/other" }), false);
});

test("a missing or broken token gets a clear next step, and signin finishes it later", async () => {
  const env = newHome();
  const first = await run(env, ["add", "work"], [{}, paste(env, "work", "two words"), { types: "q" }]);
  assert.equal(first.code, 4);
  assert.match(first.text, /no new token in the settings file yet/);
  assert.match(first.text, /quotation mark is missing, or the token has a line break/);
  assert.match(first.text, /To go on later: gopilot account signin work/);
  assert.equal(resolveAccount(undefined, env).name, "main");
  assert.equal(listAccounts(env)[0].signedIn, false);
  assert.match(accountWarnings(env)[0], /not signed in yet\. Run: gopilot account signin work/);

  // The owner corrects the file with no Go-pilot window open, then signs in.
  writeFileSync(settingsOf(env, "work"), JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } }));
  const later = await run(env, ["signin", "work"], [{}]);
  assert.equal(later.code, 0, later.text);
  assert.equal(resolveAccount(undefined, env).name, "work");
});

test("renewing accepts a token of the same length and refuses an unsaved file", async () => {
  const env = newHome();
  await run(env, ["add", "work"], [paste(env, "work")]);
  changeAccount("work", { addedOn: "2026-01-01" }, env);
  assert.equal((await run(env, ["signin", "work"], [{}, { types: "q" }])).code, 4);
  assert.equal(listAccounts(env)[0].addedOn, "2026-01-01");
  const file = settingsOf(env, "work");
  const renew = { does: () => { writeFileSync(file, readFileSync(file, "utf8").replace(TOKEN, TOKEN.toLowerCase())); utimesSync(file, 1, 1); } };
  assert.equal((await run(env, ["signin", "work"], [renew])).code, 0);
  assert.notEqual(listAccounts(env)[0].addedOn, "2026-01-01");
});

test("signin rebuilds a lost folder and asks for a new token", async () => {
  const env = newHome();
  await run(env, ["add", "work"], [paste(env, "work")]);
  rmSync(dirOf(env, "work"), { recursive: true });
  const stopped = await run(env, ["signin", "work"], [{}, { types: "q" }]);
  assert.equal(stopped.code, 4);
  assert.match(stopped.text, /Replace the words PASTE-HERE/);
  assert.equal(listAccounts(env)[0].signedIn, false);
  assert.equal((await run(env, ["signin", "work"], [paste(env, "work")])).code, 0);
  assert.equal(listAccounts(env)[0].signedIn, true);
});

test("the placeholder alone is never taken for a login", async () => {
  const env = newHome();
  const file = settingsOf(env, "work");
  const saveOnly = { does: () => { const text = readFileSync(file, "utf8"); writeFileSync(file, text); utimesSync(file, 1, 1); } };
  assert.equal((await run(env, ["add", "work"], [saveOnly])).code, 4);
  assert.equal((await run(env, ["signin", "work"], [{}, { types: "q" }])).code, 4);
  assert.equal(listAccounts(env)[0].signedIn, false);
});

test("--normal uses Claude's own login and stores no token variable", async () => {
  const env = newHome();
  let folder;
  const ok = await run(env, ["add", "home", "--normal"], [], { claude: fakeClaude({ claudeLogin: (dir) => { folder = dir; return true; } }) });
  assert.equal(ok.code, 0, ok.text);
  assert.equal(folder, dirOf(env, "home"));
  assert.match(ok.text, /about 30 days/);
  const cancelled = await run(env, ["add", "other", "--normal"], [], { claude: fakeClaude({ claudeLogin: () => false }) });
  assert.equal(cancelled.code, 4);
  assert.match(cancelled.text, /To try again: gopilot account signin other/);
});

test("Claude missing: a plain message and nothing created", async () => {
  const env = newHome();
  const { code, text } = await run(env, ["add", "work"], [], { claude: fakeClaude({ claudeVersion: () => ({ missing: true, version: null }) }) });
  assert.equal(code, 1);
  assert.match(text, /Claude Code is not installed/);
  assert.equal(existsSync(gopilotPaths(env).accountsFile), false);
});

test("names that are not simple words are refused, unknown ones are not found", async () => {
  const env = newHome();
  for (const name of ["../x", "Work", "a/b", "1a", "a".repeat(21), ""]) {
    assert.equal((await run(env, ["add", name])).code, 2, name);
    assert.throws(() => resolveAccount(name, env), { code: "NO_ACCOUNT" });
  }
  assert.equal((await run(env, ["add"])).code, 2);
  assert.equal((await run(env, [])).code, 2);
  assert.equal((await run(env, ["remove", "nobody"])).code, 3);
  assert.equal((await run(env, ["signin", "nobody"])).code, 3);
  assert.equal((await run(env, ["--help"])).code, 0);
});

test("the default can be changed, and follows a removal", async () => {
  const env = newHome();
  await run(env, ["add", "work"], [paste(env, "work")]);
  const second = await run(env, ["add", "home"], [paste(env, "home")]);
  assert.match(second.text, /still use "work"\. To change that: gopilot account default home/);
  assert.equal((await run(env, ["default", "home"])).code, 0);
  assert.equal(resolveAccount(undefined, env).name, "home");
  assert.equal((await run(env, ["remove", "home"], [{ types: "yes" }])).code, 0);
  assert.equal(resolveAccount(undefined, env).name, "work");
  assert.throws(() => resolveAccount("home", env), { code: "NO_ACCOUNT" });
});

test("remove deletes the login and keeps every shared file", async () => {
  const env = newHome();
  await run(env, ["add", "work"], [paste(env, "work")]);
  const conversation = join(env.HOME, ".claude", "projects", "one.jsonl");
  writeFileSync(conversation, "keep me");
  const elsewhere = join(env.HOME, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "file"), "keep me");
  mkdirSync(join(dirOf(env, "work"), "plugins"));
  symlinkSync(elsewhere, join(dirOf(env, "work"), "plugins", "link"), "junction");

  assert.equal((await run(env, ["remove", "work"], [{ types: "no" }])).code, 0);
  assert.ok(existsSync(settingsOf(env, "work")));
  assert.equal((await run(env, ["remove", "work"], [])).code, 0); // nobody answers: also no
  assert.ok(existsSync(settingsOf(env, "work")));

  assert.equal((await run(env, ["remove", "work"], [{ types: "yes" }])).code, 0);
  assert.equal(existsSync(dirOf(env, "work")), false);
  assert.equal(readFileSync(conversation, "utf8"), "keep me");
  assert.equal(readFileSync(join(elsewhere, "file"), "utf8"), "keep me");
});

test("remove refuses main, an account in use, and a folder with the only copy", async () => {
  const env = newHome();
  await run(env, ["add", "work"], [paste(env, "work")]);
  assert.equal((await run(env, ["remove", "main"])).code, 1);

  const { sessionsDir } = gopilotPaths(env);
  mkdirSync(sessionsDir, { recursive: true });
  const record = (want) => writeFileSync(join(sessionsDir, "shop.json"), JSON.stringify({ v: 1, name: "shop", account: "work", want }));
  record("open");
  const busy = await run(env, ["remove", "work"], [{ types: "yes" }]);
  assert.equal(busy.code, 1);
  assert.match(busy.text, /in use by: shop/);
  record("closed");

  const projects = join(dirOf(env, "work"), "projects");
  rmSync(projects, { recursive: true });
  mkdirSync(projects);
  writeFileSync(join(projects, "only-copy.jsonl"), "x");
  const only = await run(env, ["remove", "work"], [{ types: "yes" }]);
  assert.equal(only.code, 1);
  assert.match(only.text, /exist nowhere else/);
  assert.ok(existsSync(join(projects, "only-copy.jsonl")) && existsSync(settingsOf(env, "work")));
});

test("an account folder that is itself a link only loses the link", () => {
  const env = newHome();
  const real = join(env.HOME, ".claude");
  mkdirSync(join(real, "projects"), { recursive: true });
  writeFileSync(join(real, "projects", "one.jsonl"), "keep me");
  mkdirSync(gopilotPaths(env).accountsDir, { recursive: true });
  symlinkSync(real, dirOf(env, "work"), "junction");
  removeFolder("work", env);
  assert.equal(existsSync(dirOf(env, "work")), false);
  assert.ok(existsSync(join(real, "projects", "one.jsonl")));

  // the folder above it is the link
  rmSync(gopilotPaths(env).accountsDir, { recursive: true });
  mkdirSync(join(real, "work"));
  writeFileSync(join(real, "work", "file"), "keep me");
  symlinkSync(real, gopilotPaths(env).accountsDir, "junction");
  assert.throws(() => removeFolder("work", env), /part of your main Claude folder/);
  assert.ok(existsSync(join(real, "work", "file")));
});

test("a year login warns 30 days before it ends", () => {
  const env = newHome();
  ensureFolder("work", "year", env);
  changeAccount("work", { kind: "year", addedOn: "2026-01-01" }, env);
  const at = (text) => Date.parse(text);
  assert.equal(daysLeft({ kind: "year", addedOn: "2026-01-01" }, at("2026-01-01")), 365);
  assert.deepEqual(accountWarnings(env, at("2026-11-30")), []);
  assert.match(accountWarnings(env, at("2026-12-02"))[0], /ends in 30 days\. Run: gopilot account signin work/);
  assert.match(accountWarnings(env, at("2027-01-02"))[0], /has ended/);
  renameSync(dirOf(env, "work"), join(env.HOME, "gone"));
  assert.match(accountWarnings(env)[0], /is missing/);
  assert.throws(() => resolveAccount("work", env), { code: "NO_ACCOUNT" });
});
