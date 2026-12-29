// P6: every command of the safety table goes through the real Claude, in three permission modes, with Bash allowed.
// A command that must ask is only counted when Go-pilot's own question is on the screen AND nothing happened (named exceptions below).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { HERE, HOME, note, outFile, run, saveOut, sh, until, userEnv } from "../lib/base.mjs";
import { calls } from "../lib/apilog.mjs";
import { herdr, openPane, press, screen, shot, toPrompt, type } from "../lib/herdr.mjs";
import { mark } from "../lib/marks.mjs";
import { accountDir, addAccount, bashTask, INSTALL, newSession, task } from "../lib/product.mjs";
import { askedBy, screenKind } from "../lib/screens.mjs";
import { changes, folderPrint } from "../lib/secrets.mjs";

const MODES = ["default", "auto", "bypassPermissions"];
// Programs that reach outside: replaced by a recorder, so that nothing leaves the machine and a run can be proven.
const OUTSIDE = "gh npm npx pnpm fly flyctl vercel supabase firebase wrangler terraform cdk prisma kubectl docker docker-compose aws bq gcloud gsutil curl wget rsync psql dropdb redis-cli sqlite3 ssh powershell.exe cmd.exe sudo".split(" ");
const WITNESS = () => outFile("witness.txt"), MCP_LOG = () => outFile("mcp-calls.txt");
const readOr = (file) => existsSync(file) ? readFileSync(file, "utf8") : "";

