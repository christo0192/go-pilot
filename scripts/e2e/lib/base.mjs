// Small helpers shared by every step of the simulation. Zero dependencies.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const HERE = resolve(import.meta.dirname, "..");
export const REPO = resolve(HERE, "../..");
export const HOME = homedir();
export const OUT = process.env.E2E_OUT ?? join(process.platform === "win32" ? tmpdir() : HOME, "e2e-out");
export const API_PORT = Number(process.env.E2E_API_PORT ?? 8765);
export const API_URL = `http://127.0.0.1:${API_PORT}`;
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// The commands a person types find `gopilot` and the user manager by themselves; a script started by CI may not.
export function userEnv(extra = {}) {
  const uid = process.getuid?.() ?? 0, runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  return {
    ...process.env,
    PATH: `${HOME}/.local/bin:${HOME}/.npm-global/bin:${process.env.PATH}`,
    XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=${runtime}/bus`,
    ...extra,
  };
}

export function run(file, args = [], options = {}) {
  const started = Date.now();
  const r = spawnSync(file, args, { encoding: "utf8", env: userEnv(), timeout: 120_000, maxBuffer: 64 << 20, ...options });
  return { code: r.status, signal: r.signal, out: r.stdout ?? "", err: r.stderr ?? "", ms: Date.now() - started, error: r.error?.code };
}
export const sh = (command, options) => { const r = run("bash", ["-c", command], options); return (r.out + r.err).trim(); };

// Wait for a condition. Returns the milliseconds it took, or null when it never became true.
export async function until(check, limitMs, everyMs = 50) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try { value = await check(); } catch { /* not ready yet */ }
    if (value) return Math.max(1, Date.now() - started);
    if (Date.now() - started >= limitMs) return null;
    await sleep(everyMs);
  }
}

export function outFile(name) { mkdirSync(OUT, { recursive: true }); return join(OUT, name); }
export const saveOut = (name, text) => writeFileSync(outFile(name), text);
export const note = (text) => { console.log(text); appendFileSync(outFile("steps.log"), `${new Date().toISOString()} ${text}\n`); };
export const readJson = (file, fallback = undefined) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; } };
export const saveState = (state) => saveOut("state.json", JSON.stringify(state, null, 1));
export const loadState = () => readJson(outFile("state.json")) ?? {};
export const jsonLines = (file) => existsSync(file)
  ? readFileSync(file, "utf8").split("\n").flatMap((line) => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } })
  : [];
