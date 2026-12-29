import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownHome } from "../sessions/testing.mjs";
import { render, widthOf } from "./view.mjs";

ownHome();
const { createHome } = await import("./home.mjs");
const { sessionsDir } = await import("../sessions/paths.mjs");
const row = (name, state = "idle", text = state) => ({ name, state, text, account: "work" });
const base = { memory: { totalMB: 7987, availableMB: 7066 }, notes: [], rows: [] };

test("no, one, twelve and forty sessions fit at every size, with the keys in view", () => {
  for (const count of [0, 1, 12, 40]) for (const [width, height] of [[80, 24], [40, 24], [24, 20], [200, 60], [80, 14]]) {
    const rows = Array.from({ length: count }, (_, i) => row(`a-long-project-name-number-${i}`, "cutoff", 'was cut off: open it and say "continue"'));
    const lines = render({ ...base, rows, notes: ["The login of work ends in 20 days."], message: "Done." }, { width, height });
    const where = `${count} sessions at ${width}x${height}`;
    assert.ok(lines.length < height, where);
    for (const line of lines) assert.ok(widthOf(line) <= width, `${where}: ${line}`);
    assert.match(lines.join(" "), /n new.*o open.*c close.*\? help/, where);
  }
  assert.match(render(base).join("\n"), /No sessions yet\. Press n/);
  assert.match(render({ ...base, noAccount: true }).join("\n"), /Sign in to Claude first: press a/);
  assert.match(render(base)[0], /Linux memory: 6\.9 of 7\.8 GB free/);
  const many = render({ ...base, rows: Array.from({ length: 40 }, (_, i) => row(`p${i}`)) }).join("\n");
  assert.match(many, /and \d+ more: gopilot list/);
});

