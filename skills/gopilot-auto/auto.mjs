#!/usr/bin/env node
// gopilot-auto: hands an AI agent one step of work at a time and only moves on when the step has proof.
// Works with any agent that can run a shell command. Zero dependencies.
// State: <project>/.gopilot/auto/ (ignored by git). One run per project folder or worktree.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

// As it was called, not the real path behind a link: Claude pre-approves the path it knows.
const CMD = `node "${resolve(process.argv[1])}"`;
const LANES = ["small", "normal", "high"];
const MAX_ROUNDS = 3;        // review rounds with open findings before the user is asked
const MAX_FAILED_CHECKS = 5; // failed checks in a row before the user is asked
const MAX_IDLE = 3;          // times the agent may be sent back without any progress
const MAX_CHANGED = 5;       // times a check may be out of date before the user is asked

const ALL = LANES, BIG = ["normal", "high"];
// by: someone other than the builder should do it. fresh: the last passed check must be on exactly this code.
const STEPS = [
  { id: "lane", title: "Choose the lane", lanes: ALL, text: () => `Choose by the damage a mistake could do, not by size:
  small   one area, easy to undo, nothing stored or seen by users changes
  normal  a feature or a visible change
  high    stored data, sign-in, permissions, money, messages to people, deletion, live users
If unsure, go one lane up.`, how: () => `${CMD} lane <small|normal|high> "<reason>"` },
  { id: "look", title: "Look at one real thing", lanes: ALL, text: () => `Reproduce the fault, or read the real code and one real example. Do not design from memory.
Write down what you saw: file and line, the real output, the real number.` },
  { id: "ask", title: "Ask the user once", lanes: BIG, skip: true, text: () => `Collect everything you need to know and ask 2 to 4 plain questions together, each with your recommendation.
Skip this step if the request and the files already answer them.`, how: () => `${CMD} ask "<the questions>"` },
  { id: "plan", title: "Write the plan", lanes: ALL, file: "plan.md", text: (s) => s.lane === "small"
    ? `Write it with this heading:
  ## Done when     the exact commands that prove it works`
    : `At most two pages, with these headings:
  ## Done when     the exact commands that prove it works
  ## Users         ${s.lane === "high" ? "10 to 20" : "5 to 10"} things ordinary people will do, one "- " line each: silence, confusion, two
                   things at once, typing instead of clicking, coming back a day later
  ## Goes live     what changes for users the moment this is merged
  ## Undo          how to take it back` },
  { id: "challenge", title: "Let someone attack the plan", lanes: BIG, by: true, file: "challenge.md", text: () => `Give the plan and the code to a fresh agent and tell it to find what will break. Give it no opinion of your own.
Check its main claims yourself, then change the plan. One round only. Write:
  ## Findings      each with its evidence
  ## Changes made  what you changed in the plan, and what you rejected and why` },
  { id: "build", title: "Build it", lanes: ALL, text: (s) => s.back ? `Change this, and nothing else: ${s.back}` : s.rounds
    ? `Round ${s.rounds + 1}: fix the open findings in review.md, and nothing else.`
    : `Work on your own branch or worktree. Build only what the plan says. For a visible or risky change add an off switch.` },
  { id: "tests", title: "Tests by someone else", lanes: BIG, by: true, text: (s) => `A fresh agent writes tests from the plan, not from the code: ${s.lane === "high" ? "every rule in the plan" : "the main paths"}.
Each test must fail when the feature is taken away. A test that copies the code's mistake proves nothing.` },
  { id: "check", title: "Run it", lanes: ALL, text: (s) => `Run every command under "Done when" in plan.md through the line below, one at a time, so the result is recorded.
Then start the real program and use the change once.${s.failed ? `\nFailed ${s.failed} time(s) in a row. Find the cause before you change anything again.` : ""}`,
    how: () => `${CMD} check -- <command>        (repeat for each command)\n  ${CMD} done "<what you saw when you used the real program>"` },
  { id: "review", title: "One review", lanes: ALL, by: true, fresh: true, file: "review.md", text: (s) => `${s.lane === "small" ? "Read the whole change once as a hostile reviewer." : s.rounds ? "The same reviewer checks only the fixes." : "A fresh agent runs the code and tries to break it in both directions: misses and false alarms."}
Write, with counts of what is still open:
  ## Findings
  Open blockers: 0
  Open majors: 0
If a count is not 0, this sends you back to the build step.` },
  { id: "simulate", title: "Try it like a real person", lanes: BIG, skip: true, fresh: true, text: () => `Go through the "Users" list in the plan with the real program, without a script. Read the whole result from start to end.
Skip only if no person uses this directly.` },
  { id: "approve", title: "Get the user's yes", lanes: ALL, fresh: true, skip: (s) => Boolean(s.refused) || s.lane === "small", text: (s) => s.refused ? `The user said no: "${s.refused}"
If they want something changed, go back. If they do not want it published, skip this step; nothing is published then.
If you are not sure what they want, ask again.` : `Before anything that cannot be undone or that people will notice (merge, release, deploy, delete, send): tell the user what
will happen, what was tested and what was not, and ask for a yes.
If their request already allows it, quote that whole sentence instead.${s.lane === "small" ? "\nSkip if the user did not ask to publish; nothing is published then." : ""}`,
    how: (s) => s.refused ? `${CMD} back "<what they want changed>"` : `${CMD} ask "<what will happen, and your question>"\n  or: ${CMD} done --quote "<the whole sentence of theirs that allows it>"` },
  { id: "ship", title: "Ship it", lanes: ALL, skip: true, text: () => `Commit, open the pull request, wait until every automatic check is green, then merge or release if you were allowed to.
Never ignore or retry away a red check: find its cause. If the code must change for that, go back.
Skip if the user did not ask to publish.` },
  { id: "after", title: "Use it once for real", lanes: BIG, skip: true, text: () => `Open the released version, use the change once and check for new errors. Switch things on one at a time.
Skip only if nothing was released.` },
  { id: "report", title: "Write the report", lanes: ALL, file: "report.md", text: (s) => `Plain words, for someone who does not read code:
  ## Works         what now works, and how you know
  ## Not tested    everything you did not run${notes(s).length ? ", including:\n" + notes(s).map((n) => `                   - ${n}`).join("\n") : ""}
  ## You must do   what only the user can do, or "nothing"${s.done.approve?.note ? `\nSay also which words of theirs allowed it to be published: ${s.done.approve.note}` : ""}` },
];
const step = (id) => STEPS.find((x) => x.id === id);

