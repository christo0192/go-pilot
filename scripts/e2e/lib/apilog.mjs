// Reads what the stand-in for Anthropic's servers recorded. The log holds a fingerprint of each token, never a token.
import { createHash } from "node:crypto";
import { API_URL, jsonLines, outFile } from "./base.mjs";

export const fingerprint = (token) => createHash("sha256").update(token).digest("hex").slice(0, 12);

// One entry per model request: when it arrived, when the last byte left (done), and what was in it.
export function mergeLog(lines) {
  const calls = new Map();
  for (const line of lines) {
    if (line.kind === "call") calls.set(line.id, { ...line });
    else if (calls.has(line.id)) Object.assign(calls.get(line.id), line.kind === "done" ? { done: line.t } : { aborted: line.t });
  }
  return [...calls.values()];
}
export const calls = () => mergeLog(jsonLines(outFile("api.jsonl"))).filter((c) => c.tools > 0);
export const callsWith = (mark, list = calls()) => list.filter((c) => c.newMarks?.includes(mark));

// Did N requests that belong together wait for each other?
export function together(list) {
  if (!list.length || list.some((c) => !c.t || !c.done)) return { spread: null, total: null };
  const first = Math.min(...list.map((c) => c.t));
  return { spread: Math.max(...list.map((c) => c.t)) - first, total: Math.max(...list.map((c) => c.done)) - first };
}
export async function apiUp() { try { return (await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } }
