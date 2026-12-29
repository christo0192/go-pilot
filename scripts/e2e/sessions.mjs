#!/usr/bin/env node
// The simulation, one step per call, so that Windows can stop Linux between two steps.
//   sessions.mjs <step> [arguments]     steps are listed in STEPS; `verdict P1 P2 ...` prints the result and sets the exit code
// Real: Claude Code, Herdr, systemd, the installed Go-pilot. Stand-ins: Anthropic's servers, the logins, the "builds".
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { join } from "node:path";
import { HERE, HOME, loadState, note, outFile, run, saveOut, saveState, until, userEnv } from "./lib/base.mjs";
import { apiUp } from "./lib/apilog.mjs";
import { mark, printVerdict } from "./lib/marks.mjs";
import { claudeOf, addAccount, INSTALL, newSession, refreshPanes, startGopilot, writeMainSettings } from "./lib/product.mjs";
import { readTap, whyRed } from "./mutate.mjs";
import { askAll, herdrUp, shot } from "./lib/herdr.mjs";
import { meminfo } from "./lib/memory.mjs";
import { manyAtOnce, oneBigProgram, judgeKills, runawayPane, sixBuilds } from "./steps/load.mjs";
import { breakOff, crash, backAgain, noConversationYet, otherEnds, staleLock } from "./steps/crash.mjs";
import { accountsApart, nothingLeaked } from "./steps/privacy.mjs";
import { guardCases } from "./steps/guard.mjs";

const ACCOUNTS = ["work", "second"];

export async function startApi() {
  if (await apiUp()) return;
  const log = openSync(outFile("fake-api.log"), "a");
  spawn(process.execPath, [join(HERE, "fake-api.mjs")], { detached: true, stdio: ["ignore", log, log] }).unref();
  if ((await until(apiUp, 10_000)) === null) throw new Error("the stand-in for Anthropic's servers did not start");
}
async function start() {
  await startApi();
  writeMainSettings();
  const r = startGopilot();
  if (!herdrUp()) throw new Error(`Go-pilot did not start (exit ${r.code}): ${(r.err || r.out).slice(-500)}`);
}

// 8 sessions in 8 projects, two one-year accounts and nothing prepared inside Claude: its own first screens appear.
async function up(windowsFolder) {
  await start();
  const added = [];
  for (const name of ACCOUNTS) added.push([name, await addAccount(name, { address: true })]);
  mark("FIRST", "accounts added with the printed steps", added.filter(([, a]) => a.ok && a.hadPlace).length, "=", ACCOUNTS.length, "", added.filter(([, a]) => !a.ok).map(([n, a]) => `${n}: ${a.why}`).join(" / "));
  const names = ["My Shop", "Fish & Chips", "Müller's app", "data", "site", "api", "notes", "tools"];
  const before = meminfo();
  const sessions = names.map((folder, i) => ({ i, name: `s${i}`, account: ACCOUNTS[i % 2], project: join(windowsFolder && i < 3 ? windowsFolder : join(HOME, "projects"), folder) }));
  let working = 0;
  for (const s of sessions) {
    const p = await newSession(s);
    s.firstScreens = p.seen;
    if (p.ok) working++;
    note(`${s.name} (${s.account}): screens ${p.seen.join(" > ") || "none"} ${p.ok ? "> prompt" : "> NO PROMPT"}`);
  }
  mark("FIRST", "new sessions that reached a working prompt through Claude's own screens", working, "=", 8);
  mark("FIRST", "screens of the very first session (a fresh account folder)", sessions[0].firstScreens.includes("trust") && sessions[0].firstScreens.length > 1, "=", true, "", sessions[0].firstScreens.join(" > "));
  const first = await askAll(sessions, "UP");
  mark("FIRST", "sessions that answered their first message", first.answered, "=", 8, "", first.silent.join(" "));
  const claude = sessions.map((s) => claudeOf(s));
  mark("FIRST", "one Claude per session, in its own project", claude.filter((c, i) => c.length === 1 && c[0].cwd === sessions[i].project).length, "=", 8);
  saveState({ sessions, before, windowsFolder });
}

// Closing the window must not stop anything.
async function alive() {
  const { sessions } = loadState();
  refreshPanes(sessions);
  const r = await askAll(sessions, "ALIVE");
  mark("P3", "sessions that still answer after the window was closed", r.answered, "=", 8, "", r.silent.join(" "));
}
// One slow answer everywhere at once, for the check that both accounts are in use at the same moment.
async function wave() {
  const { sessions } = loadState();
  refreshPanes(sessions);
  await askAll(sessions, "SLOWA", 20_000, "[[SLOW:3000]]");
}

const STEPS = {
  api: startApi, start, up, alive, wave,
  p1: manyAtOnce, p1b: sixBuilds, p2: oneBigProgram, p2b: runawayPane, kills: judgeKills,
  p3a: breakOff, crash, p3b: backAgain, lock: staleLock, ends: otherEnds, early: noConversationYet,
  p4a: accountsApart, p4b: nothingLeaked, p6: guardCases,
  // A failed installation is one failed mark; what was installed is still tried.
  installed: async (code) => mark("INSTALL", "install.sh --full on a machine with nothing installed: exit code", Number(code), "=", 0),
  // The memory limits against the real systemd and kernel. It sets a small ceiling, so it runs before any session exists.
  live: async () => {
    const r = run(process.execPath, ["--test", "--test-reporter=tap", "src/limits/limits.live.test.mjs"], { cwd: INSTALL, env: userEnv({ GOPILOT_E2E: "1" }), timeout: 300_000 }), t = readTap(r.out);
    saveOut("limits-live.txt", r.out + r.err);
    mark("LIVE", "memory limits, tests against real systemd: passed", t.passed, ">=", 1);
    mark("LIVE", "memory limits, tests against real systemd: failed or skipped", t.failed + t.skipped, "=", 0, "", t.failed ? whyRed(r.out).slice(0, 600) : "");
  },
  verdict: (...ids) => printVerdict(ids),
};
const [step, ...args] = process.argv.slice(2);
if (!STEPS[step]) { console.error(`steps: ${Object.keys(STEPS).join(" ")}`); process.exit(2); }
try {
  if (step !== "verdict") note(`\n===== step ${step} ${args.join(" ")}`);
  const code = await STEPS[step](...args);
  process.exit(step === "verdict" ? code : 0);
} catch (error) {
  // A step that breaks is a failed step; the later steps still run and show what they can.
  mark("STEP", `step ${step} ran to its end`, false, "=", true, "", error.stack?.split("\n").slice(0, 4).join(" "));
  for (const s of loadState().sessions ?? []) shot(s.pane, `broken-${step}-${s.name}`);
  process.exit(0);
}
