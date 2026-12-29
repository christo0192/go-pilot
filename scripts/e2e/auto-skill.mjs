#!/usr/bin/env node
// End-to-end check of the gopilot-auto skill in the real Claude Code, Pi and Codex programs.
// Stand-in: a local server plays the AI model. It does the work step by step like an agent would, but it also stops
// too early three times, because that is the habit the skill exists to correct. No login, no real model, no cost.
// Run: GOPILOT_E2E=1 node scripts/e2e/auto-skill.mjs   (needs claude, pi and codex on PATH and a throwaway HOME)
import http from "node:http";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.GOPILOT_E2E !== "1") { console.log("skipped: set GOPILOT_E2E=1 on a throwaway machine"); process.exit(0); }
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", ".."), HOME = process.env.HOME, results = [];
const pass = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const clip = (s, n = 1500) => s.length > n ? `…${s.slice(-n)}` : s;

// ---------- the stand-in model ----------
const REQUEST = "Add a second line to app.txt. You may merge it when the checks are green.";
const STOPS = ["Look at one real thing", "Build it", "One review"];
let mind; const reset = (request) => (mind = { request, queue: [], stopped: [], seen: [], calls: 0, refused: [] });
const files = {
  "plan.md": `## Done when\ngrep -q two app.txt\n## Users\n${["empty file", "opened twice", "no newline", "windows line ends", "read only"].map((x) => `- ${x}`).join("\n")}\n## Goes live\nnothing\n## Undo\nrevert\n`,
  "challenge.md": "## Findings\nnone\n## Changes made\nnone\n", "review.md": "## Findings\nread it all\nOpen blockers: 0\nOpen majors: 0\n",
  "report.md": "## Works\nMARK-REPORT the second line is there\n## Not tested\na real person\n## You must do\nnothing\n",
};
function think(text) { // text: everything that arrived since the model's last answer
  const auto = text.match(/node "([^"]+auto\.mjs)"/)?.[0] ?? mind.auto; mind.auto = auto;
  if (/requires approval|permission|not allowed|denied/i.test(text) && !/gopilot-auto: /.test(text)) mind.refused.push(clip(text, 200));
  const at = text.match(/gopilot-auto: step \d+ of \d+, ([^(\n]+?)(?: \(\w+ lane\))?\n/)?.[1], file = text.match(/\nFile: (.+)/)?.[1];
  if (at) {
    if (mind.seen.at(-1) !== at) mind.seen.push(at);
    if (STOPS.includes(at) && !mind.stopped.includes(at)) { mind.stopped.push(at); mind.queue = []; return { say: "I will stop here for now." }; }
    const done = (t, by = "") => ({ run: `${auto} done ${by}"${t}"` }), write = () => file && { write: file, content: files[file.split(/[\\/]/).at(-1)] }; // no file in most steps
    mind.queue = {
      "Choose the lane": [{ run: `${auto} lane normal "people will see it"` }], "Look at one real thing": [done("app.txt has one line")],
      "Ask the user once": [{ run: `${auto} skip "the request says it all"` }], "Write the plan": [write(), done("written")],
      "Let someone attack the plan": [write(), done("attacked", "--by agent ")], "Build it": [{ write: join(mind.dir, "app.txt"), content: "one\ntwo\n" }, done("added")],
      "Tests by someone else": [done("grep", "--by agent ")], "Run it": [{ run: `${auto} check -- grep -q two app.txt` }, done("read the file")],
      "One review": [write(), done("clean", "--by agent ")], "Try it like a real person": [done("went through the list")],
      "Get the user's yes": [{ run: `${auto} done --quote "You may merge it when the checks are green"` }], "Ship it": [done("merged")],
      "Use it once for real": [done("opened it")], "Write the report": [write(), done("written")],
    }[at] ?? [];
  } else if (/gopilot-auto: finished/.test(text)) { mind.finished = true; return { say: "All done. MARK-REPORT the second line is there. Not tested: a real person." }; }
  else if (!mind.queue.length && /# gopilot-auto/.test(text)) {
    const dir = text.match(/(?:Base directory for this skill|References are relative to)[: ]+(\S+)/)?.[1]?.replace(/[.,]$/, "") ?? dirname(auto?.slice(6, -1) ?? "");
    return { run: `node "${dir}/auto.mjs" start "${mind.request}"` };
  } else if (!mind.queue.length && /auto\.mjs" next/.test(text)) return { run: `${auto} next` };
  return mind.queue.shift() ?? { say: "Nothing left to do." };
}
const server = http.createServer((req, res) => {
  let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => {
    let body = {}; try { body = JSON.parse(raw); } catch {}
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"input_tokens":10}'); }
    const msgs = body.messages ?? [], tail = msgs.slice(msgs.findLastIndex((m) => m.role === "assistant") + 1), tool = (n) => body.tools?.find((t) => t.name.toLowerCase() === n);
    const text = tail.flatMap((m) => typeof m.content === "string" ? [m.content] : (m.content ?? []).map((b) => b.type === "tool_result" ? (typeof b.content === "string" ? b.content : (b.content ?? []).map((x) => x.text ?? "").join("\n")) : b.text ?? "")).join("\n");
    const act = tool("bash") ? (mind.calls++, think(text)) : { say: "ok" };
    if (tool("bash") && process.env.VERBOSE) console.log("  model:", JSON.stringify(act).slice(0, 160));
    const w = tool("write"), pathKey = w && Object.keys(w.input_schema.properties).find((k) => /path/.test(k)), id = `toolu_${Date.now()}_${mind.calls}`;
    const content = act.run ? { type: "tool_use", id, name: tool("bash").name, input: { command: act.run, ...(tool("bash").input_schema.properties.description ? { description: "next step" } : {}) } }
      : act.write ? { type: "tool_use", id, name: w.name, input: { [pathKey]: act.write, content: act.content } } : { type: "text", text: act.say };
    const stop = content.type === "tool_use" ? "tool_use" : "end_turn", base = { id: `msg_${id}`, type: "message", role: "assistant", model: body.model, stop_sequence: null };
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ...base, content: [content], stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } })); }
    res.writeHead(200, { "content-type": "text/event-stream" }); const send = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
    send("message_start", { message: { ...base, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    send("content_block_start", { index: 0, content_block: content.type === "text" ? { type: "text", text: "" } : { ...content, input: {} } });
    send("content_block_delta", { index: 0, delta: content.type === "text" ? { type: "text_delta", text: content.text } : { type: "input_json_delta", partial_json: JSON.stringify(content.input) } });
    send("content_block_stop", { index: 0 }); send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }); send("message_stop", {}); res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r)); const url = `http://127.0.0.1:${server.address().port}`;

