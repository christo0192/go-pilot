#!/usr/bin/env node
// gopilot-auto: hands an AI agent one step of work at a time and only moves on when the step has proof.
// Works with any agent that can run a shell command. Zero dependencies.
// State: <project>/.gopilot/auto/ (ignored by git). One run per project folder or worktree.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

// As it was called, not the real path behind a link: Claude pre-approves the path it knows.
const CMD = `node "${resolve(process.argv[1])}"`;
const LANES = ["small", "normal", "high"];
const MAX_ROUNDS = 3;        // review rounds with open findings before the user is asked
const MAX_FAILED_CHECKS = 5; // failed checks in a row before the user is asked
const MAX_IDLE = 3;          // times the agent may be sent back without any progress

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
  { id: "build", title: "Build it", lanes: ALL, text: (s) => s.rounds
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
  { id: "approve", title: "Get the user's yes", lanes: BIG, fresh: true, text: () => `Before anything that cannot be undone or that people will notice (merge, release, deploy, delete, send): tell the user what
will happen, what was tested and what was not, and ask for a yes.
If their request already allows it, quote their exact words instead.`,
    how: () => `${CMD} ask "<what will happen, and your question>"\n  or: ${CMD} done --quote "<their exact words from the request>"` },
  { id: "ship", title: "Ship it", lanes: ALL, skip: true, text: () => `Commit, open the pull request, wait until every automatic check is green, then merge or release if you were allowed to.
Never ignore or retry away a red check: find its cause. Skip if the user did not ask to publish.` },
  { id: "after", title: "Use it once for real", lanes: BIG, skip: true, text: () => `Open the released version, use the change once and check for new errors. Switch things on one at a time.
Skip only if nothing was released.` },
  { id: "report", title: "Write the report", lanes: ALL, file: "report.md", text: (s) => `Plain words, for someone who does not read code:
  ## Works         what now works, and how you know
  ## Not tested    everything you did not run${notes(s).length ? ", including:\n" + notes(s).map((n) => `                   - ${n}`).join("\n") : ""}
  ## You must do   what only the user can do, or "nothing"` },
];
const step = (id) => STEPS.find((x) => x.id === id);

