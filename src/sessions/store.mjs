// One small file per session. It never holds a message, a token or an email.
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, isAbsolute, join, posix, win32 } from "node:path";
import { sleepSync, withLockSync } from "./locks.mjs";
import { sessionsDir } from "./paths.mjs";

export const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TURNS = new Set(["idle", "busy", "asking"]);
let counter = 0;

export const now = () => new Date().toISOString();
const fileOf = (name) => join(sessionsDir(), `${name}.json`);

export function safeName(text) {
  const plain = String(text).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return plain.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "") || "project";
}

function check(rec, name) {
  const ok = rec && rec.v === 1 && rec.name === name && typeof rec.project === "string" && isAbsolute(rec.project)
    && typeof rec.account === "string" && CONVERSATION.test(rec.conversation) && ["open", "closed"].includes(rec.want);
  if (!ok) return null;
  return { ...rec, turn: TURNS.has(rec.turn) ? rec.turn : "idle", turns: Number.isInteger(rec.turns) && rec.turns > 0 ? rec.turns : 0 };
}

function writeTemp(name, rec) {
  mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  const temp = join(sessionsDir(), `.${name}.${process.pid}.${++counter}.tmp`);
  const fd = openSync(temp, "wx", 0o600);
  try { writeSync(fd, `${JSON.stringify(rec)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  return temp;
}

function syncFolder() {
  try {
    const fd = openSync(sessionsDir(), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch {} // Windows cannot do this; only the tests run there
}

function save(name, rec) {
  const temp = writeTemp(name, rec);
  for (let i = 0; ; i += 1) {
    try { renameSync(temp, fileOf(name)); break; } catch (err) {
      if (i >= 20) { rmSync(temp, { force: true }); throw err; }
      sleepSync(10); // Windows refuses while another program reads the old file
    }
  }
  syncFolder();
}

export function getSession(name) {
  if (!NAME.test(String(name))) return null;
  try { return check(JSON.parse(readFileSync(fileOf(name), "utf8")), name); } catch { return null; }
}

// Everything readable, plus the names of files that are not.
export function readAll() {
  let files = [];
  try { files = readdirSync(sessionsDir()); } catch {}
  const sessions = [], broken = [];
  for (const file of files.sort()) {
    if (file.startsWith(".") || !file.endsWith(".json")) continue;
    const name = basename(file, ".json"), rec = getSession(name);
    if (rec) sessions.push(rec); else broken.push(join(sessionsDir(), file));
  }
  sessions.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.name.localeCompare(b.name));
  return { sessions, broken };
}

export const listSessions = () => readAll().sessions;

// Two launches at the same moment get two different names.
export function createSession({ name, project, account }) {
  const base = safeName(name ?? (win32.basename(posix.basename(project)) || "project"));
  for (let i = 1; i < 1000; i += 1) {
    const free = i === 1 ? base : `${base}-${i}`;
    const rec = {
      v: 1, name: free, project, account, conversation: randomUUID(), want: "open", turn: "idle", turns: 0,
      pane: null, createdAt: now(), startedAt: null, lastEnd: null,
    };
    const temp = writeTemp(free, rec);
    try { linkSync(temp, fileOf(free)); syncFolder(); return rec; } catch (err) { if (err.code !== "EEXIST") throw err; }
    finally { rmSync(temp, { force: true }); }
  }
  throw new Error("there are too many sessions with this name");
}

// Changes one record. `change` returns the fields to replace, or nothing.
export function updateSession(name, change, waitMs) {
  if (!NAME.test(String(name))) return null;
  return withLockSync(`rec-${name}`, () => {
    const rec = getSession(name);
    if (!rec) return null;
    const fields = change(rec);
    if (!fields) return rec;
    const next = { ...rec, ...fields };
    save(name, next);
    return next;
  }, waitMs);
}

// For the guard, which runs before every command: no lock when nothing changes.
export function setTurn(name, turn) {
  if (!TURNS.has(turn)) return false;
  const rec = getSession(name);
  if (!rec) return false;
  if (rec.turn === turn) return true;
  return updateSession(name, () => ({ turn }), 1000) !== null;
}
