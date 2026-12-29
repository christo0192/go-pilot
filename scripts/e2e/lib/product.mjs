// Go-pilot as the owner uses it: its commands, its panes, its record files. No test switch, no private function.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { API_URL, HOME, note, outFile, readJson, run, saveOut, sh, until, userEnv } from "./base.mjs";
import { openPane, press, screen, shot, toPrompt, type } from "./herdr.mjs";
import { addressFor, tokenFor } from "./secrets.mjs";

export const INSTALL = process.env.E2E_INSTALL ?? join(HOME, "Go-pilot");
export const RECORDS = join(HOME, ".local/state/gopilot/sessions");
export const CONFIG = join(HOME, ".config/gopilot/config.json");
export const accountDir = (name) => name === "main" ? join(HOME, ".claude") : join(HOME, ".local/share/gopilot/accounts", name);

let commands = 0;
export function gopilot(...args) {
  const r = run("gopilot", args, { cwd: HOME, timeout: 180_000 });
  saveOut(`cmd-${String(++commands).padStart(3, "0")}-${process.pid}-${args[0]}.txt`, `$ gopilot ${args.join(" ")}\nexit ${r.code} after ${r.ms} ms\n--- out\n${r.out}\n--- err\n${r.err}\n`);
  return r;
}
export const record = (name) => readJson(join(RECORDS, `${name}.json`));
export const recordNames = () => existsSync(RECORDS) ? readdirSync(RECORDS).filter((f) => f.endsWith(".json")).map((f) => basename(f, ".json")) : [];

// What a PC's own Claude settings look like before Go-pilot adds accounts. `permissions` is one of the keys `account add` copies.
export function writeMainSettings(extra = {}) {
  const file = join(HOME, ".claude/settings.json");
  mkdirSync(dirname(file), { recursive: true });
  const old = readJson(file, {});
  writeFileSync(file, JSON.stringify({ ...old, permissions: { allow: ["Bash"], defaultMode: "default" }, env: { ...loginEnv("main") }, ...extra }, null, 2), { mode: 0o600 });
}
export const loginEnv = (account) => ({ CLAUDE_CODE_OAUTH_TOKEN: tokenFor(account), ANTHROPIC_BASE_URL: API_URL, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

// `gopilot account add`, in a pane, with the owner's part done the way the text on the screen tells them.
export async function addAccount(name, { address = false, settings = {} } = {}) {
  const pane = openPane(HOME, `add-${name}`), file = join(accountDir(name), "settings.json");
  type(pane, `gopilot account add ${name}; echo ADD-EXIT=$?`);
  // A pane is narrow and breaks words at its edge, so words are looked for without spaces and line ends.
  const text = () => screen(pane).join("\n"), packed = () => text().replace(/\s+/g, "");
  const asked = await until(() => existsSync(file) && /pressEnter/i.test(packed()), 60_000, 200);
  shot(pane, `account-${name}-steps`);
  if (asked === null) return { ok: false, why: "the steps never appeared", pane };
  const before = readFileSync(file, "utf8"), hadPlace = before.includes("PASTE-HERE");
  const json = JSON.parse(before.replace("PASTE-HERE", tokenFor(name)));
  json.env = { ...json.env, ...loginEnv(name) };
  writeFileSync(file, JSON.stringify({ ...json, ...settings, permissions: { ...json.permissions, ...settings.permissions } }, null, 2));
  // The address stands for the owner's: Claude keeps it here, and `claude auth status` can print it.
  if (address) writeFileSync(join(accountDir(name), ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: addressFor(name), organizationName: addressFor(name) } }), { mode: 0o600 });
  press(pane, "enter");
  await until(() => /ADD-EXIT=\d/.test(packed()), 60_000, 200);
  shot(pane, `account-${name}-done`);
  return { ok: /ADD-EXIT=0/.test(packed()), hadPlace, copied: json.permissions?.allow?.includes("Bash") === true, why: text().slice(-400), pane };
}

export async function newSession(s) {
  mkdirSync(s.project, { recursive: true });
  const r = gopilot("new", s.project, "--name", s.name, "--account", s.account);
  await until(() => record(s.name)?.pane, 20_000);
  s.pane = record(s.name)?.pane;
  if (!s.pane) { note(`${s.name}: no session after "gopilot new" (exit ${r.code}): ${(r.err || r.out).slice(-300)}`); return { ok: false, seen: [] }; }
  const p = await toPrompt(s.pane, s.name);
  s.conversation = record(s.name)?.conversation;
  return p;
}
export function refreshPanes(sessions) { for (const s of sessions) s.pane = record(s.name)?.pane ?? s.pane; }

// The Claude that belongs to a session, found by its conversation id: folder, account, count.
export function claudeOf(s) {
  const id = record(s.name)?.conversation;
  if (!id) return [];
  return sh(`pgrep -f -- '${id}'`).split("\n").filter(Boolean).map(Number).flatMap((pid) => {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"), env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      const program = basename(args[0]) === "node" ? basename(args[1] ?? "") : basename(args[0]);
      if (!/^claude|^cli\.js/.test(program)) return [];
      const get = (key) => env.find((e) => e.startsWith(`${key}=`))?.slice(key.length + 1);
      return [{ pid, cwd: readlinkSync(`/proc/${pid}/cwd`), configDir: get("CLAUDE_CONFIG_DIR") ?? null, tmp: get("TMPDIR") ?? null, herdrEnv: get("HERDR_ENV") ?? null, resumed: args.includes("--resume"), cgroup: readFileSync(`/proc/${pid}/cgroup`, "utf8").trim() }];
    } catch { return []; }
  });
}
export function setConfig(values) {
  mkdirSync(dirname(CONFIG), { recursive: true });
  writeFileSync(CONFIG, JSON.stringify({ ...readJson(CONFIG, {}), ...values }, null, 2));
  chmodSync(CONFIG, 0o600);
}
export function task(key, name, input) {
  mkdirSync(outFile("do"), { recursive: true });
  writeFileSync(join(outFile("do"), `${key}.json`), JSON.stringify({ name, input }));
}
export const bashTask = (key, command) => task(key, "Bash", { command, description: "simulation step" });
export const startGopilot = () => run("bash", [join(INSTALL, "scripts/gopilot-session.sh"), "start"], { cwd: HOME, timeout: 120_000, env: userEnv() });
