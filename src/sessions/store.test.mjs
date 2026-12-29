import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ownHome } from "./testing.mjs";

const home = ownHome();
const store = await import("./store.mjs");
const { sessionsDir } = await import("./paths.mjs");
const project = join(home, "My Projects & 'co'", "Čaj Shop");

test("a session name is made safe, and a clash gets a number", () => {
  assert.equal(store.safeName("Čaj Shop & Co."), "caj-shop-co");
  assert.equal(store.safeName("日本"), "project");
  assert.match(store.safeName("x".repeat(80)), store.NAME);
  const [a, b] = [1, 2].map(() => store.createSession({ project, account: "work" }));
  assert.deepEqual([a.name, b.name], ["caj-shop", "caj-shop-2"]);
  assert.notEqual(a.conversation, b.conversation);
  assert.equal(store.getSession("caj-shop").project, project);
  if (process.platform !== "win32") assert.equal(statSync(join(sessionsDir(), "caj-shop.json")).mode & 0o777, 0o600);
});

test("eight launches at the same moment get eight different names", async () => {
  const code = `const s = await import(${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "store.mjs")).href)});
    process.stdout.write(s.createSession({ name: "same", project: process.argv[1], account: "work" }).name);`;
  const names = await Promise.all(Array.from({ length: 8 }, () => new Promise((done) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, project]);
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => done(out));
  })));
  assert.equal(new Set(names).size, 8, names.join());
  assert.equal(store.listSessions().filter((s) => s.name.startsWith("same")).length, 8);
});

test("changes made at the same moment are all kept", async () => {
  const rec = store.createSession({ name: "count", project, account: "work" });
  const code = `const s = await import(${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "store.mjs")).href)});
    for (let i = 0; i < 5; i += 1) s.updateSession("count", (r) => ({ turns: r.turns + 1 }), 20000);`;
  await Promise.all(Array.from({ length: 4 }, () => new Promise((done) => {
    spawn(process.execPath, ["--input-type=module", "-e", code]).on("close", done);
  })));
  assert.equal(store.getSession(rec.name).turns, 20);
});

test("damaged files are reported and never change the others", () => {
  mkdirSync(sessionsDir(), { recursive: true });
  const good = store.getSession("count");
  const bad = { "half.json": '{"v":1,"na', "empty.json": "", "null.json": "null", "future.json": JSON.stringify({ ...good, name: "future", v: 2 }),
    "liar.json": JSON.stringify(good), "path.json": JSON.stringify({ ...good, name: "path", project: "relative" }), "id.json": JSON.stringify({ ...good, name: "id", conversation: "$(reboot)" }) };
  for (const [file, text] of Object.entries(bad)) writeFileSync(join(sessionsDir(), file), text);
  const { sessions, broken } = store.readAll();
  assert.equal(broken.length, Object.keys(bad).length);
  assert.ok(sessions.some((s) => s.name === "count"));
  assert.equal(readFileSync(join(sessionsDir(), "half.json"), "utf8"), bad["half.json"]);
});

test("setTurn is safe for the guard to call with anything", () => {
  assert.equal(store.setTurn("count", "asking"), true);
  assert.equal(store.getSession("count").turn, "asking");
  assert.equal(store.setTurn("count", "nonsense"), false);
  assert.equal(store.setTurn("nobody", "busy"), false);
  assert.equal(store.setTurn(undefined, "busy"), false);
  assert.equal(store.setTurn("../../etc/passwd", "busy"), false);
  assert.ok(!readdirSync(sessionsDir()).some((f) => f.endsWith(".tmp")), "no temporary files stay behind");
});