test("meaning never depends on colour, and text from files cannot steer the terminal", () => {
  const rows = [row("a", "asking", "needs you"), row("b", "busy", "working"), { ...row("c"), account: "x\x1b[2J\x07" }];
  const plain = render({ ...base, rows, message: "bad \x1b]0;title\x07 text" }, { colour: false }).join("\n");
  assert.doesNotMatch(plain, /[\x00-\x09\x0b-\x1f\x7f]/);
  assert.match(plain, /^!1 {2}a .*needs you$/m);
  assert.match(plain, /^ 2 {2}b .*working$/m);
  assert.equal(render({ ...base, rows: rows.slice(0, 2) }, { colour: true }).join("\n").replace(/\x1b\[\d+m/g, ""), render({ ...base, rows: rows.slice(0, 2) }).join("\n"));
});

test("the help names the import key while there is something to copy", () => {
  const help = (canImport) => render({ ...base, rows: [row("shop", "idle", "ready")], help: true, canImport }).join("\n");
  assert.match(help(true), /Press i to copy your skills/);
  assert.doesNotMatch(help(false), /Press i /);
  assert.match(help(true), /Press any key to go back/);
});

test("a narrow window keeps the part that says what to do", () => {
  const rows = [row("my-shop-co", "cutoff", 'was cut off: open it and say "continue"')];
  assert.match(render({ ...base, rows }, { width: 54 }).join("\n"), /was cut off|say "continue"/);
  assert.match(render({ ...base, rows }, { width: 40 }).join("\n"), /cut off: say "continue"/);
});

test("Windows is mentioned only when it is short", () => {
  assert.doesNotMatch(render({ ...base, windows: { diskFreeGB: 40, commitFreeGB: 9 } }).join("\n"), /Windows/);
  assert.match(render({ ...base, windows: { diskFreeGB: 1.7, commitFreeGB: 9 } }).join("\n"), /short of disk space: 1\.7 GB/);
  assert.match(render({ ...base, windows: { diskFreeGB: 40, commitFreeGB: 2 } }).join("\n"), /short of memory/);
});

function screen(rows, { names = ["work"], result = { code: 0, text: "ok" } } = {}) {
  const ran = [], opened = [];
  let left = 0;
  const home = createHome({
    list: () => ({ sessions: rows, broken: [] }), accountNames: () => names,
    run: async (args) => { ran.push(args); return result; }, interactive: async (what) => { opened.push(what); }, leave: () => { left += 1; },
  });
  home.refresh();
  return { ...home, ran, opened, left: () => left, press: async (...keys) => { for (const key of keys) await home.input(key); } };
}

test("every key does what its label says", async () => {
  let s = screen([row("one"), row("two")], { names: ["work", "main"] });
  await s.press("2"); await s.press("o", "1", "\r"); await s.press("c", "2\r"); await s.press("m", "1", "\r", "main", "\r");
  assert.deepEqual(s.ran, [["open", "two"], ["open", "one"], ["close", "two"], ["move", "one", "main"]]);
  s = screen([row("one")]);
  await s.press("n", "C:\\My Shop & 'co'", "\r");
  assert.deepEqual(s.ran, [["new", "--", "C:\\My Shop & 'co'"]]);
  await s.press("a", "p", "?");
  assert.deepEqual(s.opened, ["accounts"]);
  assert.match(s.ran[1].join(" "), /gopilot-session\.sh pi$/);
  assert.equal(s.state.help, true);
  await s.press("x");
  assert.equal(s.state.help, false);
  await s.press("m");
  assert.match(s.state.message, /only one account/);
});

test("closing a session that is not finished asks first", async () => {
  for (const state of ["busy", "asking", "starting"]) {
    const s = screen([row("one", state)]);
    await s.press("c");
    assert.match(s.state.question.label, /not finished/);
    await s.press("\r"); assert.equal(s.ran.length, 0, "Enter alone is not a yes");
    await s.press("n", "\r"); assert.equal(s.ran.length, 0);
    await s.press("c", "y", "\r"); assert.deepEqual(s.ran, [["close", "one"]]);
  }
});

test("typing: corrections, Esc, wrong numbers, stray keys and a paste", async () => {
  const s = screen([row("one"), row("two")]);
  await s.press("o", "9", "\x7f", "\x1b[A", "2", "\r");
  assert.deepEqual(s.ran, [["open", "two"]]);
  await s.press("o", "7", "\r"); assert.match(s.state.message, /no session "7".*1 to 2/);
  await s.press("n", "/x", "\x1b"); assert.equal(s.state.question, null);
  await s.press("close everything", "\x1b[A", "z", "constructor"); assert.equal(s.ran.length, 1);
  await s.press("\x03"); assert.equal(s.left(), 0); assert.match(s.state.message, /keep running/);
  await s.press("\x03"); assert.equal(s.left(), 1);
});

test("numbers stay put while a question is open", async () => {
  const rows = [row("one"), row("two"), row("three")], s = screen(rows);
  await s.press("c");
  rows[0] = row("one", "closed"); s.refresh();
  await s.press("2", "\r");
  assert.deepEqual(s.ran, [["close", "two"]]);
});

test("a failed command shows its reason; without an account n explains the first step", async () => {
  const s = screen([row("one")], { result: { code: 1, text: "The folder is gone." } });
  await s.press("1"); assert.equal(s.state.message, "The folder is gone.");
  s.state.noAccount = true;
  await s.press("n"); assert.match(s.state.message, /Sign in to Claude first/);
});

test("the real screen survives a damaged record, a narrow window and no colour", () => {
  mkdirSync(sessionsDir(), { recursive: true });
  writeFileSync(join(sessionsDir(), "torn.json"), '{"v":1');
  const done = spawnSync(process.execPath, [resolve(import.meta.dirname, "../../bin/gopilot.mjs"), "home"], {
    encoding: "utf8", timeout: 60_000, env: { ...process.env, TERM: "dumb", COLUMNS: "30" },
  });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /Go-pilot/);
  assert.match(done.stdout, /cannot be read/);
  assert.doesNotMatch(done.stdout + done.stderr, /\x1b|at file:/);
});

test("an update that was cut off is on the screen until it is finished", () => {
  const screen = () => spawnSync(process.execPath, [resolve(import.meta.dirname, "../../bin/gopilot.mjs"), "home"], {
    encoding: "utf8", timeout: 60_000, env: { ...process.env, TERM: "dumb", COLUMNS: "100" },
  }).stdout;
  const mark = join(sessionsDir(), "..", "install-pending");
  mkdirSync(sessionsDir(), { recursive: true });
  assert.doesNotMatch(screen(), /not finished/);
  writeFileSync(mark, "");
  assert.match(screen(), /last update is not finished\. Choose "Update Go-pilot"/);
});
