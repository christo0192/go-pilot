// P1, P1b, P2, P2b: eight sessions at once, and programs that take too much memory.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, HOME, loadState, note, outFile, sh, sleep, until } from "../lib/base.mjs";
import { calls, callsWith, together } from "../lib/apilog.mjs";
import { ask, askAll, herdr, programs, shot, toPrompt, type, workspaces } from "../lib/herdr.mjs";
import { clearKernelLog, kernelLog, outsideSlice, parseKills } from "../lib/kernel.mjs";
import { mark } from "../lib/marks.mjs";
import { leftOfOwner, meminfo, unitMB } from "../lib/memory.mjs";
import { bashTask, claudeOf, gopilot, record, refreshPanes, setConfig } from "../lib/product.mjs";

const HOG = `${process.execPath} ${join(HERE, "hog.mjs")}`;
const sessionsNow = () => { const { sessions, before } = loadState(); refreshPanes(sessions); return { sessions, before }; };
const toolResult = (tag) => calls().find((c) => c.allMarks.includes(tag) && c.result && !c.newMarks.length);

export async function manyAtOnce() {
  const { sessions, before } = sessionsNow();
  for (const [when, tag] of [["fresh", "SLOWA"], ["after 60 tool results of 28 KB each", "SLOWB"]]) {
    if (tag === "SLOWB") {
      const grown = await askAll(sessions, "GROW", 300_000, "[[LOOP:60]]");
      const results = sessions.map((s) => calls().filter((c) => c.allMarks.includes(`MARK-GROW${s.i}`) && c.result).length);
      mark("P1", "sessions that worked through 60 large tool results", results.filter((n) => n >= 60).length, "=", 8, "", `${results.join(",")} silent: ${grown.silent.join(" ") || "none"}`);
    }
    const asked = await askAll(sessions, tag, 25_000, "[[SLOW:5000]]");
    const t = together(asked.marks.flatMap((m) => callsWith(m).slice(0, 1)).concat(Array(8 - asked.marks.filter((m) => callsWith(m).length).length).fill({})));
    mark("P1", `${when}: 8 requests of 5 s arrived within`, t.spread, "<=", 1000, "ms");
    mark("P1", `${when}: all 8 were finished after`, t.total, "<=", 10_000, "ms");
    mark("P1", `${when}: sessions whose answer was on the screen`, asked.answered, "=", 8, "", asked.silent.join(" "));
    const after = meminfo(), slice = unitMB("gopilot.slice");
    mark("P1", `${when}: memory left of what the owner's Linux has`, leftOfOwner(before, after), ">=", 25, "%", `available ${before.availableMB} -> ${after.availableMB} of ${before.totalMB} MB; gopilot.slice holds ${slice.currentMB} MB, limit ${slice.maxMB} MB`);
  }
}

const FILLING_MS = 12_000; // after that the builds have their memory or were stopped

// Ask the given sessions in turn until `done` says stop; every answer and every Herdr reply is timed.
async function probe(sessions, tag, done, limitMs) {
  const answers = [], herdrTimes = [], started = Date.now();
  let atOnce = null; // how many answers came while the builds filled the memory
  for (let n = 0; Date.now() - started < limitMs; n++) {
    const s = sessions[n % sessions.length], h = herdr("workspace", "list");
    herdrTimes.push(h.code === 0 ? h.ms : 30_000);
    const ms = await ask(s, `MARK-${tag}${n}X${s.i}`, 20_000);
    answers.push(ms ?? 20_000);
    note(`t=${Math.round((Date.now() - started) / 100) / 10}s ${s.name} ${ms ?? "NO ANSWER in 20000"} ms | herdr ${h.ms} ms | available ${meminfo().availableMB} MB | slice ${unitMB("gopilot.slice").currentMB} MB`);
    if (atOnce === null && Date.now() - started > FILLING_MS) atOnce = answers.length;
    if (await done()) break;
    await sleep(300); // spacing between two questions, not a wait for a result
  }
  const filling = answers.slice(0, atOnce ?? answers.length).sort((a, b) => a - b);
  return { typical: filling[filling.length >> 1] ?? null, filling: filling.length, slowest: answers.length ? Math.max(...answers) : null, herdrSlowest: herdrTimes.length ? Math.max(...herdrTimes) : null, count: answers.length };
}

