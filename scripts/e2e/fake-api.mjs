#!/usr/bin/env node
// Stands for Anthropic's servers, and for nothing else. Speaks the Messages API and returns scripted answers.
// What to do stands in the newest user text:
//   MARK-xyz        answer "REPLY(MARK-xyz)"
//   [[SLOW:ms]]     the answer takes that long
//   [[HANG]]        half an answer, then silence (the moment of a crash)
//   [[DO:key]]      one tool call, read from <out>/do/<key>.json {"name","input"}
//   [[LOOP:n]]      n Bash calls with about 28 KB of output each, as after some hours of work
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { API_PORT, OUT } from "./lib/base.mjs";
import { fingerprint } from "./lib/apilog.mjs";

mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, "api.jsonl");
const write = (entry) => appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const unique = (list) => [...new Set(list)];
const marksIn = (text) => unique(text.match(/MARK-[A-Z0-9]+/g) ?? []);
let count = 0;

function blocksOf(message) {
  return typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content ?? [];
}

export function plan(body, readTask) {
  const messages = body.messages ?? [];
  // Claude adds reminder messages after the user's text, so "newest" is everything after the last answer.
  const tail = messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).flatMap(blocksOf);
  const isTyped = (b) => b.type === "text" && !b.text.startsWith("<system-reminder>");
  const typed = tail.filter(isTyped).map((b) => b.text).join("\n");
  const lastResult = tail.findLastIndex((b) => b.type === "tool_result");
  const lastTyped = tail.findLastIndex((b) => isTyped(b) && /MARK-|\[\[/.test(b.text));
  // A refused tool call and the user's next message arrive in one request: the newer one wins.
  const result = lastResult > lastTyped ? tail[lastResult] : undefined;
  const isMain = (body.tools?.length ?? 0) > 0;
  const trigger = isMain && !result ? typed.match(/\[\[(SLOW|HANG|DO|LOOP)(?::([\w-]+))?\]\]/) : null;

  let loop = null;
  if (isMain) {
    const start = messages.findLastIndex((m) => m.role === "user" && blocksOf(m).some(isTyped) && blocksOf(m).some((b) => isTyped(b) && /MARK-/.test(b.text)));
    const total = start >= 0 ? Number(blocksOf(messages[start]).filter(isTyped).map((b) => b.text).join("\n").match(/\[\[LOOP:(\d+)\]\]/)?.[1] ?? 0) : 0;
    if (total) {
      const done = messages.slice(start).flatMap(blocksOf).filter((b) => b.type === "tool_result").length;
      loop = { total, done, mark: marksIn(blocksOf(messages[start]).map((b) => b.text ?? "").join("\n"))[0] };
    }
  }

  let content;
  if (loop && loop.done < loop.total) content = { type: "tool_use", name: "Bash", input: { command: `seq ${10000 + loop.done} ${14700 + loop.done}`, description: "grow the conversation" } };
  else if (loop) content = { type: "text", text: `REPLY(${loop.mark})` };
  else if (trigger?.[1] === "DO") content = { type: "tool_use", ...readTask(trigger[2]) };
  else if (result) content = { type: "text", text: "TOOLDONE" };
  else content = { type: "text", text: `REPLY(${marksIn(typed)[0] ?? "x"})` };
  return { content, trigger: trigger?.[0], slowMs: trigger?.[1] === "SLOW" ? Number(trigger[2]) : 0, hang: trigger?.[1] === "HANG", result, typed, isMain };
}

function answer(req, res, raw, arrived) {
  let body = {};
  try { body = JSON.parse(raw); } catch { /* answered as an empty request */ }
  const id = `${process.pid}-${++count}`, p = plan(body, (key) => JSON.parse(readFileSync(join(OUT, "do", `${key}.json`), "utf8")));
  const token = req.headers.authorization?.replace(/^Bearer /i, "") ?? req.headers["x-api-key"] ?? "";
  write({
    kind: "call", id, t: arrived, token: token ? fingerprint(token) : "none", model: body.model, tools: body.tools?.length ?? 0,
    toolNames: p.isMain ? body.tools.map((t) => t.name).filter((n) => n?.startsWith("mcp__")) : undefined,
    newMarks: marksIn(p.typed), allMarks: p.isMain ? marksIn(JSON.stringify(body.messages)) : [], bytes: raw.length, trigger: p.trigger,
    result: p.result ? { error: !!p.result.is_error, text: JSON.stringify(p.result.content ?? "").slice(0, 600) } : undefined,
  });
  if (p.content.type === "tool_use") p.content.id = `toolu_${id.replace("-", "x")}`;
  const stop = p.content.type === "tool_use" ? "tool_use" : "end_turn", message = { id: `msg_${id}`, type: "message", role: "assistant", model: body.model };
  const finish = () => write({ kind: "done", id, t: Date.now() });
  res.on("close", () => { if (!res.writableFinished) write({ kind: "aborted", id, t: Date.now() }); });

  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...message, content: [p.content], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }), finish);
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_${id}` });
  send(res, "message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  const stream = () => {
    if (p.content.type === "tool_use") {
      send(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { ...p.content, input: {} } });
      send(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(p.content.input) } });
    } else {
      send(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p.hang ? "HALFANSWER" : p.content.text } });
      if (p.hang) return;
    }
    send(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    send(res, "message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
    send(res, "message_stop", { type: "message_stop" });
    res.end(finish);
  };
  if (p.slowMs) setTimeout(stream, p.slowMs); else stream();
}

export function serve(port = API_PORT) {
  const server = http.createServer((req, res) => {
    const arrived = Date.now(), chunks = [];
    req.on("data", (c) => chunks.push(c)).on("end", () => {
      if (req.url.startsWith("/v1/messages") && !req.url.includes("count_tokens")) return answer(req, res, Buffer.concat(chunks).toString("utf8"), arrived);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 10 }));
    });
  });
  return new Promise((ready) => server.listen(port, "127.0.0.1", () => ready(server)));
}
if (process.argv[1] === import.meta.filename) await serve();
