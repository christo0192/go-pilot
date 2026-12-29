import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeAccounts, fakeLimits, ownHome } from "./testing.mjs";

const home = ownHome();
const { createSession, getSession, updateSession } = await import("./store.mjs");
const { createActions } = await import("./actions.mjs");
const { main, parse } = await import("./cli.mjs");
const { toFolder } = await import("./folders.mjs");
const { describe } = await import("./status.mjs");
const { sessionsDir, tmpFor } = await import("./paths.mjs");

const project = join(home, "My Shop");
mkdirSync(project, { recursive: true });

// Stands for Herdr and for scripts/gopilot-pane.sh: typing the command "starts"
// Claude, unless the test says that the window stays silent.
function world({ silent = false, startsAfter = 0, names } = {}) {
  // ending: Claude is gone, but its window script still reports the end.
  const alive = new Set(), ending = new Set(), typed = [], closed = [], focused = [], spaces = new Map();
  let next = 0;
  const herdr = {
    ensureServer() {}, workspaces: () => [...spaces].map(([workspace_id, s]) => ({ workspace_id, label: s.label })),
    panes: (w) => (spaces.has(w) ? [{ pane_id: `${w}:p1` }] : []),
    workspaceOf: (pane) => (pane && spaces.has(pane.split(":")[0]) ? pane.split(":")[0] : null),
    paneState: (pane) => spaces.get(pane.split(":")[0])?.state ?? "dead",
    createWorkspace(cwd, label) { next += 1; spaces.set(`w${next}`, { label, cwd, state: "idle" }); return `w${next}:p1`; },
    type(pane, command) {
      typed.push(command);
      const name = command.split(" ").at(-1);
      if (silent) return;
      setTimeout(() => {
        alive.add(name);
        updateSession(name, () => ({ plannedAt: new Date().toISOString() + typed.length, startedAt: null }));
        setTimeout(() => { if (alive.has(name)) updateSession(name, () => ({ startedAt: new Date().toISOString() })); }, startsAfter);
      }, 20);
    },
    focus: (w) => { focused.push(w); return true; }, closeWorkspace: (w) => { closed.push(w); return spaces.delete(w); },
  };
  const limits = fakeLimits();
  const actions = createActions({ herdr, accounts: fakeAccounts(home, names), limits, isRunning: (name) => alive.has(name), atWork: (name) => !ending.has(name), wait: { appear: 400, stop: 200, start: 600, settle: 300, end: 300 } });
  return { actions, alive, ending, typed, closed, focused, spaces, limits };
}
const closeAll = async () => { const { readAll } = await import("./store.mjs"); for (const rec of readAll().sessions) updateSession(rec.name, () => ({ want: "closed" })); };

test("new opens a window in the folder and goes there", async () => {
  const w = world(), done = await w.actions.newSession(` "${project}" `);
  assert.deepEqual([done.code, done.name], [0, "my-shop"]);
  assert.match(w.typed[0], /^bash '.*gopilot-pane\.sh' my-shop$/);
  assert.equal([...w.spaces.values()][0].cwd, project);
  assert.equal(w.focused.length, 1);
  assert.equal(getSession("my-shop").pane, "w1:p1");
});

test("new says what to do when the folder, the account or the login is missing", async () => {
  assert.equal((await world().actions.newSession(join(home, "nope"))).code, 4);
  assert.equal((await world().actions.newSession(project, { account: "other" })).code, 3);
  const none = await world({ names: [] }).actions.newSession(project);
  assert.equal(none.code, 4);
  assert.match(none.text, /gopilot account add/);
});

test("open never makes a second copy, not even twice at the same moment", async () => {
  await closeAll();
  createSession({ name: "one", project, account: "work" });
  const w = world();
  const both = await Promise.all([w.actions.open("one"), w.actions.open("one")]);
  assert.deepEqual(both.map((d) => d.code), [0, 0]);
  assert.equal(w.typed.length, 1);
  assert.equal((await w.actions.open("one")).code, 0);
  assert.equal(w.typed.length, 1);
  assert.equal((await w.actions.open("nobody")).code, 3);
});