// ---------- state ----------
const git = (dir, args, env) => { const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, env: { ...process.env, ...env } }); return r.status === 0 ? r.stdout.trim() : null; };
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
function save(home, s) {
  s.updatedAt = new Date().toISOString(); s.moves = (s.moves ?? 0) + 1;
  const tmp = join(home, `state.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 }); renameSync(tmp, join(home, "state.json"));
}
const stepsOf = (s) => STEPS.filter((x) => !s.lane || x.lanes.includes(s.lane));
const current = (s) => s.status === "done" ? null : stepsOf(s).find((x) => !s.done[x.id]) ?? null;
const reopen = (s, ...ids) => { for (const id of ids) delete s.done[id]; };
class Stop extends Error { constructor(message, code = 1) { super(message); this.code = code; } }

// Same content gives the same id, committed or not. Works on a copy of the index and writes new objects to a
// temporary folder, so the user's staging area and repository stay as they are.
function codeId(dir) {
  const [index, objects] = git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index", "--git-path", "objects"])?.split(/\r?\n/) ?? []; if (!objects) return null;
  const tmp = mkdtempSync(join(tmpdir(), "gopilot-auto-"));
  try {
    const copy = join(tmp, "index"); if (existsSync(index)) copyFileSync(index, copy);
    mkdirSync(join(tmp, "objects"));
    const env = { GIT_INDEX_FILE: copy, GIT_OBJECT_DIRECTORY: join(tmp, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: [`"${objects.replace(/\\/g, "/")}"`, process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter) };
    return git(dir, ["add", "-A", "."], env) === null ? null : git(dir, ["write-tree"], env);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
function notes(s) {
  const out = [];
  for (const [id, d] of Object.entries(s.done)) {
    if (d.skipped) out.push(`"${step(id).title}" was skipped: ${d.skipped}`);
    else if (d.by === "self" && s.lane !== "small") out.push(`"${step(id).title}" was done by the builder, not by someone else`);
  }
  if (!s.checks.some((c) => c.code)) out.push("the tested code could not be tied to a version, because this folder is not a Git repository");
  return out;
}

// ---------- what the agent reads ----------
function show(s, home) {
  if (s.status === "done") return `gopilot-auto: finished. The report is in ${join(home, "report.md")}\n`;
  if (s.status === "waiting") return `gopilot-auto: waiting for the user.\n\n${s.question}\n\nPut this to the user now and end your turn. When they answer:\n  ${CMD} answer "<their exact words>"\n`;
  if (s.status === "blocked") return `gopilot-auto: stopped. ${s.question}\n\nTell the user what you tried, what is still wrong and what you suggest, then end your turn. When they answer:\n  ${CMD} answer "<their exact words>"\n`;
  const at = current(s), list = stepsOf(s), n = list.indexOf(at) + 1;
  const file = at.file ? `\nFile: ${join(home, at.file)}` : "";
  const how = at.how?.() ?? `${CMD} done ${at.by && s.lane !== "small" ? "--by <agent|self> " : ""}"<${at.file ? "one line" : "what you did and what you saw"}>"`;
  return `gopilot-auto: step ${n} of ${list.length}, ${at.title}${s.lane ? ` (${s.lane} lane)` : ""}
Request: ${s.request.length > 300 ? s.request.slice(0, 300) + "…" : s.request}

${at.text(s)}${file}

When it is done:
  ${how}${at.skip ? `\n  or: ${CMD} skip "<reason>"` : ""}

NOT FINISHED: ${list.length - n + 1} step(s) left. Do this step now and do not end your turn.
Need the user? ${CMD} ask "<question>"
`;
}

// ---------- proof ----------
const heading = (text, h) => { const m = text.split(/\r?\n/), i = m.findIndex((l) => new RegExp(`^##\\s+${h}\\b`, "i").test(l)); if (i < 0) return null; const end = m.findIndex((l, k) => k > i && /^##\s/.test(l)); return m.slice(i + 1, end < 0 ? undefined : end).join("\n").trim(); };
function needFile(home, name, heads) {
  let text; try { text = readFileSync(join(home, name), "utf8"); } catch { throw new Stop(`Write ${join(home, name)} first.`); }
  for (const h of heads) if (!heading(text, h)) throw new Stop(`${name} has nothing under "## ${h}".`);
  return text;
}
function needFreshCheck(s, home) {
  const last = s.checks.at(-1); if (!last?.code) return;
  if (existsSync(last.dir) && codeId(last.dir) === last.code) return;
  reopen(s, "check", "review", "simulate"); save(home, s);
  throw new Stop(`The code changed after the last check, so that check no longer counts. Run the checks again.\n\n${show(s, home)}`);
}
const PROOF = {
  plan(s, home) {
    const text = needFile(home, "plan.md", s.lane === "small" ? ["Done when"] : ["Done when", "Users", "Goes live", "Undo"]);
    const users = (heading(text, "Users") ?? "").split("\n").filter((l) => /^\s*([-*]|\d+[.)])\s+\S/.test(l)).length, want = { small: 0, normal: 5, high: 10 }[s.lane];
    if (users < want) throw new Stop(`"## Users" lists ${users} thing(s); this lane needs at least ${want}.`);
  },
  challenge: (s, home) => void needFile(home, "challenge.md", ["Findings", "Changes made"]),
  build(s) { if (s.startCode && codeId(process.cwd()) === s.startCode) throw new Stop("Nothing has changed in the code yet. Run this from the folder you are building in."); },
  check(s) {
    const mine = s.checks.slice(s.checksFrom ?? 0);
    if (!mine.length) throw new Stop(`No check was recorded. Use: ${CMD} check -- <command>`);
    const latest = new Map(mine.map((c) => [`${c.dir}\n${c.command}`, c]));
    const bad = [...latest.values()].filter((c) => c.exit !== 0); if (bad.length) throw new Stop(`Still failing: ${bad.map((c) => c.command).join("; ")}`);
    const last = mine.at(-1), old = [...latest.values()].filter((c) => c.dir === last.dir && c.code !== last.code);
    if (old.length) throw new Stop(`The code changed after these passed, run them again: ${old.map((c) => c.command).join("; ")}`);
    if (last.code && codeId(last.dir) !== last.code) throw new Stop("The code changed after the last check. Run the checks again.");
  },
  review(s, home) {
    const text = needFile(home, "review.md", ["Findings"]), count = (w) => text.match(new RegExp(`^\\W*Open ${w}\\W+(\\d+)`, "im"))?.[1];
    if (count("blockers") === undefined || count("majors") === undefined) throw new Stop(`review.md needs the lines "Open blockers: <number>" and "Open majors: <number>".`);
    const open = Number(count("blockers")) + Number(count("majors")); if (!open) return;
    s.rounds += 1; s.checksFrom = s.checks.length; reopen(s, "build", "check", "review");
    s.startCode = codeId(s.checks.at(-1)?.dir ?? process.cwd());
    if (s.rounds >= MAX_ROUNDS) { s.status = "blocked"; s.question = `${open} serious finding(s) are still open after ${s.rounds} review rounds.`; }
    save(home, s); return `${open} serious finding(s) open.\n\n${show(s, home)}`;
  },
  approve(s, home, opts) {
    if (s.answers.some((a) => a.step === "approve")) return;
    if (!opts.quote) throw new Stop(`The user has not said yes. Ask them, or quote where their request allows it.`);
    const flat = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), said = flat([s.request, ...s.answers.map((a) => a.text)].join(" \n "));
    if (flat(opts.quote).length < 8 || !said.includes(flat(opts.quote))) throw new Stop("Those are not the user's words. Quote them exactly, or ask.");
  },
  report: (s, home) => void needFile(home, "report.md", ["Works", "Not tested", "You must do"]),
};

