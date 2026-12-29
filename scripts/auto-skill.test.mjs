// The gopilot-auto skill: every rule that keeps an agent honest is tested by running the real program
// in a real Git repository. The "agent" in the drive tests is a small script that stands in for an AI CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const AUTO = join(repo, "skills", "gopilot-auto", "auto.mjs");
const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5 })));

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
};
function project({ repository = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "gp auto & "))); made.push(base);
  const dir = join(base, "my project"); mkdirSync(dir);
  writeFileSync(join(dir, "app.txt"), "one\n");
  if (repository) { git(dir, "init", "-q", "-b", "main"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "first"); }
  const auto = (args, opts = {}) => {
    const r = spawnSync(process.execPath, [AUTO, ...args], { cwd: opts.cwd ?? dir, encoding: "utf8", input: opts.input ?? "" });
    return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
  };
  const ok = (...args) => { const r = auto(args); assert.equal(r.code, 0, `${args.join(" ")}\n${r.all}`); return r.out; };
  const no = (why, ...args) => { const r = auto(args); assert.notEqual(r.code, 0, `should be refused: ${args.join(" ")}\n${r.all}`); assert.match(r.err, why); return r.err; };
  const home = join(dir, ".gopilot", "auto");
  const write = (name, text) => writeFileSync(join(home, name), text);
  return { dir, home, auto, ok, no, write, state: () => JSON.parse(readFileSync(join(home, "state.json"), "utf8")), change: (t) => writeFileSync(join(dir, "app.txt"), t) };
}
const PLAN = `## Done when\nnode check\n## Users\n${Array.from({ length: 10 }, (_, i) => `- habit ${i}`).join("\n")}\n## Goes live\nnothing\n## Undo\nrevert\n`;
const REVIEW = (blockers, majors = 0) => `## Findings\nlooked at everything\nOpen blockers: ${blockers}\nOpen majors: ${majors}\n`;
const REPORT = "## Works\nit works\n## Not tested\na real phone\n## You must do\nnothing\n";
const PASS = ["check", "--", process.execPath, "-e", "0"], FAIL = ["check", "--", process.execPath, "-e", "process.exit(3)"];

function toBuild(p, lane = "normal") {
  p.ok("start", "Add a second line. You may merge it when the checks are green."); p.ok("lane", lane, "visible change");
  p.ok("done", "app.txt has one line");
  if (lane !== "small") p.ok("skip", "the request is complete");
  p.write("plan.md", PLAN); p.ok("done", "plan written");
  if (lane !== "small") { p.write("challenge.md", "## Findings\nnone\n## Changes made\nnone\n"); p.ok("done", "--by", "agent", "attacked"); }
}
function toReview(p, lane) { toBuild(p, lane); p.change("one\ntwo\n"); p.ok("done", "second line added"); if (lane !== "small") p.ok("done", "--by", "agent", "tests"); p.ok(...PASS); p.ok("done", "started it, saw two lines"); }