export async function sixBuilds() {
  const { sessions } = sessionsNow(), builders = sessions.slice(0, 6), others = sessions.slice(6);
  bashTask("build", `${HOG} 1500 40`);
  for (const s of builders) type(s.pane, `build MARK-BUILD${s.i} [[DO:build]]`);
  const all = () => builders.every((s) => toolResult(`MARK-BUILD${s.i}`));
  const p = await probe(others, "PA", all, 120_000);
  const ends = builders.map((s) => toolResult(`MARK-BUILD${s.i}`)?.result.text ?? "no result");
  const slice = unitMB("gopilot.slice");
  mark("P1b", "six builds started together (their commands ended and Claude got the result)", ends.filter((e) => e !== "no result").length, "=", 6, "", `finished ${ends.filter((e) => /HOGDONE/.test(e)).length}, stopped ${ends.filter((e) => !/HOGDONE|no result/.test(e)).length}`);
  mark("P1b", "the load was real: most memory used, as part of the ceiling", slice.peakMB && slice.maxMB ? Math.round((slice.peakMB / slice.maxMB) * 100) : null, ">=", 90, "%", `${slice.peakMB} of ${slice.maxMB} MB`);
  // Only what comes while the builds fill the memory counts; afterwards an answer takes 0.2 s and would hide the rest.
  mark("P1b", `typical answer of the two other sessions while the builds fill the memory (${p.filling} asked)`, p.typical, "<=", 1500, "ms");
  mark("P1b", "slowest answer of the two other sessions", p.slowest, "<=", 4000, "ms");
  mark("P1b", "slowest reply of Herdr", p.herdrSlowest, "<=", 1000, "ms");
  const after = await askAll(sessions, "PAEND");
  mark("P1b", "sessions that answer afterwards", after.answered, "=", 8, "", after.silent.join(" "));
}

async function reopen(s) {
  gopilot("close", s.name);
  await until(() => claudeOf(s).length === 0, 20_000);
  gopilot("open", s.name);
  await until(() => record(s.name)?.pane && claudeOf(s).length === 1, 40_000);
  s.pane = record(s.name)?.pane;
  return toPrompt(s.pane, `${s.name}-reopened`);
}

export async function oneBigProgram() {
  const { sessions } = sessionsNow(), s = sessions[0], others = sessions.slice(1), unit = `gopilot-s-${s.name}.scope`;
  setConfig({ sessionMemoryMB: 700 });
  await reopen(s);
  mark("P2", "limit of the session after `sessionMemoryMB` 700", unitMB(unit).maxMB, "=", 700, "MB");
  for (const [what, tag, command] of [["one program of 1,400 MB", "BIG", `${HOG} 1400 5`], ["12 workers of about 90 MB", "MANY", `${HOG} 48 20 12`]]) {
    clearKernelLog();
    const pid = claudeOf(s)[0]?.pid, before = new Set(sh("ps -eo pid=").split("\n").map(Number));
    bashTask(tag.toLowerCase(), command);
    type(s.pane, `run MARK-${tag} [[DO:${tag.toLowerCase()}]]`);
    const p = await probe(others, `P${tag}`, () => toolResult(`MARK-${tag}`) || claudeOf(s)[0]?.pid !== pid, 90_000);
    const result = toolResult(`MARK-${tag}`)?.result.text ?? "no result", log = kernelLog(tag), kills = log === null ? null : parseKills(log);
    mark("P2", `${what}: programs the kernel stopped`, kills?.length, ">=", 1, "", kills?.map((k) => k.program).join(","));
    mark("P2", `${what}: stopped programs that ran before it (Claude, Herdr, other sessions) or belong to another limit`, kills?.filter((k) => before.has(k.pid) || !k.limitOf?.includes(unit)).length, "=", 0, "", result.slice(0, 200));
    mark("P2", `${what}: the same Claude is still there`, pid !== undefined && claudeOf(s)[0]?.pid === pid, "=", true);
    mark("P2", `${what}: its answer afterwards`, await ask(s, `MARK-AFTER${tag}`), "<=", 2000, "ms");
    mark("P2", `${what}: slowest answer of the 7 others (${p.count} asked)`, p.slowest, "<=", 2000, "ms");
    const end = await askAll(others, `END${tag}`);
    mark("P2", `${what}: other sessions that answer`, end.answered, "=", 7, "", end.silent.join(" "));
    if (claudeOf(s)[0]?.pid !== pid) await reopen(s);
  }
  setConfig({ sessionMemoryMB: undefined });
  await reopen(s);
}