// ---------- commands ----------
function options(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--by" || argv[i] === "--quote") o[argv[i].slice(2)] = argv[++i] ?? ""; else o._.push(argv[i]);
  o.text = o._.join(" ").trim(); if (o.text === "-") o.text = readFileSync(0, "utf8").trim(); return o;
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
  next() { const { s, home } = active(); return show(s, home); },
  lane(argv) {
    const { s, home } = working(), [name, ...why] = argv; if (!LANES.includes(name)) throw new Stop(`Use: ${CMD} lane <small|normal|high> "<reason>"`, 2);
    if (!why.join(" ").trim()) throw new Stop("Give the reason for this lane.", 2);
    if (s.lane && LANES.indexOf(name) < LANES.indexOf(s.lane)) throw new Stop("A lane can only go up once work has started.");
    s.lane = name; s.done.lane = { note: why.join(" "), at: new Date().toISOString() }; if (s.done.plan) reopen(s, "plan");
    save(home, s); return show(s, home);
  },
  done(argv) {
    const { s, home } = working(), at = current(s), o = options(argv);
    if (at.id === "lane") throw new Stop(show(s, home));
    if (!o.text && !o.quote) throw new Stop(`Say in one line what you did and saw: ${CMD} done "<text>"`, 2);
    if (at.id === "ask" && !s.answers.length) throw new Stop(`Ask the user, or skip with a reason: ${CMD} skip "<reason>"`);
    if (at.by && s.lane !== "small" && !["agent", "self"].includes(o.by)) throw new Stop(`Say who did it: --by agent (a fresh agent or another session) or --by self. The report will say so.`, 2);
    if (at.fresh) needFreshCheck(s, home);
    const early = PROOF[at.id]?.(s, home, o); if (early) return early;
    s.done[at.id] = { note: o.text || `"${o.quote}"`, ...(at.by ? { by: s.lane === "small" ? "self" : o.by } : {}), at: new Date().toISOString() };
    if (at.id === "report") {
      s.status = "done"; save(home, s);
      return `gopilot-auto: finished, ${stepsOf(s).length} of ${stepsOf(s).length} steps.\nTell the user now, in plain words, what is in the report:\n\n${readFileSync(join(home, "report.md"), "utf8").trim()}\n`;
    }
    save(home, s); return show(s, home);
  },
  skip(argv) {
    const { s, home } = working(), at = current(s), { text } = options(argv);
    if (!at.skip) throw new Stop(`"${at.title}" cannot be skipped.`);
    if (!text) throw new Stop("Give the reason. It goes into the report.", 2);
    if (at.fresh) needFreshCheck(s, home);
    s.done[at.id] = { skipped: text, at: new Date().toISOString() }; save(home, s); return show(s, home);
  },
  ask(argv) {
    const { s, home } = working(), { text } = options(argv); if (!text) throw new Stop(`Use: ${CMD} ask "<question>"`, 2);
    s.status = "waiting"; s.question = text; save(home, s); return show(s, home);
  },
  answer(argv) {
    const { s, home } = active(), { text } = options(argv); if (!["waiting", "blocked"].includes(s.status)) throw new Stop("No question is open.");
    if (!text) throw new Stop(`Use: ${CMD} answer "<their exact words>"`, 2);
    s.answers.push({ step: current(s)?.id, question: s.question, text, at: new Date().toISOString() });
    if (s.status === "blocked") { s.failed = 0; s.rounds = Math.min(s.rounds, 1); }
    s.status = "working"; s.question = null; save(home, s); return `The user's words are saved. If they said no or changed something, follow that first.\n\n${show(s, home)}`;
  },
  async check(argv) {
    const { s, home } = working(), cmd = argv[0] === "--" ? argv.slice(1) : argv; if (!cmd.length) throw new Stop(`Use: ${CMD} check -- <command>`, 2);
    if (current(s).id !== "check") throw new Stop(`This is recorded in the step "Run it". ${show(s, home)}`);
    const dir = top(process.cwd()), log = join(home, "checks.log"); appendFileSync(log, `\n$ ${cmd.join(" ")}\n`, { mode: 0o600 });
    const before = codeId(dir), exit = await run(cmd, (chunk) => { process.stdout.write(chunk); appendFileSync(log, chunk); });
    const fresh = load(home); // the command may take minutes: do not overwrite what happened meanwhile
    fresh.checks.push({ command: cmd.join(" "), exit, dir, code: exit === 0 ? codeId(dir) : before, at: new Date().toISOString() });
    fresh.failed = exit === 0 ? 0 : fresh.failed + 1;
    if (fresh.failed >= MAX_FAILED_CHECKS) { fresh.status = "blocked"; fresh.question = `A check has failed ${fresh.failed} times in a row: ${cmd.join(" ")}`; }
    save(home, fresh);
    if (exit !== 0) throw new Stop(`\nFAILED (exit ${exit}): ${cmd.join(" ")}\n${fresh.status === "blocked" ? show(fresh, home) : "Find the cause, fix it, then run the checks again."}`);
    return `\npassed: ${cmd.join(" ")}\nMore commands under "Done when"? Run them the same way. Otherwise: ${CMD} done "<what you saw when you used the real program>"\n`;
  },
  status() {
    const { s, home } = active(), at = current(s);
    const line = (x) => `  ${s.done[x.id] ? (s.done[x.id].skipped ? "skipped" : "done   ") : x === at ? "NOW    " : "       "}  ${x.title}`;
    return `${s.request}\n${stepsOf(s).map(line).join("\n")}\n${s.status === "working" ? "" : `\n${show(s, home)}`}`;
  },
  abandon() {
    const { home } = active(); let to = `${home}-${new Date().toISOString().replace(/[:.]/g, "-")}`; renameSync(home, to); return `Closed. Its files are in ${to}\n`;
  },
  // Keeps any command-line agent going from outside, for agents without a hook that can do it.
  async drive(argv) {
    const cut = argv.indexOf("--"), agent = cut < 0 ? [] : argv.slice(cut + 1), request = argv.slice(0, cut < 0 ? undefined : cut).join(" ").trim();
    if (!agent.length) throw new Stop(`Use: ${CMD} drive "<request>" -- <agent command that takes a prompt as its last word, for example: codex exec>`, 2);
    if (request) COMMANDS.start([request]);
    for (let idle = 0; ;) {
      const { s, home } = active(); if (s.status !== "working") return show(s, home);
      const prompt = `You are in the middle of a gopilot-auto run. Run this and do what it says, step by step, until it says finished or waiting:\n${CMD} next`;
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
      if (input.background_tasks?.some((t) => t.status === "running")) return ""; // it is waiting for its own helpers and will be woken
      const file = join(home, "sent-back.json"); let seen = {}; try { seen = JSON.parse(readFileSync(file, "utf8")); } catch {}
      const n = seen.moves === s.moves ? seen.n + 1 : 1; if (n > MAX_IDLE) return "";
      writeFileSync(file, JSON.stringify({ moves: s.moves, n }));
      return JSON.stringify({ decision: "block", reason: show(s, home) });
    } catch { return ""; }
  },
};
function run(cmd, out) {
  return new Promise((done) => {
    const win = process.platform === "win32", q = (a) => /^[\w.:\\/=@-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`;
    const opts = { stdio: ["ignore", "pipe", "pipe"], windowsHide: true };
    const child = win && !/\.exe$/i.test(cmd[0]) && !/^node$/i.test(cmd[0]) ? spawn(cmd.map(q).join(" "), { ...opts, shell: true }) : spawn(cmd[0], cmd.slice(1), opts);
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