// ---------- state ----------
const runGit = (dir, args, env) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28, env: { ...process.env, ...env } });
const git = (...a) => { const r = runGit(...a); return r.status === 0 ? r.stdout.trim() : null; };
const top = (dir) => git(dir, ["rev-parse", "--show-toplevel"]) ?? resolve(dir);
const folder = (root) => join(root, ".gopilot", "auto");
function find(dir) { // this worktree first, then the main checkout, so building in a worktree keeps the run
  const main = git(dir, ["worktree", "list", "--porcelain"])?.match(/^worktree (.+)$/m)?.[1];
  for (const root of [top(dir), main]) if (root && existsSync(join(folder(root), "state.json"))) return folder(root);
  return null;
}
function load(home) {
  try { const s = JSON.parse(readFileSync(join(home, "state.json"), "utf8")); if (s?.v === 1) return s; } catch {}
  throw new Stop(`The saved run in ${home} cannot be read. Move that folder away and start again.`);
}
function save(home, s, progress = true) {
  s.updatedAt = new Date().toISOString(); if (progress) s.moves = (s.moves ?? 0) + 1;
  s.session = process.env.CLAUDE_CODE_SESSION_ID ?? s.session; // whoever works on the run is the one the hook keeps going
  const tmp = join(home, `state.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 }); renameSync(tmp, join(home, "state.json"));
}
const stepsOf = (s) => STEPS.filter((x) => !s.lane || x.lanes.includes(s.lane));
const current = (s) => s.status === "done" ? null : stepsOf(s).find((x) => !s.done[x.id]) ?? null;
const reopen = (s, ...ids) => { for (const id of ids) delete s.done[id]; };
class Stop extends Error { constructor(message, code = 1) { super(message); this.code = code; } }

// Same content gives the same id, committed or not. Works on a copy of the index and writes new objects to a
// temporary folder, so the user's staging area and repository stay as they are. null: not a Git repository.
function snapshot(dir) {
  const [index, objects] = git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index", "--git-path", "objects"])?.split(/\r?\n/) ?? []; if (!objects) return null;
  const tmp = mkdtempSync(join(tmpdir(), "gopilot-auto-"));
  try {
    const copy = join(tmp, "index");
    // Git trusts the time of a file only if the file is older than the index. A copy with a new time would hide a
    // change made in the same second as the last Git command.
    if (existsSync(index)) { copyFileSync(index, copy); const at = Math.floor(statSync(index).mtimeMs / 1000); utimesSync(copy, at, at); }
    mkdirSync(join(tmp, "objects"));
    const env = { GIT_INDEX_FILE: copy, GIT_OBJECT_DIRECTORY: join(tmp, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: [`"${objects.replace(/\\/g, "/")}"`, process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter) };
    let id; // --sparse: a new file outside a sparse checkout counts too
    for (const args of [["-c", `lfs.storage=${join(tmp, "lfs")}`, "-c", "core.splitIndex=false", "add", "--sparse", "-A", "."], ["write-tree"]]) {
      const r = runGit(dir, args, env); id = r.stdout?.trim();
      if (r.status !== 0) throw new Stop(`Git cannot read this folder, so no check can be tied to the code:\n${String(r.stderr ?? r.error?.message).replace(/^hint:.*\n?/gm, "").trim().slice(0, 600)}\nRepair that, or put what it names into .gitignore. Then run this again.`);
    }
    return { id, files: git(dir, ["-c", "core.quotepath=off", "ls-files", "-s"], env) ?? "" };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
const codeId = (dir) => snapshot(dir)?.id ?? null;
const listing = (home, code) => join(home, "code", `${code}.txt`);
function keepListing(home, s, now) { // which files the checked code had, to be able to name what changed later
  mkdirSync(join(home, "code"), { recursive: true }); writeFileSync(listing(home, now.id), now.files);
  for (const c of s.checks.slice(0, -10)) if (c.code && c.code !== now.id) rmSync(listing(home, c.code), { force: true });
}
function changedFiles(home, code, now) {
  const read = (text) => new Map(text.split("\n").filter(Boolean).map((l) => [l.slice(l.indexOf("\t") + 1), l]));
  let old; try { old = read(readFileSync(listing(home, code), "utf8")); } catch { return ""; }
  const is = read(now?.files ?? ""), names = [...new Set([...old.keys(), ...is.keys()])].filter((f) => old.get(f) !== is.get(f));
  return names.length ? `\nChanged: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}` : "";
}
function notes(s) {
  const out = [];
  for (const [id, d] of Object.entries(s.done)) {
    if (d.because) out.push(`"${step(id).title}": ${d.because}`);
    if (d.skipped) out.push(`"${step(id).title}" was skipped: ${d.skipped}`);
    else if (d.by === "self" && s.lane !== "small") out.push(`"${step(id).title}" was done by the builder, not by someone else`);
  }
  for (const c of new Map(s.checks.filter((c) => c.dropped).map((c) => [c.command, c])).values()) out.push(`the check "${c.command}" failed and was dropped: ${c.dropped}`);
  if (!s.checks.some((c) => c.code)) out.push("the tested code could not be tied to a version, because this folder is not a Git repository");
  return out;
}

// ---------- what the agent reads ----------
const MEANS = "<--yes|--no|--other>", MEANING = "  --yes: they clearly allow it.  --no: they do not, or want something changed first.  --other: they answered another question.";
function show(s, home) {
  if (s.status === "done") return `gopilot-auto: finished. The report is in ${join(home, "report.md")}\n`;
  if (s.status === "waiting") return `gopilot-auto: waiting for the user.\n\n${s.question}\n\nPut this to the user now and end your turn. When they answer:\n  ${CMD} answer ${current(s).id === "approve" ? `${MEANS} ` : ""}"<their exact words>"\n${current(s).id === "approve" ? `${MEANING}\n` : ""}`;
  if (s.status === "paused") return `gopilot-auto: paused, as the user wished: "${s.question}"\n\nTell the user in one or two sentences where things stand, then end your turn. When they want to go on:\n  ${CMD} next\n`;
  if (s.status === "blocked") return `gopilot-auto: stopped. ${s.question}\n\nTell the user what you tried, what is still wrong and what you suggest, then end your turn. When they answer:\n  ${CMD} answer "<their exact words>"\n`;
  const at = current(s), list = stepsOf(s), n = list.indexOf(at) + 1;
  const file = at.file ? `\nFile: ${join(home, at.file)}` : "";
  const how = at.how?.(s) ?? `${CMD} done ${at.by && s.lane !== "small" ? "--by <agent|self> " : ""}"<${at.file ? "one line" : "what you did and what you saw"}>"`;
  return `gopilot-auto: step ${n} of ${list.length}, ${at.title}${s.lane ? ` (${s.lane} lane)` : ""}
Request: ${s.request.length > 300 ? s.request.slice(0, 300) + "…" : s.request}

${at.text(s)}${file}${s.said ? `\n\nThe user just said: "${s.said}"\nIf that changes the task, follow it first.` : ""}

When it is done:
  ${how}${canSkip(at, s) ? `\n  or: ${CMD} skip "<reason>"` : ""}

NOT FINISHED: ${list.length - n + 1} step(s) left. Do this step now and do not end your turn.
Need the user? ${CMD} ask "<question>"
Did the user tell you to stop? ${CMD} pause "<their words>"
${s.done.review || s.done.simulate ? `Must the code change again? ${CMD} back "<what and why>"\n` : ""}`;
}
const canSkip = (at, s) => typeof at.skip === "function" ? at.skip(s) : at.skip;

// ---------- proof ----------
const heading = (text, h) => { const m = text.split(/\r?\n/), i = m.findIndex((l) => new RegExp(`^##\\s+${h}\\b`, "i").test(l)); if (i < 0) return null; const end = m.findIndex((l, k) => k > i && /^##\s/.test(l)); return m.slice(i + 1, end < 0 ? undefined : end).join("\n").trim(); };
function needFile(home, name, heads) {
  let text; try { text = readFileSync(join(home, name), "utf8"); } catch { throw new Stop(`Write ${join(home, name)} first.`); }
  for (const h of heads) if (!heading(text, h)) throw new Stop(`${name} has nothing under "## ${h}".`);
  return text;
}
const counted = (s) => s.checks.slice(s.checksFrom ?? 0).filter((c) => !c.dropped);
const lastPassed = (s) => counted(s).filter((c) => c.exit === 0).at(-1);
const look = (dir) => existsSync(dir) ? snapshot(dir) : null;
// Refuses, names the files, and asks the user before this turns into an endless loop.
function outOfDate(s, home, text, code, now) {
  const names = changedFiles(home, code, now); s.changed = (s.changed ?? 0) + 1;
  if (s.changed >= MAX_CHANGED) { s.status = "blocked"; s.question = `The code was different after the checks ${s.changed} times, so no check counts.${names}`; }
  save(home, s, false);
  throw new Stop(s.status === "blocked" ? show(s, home) : `${text}${names}${names ? "\nIf a program writes such a file while it runs, put the file into .gitignore." : ""}\n\n${show(s, home)}`);
}
function needFreshCheck(s, home) {
  const last = lastPassed(s); if (!last?.code) return;
  const now = look(last.dir); if (now?.id === last.code) return;
  reopen(s, "check", "review", "simulate", "approve");
  outOfDate(s, home, "The code changed after the last check, so that check no longer counts. Run the checks again.", last.code, now);
}
const FORBIDS = /\b(?:no|nope|not|never|without|cannot|stop|wait|(?:do|does|did|ca|wo|is|are|was|were|has|have|had|should|would|could|must|need)n['’]?t)\b/i;
const PROOF = {
  plan(s, home) {
    const text = needFile(home, "plan.md", s.lane === "small" ? ["Done when"] : ["Done when", "Users", "Goes live", "Undo"]);
    const users = (heading(text, "Users") ?? "").split("\n").filter((l) => /^\s*([-*]|\d+[.)])\s+\S/.test(l)).length, want = { small: 0, normal: 5, high: 10 }[s.lane];
    if (users < want) throw new Stop(`"## Users" lists ${users} thing(s); this lane needs at least ${want}.`);
  },
  challenge: (s, home) => void needFile(home, "challenge.md", ["Findings", "Changes made"]),
  build(s, home, o) {
    if (!o.because && s.startCode && codeId(process.cwd()) === s.startCode) throw new Stop(`Nothing has changed in the code yet. Run this from the folder you are building in.\nIf nothing needs to change, say why: ${CMD} done --because "<reason>" "<what you did>"`);
    s.back = null; s.changed = 0;
  },
  check(s, home) {
    const mine = counted(s);
    if (!mine.length) throw new Stop(`No check was recorded. Use: ${CMD} check -- <command>`);
    const latest = new Map(mine.map((c) => [`${c.cwd}\n${c.command}`, c]));
    const bad = [...latest.values()].filter((c) => c.exit !== 0); if (bad.length) throw new Stop(`Still failing: ${bad.map((c) => c.command).join("; ")}\nFind the cause, then run it again. Only if the command itself was wrong: ${CMD} check --drop "<command>" "<reason>"`);
    const last = mine.at(-1), old = [...latest.values()].filter((c) => c.dir === last.dir && c.code !== last.code);
    if (old.length) outOfDate(s, home, `The code changed after these passed, run them again: ${old.map((c) => c.command).join("; ")}`, old[0].code, last.code && look(last.dir));
    const now = last.code && look(last.dir); if (last.code && now?.id !== last.code) outOfDate(s, home, "The code changed after the last check. Run the checks again.", last.code, now);
  },
  review(s, home) {
    const text = needFile(home, "review.md", ["Findings"]), count = (w) => text.match(new RegExp(`^\\W*Open ${w}\\W+(\\d+)`, "im"))?.[1];
    if (count("blockers") === undefined || count("majors") === undefined) throw new Stop(`review.md needs the lines "Open blockers: <number>" and "Open majors: <number>".`);
    const open = Number(count("blockers")) + Number(count("majors")); if (!open) return;
    s.rounds += 1; s.checksFrom = s.checks.length; reopen(s, "build", "check", "review");
    s.startCode = codeId(existsSync(s.checks.at(-1)?.dir ?? "") ? s.checks.at(-1).dir : process.cwd());
    if (s.rounds >= MAX_ROUNDS) { s.status = "blocked"; s.question = `${open} serious finding(s) are still open after ${s.rounds} review rounds.`; }
    save(home, s); return `${open} serious finding(s) open.\n\n${show(s, home)}`;
  },
  approve(s, home, o) {
    if (s.refused) throw new Stop(`The user said no. ${show(s, home)}`);
    if (!o.quote) throw new Stop(`The user has not said yes. Ask them, or quote where their request allows it.`);
    const flat = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), quote = flat(o.quote);
    const said = [s.request, ...s.answers.map((a) => a.text)].flatMap((t) => t.split(/(?<=[.!?;])\s+|\r?\n/)).filter((t) => flat(t));
    const whole = said.find((t) => flat(t) === quote), part = quote && said.find((t) => flat(t).includes(quote));
    if (!whole) throw new Stop(part ? `Quote the whole sentence: "${part.trim()}"` : "Those are not the user's words. Quote them exactly, or ask.");
    if (FORBIDS.test(whole)) throw new Stop(`That sentence has a "no" in it. Ask the user instead: ${CMD} ask "<question>"`);
    o.text = `"${whole.trim()}"`;
  },
  ship(s, home, o) {
    const last = lastPassed(s); if (o.because || !last?.code || !existsSync(last.dir)) return;
    const now = snapshot(last.dir); if (now.id === last.code) return;
    throw new Stop(`This is not the code that was checked and allowed.${changedFiles(home, last.code, now)}
If you changed it: ${CMD} back "<what you changed and why>"
If only the merge brought in the work of others: ${CMD} done --because "<how you know>" "<what you did>"`);
  },
  report: (s, home) => void needFile(home, "report.md", ["Works", "Not tested", "You must do"]),
};

// ---------- commands ----------
const typed = (text) => text.trim() === "-" ? readFileSync(0, "utf8").trim() : text.trim(); // "-": the text comes through stdin
function options(argv, flags = []) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const key = /^--(\w+)$/.exec(argv[i])?.[1];
    if (["by", "quote", "because"].includes(key)) o[key] = typed(argv[++i] ?? ""); else if (flags.includes(key)) o[key] = true; else o._.push(argv[i]);
  }
  o.text = typed(o._.join(" ")); return o;
}
const active = () => { const home = find(process.cwd()); if (!home) throw new Stop(`There is no run in this folder. Start one: ${CMD} start "<the user's request, in their exact words>"`); return { home, s: load(home) }; };
const working = () => { const a = active(); if (a.s.status !== "working") throw new Stop(show(a.s, a.home)); return a; };

