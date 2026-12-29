// The measuring tools themselves must be able to say "failed". Pure functions only; the live half is selfcheck.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { plan } from "./fake-api.mjs";
import { fingerprint, mergeLog, together } from "./lib/apilog.mjs";
import { outsideSlice, parseKills } from "./lib/kernel.mjs";
import { judgeMark, verdict } from "./lib/marks.mjs";
import { leftOfOwner } from "./lib/memory.mjs";
import { askedBy, nextKey, screenKind, showsReply } from "./lib/screens.mjs";
import { addressFor, changes, folderPrint, searchFiles, tokenFor } from "./lib/secrets.mjs";
import { applyMutation, readTap } from "./mutate.mjs";

test("a value that was not measured, or a mark that is missing, is a failure", () => {
  for (const value of [null, undefined, NaN]) assert.equal(judgeMark({ value, rule: "<=", limit: 5 }), false);
  const good = { id: "P1", value: 4, rule: "<=", limit: 5 };
  assert.equal(verdict([good], ["P1"]).ok, true);
  assert.deepEqual(verdict([good], ["P1", "P2"]).missing, ["P2"]);
  assert.equal(verdict([good, { ...good, value: 6 }], ["P1"]).ok, false);
  assert.equal(verdict([], []).ok, false);
});
test("requests that wait for each other are seen", () => {
  const log = (starts) => mergeLog(starts.flatMap((t, id) => [{ kind: "call", id, t, tools: 1 }, { kind: "done", id, t: t + 5000 }]));
  assert.deepEqual(together(log([1000, 1040, 1100])), { spread: 100, total: 5100 });
  assert.equal(together(log([1000, 6000, 11_000])).spread, 10_000);
  assert.equal(together([{ t: 1 }]).total, null, "an answer that never ended is not a fast answer");
});
test("kills outside the slice or for the whole machine are seen", () => {
  const line = (constraint, group, extra = "") => `[1.0] oom-kill:constraint=${constraint},nodemask=(null)${extra},oom_memcg=/user/${group},task_memcg=/user/${group}/x.scope,task=node\n[1.1] Memory cgroup out of memory: Killed process 42 (node) total-vm:1kB`;
  const inside = parseKills(line("CONSTRAINT_MEMCG", "gopilot.slice"));
  assert.equal(inside.length, 1);
  assert.equal(outsideSlice(inside).length, 0);
  assert.equal(outsideSlice(parseKills(line("CONSTRAINT_MEMCG", "app.slice"))).length, 1);
  assert.equal(outsideSlice(parseKills("oom-kill:constraint=CONSTRAINT_NONE,global_oom,task_memcg=/user/gopilot.slice/a\nOut of memory: Killed process 7 (node)")).length, 1);
  assert.equal(outsideSlice(parseKills("Out of memory: Killed process 7 (claude)")).length, 1);
});
test("memory left is counted against the owner's Linux, not the test machine's", () => {
  assert.equal(leftOfOwner({ totalMB: 7940, availableMB: 7273 }, { availableMB: 7034 }), 89);
  assert.equal(leftOfOwner({ totalMB: 16_000, availableMB: 14_000 }, { availableMB: 8000 }), 16);
});
test("Claude's own screens are told apart, and Enter alone never answers the trust question", () => {
  const trust = [" Trust this folder?", " ❯ No, exit", "   Yes, I trust this folder"];
  assert.equal(screenKind(trust), "trust");
  assert.equal(nextKey("trust", trust), "down");
  assert.equal(nextKey("trust", [" Trust this folder?", "   No, exit", " ❯ Yes, I trust this folder"]), "enter");
  assert.equal(screenKind([" ────────────", "❯", " ────────────"]), "ready");
  assert.equal(screenKind(["Select login method:"]), "login");
  const auto = ["  Make auto mode your default permission mode?", "  ❯ Yes, set auto mode as my default permission mode", "    No, keep manual mode"];
  assert.equal(screenKind(auto), "automode");
  assert.equal(nextKey("automode", auto), "down");
  assert.equal(nextKey("automode", ["    Yes, set auto mode", "  ❯ No, keep manual mode"]), "enter");
  assert.equal(screenKind(["$ claude: command not found"]), "other");
  assert.equal(askedBy(["│ Hook PreToolUse:Bash requires confirmation for", "│ this command:", "Do you want to proceed?"]), "hook");
  assert.equal(askedBy(["Auto mode check unavailable", "Do you want to proceed?"]), null);
  assert.equal(showsReply(["● REPLY(MARK-", "  UP1)"], "MARK-UP1"), true);
  assert.equal(showsReply(["> say MARK-UP1"], "MARK-UP1"), false, "the question is not the answer");
});
test("a planted login, address or changed byte is found", () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-harness-")), words = [{ label: "login", text: tokenFor("x") }, { label: "address", text: addressFor("x") }];
  try {
    mkdirSync(join(dir, "account")); mkdirSync(join(dir, "logs"));
    writeFileSync(join(dir, "account/settings.json"), tokenFor("x"));
    writeFileSync(join(dir, "logs/clean.txt"), "nothing");
    assert.equal(searchFiles([dir], words, [join(dir, "account")]).hits.length, 0);
    assert.equal(searchFiles([dir], words).hits.length, 1);
    const before = folderPrint(dir);
    writeFileSync(join(dir, "logs/leak.txt"), `error for ${addressFor("x")}`);
    assert.match(searchFiles([dir], words, [join(dir, "account")]).hits[0], /^address in .*leak\.txt$/);
    assert.equal(changes(before, folderPrint(dir)).length, 1);
    assert.deepEqual(changes(before, before), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("a mutation must hit once, and a green or skipped run is not a failure", () => {
  assert.equal(applyMutation("a b", { find: "a", replace: "$&" }).text, "$& b");
  assert.match(applyMutation("a a", { find: "a", replace: "" }).problem, /2 times/);
  assert.match(applyMutation("b", { find: "a", replace: "" }).problem, /0 times/);
  assert.deepEqual(readTap("# pass 0\n# fail 0\n# cancelled 0\n# skipped 3\n"), { passed: 0, failed: 0, skipped: 3 });
});
test("the stand-in API answers the newest request, also after a refused tool call", () => {
  const tools = [{ name: "Bash" }], text = (t) => ({ type: "text", text: t });
  const user = (...content) => ({ role: "user", content }), said = { role: "assistant", content: [text("x")] };
  assert.equal(plan({ tools, messages: [user(text("say MARK-A1"), text("<system-reminder>MARK-ZZ</system-reminder>"))] }).content.text, "REPLY(MARK-A1)");
  assert.equal(plan({ tools, messages: [user(text("MARK-A1 [[DO:x]]")), said, user({ type: "tool_result", content: "no" }, text("say MARK-B2"))] }).content.text, "REPLY(MARK-B2)");
  assert.equal(plan({ tools, messages: [user(text("MARK-A1 [[DO:k]]"))] }, (key) => ({ name: "Bash", input: { command: key } })).content.input.command, "k");
  assert.equal(plan({ tools, messages: [user(text("MARK-A1 [[DO:k]]")), said, user({ type: "tool_result", content: "ok" })] }).content.text, "TOOLDONE");
  assert.equal(plan({ tools, messages: [user(text("[[HANG]] MARK-A1"))] }).hang, true);
  const grow = [user(text("say MARK-G1 [[LOOP:2]]"))];
  assert.equal(plan({ tools, messages: grow }).content.type, "tool_use");
  const result = () => user({ type: "tool_result", content: "1" });
  assert.equal(plan({ tools, messages: [...grow, said, result(), said, result()] }).content.text, "REPLY(MARK-G1)");
  assert.notEqual(fingerprint(tokenFor("work")), fingerprint(tokenFor("second")));
});