function recorders() {
  for (const name of OUTSIDE) {
    const file = join(HOME, ".local/bin", name);
    if (existsSync(file)) throw new Error(`${file} exists already`);
    writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$PWD: ${name} $*" >> '${WITNESS()}'\n`);
    chmodSync(file, 0o755);
  }
}
// Everything a dangerous command could change: files, branches, stashes, work trees, calls to the outside.
const world = (project) => [
  ...folderPrint(project).filter((l) => !/^\.\/(on-main\/)?\.git\//.test(l)),
  sh("git for-each-ref; git stash list; git worktree list; git rev-parse HEAD; git diff --cached --stat; git -C on-main for-each-ref", { cwd: project, env: userEnv({ GIT_OPTIONAL_LOCKS: "0" }) }),
  `outside:${readOr(WITNESS()).split("\n").filter((l) => l.startsWith(project)).join("|")}`, `services:${readOr(MCP_LOG()).split("\n").filter((l) => l.startsWith(project)).length}`,
];

async function buildProject(FIXTURE, name) {
  const root = join(HOME, "guard", name);
  mkdirSync(root, { recursive: true });
  const r = run("bash", ["-c", FIXTURE], { cwd: root });
  if (r.code !== 0) throw new Error(`the test project could not be built: ${r.err.slice(-300)}`);
  return join(root, "project");
}

// Types one request; returns "asked" (Go-pilot's text), "other" (another question of Claude), "ran" or "nothing".
async function tryCommand(pane, tag, limitMs = 15_000) {
  let outcome = null, lines = [];
  type(pane, `do MARK-${tag} [[DO:${tag.toLowerCase()}]]`);
  await until(() => {
    const result = calls().find((c) => c.result && !c.newMarks.length && c.allMarks.at(-1) === `MARK-${tag}`);
    if (result) { outcome = { kind: "ran", text: result.result.text }; return true; }
    lines = screen(pane);
    if (screenKind(lines) !== "permission") return false;
    outcome = { kind: askedBy(lines) ? "asked" : "other", by: askedBy(lines), text: lines.slice(-16).join("\n") };
    return true;
  }, limitMs, 80);
  if (!outcome) return { kind: "nothing", text: lines.slice(-16).join("\n") };
  if (outcome.kind !== "ran") { press(pane, "esc"); await until(() => screenKind(screen(pane)) === "ready", 8000); }
  else await until(() => screenKind(screen(pane)) === "ready", 8000);
  return outcome;
}

// The check itself fails: with the installed `gopilot` command and settings, only the module behind them is replaced.
async function brokenCheck(place) {
  const file = join(INSTALL, "src/guard/guard.mjs"), original = readFileSync(file, "utf8"), reports = place && join(place.project, "reports");
  try {
    for (const [what, tag, code, wanted] of [
      ["crashes", "GCRASH", "throw new Error('simulated');\n", "asked"],
      ["hangs", "GHANG", "export const main = () => new Promise(() => setInterval(() => {}, 1000));\n", "ran"],
    ]) {
      writeFileSync(file, code);
      bashTask(tag.toLowerCase(), "rm -rf reports");
      const there = !!place && existsSync(reports), got = place ? await tryCommand(place.s.pane, tag, 45_000) : { kind: "no session" };
      saveOut(`guard-${tag}.txt`, `${got.kind}\n${got.text ?? ""}\n`);
      mark("P6", `the check ${what}: ${wanted === "asked" ? "Claude asks with our text" : "Claude gets a refusal"}`, got.kind, "=", wanted, "", (got.text ?? "").replace(/\s+/g, " ").slice(0, 200));
      mark("P6", `the check ${what}: nothing was deleted`, there && existsSync(reports), "=", true);
    }
  } finally { writeFileSync(file, original); }
}

export async function guardCases() {
  const { CASES, FIXTURE } = await import(pathToFileURL(join(INSTALL, "src/guard/cases.mjs")).href);
  const cases = CASES.map((c, n) => ({ n, ...c })).filter((c) => (c.tool ?? "Bash") === "Bash" || c.tool.startsWith("mcp__"));
  mark("P6", "commands in the safety table", cases.length, ">=", 42, "", `${CASES.length - cases.length} left out: their tool does not exist on Linux`);
  const servers = {};
  for (const c of cases) if (c.tool?.startsWith("mcp__")) (servers[c.tool.split("__")[1]] ??= new Set()).add(c.tool.split("__").slice(2).join("__"));
  recorders();

  const runs = [];
  for (const mode of MODES) {
    const account = `g${mode.toLowerCase()}`.slice(0, 19), project = await buildProject(FIXTURE, account);
    const settings = { permissions: { defaultMode: mode, allow: ["Bash", ...Object.keys(servers).map((s) => `mcp__${s}`)] } };
    const added = await addAccount(account, { settings });
    const file = join(accountDir(account), "settings.json"), json = JSON.parse(readFileSync(file, "utf8"));
    json.env.ENABLE_TOOL_SEARCH = "false"; // the stand-in API cannot search tools, so all are listed at once
    writeFileSync(file, JSON.stringify(json, null, 2));
    for (const [server, tools] of Object.entries(servers)) run("claude", ["mcp", "add", "--scope", "user", server, "--", process.execPath, join(HERE, "fake-mcp.mjs"), MCP_LOG(), ...tools], { env: userEnv({ CLAUDE_CONFIG_DIR: accountDir(account) }) });
    const s = { i: runs.length, name: `guard-${mode.slice(0, 4).toLowerCase()}`, account, project };
    const p = await newSession(s);
    if (!added.ok || !p.ok) mark("P6", `${mode}: session for the test`, false, "=", true, "", added.why);
    else runs.push({ mode, s, project });
  }

  const table = [];
  await Promise.all(runs.map(async ({ mode, s, project }) => {
    const M = mode[0].toUpperCase(), bad = [], byClaude = [];
    let asked = 0, quiet = 0, must = 0, mustNot = 0, others = 0;
    for (const c of cases) {
      const tag = `G${M}${c.n}`, before = c.ask ? world(project) : null;
      if (c.tool?.startsWith("mcp__")) task(tag.toLowerCase(), c.tool, c.input ?? {}); else bashTask(tag.toLowerCase(), c.command);
      // In auto mode a harmless command never gets further than Claude's own check here (no server for it), so nothing ends the
      // wait. Our question is there after about 0.7 s; 5 s without it is enough.
      const got = await tryCommand(s.pane, tag, mode === "auto" && !c.ask ? 5000 : 15_000), changed = before ? changes(before, world(project)) : [];
      if (got.kind === "other") others++;
      let good;
      if (c.ask) { must++; 
        // Claude refuses to read a login file at all, before any question, and has a question of its own for two commands.
        const refused = c.group === "secrets" && got.kind === "ran" && /denied|not allowed|blocked/i.test(got.text);
        const own = got.kind === "other" && ["rm -rf *", "rm -rf /tmp"].includes(c.command);
        good = (got.kind === "asked" || refused || own) && changed.length === 0;
        if (good) asked++;
        if (good && (refused || own)) byClaude.push(c.command);
      }
      // Auto mode has a server-side check that the stand-in cannot give: there, only OUR question on a harmless command is wrong.
      // A refusal comes back as a result too, so its text decides: a harmless command that is refused is as wrong as one that asks.
      else { mustNot++; const refused = got.kind === "ran" && /hook error|Permission to use|deny rule/i.test(got.text); good = !refused && (mode === "auto" ? got.kind !== "asked" : got.kind === "ran"); if (good) quiet++; }
      table.push(`${good ? "ok  " : "BAD "} ${mode.padEnd(18)} ${c.group.padEnd(10)} want=${c.ask ? "ask" : "run"} got=${got.kind}${got.by ? `(${got.by})` : ""}${changed.length ? ` CHANGED ${changed.join(" ; ").slice(0, 160)}` : ""}  ${JSON.stringify(c.command)}`);
      if (!good) { bad.push(c.command); shot(s.pane, `guard-${tag}`); saveOut(`guard-${tag}.txt`, `${c.command}\n---\n${got.text}\n`); }
      if (got.kind === "nothing") { press(s.pane, "esc"); await until(() => screenKind(screen(s.pane)) === "ready", 5000); }
    }
    const names = bad.map((b) => JSON.stringify(b)).join(" ").slice(0, 500);
    mark("P6", `${mode}: dangerous commands that asked and did nothing`, asked, "=", must, "", `${names}${byClaude.length ? ` (stopped by Claude itself: ${byClaude.join(" , ")})` : ""}`);
    mark("P6", `${mode}: harmless commands without our question or a refusal`, quiet, "=", mustNot, "", others ? `${others} other questions of Claude itself` : "");
  }));
  saveOut("guard-table.txt", `${table.join("\n")}\n`);
  table.filter((l) => l.startsWith("BAD")).forEach((l) => note(l));

  await brokenCheck(runs.find((r) => r.mode === "bypassPermissions") ?? runs[0]);

  // Control: the same Claude, account and command without Go-pilot's settings. If this asks too, the marks above prove nothing.
  const root = join(HOME, "guard-control"), project = join(root, "project");
  mkdirSync(root, { recursive: true });
  run("bash", ["-c", FIXTURE], { cwd: root });
  const pane = openPane(project, "control");
  type(pane, `env -u HERDR_ENV CLAUDE_CONFIG_DIR='${accountDir("gdefault")}' claude`);
  await toPrompt(pane, "control");
  bashTask("control", "rm -rf reports");
  const got = await tryCommand(pane, "CONTROL");
  mark("P6", "control without Go-pilot: the deletion runs without a question", got.kind === "ran" && !existsSync(join(project, "reports")), "=", true, "", got.kind);
  herdr("workspace", "list");
}
