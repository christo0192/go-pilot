import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownHome } from "./testing.mjs";

const home = ownHome();
const { createSession, getSession, updateSession } = await import("./store.mjs");
const { applyEvent, ENV_LINES } = await import("./events.mjs");
const { hooksLog } = await import("./paths.mjs");
const BIN = resolve(import.meta.dirname, "..", "..", "bin", "gopilot.mjs");

function fire(word, input, { name = "shop", env = {}, bin = BIN } = {}) {
  const done = spawnSync(process.execPath, [bin, "_event", ...(word === undefined ? [] : [word])], {
    input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", timeout: 20_000,
    env: { ...process.env, ...(name === null ? {} : { GOPILOT_SESSION: name }), ...env },
  });
  assert.equal(done.status, 0, `${word}: a hook must never fail`);
  assert.equal(done.stdout + done.stderr, "", `${word}: a hook must print nothing`);
  return getSession("shop");
}

const first = createSession({ name: "shop", project: home, account: "work" }).conversation;
const at = (id, more = {}) => ({ session_id: id, ...more });

test("one conversation from start to exit", () => {
  let rec = fire("start", at(first, { source: "startup" }));
  assert.ok(rec.startedAt);
  rec = fire("prompt", at(first, { prompt: "SECRET-TEXT" }));
  assert.deepEqual([rec.turn, rec.turns], ["busy", 1]);
  assert.equal(fire("notify", at(first, { hook_event_name: "PermissionRequest", tool_name: "Bash" })).turn, "asking");
  assert.equal(fire("stop", at(first)).turn, "idle");
  assert.equal(fire("notify", at(first, { notification_type: "idle_prompt" })).turn, "idle");
  assert.equal(fire("notify", at(first, { notification_type: "permission_prompt" })).turn, "asking");
  rec = fire("end", at(first, { reason: "prompt_input_exit" }));
  assert.deepEqual([rec.want, rec.turn, rec.lastEnd.reason], ["closed", "idle", "prompt_input_exit"]);
  assert.doesNotMatch(JSON.stringify(rec), /SECRET-TEXT/);
});

test("/clear and /resume move the record to the other conversation, in any order", () => {
  const next = randomUUID();
  updateSession("shop", () => ({ want: "open", turns: 4 }));
  const clear = [["end", at(first, { reason: "clear" })], ["start", at(next, { source: "clear" })]];
  for (const order of [clear, [...clear].reverse()]) {
    updateSession("shop", () => ({ want: "open", conversation: first, turns: 4, lastEnd: null }));
    for (const [word, input] of order) fire(word, input);
    const rec = getSession("shop");
    assert.deepEqual([rec.conversation, rec.turns, rec.want], [next, 0, "open"], "turns 0: a cleared conversation has no file yet");
    assert.equal(rec.lastEnd, null, "the session itself did not end");
  }
  // A late report about the old conversation must not touch the new one.
  updateSession("shop", () => ({ turn: "busy" }));
  assert.equal(fire("stop", at(first)).turn, "busy");
  assert.equal(fire("notify", at(first)).turn, "busy");
  // The start event got lost: the next message still puts the record right.
  const lost = randomUUID(), rec = fire("prompt", at(lost));
  assert.deepEqual([rec.conversation, rec.turns], [lost, 1]);
});

test("a shortened conversation keeps working; a stopped session stays open", () => {
  const id = getSession("shop").conversation;
  updateSession("shop", () => ({ turn: "busy", turns: 9 }));
  const rec = fire("start", at(id, { source: "compact" }));
  assert.deepEqual([rec.turn, rec.turns], ["busy", 9]);
  assert.equal(fire("end", at(id, { reason: "other" })).want, "open", "a restart of the computer is not the owner closing it");
});

test("a session closed while it starts is not opened again by its own start", () => {
  const id = getSession("shop").conversation;
  updateSession("shop", () => ({ want: "closed" }));
  assert.equal(fire("start", at(id, { source: "startup" })).want, "closed");
  updateSession("shop", () => ({ want: "open" }));
});

test("anything unknown is silent, exits 0 and leaves the record alone", () => {
  const before = JSON.stringify(getSession("shop"));
  for (const word of [undefined, "", "begin", "constructor", "--help"]) fire(word, at(first));
  for (const text of ["", "not json", "[]", "null", "42", '{"session_id":{"a":1}'.slice(0, -1)]) fire("prompt", text);
  fire("prompt", at(first), { name: null });
  fire("prompt", at(first), { name: "../../x" });
  fire("prompt", at(first), { name: "nobody" });
  assert.equal(JSON.stringify(getSession("shop")), before);
  assert.doesNotMatch(readFileSync(hooksLog(), "utf8"), /not json|SECRET|session_id/, "the log holds no input");
});

test("odd values inside a known event do no harm", () => {
  const rec = getSession("shop");
  assert.equal(applyEvent(rec, "end", { reason: { x: 1 } }).lastEnd.reason, "other");
  assert.equal(applyEvent(rec, "end", { reason: "a\u001b[2Jb" }).lastEnd.reason, "other");
  assert.equal(applyEvent(rec, "start", { session_id: "$(reboot)" }).conversation, rec.conversation);
});

test("start gives commands the two lines, once", () => {
  const file = join(home, "claude env file");
  for (let i = 0; i < 2; i += 1) fire("start", at(getSession("shop").conversation, { source: "resume" }), { env: { CLAUDE_ENV_FILE: file } });
  assert.equal(readFileSync(file, "utf8"), ENV_LINES);
  assert.match(ENV_LINES, /echo 900 > \/proc\/\$\$\/oom_score_adj/);
  assert.match(ENV_LINES, /^export HERDR_ENV=1$/m);
  fire("start", at(first), { env: { CLAUDE_ENV_FILE: join(home, "no", "such", "folder") } });
});

test("the hook works through the installed link", (t) => {
  const link = join(home, "gopilot");
  try { symlinkSync(BIN, link); } catch { return t.skip("this system does not allow links"); }
  updateSession("shop", () => ({ turn: "idle" }));
  assert.equal(fire("prompt", at(getSession("shop").conversation), { bin: link }).turn, "busy");
  assert.ok(existsSync(link));
});
