import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { copyFiles, importAvailable, main } from "./import.mjs";

const SECRET = "dummy-secret-PLANTED";
const posix = process.platform !== "win32";
const homes = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

// `windows` stands for the owner's Windows user folder, `linux` for the WSL home.
function setup(files) {
  const base = mkdtempSync(join(tmpdir(), "gopilot import & "));
  homes.push(base);
  const windows = join(base, "Win User"), linux = join(base, "linux");
  const put = (root, path, text = path) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  mkdirSync(linux);
  mkdirSync(windows);
  for (const [path, text] of Object.entries(files)) put(windows, join(".claude", path), text);
  return { base, windows, linux, put, source: join(windows, ".claude"), target: join(linux, ".claude"), there: (path) => existsSync(join(linux, ".claude", path)) };
}

async function run(place, typed, argv = []) {
  let text = "";
  const out = { write: (chunk) => { text += chunk; } };
  const stdin = new PassThrough();
  stdin.end(typed);
  const code = await main(argv, { stdin, stdout: out, stderr: out, env: { HOME: place.linux }, windowsHome: place.windows });
  return { code, text };
}

const NORMAL = { "skills/my skill/SKILL.md": "skill", "skills/my skill/run.sh": "#!/bin/sh\necho hi\n", "agents/a.md": "agent", "commands/c.md": "command", "CLAUDE.md": "memory" };

test("copies the four parts after a yes, and only then", async () => {
  const place = setup(NORMAL);
  const env = { HOME: place.linux };
  assert.equal(importAvailable({ env, windowsHome: place.windows }), place.source);
  const no = await run(place, "no\n");
  assert.equal(no.code, 0);
  assert.equal((await run(place, "")).code, 0); // nobody answers
  assert.equal(existsSync(place.target), false);

  const yes = await run(place, "yes\n");
  assert.equal(yes.code, 0, yes.text);
  for (const [path, text] of Object.entries(NORMAL)) assert.equal(readFileSync(join(place.target, path), "utf8"), text);
  assert.match(yes.text, /skills: 2 files/);
  assert.match(yes.text, /Copied 5 files/);
  assert.match(yes.text, /Not copied: plugins, MCP servers, hooks, settings and logins/);
  assert.equal(importAvailable({ env, windowsHome: place.windows }), null);
  assert.match((await run(place, "yes\n")).text, /Nothing to copy/);
});

test("the import is offered for each part on its own, a plain file included", () => {
  for (const path of ["agents/a.md", "commands/c.md", "skills/s/SKILL.md", "CLAUDE.md"]) {
    const place = setup({ [path]: "x" });
    assert.equal(importAvailable({ env: { HOME: place.linux }, windowsHome: place.windows }), place.source, path);
  }
  const plugin = setup({ "skills/p/.claude-plugin/plugin.json": "{}", "agents/.env": "x" });
  assert.equal(importAvailable({ env: { HOME: plugin.linux }, windowsHome: plugin.windows }), null);
});

test("never settings, logins, hooks, plugins or keys, wherever they are", async () => {
  const place = setup({
    ...NORMAL,
    ".credentials.json": SECRET, ".claude.json": SECRET, "settings.json": SECRET, "settings.local.json": SECRET,
    "hooks/h.sh": SECRET, "plugins/p/x": SECRET, "projects/a/b.jsonl": SECRET, "history.jsonl": SECRET,
    "skills/my skill/.env": SECRET, "skills/my skill/.env.local": SECRET, "skills/my skill/credentials.json": SECRET,
    "skills/my skill/deep/.credentials.json": SECRET, "skills/my skill/key.pem": SECRET, "skills/my skill/settings.json": SECRET,
    "skills/my skill/node_modules/x/index.js": SECRET, "skills/my skill/.git/config": SECRET,
    "skills/plug/.claude-plugin/plugin.json": SECRET, "skills/plug/SKILL.md": SECRET,
    "skills/hooked/hooks/hooks.json": SECRET, "skills/hooked/SKILL.md": SECRET,
    "skills/my skill/.env.example": "KEY=",
  });
  const { code, text } = await run(place, "yes\n");
  assert.equal(code, 0, text);
  const copied = copyFiles(place.target, join(place.base, "count"));
  assert.equal(copied.copied, 6); // the normal five and .env.example
  assert.ok(place.there("skills/my skill/.env.example"));
  for (const path of ["settings.json", ".credentials.json", ".claude.json", "hooks", "plugins", "projects", "skills/plug", "skills/hooked", "skills/my skill/.env", "skills/my skill/node_modules"]) assert.equal(place.there(path), false, path);
  assert.ok(!text.includes(SECRET));
  assert.match(text, /Left out: 2 items that start programs by themselves/);
});