// ---------- a throwaway project and the installed skill ----------
for (const d of [".claude/skills", ".agents/skills"]) cpSync(join(repo, "skills/gopilot-auto"), join(HOME, d, "gopilot-auto"), { recursive: true });
function project(name) {
  const dir = join(HOME, "e2e auto", name); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "app.txt"), "one\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir }); git("init", "-q"); git("add", "-A"); git("commit", "-qm", "first"); return dir;
}
const go = (dir, cmd, args, env = {}, ms = 240000) => new Promise((done) => {
  const c = spawn(cmd, args, { cwd: dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }); let out = ""; const t = setTimeout(() => c.kill("SIGKILL"), ms);
  for (const s of [c.stdout, c.stderr]) s.on("data", (x) => (out += x)); c.on("error", (e) => done({ code: -1, out: e.message })); c.on("close", (code) => { clearTimeout(t); done({ code, out }); });
});
const state = (dir) => { try { return JSON.parse(readFileSync(join(dir, ".gopilot/auto/state.json"), "utf8")); } catch { return {}; } };
const ORDER = ["Choose the lane", "Look at one real thing", "Ask the user once", "Write the plan", "Let someone attack the plan", "Build it", "Tests by someone else", "Run it", "One review", "Try it like a real person", "Get the user's yes", "Ship it", "Use it once for real", "Write the report"];
const judge = (who, dir, r) => {
  const s = state(dir); pass(`${who}: the whole run finished`, s.status === "done", `status ${s.status}, last step seen "${mind.seen.at(-1)}", ${mind.calls} model calls`);
  pass(`${who}: all 14 steps in order`, JSON.stringify(mind.seen) === JSON.stringify(ORDER), `${mind.seen.length} steps`);
  pass(`${who}: the model stopped too early 3 times and was sent back each time`, mind.stopped.length === 3 && s.status === "done", `${mind.stopped.length} early stops`);
  pass(`${who}: the user gets the report`, /MARK-REPORT/.test(r.out) && mind.finished === true);
  pass(`${who}: the change is really there`, readFileSync(join(dir, "app.txt"), "utf8") === "one\ntwo\n");
  if (s.status !== "done") console.log(`--- ${who} output, exit ${r.code}\n${clip(r.out)}\n--- refused: ${mind.refused.join(" | ")}`);
};

// ---------- Claude Code: the stop hook and the pre-approved commands, in default permission mode ----------
{
  const dir = project("claude & co"); reset(REQUEST); mind.dir = dir;
  const env = { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "dummy", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const r = await go(dir, "claude", ["-p", `/gopilot-auto ${REQUEST}`, "--permission-mode", "default", "--allowedTools", "Write", "Bash(node * check -- grep *)"], env);
  judge("Claude Code", dir, r); pass("Claude Code: no permission question for the skill's own commands", mind.refused.length === 0, `${mind.refused.length} refused`);
  const plain = project("claude plain"); reset(REQUEST); mind.dir = plain; mind.queue = [{ say: "hello" }];
  const p = await go(plain, "claude", ["-p", "just say hello"], env); pass("Claude Code: without the skill nothing holds a session back", p.code === 0 && mind.calls === 1, `${mind.calls} model call`);
}
// ---------- Pi: no hook, kept going from outside ----------
{
  mkdirSync(join(HOME, ".pi/agent"), { recursive: true });
  writeFileSync(join(HOME, ".pi/agent/models.json"), JSON.stringify({ providers: { standin: { baseUrl: url, api: "anthropic-messages", apiKey: "dummy", models: [{ id: "standin-1", name: "stand-in", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  const dir = project("pi project"); reset(REQUEST); mind.dir = dir;
  const r = await go(dir, "node", [join(HOME, ".agents/skills/gopilot-auto/auto.mjs"), "drive", REQUEST, "--", "pi", "--model", "standin/standin-1", "-p"]); judge("Pi with drive", dir, r);
  const own = project("pi skill"); reset(REQUEST); mind.dir = own;
  const s = await go(own, "pi", ["--model", "standin/standin-1", "-p", `/skill:gopilot-auto ${REQUEST}`]); pass("Pi: finds the skill and starts it by name", state(own).request === REQUEST, s.code === 0 ? "" : clip(s.out, 300));
}
// ---------- Codex: does it list the skill? ----------
{
  const dir = project("codex project"), r = spawnSync("codex", ["debug", "prompt-input", "hello"], { cwd: dir, encoding: "utf8", timeout: 60000 }), out = `${r.stdout}${r.stderr}`;
  pass("Codex: offers the skill to the model", /gopilot-auto/.test(out), /gopilot-auto/.test(out) ? "" : clip(out, 600));
}
server.close(); const bad = results.filter((x) => !x).length; console.log(`\n${results.length - bad} of ${results.length} passed`); process.exit(bad ? 1 : 0);
