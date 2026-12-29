// The real Herdr, driven through its command line, as the owner's keyboard and eyes.
import { note, run, saveOut, sleep, until } from "./base.mjs";
import { nextKey, screenKind, showsReply } from "./screens.mjs";

const SESSION = process.env.GOPILOT_HERDR_SESSION ?? "gopilot";
export function herdr(...args) {
  const r = run("herdr", ["--session", SESSION, ...args], { timeout: 30_000 });
  let json; try { json = JSON.parse(r.out || r.err); } catch { /* plain text */ }
  return { ...r, json: json?.result ?? json };
}
export const herdrUp = () => herdr("workspace", "list").code === 0;
export const workspaces = () => herdr("workspace", "list").json?.workspaces ?? [];
export const openPane = (cwd, label) => herdr("workspace", "create", "--cwd", cwd, "--label", label, "--no-focus").json?.root_pane?.pane_id;
export const type = (pane, text) => herdr("pane", "run", pane, text);
export const press = (pane, ...keys) => herdr("pane", "send-keys", pane, ...keys);
export const screen = (pane) => herdr("pane", "read", pane, "--source", "visible").out.split("\n").map((l) => l.trimEnd()).filter(Boolean);
export const programs = (pane) => herdr("pane", "process-info", "--pane", pane).json?.process_info?.foreground_processes ?? [];

let shots = 0;
export function shot(pane, name) {
  const lines = pane ? screen(pane) : ["(no pane)"];
  saveOut(`screen-${String(++shots).padStart(3, "0")}-${process.pid}-${name}.txt`, `${lines.join("\n")}\n`);
  return lines;
}

// Walk through Claude's own first screens (theme, safety notes, trust) to a working prompt.
// Each key waits until the screen has changed, so no screen is answered twice.
export async function toPrompt(pane, name, limitMs = 90_000) {
  const seen = [], end = Date.now() + limitMs;
  let readySince = null;
  while (Date.now() < end) {
    const lines = screen(pane), kind = screenKind(lines);
    // Claude can draw one more question over a prompt that was already there, so the prompt has to stay for a moment.
    if (kind === "ready") { readySince ??= Date.now(); if (Date.now() - readySince >= 2500) return { ok: true, seen }; await sleep(100); continue; }
    readySince = null;
    if (kind === "login") { shot(pane, `${name}-login`); return { ok: false, seen: [...seen, "login"] }; }
    const key = nextKey(kind, lines);
    if (!key) { await sleep(100); continue; }
    if (seen.at(-1) !== kind) { seen.push(kind); shot(pane, `${name}-${kind}`); }
    press(pane, key);
    const before = lines.join("\n");
    await until(() => screen(pane).join("\n") !== before, 5000);
  }
  note(`${name}: no prompt after ${limitMs} ms:\n${shot(pane, `${name}-stuck`).slice(-14).join("\n")}`);
  return { ok: false, seen };
}

// Type a message and measure until the owner could read the answer.
export const readReply = (pane, mark, limitMs) => until(() => showsReply(screen(pane), mark), limitMs);
export async function ask(session, mark, limitMs = 20_000, extra = "") {
  const started = Date.now();
  type(session.pane, `say ${mark}${extra ? ` ${extra}` : ""}`);
  return (await readReply(session.pane, mark, limitMs)) === null ? null : Date.now() - started;
}
// All at once: type everywhere first, then read. Slowest answer in ms, and who did not answer.
export async function askAll(sessions, tag, limitMs = 20_000, extra = "") {
  const started = Date.now(), marks = sessions.map((s) => `MARK-${tag}${s.i}`);
  sessions.forEach((s, n) => type(s.pane, `say ${marks[n]}${extra ? ` ${extra}` : ""}`));
  const times = await Promise.all(sessions.map((s, n) => readReply(s.pane, marks[n], limitMs)));
  const silent = sessions.filter((_, n) => times[n] === null).map((s) => s.name);
  silent.forEach((name) => shot(sessions.find((s) => s.name === name).pane, `silent-${tag}-${name}`));
  return { answered: sessions.length - silent.length, silent, slowest: silent.length ? null : Date.now() - started, marks };
}