test("a normal run goes through every step in order and ends with the report", () => {
  const p = project(); toReview(p, "normal");
  p.write("review.md", REVIEW(0)); p.ok("done", "--by", "agent", "clean");
  assert.match(p.ok("done", "went through the list"), /Get the user's yes/);
  p.ok("done", "--quote", "you may merge it when the checks are green");
  p.ok("done", "merged"); p.ok("done", "used it once"); p.write("report.md", REPORT);
  const last = p.ok("done", "written");
  assert.match(last, /finished, 14 of 14/); assert.match(last, /Tell the user now/); assert.match(last, /a real phone/);
  assert.equal(p.state().status, "done");
});

test("the small lane is short and needs nobody else", () => {
  const p = project(); toReview(p, "small");
  p.write("review.md", REVIEW(0)); p.ok("done", "read it once"); p.ok("skip", "not asked to publish");
  p.write("report.md", REPORT); assert.match(p.ok("done", "written"), /finished, 8 of 8/);
});

test("every open step says it is not finished, and hides no command", () => {
  const p = project(); const first = p.ok("start", "x y z");
  assert.match(first, /NOT FINISHED: \d+ step/); assert.match(first, /do not end your turn/); assert.ok(first.includes(AUTO));
});

test("text can come through stdin, so quotes and line breaks survive", () => {
  const p = project(), words = "Don't use `rm`, use \"trash\".\nCost: $5"; assert.equal(p.auto(["start", "-"], { input: `${words}\n` }).code, 0);
  assert.equal(p.state().request, words);
});

test("steps cannot be skipped, reordered or finished without proof", () => {
  const p = project(); p.no(/no run/i, "next"); p.no(/Say what to do/, "start");
  p.ok("start", "change it"); p.no(/Choose the lane/, "done", "x"); p.no(/reason/i, "lane", "high"); p.ok("lane", "high", "stored data");
  p.no(/cannot be skipped/, "skip", "no time"); p.no(/one line what you did/, "done"); p.ok("done", "looked");
  p.no(/Ask the user, or skip/, "done", "asked them"); p.ok("skip", "clear");
  p.no(/Write .*plan\.md first/, "done", "planned");
  p.write("plan.md", "## Done when\nx\n## Users\n- a\n- b\n## Goes live\nx\n## Undo\nx\n"); p.no(/lists 2 .*at least 10/, "done", "planned");
  p.write("plan.md", PLAN.replace("revert", "")); p.no(/nothing under "## Undo"/, "done", "planned");
  p.write("plan.md", PLAN); p.ok("done", "planned");
  p.write("challenge.md", "## Findings\nx\n## Changes made\nx\n"); p.no(/--by agent/, "done", "attacked"); p.ok("done", "--by", "self", "attacked");
  p.no(/Nothing has changed/, "done", "built"); p.no(/recorded in the step "Run it"/, ...PASS);
});

test("a check counts only if it passed on exactly this code", () => {
  const p = project(); toBuild(p); p.change("two\n"); p.ok("done", "built"); p.ok("done", "--by", "agent", "tests");
  p.no(/No check was recorded/, "done", "looks fine"); p.no(/FAILED \(exit 3\)/, ...FAIL); p.no(/Still failing/, "done", "fine");
  p.ok(...PASS); p.no(/Still failing/, "done", "one of two passes");
  const q = project(); toBuild(q); q.change("two\n"); q.ok("done", "built"); q.ok("done", "--by", "agent", "tests"); q.ok(...PASS);
  q.change("three\n"); q.no(/code changed after the last check/, "done", "fine");
  q.ok(...PASS); q.ok("done", "used it"); q.write("review.md", REVIEW(0)); q.change("four\n");
  q.no(/no longer counts/, "done", "--by", "agent", "clean"); assert.match(q.ok("next"), /Run it/);
});

test("committing the checked code keeps the check valid and leaves the staging area alone", () => {
  const p = project(), objects = () => git(p.dir, "count-objects"); const before = objects(); toReview(p, "normal"); writeFileSync(join(p.dir, "new.txt"), "x");
  p.write("review.md", REVIEW(0)); p.no(/no longer counts/, "done", "--by", "agent", "clean");
  assert.equal(git(p.dir, "diff", "--cached", "--name-only"), ""); assert.equal(objects(), before, "nothing may be left behind in .git");
  p.ok(...PASS); p.ok("done", "used it"); git(p.dir, "add", "-A"); git(p.dir, "commit", "-qm", "second");
  p.ok("done", "--by", "agent", "clean");
});

test("open review findings lead back to the build, and three rounds end with the user", () => {
  const p = project(); toReview(p, "normal");
  p.write("review.md", "## Findings\nsomething\n"); p.no(/Open blockers/, "done", "--by", "agent", "clean");
  for (const round of [1, 2, 3]) {
    p.write("review.md", REVIEW(round === 1 ? 1 : 0, 1)); const out = p.ok("done", "--by", "agent", "found things");
    if (round === 3) { assert.match(out, /stopped\. 1 serious/); break; }
    assert.match(out, /fix the open findings/); p.no(/Nothing has changed/, "done", "fixed");
    p.change(`round ${round}\n`); p.ok("done", "fixed"); p.no(/No check was recorded/, "done", "fine"); p.ok(...PASS); p.ok("done", "used it");
  }
  p.no(/stopped/, "done", "x"); assert.match(p.ok("answer", "try once more"), /Build it/);
});

test("the user's yes cannot be made up", () => {
  const p = project(); toReview(p, "high"); p.write("review.md", REVIEW(0)); p.ok("done", "--by", "agent", "clean"); p.ok("done", "tried it");
  p.no(/has not said yes/, "done", "user is fine with it"); p.no(/not the user's words/, "done", "--quote", "go ahead and delete everything"); p.no(/not the user's words/, "done", "--quote", "you");
  assert.match(p.ok("ask", "Merge now?"), /end your turn/); p.no(/waiting/, "done", "yes"); p.no(/waiting/, ...PASS);
  p.ok("answer", "yes, merge"); assert.match(p.ok("done", "they said yes"), /Ship it/);
});

test("the report must name what was skipped or done by the builder alone", () => {
  const p = project(); toReview(p, "normal"); p.write("review.md", REVIEW(0)); p.ok("done", "--by", "self", "clean"); p.ok("skip", "no screen");
  p.ok("done", "--quote", "you may merge it"); p.ok("done", "merged"); const text = p.ok("skip", "nothing released");
  assert.match(text, /"One review" was done by the builder/); assert.match(text, /no screen/); assert.match(text, /nothing released/);
  p.write("report.md", "## Works\nyes\n"); p.no(/Not tested/, "done", "written");
});

test("raising the lane brings back the steps that were left out; it never goes down", () => {
  const p = project(); toReview(p, "small"); assert.match(p.ok("lane", "high", "it touches stored data"), /Ask the user once/);
  p.no(/only go up/, "lane", "small", "easier");
});

test("five failed checks in a row stop the run", () => {
  const p = project(); toBuild(p); p.change("x\n"); p.ok("done", "built"); p.ok("done", "--by", "agent", "tests");
  for (let i = 0; i < 4; i++) p.no(/Find the cause/, ...FAIL);
  p.no(/failed 5 times in a row/, ...FAIL); assert.equal(p.state().status, "blocked");
  p.no(/command not found|FAILED|stopped/, "check", "--", "no-such-program-here");
});

test("one run per folder, its files stay out of Git, and a finished one makes room", () => {
  const p = project(); p.ok("start", "first job"); assert.equal(git(p.dir, "status", "--porcelain"), "");
  p.no(/already open.*first job/s, "start", "second job"); p.ok("abandon"); p.ok("start", "second job"); assert.equal(p.state().request, "second job");
  assert.equal(git(p.dir, "status", "--porcelain"), "", "the kept files of the first run must not show up either");
  writeFileSync(join(p.home, "state.json"), "{broken"); p.no(/cannot be read/, "next");
});

test("a worktree uses the run of the main folder, or its own", () => {
  const p = project(); toBuild(p); const tree = join(p.dir, "..", "tree two"); git(p.dir, "worktree", "add", "-q", "-b", "other", tree);
  writeFileSync(join(tree, "app.txt"), "two\n"); const at = (...a) => p.auto(a, { cwd: tree });
  assert.equal(at("done", "built here").code, 0); at("done", "--by", "agent", "tests"); assert.equal(at(...PASS).code, 0);
  assert.equal(p.auto(["done", "used it"]).code, 0, "the check belongs to the worktree, wherever the next command is run");
  assert.equal(at("start", "a job of its own").code, 0); assert.match(at("next").out, /a job of its own/); assert.match(p.ok("next"), /Add a second line/);
});

test("it works without Git and says in the report that the version is unknown", () => {
  const p = project({ repository: false }); toReview(p, "small"); p.write("review.md", REVIEW(0)); p.ok("done", "read");
  assert.match(p.ok("skip", "nothing to publish"), /not a Git repository/);
});

test("Claude's stop hook sends the agent back while there is work, and never gets in the way otherwise", () => {
  const p = project(), hook = (input) => { const r = p.auto(["hook"], { cwd: tmpdir(), input: typeof input === "string" ? input : JSON.stringify({ cwd: p.dir, ...input }) }); assert.equal(r.code, 0); assert.equal(r.err, ""); return r.out; };
  assert.equal(hook({}), "", "no run"); for (const bad of ["", "{", "null", "[]", '{"cwd":5}']) assert.equal(hook(bad), "", bad);
  p.ok("start", "do it"); const sent = JSON.parse(hook({})); assert.equal(sent.decision, "block"); assert.match(sent.reason, /Choose the lane/);
  assert.equal(hook({ background_tasks: [{ status: "running" }] }), "", "waiting for its own helper");
  hook({}); assert.notEqual(hook({}), ""); assert.equal(hook({}), "", "no progress after three times: let it stop");
  p.ok("lane", "small", "x"); assert.notEqual(hook({}), "", "progress starts the count again");
  p.ok("ask", "which one?"); assert.equal(hook({}), "", "the user has to answer");
});

test("drive keeps any command-line agent going until it is finished, waiting or stuck", () => {
  const p = project(), agent = join(p.dir, "..", "agent.mjs"); // stands in for an AI CLI: does one thing per call, then stops
  writeFileSync(agent, `import{spawnSync as s}from"node:child_process";const a=(...x)=>s(process.execPath,[${JSON.stringify(AUTO)},...x],{encoding:"utf8"});
if(!process.argv.at(-1).includes("next"))process.exit(9);const now=a("next").stdout;console.log("agent sees:",now.split("\\n")[0]);
if(/Choose the lane/.test(now))a("lane","normal","x");else if(/Look at one/.test(now))a("done","looked");else a("ask","Which colour?");`);
  const out = p.ok("drive", "pick a colour", "--", process.execPath, agent);
  assert.match(out, /step 1 of/); assert.match(out, /waiting for the user/); assert.match(out, /Which colour\?/);
  const q = project(); q.no(/stopped 3 times/, "drive", "do it", "--", process.execPath, "-e", "0"); q.no(/Use:/, "drive", "do it");
});

test("the skill file is portable and names the hook that really exists", () => {
  const text = readFileSync(join(repo, "skills/gopilot-auto/SKILL.md"), "utf8"), head = text.split("---")[1];
  assert.match(head, /^name: gopilot-auto$/m); const description = head.match(/^description: (.+)$/m)[1]; assert.ok(description.length <= 1024); assert.doesNotMatch(description, /: |#/);
  assert.match(head, /skills\/gopilot-auto\/auto\.mjs" hook 2>\/dev\/null \|\| true/); assert.ok(existsSync(AUTO));
  assert.ok(text.split("---").slice(2).join("---").split(/\s+/).length <= 450, "the agent reads this every time: keep it short");
});