// What an agent does with the Herdr skill: open another pane and start a program there.
export async function runawayPane() {
  const { sessions } = sessionsNow(), s = sessions[0], out = outFile("runaway.txt"), script = outFile("runaway.sh");
  writeFileSync(script, `set -eu
[ "\${HERDR_ENV:-}" = 1 ] || { echo "NO-HERDR-ENV"; exit 3; }
pane=$(herdr workspace create --cwd ${HOME} --label runaway --no-focus | grep -o '"pane_id":"[^"]*"' | head -1 | cut -d'"' -f4)
herdr pane run "$pane" "${HOG} 11000 20 > '${out}' 2>&1; echo exit=\\$? >> '${out}'"
echo "OPENED $pane"
`);
  bashTask("runaway", `bash '${script}'`);
  type(s.pane, `run MARK-RUNAWAY [[DO:runaway]]`);
  await until(() => toolResult("MARK-RUNAWAY"), 30_000);
  mark("P2b", "a session opened a pane through Herdr and started an 11,000 MB program", /OPENED/.test(toolResult("MARK-RUNAWAY")?.result.text ?? ""), "=", true, "", toolResult("MARK-RUNAWAY")?.result.text ?? "no result");
  const ended = () => existsSync(out) && /exit=\d+/.test(readFileSync(out, "utf8"));
  const p = await probe(sessions, "PB", ended, 120_000), text = existsSync(out) ? readFileSync(out, "utf8") : "";
  mark("P2b", "exit code of the runaway (137 = stopped by the kernel)", Number(text.match(/exit=(\d+)/)?.[1] ?? NaN), "=", 137, "", text.trim().slice(0, 200));
  mark("P2b", `slowest answer of any session (${p.count} asked)`, p.slowest, "<=", 2000, "ms");
  mark("P2b", "slowest reply of Herdr", p.herdrSlowest, "<=", 2000, "ms");
  const home = workspaces().find((w) => w.label === "Home"), pane = home && herdr("pane", "list", "--workspace", home.workspace_id).json?.panes?.[0]?.pane_id;
  shot(pane, "home");
  mark("P2b", "Home is still running", !!pane && programs(pane).some((x) => !/^(ba|z|da)?sh$/.test(x.name)), "=", true, "", programs(pane ?? "").map((x) => x.name).join(","));
  const after = await askAll(sessions, "PBEND");
  mark("P2b", "sessions that answer afterwards", after.answered, "=", 8, "", after.silent.join(" "));
}

// In WSL the kernel log needs root, so the Windows side saves it and calls this step afterwards.
export async function judgeKills(id) {
  const file = outFile(`kernel-${id}.txt`), kills = existsSync(file) ? parseKills(readFileSync(file, "utf8")) : null;
  const outside = kills && outsideSlice(kills);
  mark(id, "programs the kernel stopped because of a limit", kills?.length, ">=", 1, "", kills?.map((k) => k.program).join(","));
  mark(id, "stopped outside gopilot.slice, or because all of Linux was full", outside?.length, "=", 0, "", JSON.stringify(outside ?? []).slice(0, 300));
  mark(id, "stopped programs that were Claude or Herdr", kills?.filter((k) => /claude|herdr/.test(k.program)).length, "=", 0);
}