const COMMANDS = {
  start(argv) {
    const { text } = options(argv); if (!text) throw new Stop(`Say what to do: ${CMD} start "<the user's request, in their exact words>"`, 2);
    const root = top(process.cwd()), home = folder(root);
    if (existsSync(join(home, "state.json"))) {
      const old = load(home); if (old.status !== "done") throw new Stop(`A run is already open here: "${old.request.slice(0, 120)}"\nContinue it: ${CMD} next\nGive it up (its files are kept): ${CMD} abandon`);
      COMMANDS.abandon();
    }
    mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, ".gitignore"), "*\n");
    const s = { v: 1, request: text, status: "working", lane: null, rounds: 0, failed: 0, done: {}, checks: [], answers: [], startCode: codeId(root), startedAt: new Date().toISOString() };
    save(home, s); return show(s, home);
  },
  next() {
    const { s, home } = active(), me = process.env.CLAUDE_CODE_SESSION_ID;
    if (s.status === "paused") { s.status = "working"; s.question = null; save(home, s); } else if (me && me !== s.session) save(home, s, false);
    return show(s, home);
  },
  lane(argv) {
    const { s, home } = working(), [name, ...words] = argv, why = typed(words.join(" ")); if (!LANES.includes(name)) throw new Stop(`Use: ${CMD} lane <small|normal|high> "<reason>"`, 2);
    if (!why) throw new Stop("Give the reason for this lane.", 2);
    if (s.lane && LANES.indexOf(name) < LANES.indexOf(s.lane)) throw new Stop("A lane can only go up once work has started.");
    s.lane = name; s.done.lane = { note: why, at: new Date().toISOString() }; if (s.done.plan) reopen(s, "plan");
    save(home, s); return show(s, home);
  },
  done(argv) {
    const { s, home } = working(), at = current(s), o = options(argv);
    if (at.id === "lane") throw new Stop(show(s, home));
    if (!o.text && !o.quote) throw new Stop(`Say in one line what you did and saw: ${CMD} done "<text>"`, 2);
    if (at.id === "ask") throw new Stop(`Ask the user, or skip with a reason: ${CMD} skip "<reason>"`);
    if (at.by && s.lane !== "small" && !["agent", "self"].includes(o.by)) throw new Stop(`Say who did it: --by agent (a fresh agent or another session) or --by self. The report will say so.`, 2);
    if (at.fresh) needFreshCheck(s, home);
    const early = PROOF[at.id]?.(s, home, o); if (early) return early;
    s.said = null; s.done[at.id] = { note: o.text, ...(o.because ? { because: o.because } : {}), ...(at.by ? { by: s.lane === "small" ? "self" : o.by } : {}), at: new Date().toISOString() };
    if (at.id === "report") {
      s.status = "done"; save(home, s);
      return `gopilot-auto: finished, ${stepsOf(s).length} of ${stepsOf(s).length} steps.\nTell the user now, in plain words, what is in the report:\n\n${readFileSync(join(home, "report.md"), "utf8").trim()}\n`;
    }
    save(home, s); return show(s, home);
  },
  skip(argv) {
    const { s, home } = working(), at = current(s), { text } = options(argv);
    if (!canSkip(at, s)) throw new Stop(`"${at.title}" cannot be skipped.`);
    if (!text) throw new Stop("Give the reason. It goes into the report.", 2);
    if (at.fresh) needFreshCheck(s, home);
    for (const id of at.id === "approve" ? ["approve", "ship", "after"].filter((id) => stepsOf(s).some((x) => x.id === id)) : [at.id]) s.done[id] = { skipped: text, at: new Date().toISOString() };
    s.said = null; save(home, s); return show(s, home);
  },
  back(argv) {
    const { s, home } = working(), { text } = options(argv); if (!s.done.build) throw new Stop("Nothing has been built yet, so there is nothing to go back to.");
    if (!text) throw new Stop(`Say what must change and why: ${CMD} back "<text>"`, 2);
    s.back = text; s.refused = s.said = s.startCode = null; s.checksFrom = s.checks.length; reopen(s, "build", "check", "review", "simulate", "approve", "ship", "after");
    save(home, s); return show(s, home);
  },
  pause(argv) {
    const { s, home } = working(), { text } = options(argv); if (!text) throw new Stop(`Say it in their words: ${CMD} pause "<their words>"`, 2);
    s.status = "paused"; s.question = text; save(home, s); return show(s, home);
  },
  ask(argv) {
    const { s, home } = working(), { text } = options(argv); if (!text) throw new Stop(`Use: ${CMD} ask "<question>"`, 2);
    s.status = "waiting"; s.question = text; save(home, s); return show(s, home);
  },
  answer(argv) {
    const { s, home } = active(); if (!["waiting", "blocked"].includes(s.status)) throw new Stop("No question is open.");
    const step = current(s).id, asked = s.status === "waiting", allow = asked && step === "approve", o = options(argv, allow ? ["yes", "no", "other"] : []), text = o.text, now = new Date().toISOString();
    if (!text) throw new Stop(`Use: ${CMD} answer ${allow ? `${MEANS} ` : ""}"<their exact words>"`, 2);
    if (allow && [o.yes, o.no, o.other].filter(Boolean).length !== 1) throw new Stop(`Say what their words mean: ${CMD} answer ${MEANS} "<their exact words>"\n${MEANING}`, 2);
    if (o.yes && FORBIDS.test(text)) throw new Stop(`Their answer has a "no" in it. If it is a no, use --no. If they do allow it, ask once more for a plain yes.\n${show(s, home)}`);
    s.answers.push({ step, question: s.question, text, at: now });
    if (!asked) { s.failed = s.changed = 0; s.rounds = Math.min(s.rounds, 1); }
    if (o.yes) { s.refused = null; s.done.approve = { note: `"${text}"`, at: now }; } else if (o.no) s.refused = text;
    if (asked && step === "ask") s.done.ask = { note: `"${text}"`, at: now };
    s.status = "working"; s.question = null; s.said = o.yes || o.no ? null : text; save(home, s);
    if (o.yes) needFreshCheck(s, home);
    return `The user's words are saved.\n\n${show(s, home)}`;
  },
  async check(argv) {
    const { s, home } = working(), cmd = argv[0] === "--" ? argv.slice(1) : argv; if (!cmd.length) throw new Stop(`Use: ${CMD} check -- <command>`, 2);
    if (current(s).id !== "check") throw new Stop(`This is recorded in the step "Run it". ${show(s, home)}`);
    if (argv[0] === "--drop") {
      const [, command, ...words] = argv, why = typed(words.join(" ")), wrong = counted(s).filter((c) => c.command === command && c.exit !== 0);
      if (!wrong.length) throw new Stop(`No failed check has exactly this command. Failed: ${[...new Set(counted(s).filter((c) => c.exit !== 0).map((c) => c.command))].join("; ") || "none"}`);
      if (!why) throw new Stop("Give the reason. It goes into the report.", 2);
      for (const c of wrong) c.dropped = why; s.failed = 0; save(home, s); return `Dropped. The report will say so.\n\n${show(s, home)}`;
    }
    const dir = top(process.cwd()), log = join(home, "checks.log"); appendFileSync(log, `\n$ ${cmd.join(" ")}\n`, { mode: 0o600 });
    const exit = await run(cmd, (chunk) => { process.stdout.write(chunk); appendFileSync(log, chunk); }), now = exit === 0 ? snapshot(dir) : null;
    const fresh = await alone(home, () => { // the command may take minutes: do not overwrite what happened meanwhile
      const f = load(home); f.checks.push({ command: cmd.join(" "), exit, dir, cwd: process.cwd(), code: now?.id ?? null, at: new Date().toISOString() });
      f.failed = exit === 0 ? 0 : f.failed + 1; if (now) keepListing(home, f, now);
      if (f.failed >= MAX_FAILED_CHECKS) { f.status = "blocked"; f.question = `A check has failed ${f.failed} times in a row: ${cmd.join(" ")}`; }
      save(home, f); return f;
    });
    if (exit !== 0) throw new Stop(`\nFAILED (exit ${exit}): ${cmd.join(" ")}\n${fresh.status === "blocked" ? show(fresh, home) : "Find the cause, fix it, then run the checks again."}`);
    return `\npassed: ${cmd.join(" ")}\nMore commands under "Done when"? Run them the same way. Otherwise: ${CMD} done "<what you saw when you used the real program>"\n`;
  },
  status() {
    const { s, home } = active(), at = current(s);
    const line = (x) => `  ${s.done[x.id] ? (s.done[x.id].skipped ? "skipped" : "done   ") : x === at ? "NOW    " : "       "}  ${x.title}`;
    return `${s.request}\n${stepsOf(s).map(line).join("\n")}\n${s.status === "working" ? "" : `\n${show(s, home)}`}`;
  },
  abandon() {
    const { home } = active(); if (home !== folder(top(process.cwd()))) throw new Stop(`This run belongs to ${resolve(home, "..", "..")}. Close it from there.`);
    const to = `${home}-${new Date().toISOString().replace(/[:.]/g, "-")}`; renameSync(home, to); return `Closed. Its files are in ${to}\n`;
  },
  // Keeps any command-line agent going from outside, for agents without a hook that can do it.
  async drive(argv) {
    const cut = argv.indexOf("--"), agent = cut < 0 ? [] : argv.slice(cut + 1), request = argv.slice(0, cut < 0 ? undefined : cut).join(" ").trim();
    if (!agent.length) throw new Stop(`Use: ${CMD} drive "<request>" -- <agent command that takes a prompt as its last word, for example: codex exec>`, 2);
    if (request) COMMANDS.start([request]); else COMMANDS.next();
    for (let idle = 0; ;) {
      const { s, home } = active(); if (s.status !== "working") return show(s, home);
      // One line: cmd.exe, which starts most agents on Windows, cuts a text at its first line break.
      const prompt = `You are in the middle of a gopilot-auto run. Run the command at the end of this line and do what it says, step by step, until it says finished or waiting: ${CMD} next`;
      process.stdout.write(`\n--- ${current(s).title} ---\n`);
      const exit = await run([...agent, prompt], (c) => process.stdout.write(c)); const after = load(home);
      idle = after.moves === s.moves ? idle + 1 : 0;
      if (idle >= MAX_IDLE) throw new Stop(`The agent stopped ${idle} times without getting further (last exit code ${exit}). Look at its output above, then run this again.`);
    }
  },
  // Claude Code Stop hook: the answer goes to Claude, so it must be silent and harmless on anything unexpected.
  hook() {
    try {
      const input = JSON.parse(readFileSync(0, "utf8")), home = find(input.cwd ?? process.cwd()); if (!home) return "";
      const s = load(home); if (s.status !== "working") return "";
      if (s.session && input.session_id && s.session !== input.session_id) return ""; // another session in the same folder
      if (input.background_tasks?.some((t) => t.status === "running" && HELPERS.has(t.type))) return ""; // it waits for its own helpers and will be woken
      const file = join(home, "sent-back.json"); let seen = {}; try { seen = JSON.parse(readFileSync(file, "utf8")); } catch {}
      const n = seen.moves === s.moves ? seen.n + 1 : 1; if (n > MAX_IDLE) return "";
      writeFileSync(file, JSON.stringify({ moves: s.moves, n }));
      return JSON.stringify({ decision: "block", reason: show(s, home) });
    } catch { return ""; }
  },
};
const HELPERS = new Set(["subagent", "teammate", "workflow", "cloud session"]);
async function alone(home, work) { // two checks that end at the same moment must both be kept
  const lock = join(home, "lock");
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch (e) { if (!existsSync(home)) throw e; }
    if (i > 100) rmSync(lock, { recursive: true, force: true }); // held for 10 s: its owner is gone
    await new Promise((go) => setTimeout(go, 50 + Math.random() * 50));
  }
  try { return work(); } finally { rmSync(lock, { recursive: true, force: true }); }
}
function run(cmd, out) {
  return new Promise((done) => {
    const win = process.platform === "win32", q = (a) => /^[\w.:\\/=@-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`;
    const opts = { stdio: ["ignore", "pipe", "pipe"], windowsHide: true };
    const line = cmd.length === 1 && /\s/.test(cmd[0]) && !existsSync(cmd[0]); // a whole command line in one pair of quotes
    const child = line ? spawn(cmd[0], { ...opts, shell: true }) : win && !/\.exe$/i.test(cmd[0]) && !/^node$/i.test(cmd[0]) ? spawn(cmd.map(q).join(" "), { ...opts, shell: true }) : spawn(cmd[0], cmd.slice(1), opts);
    child.stdout.on("data", out); child.stderr.on("data", out);
    child.on("error", (e) => { out(`${e.code === "ENOENT" ? `command not found: ${cmd[0]}` : e.message}\n`); done(127); });
    child.on("close", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}

const [name = "next", ...rest] = process.argv.slice(2);
try {
  if (!Object.hasOwn(COMMANDS, name)) throw new Stop(`Unknown command "${name}". Use one of: ${Object.keys(COMMANDS).filter((c) => c !== "hook").join(", ")}`, 2);
  process.stdout.write(await COMMANDS[name](rest) ?? "");
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  process.stderr.write(e.message.replace(/\n?$/, "\n")); process.exitCode = e.code;
}