test("open uses the old window when it is free, and replaces a dead one", async () => {
  createSession({ name: "two", project, account: "work" });
  const w = world();
  w.spaces.set("w7", { label: "two", state: "idle" });
  updateSession("two", () => ({ pane: "w7:p1" }));
  await w.actions.open("two");
  assert.equal(w.spaces.size, 1);
  w.alive.clear(); w.spaces.get("w7").state = "dead";
  await w.actions.open("two");
  assert.deepEqual(w.closed, ["w7"]);
  assert.notEqual(getSession("two").pane, "w7:p1");
  // The number now belongs to somebody else's window: leave that one alone.
  w.alive.clear(); w.spaces.set("w9", { label: "notes", state: "idle" });
  updateSession("two", () => ({ pane: "w9:p1" }));
  await w.actions.open("two");
  assert.ok(w.spaces.has("w9"));
  assert.notEqual(getSession("two").pane, "w9:p1");
});

test("open and restore bring back a session whose Claude was killed a moment ago", async () => {
  for (const back of ["open", "restore"]) {
    await closeAll();
    const names = ["k1", "k2", "k3", "k4"].map((n) => `${n}-${back}`), w = world();
    for (const name of names) { createSession({ name, project, account: "work" }); w.alive.add(name); w.ending.add(name); }
    setTimeout(() => { for (const name of names) { w.alive.delete(name); w.ending.delete(name); } }, 150);
    const start = Date.now();
    const done = back === "open" ? await w.actions.open(names[0]) : await w.actions.restore();
    assert.equal(done.code, 0);
    assert.equal(w.typed.length, back === "open" ? 1 : 4, `${back}: started again`);
    if (back === "restore") assert.ok(Date.now() - start < 1500, "all at the same time, not one after the other");
  }
});

test("a session that is really open answers at once; one that never ends is left alone", async () => {
  await closeAll();
  createSession({ name: "busy-one", project, account: "work" });
  const w = world();
  w.alive.add("busy-one");
  const start = Date.now();
  assert.match((await w.actions.open("busy-one")).text, /already open/);
  assert.ok(Date.now() - start < 200, "no waiting");
  w.ending.add("busy-one");
  assert.match((await w.actions.open("busy-one")).text, /already open/);
  assert.equal(w.typed.length, 0, "never a second copy");
});

test("a window that is just becoming free is used again, not doubled", async () => {
  createSession({ name: "soon", project, account: "work" });
  const w = world();
  w.spaces.set("w7", { label: "soon", state: "busy" });
  updateSession("soon", () => ({ pane: "w7:p1" }));
  setTimeout(() => { w.spaces.get("w7").state = "idle"; }, 120);
  await w.actions.open("soon");
  assert.equal(w.spaces.size, 1);
});

test("open --folder follows a moved project; a missing folder is named", async () => {
  createSession({ name: "three", project: join(home, "away"), account: "work" });
  const w = world(), first = await w.actions.open("three");
  assert.equal(first.code, 4);
  assert.match(first.text, /away/);
  assert.equal(w.typed.length, 0);
  assert.equal((await w.actions.open("three", { folder: project })).code, 0);
  assert.equal(getSession("three").project, project);
});

test("a window that does not react is reported", async () => {
  createSession({ name: "mute", project, account: "work" });
  const done = await world({ silent: true }).actions.open("mute");
  assert.equal(done.code, 1);
  assert.match(done.text, /did not react/);
});

test("close stops it, removes its temporary files and window, and keeps the record", async () => {
  createSession({ name: "four", project, account: "work" });
  const w = world();
  await w.actions.open("four");
  mkdirSync(tmpFor("four"), { recursive: true });
  writeFileSync(join(tmpFor("four"), "x"), "x");
  w.alive.delete("four"); // the stopped Claude
  const done = await w.actions.close("four");
  assert.equal(done.code, 0);
  assert.equal(getSession("four").want, "closed");
  assert.equal(existsSync(tmpFor("four")), false);
  assert.equal(w.spaces.size, 0);
});

test("move changes the account and keeps the conversation", async () => {
  const rec = createSession({ name: "five", project, account: "work" }), w = world();
  assert.equal((await w.actions.move("five", "nobody")).code, 3);
  assert.equal(getSession("five").account, "work");
  assert.equal((await w.actions.move("five", "main")).code, 0);
  assert.deepEqual([getSession("five").account, getSession("five").conversation], ["main", rec.conversation]);
});

