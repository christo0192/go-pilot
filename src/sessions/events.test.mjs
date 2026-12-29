import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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

const SUB = "a3637c0d504c89c9d", OTHER = "abeda527d297c5032";
const asks = (id, agent) => at(id, { hook_event_name: "PermissionRequest", tool_name: "Bash", ...(agent && { agent_id: agent }) });
const ran = (id, agent) => at(id, { hook_event_name: "PostToolUse", tool_name: "Bash", ...(agent && { agent_id: agent }) });
const calm = () => { updateSession("shop", () => ({ turn: "busy", askers: [] })); return getSession("shop").conversation; };

test("only the one who asked can end its question", () => {
  const id = calm();
  assert.equal(fire("notify", asks(id)).turn, "asking");
  assert.equal(fire("tool", ran(id, SUB)).turn, "asking", "a helper in the background goes on while the owner is asked");
  assert.equal(fire("tool", ran(id)).turn, "busy", "answered: the tool ran");
  fire("notify", asks(id, SUB));
  assert.equal(fire("tool", ran(id)).turn, "asking");
  assert.equal(fire("tool", ran(id, SUB)).turn, "busy");
});

test("two questions at once: both must be answered, in any order", () => {
  for (const order of [[SUB, undefined], [undefined, SUB]]) {
    const id = calm();
    fire("notify", asks(id, SUB));
    fire("notify", asks(id));
    fire("notify", at(id, { hook_event_name: "Notification", notification_type: "permission_prompt" }));
    assert.equal(fire("tool", ran(id, order[0])).turn, "asking");
    assert.equal(fire("tool", ran(id, order[1])).turn, "busy");
  }
});

test("a helper's question stays when the main answer ends or another helper reports back", () => {
  const id = calm();
  fire("notify", asks(id, SUB));
  assert.equal(fire("stop", at(id, { hook_event_name: "Stop" })).turn, "asking");
  assert.equal(fire("prompt", at(id, { hook_event_name: "UserPromptSubmit", prompt: "<task-notification>\n<task-id>x" })).turn, "asking");
  assert.equal(fire("tool", at(id, { hook_event_name: "SubagentStop", agent_id: OTHER })).turn, "asking");
  assert.equal(fire("tool", at(id, { hook_event_name: "SubagentStop", agent_id: SUB })).turn, "busy", "it is gone, and so is its question");
  for (const [word, input] of [["stop", { hook_event_name: "Interrupt" }], ["prompt", { prompt: "go on" }], ["start", { source: "resume" }]]) {
    fire("notify", asks(id, SUB));
    const rec = fire(word, at(id, input));
    assert.notEqual(rec.turn, "asking", word);
    assert.deepEqual(rec.askers, [], word);
  }
});

test("a command of a helper passes the guard, and the question of Claude stays", () => {
  const id = calm();
  const guard = (agent) => {
    const input = JSON.stringify(at(id, { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "echo hi" }, cwd: home, ...(agent && { agent_id: agent }) }));
    const done = spawnSync(process.execPath, [BIN, "_guard"], { input, encoding: "utf8", timeout: 20_000, env: { ...process.env, GOPILOT_SESSION: "shop" } });
    assert.equal(done.status + done.stdout, "0");
    return getSession("shop").turn;
  };
  fire("notify", asks(id));
  assert.equal(guard(SUB), "asking");
  assert.equal(guard(), "busy");
});

test("after a tool the shell starts Go-pilot only while somebody asks", { skip: process.platform === "win32" && "the hook command is a Linux and macOS shell line" }, () => {
  const settings = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../config/session-settings.json"), "utf8"));
  const box = join(home, "hook box"), called = join(box, "called");
  mkdirSync(join(box, ".local/bin"), { recursive: true });
  // Stands for the installed command: notes that it was started.
  writeFileSync(join(box, ".local/bin/gopilot"), `#!/bin/sh\necho "$*" >> "$HOME/called"\n`, { mode: 0o755 });
  const id = calm();
  const run = (event, name = "shop") => {
    const env = { PATH: process.env.PATH, HOME: box, XDG_STATE_HOME: process.env.XDG_STATE_HOME, GOPILOT_SESSION: name };
    const done = spawnSync("sh", ["-c", settings.hooks[event][0].hooks[0].command], { input: "{}", encoding: "utf8", env });
    assert.equal(done.status + done.stdout + done.stderr, "0", event);
  };
  for (const event of ["PostToolUse", "PostToolUseFailure", "SubagentStop"]) { run(event); run(event, "nobody"); }
  assert.equal(existsSync(called), false);
  fire("notify", asks(id));
  for (const event of ["PostToolUse", "PostToolUseFailure", "SubagentStop"]) run(event);
  assert.equal(readFileSync(called, "utf8"), "_event tool\n".repeat(3));
});

test("a question from nobody known, an old record and a strange name all still work", () => {
  const id = calm();
  assert.equal(fire("notify", at(id, { notification_type: "permission_prompt" })).turn, "asking");
  assert.equal(fire("tool", ran(id)).turn, "busy");
  updateSession("shop", () => ({ turn: "asking", askers: undefined }));
  assert.equal(fire("tool", ran(id, SUB)).turn, "busy", "a record from before knows no asker");
  const rec = fire("notify", asks(id, "x".repeat(5000)));
  assert.equal(rec.turn, "asking");
  assert.doesNotMatch(JSON.stringify(rec), /xxxx/);
  assert.equal(fire("tool", ran(id)).turn, "busy");
  assert.equal(fire("tool", ran(id)).turn, "busy", "nothing to do when nobody asks");
  updateSession("shop", () => ({ turn: "idle" }));
  assert.equal(fire("tool", ran(id)).turn, "idle", "a late report never wakes a session");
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
