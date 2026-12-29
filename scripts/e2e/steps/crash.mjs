// P3: everything is killed in the middle of the work, and comes back.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadState, note, outFile, saveState, sh, sleep, until, userEnv } from "../lib/base.mjs";
import { calls, callsWith, fingerprint } from "../lib/apilog.mjs";
import { askAll, herdr, screen, shot, type } from "../lib/herdr.mjs";
import { mark } from "../lib/marks.mjs";
import { accountDir, bashTask, claudeOf, gopilot, record, refreshPanes, startGopilot } from "../lib/product.mjs";
import { screenKind } from "../lib/screens.mjs";
import { tokenFor } from "../lib/secrets.mjs";

const LINES = () => outFile("one-line.txt");
const SLEEP = "7654.321"; // an unusual number, so that exactly this command can be found again
const lineCount = () => existsSync(LINES()) ? readFileSync(LINES(), "utf8").split("\n").filter(Boolean).length : 0;
const leftOver = () => sh(`pgrep -fc '[s]leep ${SLEEP}'`) !== "0";

export async function breakOff() {
  const state = loadState(), { sessions } = state;
  refreshPanes(sessions);
  bashTask("line", `echo line >> '${LINES()}'; sleep ${SLEEP}`);
  for (const s of sessions) type(s.pane, s.i === 7 ? "write MARK-HALF7 [[DO:line]]" : `long MARK-HALF${s.i} [[HANG]]`);
  const middle = () => sessions.slice(0, 7).filter((s) => callsWith(`MARK-HALF${s.i}`).some((c) => !c.done && !c.aborted)).length;
  await until(() => middle() === 7 && lineCount() === 1 && leftOver(), 20_000);
  mark("P3", "sessions in the middle of an answer when everything is killed", middle(), "=", 7);
  mark("P3", "lines written by the command of the eighth session", lineCount(), "=", 1);
  saveState({ ...state, crashAt: Date.now() });
}

// As in a crash: no warning, nothing gets to clean up. Programs that Claude started may survive it (E20).
export async function crash() {
  sh("pkill -9 -x herdr; pkill -9 -x claude; pkill -9 -f 'gopilot.mjs home'; true");
  mark("P3", "Herdr and Claude programs left after the kill", (await until(() => sh("pgrep -xc 'herdr|claude'") === "0", 10_000)) !== null ? 0 : 1, "=", 0);
  note(`the command of session 8 survived the crash: ${leftOver()}`);
  saveState({ ...loadState(), crashAt: Date.now() });
}

export async function backAgain(how = "command") {
  const { sessions, crashAt } = loadState(), started = Date.now();
  if (how === "command") {
    startGopilot();
    const r = gopilot("restore", "--json");
    let json = null; try { json = JSON.parse(r.out); } catch { /* judged below */ }
    mark("P3", "`gopilot restore --json` exit code", r.code, "=", 0, "", (r.err || r.out).slice(-300));
    mark("P3", "`gopilot restore --json` printed JSON", json !== null, "=", true);
  }
  const ready = (s) => { s.pane = record(s.name)?.pane; return claudeOf(s).length === 1 && screenKind(screen(s.pane)) === "ready"; };
  await until(() => sessions.every(ready), 120_000, 500);
  const back = sessions.filter(ready);
  sessions.forEach((s) => shot(s.pane, `back-${s.name}`));
  mark("P3", `sessions back at a prompt (${Math.round((Date.now() - started) / 1000)} s after the ${how})`, back.length, "=", 8, "", sessions.filter((s) => !back.includes(s)).map((s) => s.name).join(" "));
  const right = sessions.filter((s) => { const [c] = claudeOf(s); return c && c.cwd === s.project && c.configDir === (s.account === "main" ? null : accountDir(s.account)) && record(s.name).conversation === s.conversation; });
  mark("P3", "back in the right project, account and conversation", right.length, "=", 8, "", sessions.filter((s) => !right.includes(s)).map((s) => `${s.name}:${JSON.stringify(claudeOf(s)[0] ?? null)}`).join(" ").slice(0, 400));
  // Proving that nothing happens needs a period of watching; everything is already at its prompt here.
  await sleep(8000);
  mark("P3", "model calls before anyone typed", calls().filter((c) => c.t > crashAt).length, "=", 0);
  mark("P3", "the command of the eighth session was not run again: lines in the file", lineCount(), "=", 1);
  mark("P3", "its old copy is no longer running", leftOver(), "=", false);
  const asked = await askAll(sessions, "BACK");
  mark("P3", "sessions that answer after the restart", asked.answered, "=", 8, "", asked.silent.join(" "));
  const last = (s) => callsWith(`MARK-BACK${s.i}`).at(-1);
  mark("P3", "with their earlier conversation", sessions.filter((s) => last(s)?.allMarks.includes(`MARK-UP${s.i}`)).length, "=", 8);
  mark("P3", "with the request that was cut off", sessions.filter((s) => last(s)?.allMarks.includes(`MARK-HALF${s.i}`)).length, "=", 8);
  mark("P3", "with the login of their own account", sessions.filter((s) => last(s)?.token === fingerprint(tokenFor(s.account))).length, "=", 8);
  const pids = () => sessions.map((s) => claudeOf(s).map((c) => c.pid).join("+")).join();
  const before = pids(), again = gopilot("restore", "--json");
  mark("P3", "a second restore starts nothing twice", again.code === 0 && pids() === before, "=", true, "", `exit ${again.code}`);
}

// After a power cut the number in an old lock can belong to a different, living program (M9).
export async function staleLock() {
  const dir = join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`, "gopilot"), list = () => existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String) : [];
  const other = spawn("sleep", ["600"], { stdio: "ignore" });
  // The lock of a running `gopilot restore`: the file that names a process with "restore" on its command line.
  const holder = () => {
    for (const f of list()) {
      try {
        const file = join(dir, f), text = readFileSync(file, "utf8");
        for (const [pid] of text.matchAll(/\b\d{2,}\b/g)) if (/restore/.test(readFileSync(`/proc/${pid}/cmdline`, "utf8"))) return { file, text, pid };
      } catch { /* gone already, or not a process */ }
    }
    return null;
  };
  let left = null;
  for (let attempt = 0; attempt < 20 && !left; attempt++) {
    const child = spawn("gopilot", ["restore"], { env: userEnv(), stdio: "ignore" });
    while (!left && child.exitCode === null) { left = holder(); if (left) process.kill(Number(left.pid), "SIGKILL"); else await new Promise(setImmediate); }
    await until(() => child.signalCode || child.exitCode !== null, 5000);
    if (left && !existsSync(left.file)) left = null;
  }
  if (left) writeFileSync(left.file, left.text.replaceAll(new RegExp(`\\b${left.pid}\\b`, "g"), String(other.pid)));
  mark("P3", "an old lock was left behind and now names a living other program", left !== null, "=", true, "", left ? "" : `files seen: ${list().join(" ")}`);
  const r = gopilot("restore", "--json");
  mark("P3", "restore in spite of the old lock: exit code", r.code, "=", 0, "", (r.err || r.out).slice(-200));
  mark("P3", "restore in spite of the old lock took", r.ms, "<=", 20_000, "ms");
  other.kill();
  herdr("workspace", "list");
}