test("restore opens all that were open, at once, and names what it could not", async () => {
  await closeAll();
  for (const name of ["ra", "rb", "rc"]) createSession({ name, project, account: "work" });
  let w = world(), done = await w.actions.restore();
  assert.equal(done.code, 0);
  assert.deepEqual(done.sessions.map((s) => s.result), ["restored", "restored", "restored"]);
  assert.equal(w.typed.length, 3, "closed sessions stay closed");
  done = await w.actions.restore();
  assert.deepEqual(done.sessions.map((s) => s.result), ["running", "running", "running"]);
  assert.equal(w.typed.length, 3);

  updateSession("rb", () => ({ project: join(home, "gone") }));
  updateSession("rc", () => ({ account: "gone" }));
  w = world(); done = await w.actions.restore();
  assert.equal(done.code, 5);
  assert.deepEqual(done.sessions.map((s) => s.result), ["restored", "folder", "account"]);
  assert.deepEqual(w.limits.calls.sort(), ["s-rb", "s-rc"], "leftovers of sessions that do not start are stopped too");

  w = world({ startsAfter: 5000 }); done = await w.actions.restore();
  assert.equal(done.sessions[0].result, "waiting", "a question on the screen is not a failure");
  writeFileSync(join(sessionsDir(), "torn.json"), "{");
  done = await world().actions.restore();
  assert.equal(done.broken.length, 1);
  assert.match(done.text, /torn\.json/);
});

test("folders as the owner types or pastes them", () => {
  const convert = (path) => (path.startsWith("C:") ? `/mnt/c/${path.slice(3).replaceAll("\\", "/")}` : null);
  const on = { convert, windows: false, cwd: "/w" };
  assert.equal(toFolder('"C:\\My Projects\\Shop & Co"', on), "/mnt/c/My Projects/Shop & Co");
  assert.equal(toFolder("", on), null);
  assert.equal(toFolder("~", on), home);
  if (process.platform !== "win32") {
    assert.equal(toFolder("/mnt/c/it's here/", on), "/mnt/c/it's here");
    assert.equal(toFolder("D:\\x\\y", { ...on, convert: () => null }), "/mnt/d/x/y");
  }
});

test("command words: wrong use is 2, help is 0, json is one line", async () => {
  assert.deepEqual(parse("new", ["--account", "work", "--", "-odd"]), { words: ["-odd"], options: { account: "work" } });
  for (const [command, argv] of [["new", []], ["open", ["a", "b"]], ["close", [" "]], ["move", ["a"]], ["list", ["--what"]], ["new", ["x", "--name"]]]) assert.equal(parse(command, argv), null, `${command} ${argv}`);
  const said = [], write = process.stdout.write, bad = process.stderr.write;
  process.stdout.write = process.stderr.write = (text) => (said.push(String(text)), true);
  let codes;
  try { codes = [await main(["new"]), await main(["open", "--help"]), await main(["list", "--json"]), await main(["close", "nobody"], world().actions)]; }
  finally { process.stdout.write = write; process.stderr.write = bad; }
  assert.deepEqual(codes, [2, 0, 0, 3]);
  assert.ok(Array.isArray(JSON.parse(said[2]).sessions));
});

test("status words", () => {
  const rec = { name: "s", want: "open", turn: "idle", startedAt: "x", plannedAt: "2026-01-01T00:00:00Z" };
  const say = (more, seen = {}) => describe({ ...rec, ...more }, { running: true, folder: true, ...seen }).text;
  assert.equal(say({ turn: "asking" }), "needs you");
  assert.equal(say({ turn: "busy" }), "working");
  assert.match(say({ cutOff: true }), /was cut off: open it and say "continue"/);
  assert.equal(say({ startedAt: null, plannedAt: new Date().toISOString() }), "starting");
  assert.match(say({ startedAt: null }), /waits for an answer/);
  assert.match(say({ turn: "busy" }, { running: false }), /stopped: open it again/);
  assert.match(say({ lastEnd: { exit: 137 } }, { running: false }), /memory/);
  assert.match(say({}, { running: false, folder: false }), /folder not found/);
  assert.equal(say({ want: "closed" }, { running: false }), "closed");
});
