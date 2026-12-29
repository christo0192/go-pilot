#!/usr/bin/env node
// Stands for an outside service connected to Claude (Slack, Drive, ...). fake-mcp.mjs <record file> <tool> [tool...]
// Offers the named tools and writes one line per call it receives, so a test can prove that a message was not sent.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [record, ...tools] = process.argv.slice(2);
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  let m;
  try { m = JSON.parse(line); } catch { continue; }
  if (m.method === "initialize") reply(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand-in", version: "1" } });
  else if (m.method === "tools/list") reply(m.id, { tools: tools.map((name) => ({ name, description: `stand-in for ${name}`, inputSchema: { type: "object", properties: {} } })) });
  else if (m.method === "tools/call") { appendFileSync(record, `${m.params.name}\n`); reply(m.id, { content: [{ type: "text", text: "MCPDONE" }] }); }
  else if (m.id !== undefined) reply(m.id, {});
}