test("key files of other programs and skills that start programs by themselves stay on Windows", async () => {
  const keys = [".git-credentials", "prod.env", "service-account.json", "google-credentials.json", "client_secret_1.json", "secrets.json", "token.json", ".pypirc", ".mcp.json", "x.ppk"];
  const wanted = ["design-tokens.json", "environment.md", "secret-santa.md"];
  const header = (line) => `---\r\nname: x\r\n${line}\r\n---\r\ntext`;
  const place = setup({
    "skills/s/SKILL.md": header("description: about hooks: nothing runs"), "agents/plain.md": "hooks: only a word in the text",
    ...Object.fromEntries(keys.map((name) => [`skills/s/${name}`, SECRET])),
    ...Object.fromEntries(wanted.map((name) => [`skills/s/${name}`, "wanted"])),
    "skills/auto/SKILL.md": header("hooks:\r\n  PreToolUse: []"), "skills/auto/notes.md": "x",
    "agents/runs.md": header("hooks:\r\n  Stop: []"), "agents/server.md": header("mcpServers:\r\n  a: {}"), "commands/runs.md": header('"hooks": {}'),
  });
  const { code, text } = await run(place, "yes\n");
  assert.equal(code, 0, text);
  for (const name of keys) assert.equal(place.there(`skills/s/${name}`), false, name);
  for (const name of wanted) assert.ok(place.there(`skills/s/${name}`), name);
  for (const path of ["skills/s/SKILL.md", "agents/plain.md"]) assert.ok(place.there(path), path);
  for (const path of ["skills/auto", "agents/runs.md", "agents/server.md", "commands/runs.md"]) assert.equal(place.there(path), false, path);
  assert.match(text, /Left out: 10 files that may hold settings or a password/);
  assert.match(text, /Left out: 4 items that start programs by themselves/);
  assert.equal(importAvailable({ env: { HOME: place.linux }, windowsHome: place.windows }), null, "nothing left to offer");
});

test("an existing Linux file is never changed", async () => {
  const place = setup(NORMAL);
  place.put(place.target, "CLAUDE.md", "mine");
  place.put(place.target, "skills/my skill/SKILL.md", "mine too");
  const { text } = await run(place, "yes\n");
  assert.equal(readFileSync(join(place.target, "CLAUDE.md"), "utf8"), "mine");
  assert.equal(readFileSync(join(place.target, "skills/my skill/SKILL.md"), "utf8"), "mine too");
  assert.ok(place.there("skills/my skill/run.sh"));
  assert.match(text, /Copied 3 files\. Kept 2 files/);
  assert.match(text, /Linux already had a CLAUDE\.md/);
});

test("links are not followed, on either side", async () => {
  const place = setup(NORMAL);
  const outside = join(place.base, "outside");
  place.put(outside, "secret.txt", SECRET);
  symlinkSync(outside, join(place.source, "skills", "linked"), "junction");
  symlinkSync(outside, join(place.source, "skills", "my skill", "deep"), "junction");
  // the owner's own Linux "commands" is a link to another place
  mkdirSync(place.target);
  symlinkSync(outside, join(place.target, "commands"), "junction");
  if (posix) symlinkSync(join(outside, "secret.txt"), join(place.source, "agents", "file-link.md"));
  const { code, text } = await run(place, "yes\n");
  assert.equal(code, 0, text);
  assert.equal(place.there("skills/linked"), false);
  assert.equal(place.there("skills/my skill/deep"), false);
  assert.equal(place.there("agents/file-link.md"), false);
  assert.equal(existsSync(join(outside, "c.md")), false);
  assert.ok(lstatSync(join(place.target, "commands")).isSymbolicLink());
  assert.match(text, /Left out: \d links?/);
});

test("a source part that is itself a link is left out", async () => {
  const place = setup({ "CLAUDE.md": "memory" });
  const outside = join(place.base, "outside");
  place.put(outside, "SKILL.md", SECRET);
  symlinkSync(outside, join(place.source, "skills"), "junction");
  assert.equal((await run(place, "yes\n")).code, 0);
  assert.equal(place.there("skills"), false);
  assert.ok(place.there("CLAUDE.md"));
});

test("new files are private from the start, scripts can run", { skip: !posix && "Windows has no such modes" }, async () => {
  const place = setup(NORMAL);
  const old = process.umask(0);
  try {
    await run(place, "yes\n");
  } finally {
    process.umask(old);
  }
  const mode = (path) => statSync(join(place.target, path)).mode & 0o777;
  assert.equal(mode("."), 0o700);
  assert.equal(mode("skills/my skill"), 0o700);
  assert.equal(mode("skills/my skill/SKILL.md"), 0o600);
  assert.equal(mode("skills/my skill/run.sh"), 0o700);
  assert.doesNotMatch(readFileSync(new URL("./import.mjs", import.meta.url), "utf8"), /chmod/);
});

test("without a Windows folder: a plain answer", async () => {
  const place = setup({});
  assert.equal((await run(place, "")).code, 3);
  assert.equal(importAvailable({ env: { HOME: place.linux }, windowsHome: place.windows }), null);
  assert.equal(importAvailable({ env: { HOME: place.linux }, windowsHome: null }), null);
  assert.equal((await run(place, "", ["--force"])).code, 2);
});
