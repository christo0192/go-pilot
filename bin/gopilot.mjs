#!/usr/bin/env node
// gopilot — the command of Go-pilot: Claude sessions first, then the run
// coordinator (PLAN Step 8.1).
//
// The session commands and Claude's hooks are handled before anything else is
// loaded: a hook runs on every message, and must work when another part is broken.
//
//   gopilot run [--profile <p>] [--dry-run] [--category <c>] [--json] "<task prompt>"
//
// The coordinator (src/coordinator/run.mjs) is the ONLY enforced run path; this
// CLI is a thin front-end over `runTask`. Its primary value today is DRY-RUN:
// print the governed plan (route / model / tools / context tier / sign-off)
// without invoking any model. A live (non-dry) run needs a real dispatcher
// (workhorse / frontier — Step 8.8); until that lands, the CLI refuses a live
// run and points the user at --dry-run.

import { parseEnvFile } from "../src/config/profile.mjs";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Resolve Mem0 runtime settings from the shell env, then deploy/.env. Keeping
// this in the supported CLI is what makes installer-managed Mem0 available to
// every invocation (including invocations launched outside the repo root).
// With no URL, the CLI leaves memory disabled; it must not report a successful
// promotion into a per-process mock that disappears as soon as the CLI exits.
export function resolveMem0Config({ env = process.env, envPath = resolve(REPO_ROOT, "deploy", ".env") } = {}) {
  let fileEnv = {};
  try {
    fileEnv = parseEnvFile(readFileSync(envPath, "utf8"));
  } catch {
    // A missing deploy/.env is valid for source-only/check-out use.
  }
  const setting = (name) => {
    const value = env[name] ?? fileEnv[name];
    const trimmed = typeof value === "string" ? value.trim() : "";
    // parseEnvFile intentionally preserves literal values; treat the inline
    // comments used by .env.example's blank secret fields as unset.
    return trimmed !== "" && !trimmed.startsWith("#") ? trimmed : undefined;
  };
  const configuredScore = Number(setting("MEM0_MIN_SCORE") ?? 0.3);
  const minScore = Number.isFinite(configuredScore) && configuredScore >= 0 && configuredScore <= 1
    ? configuredScore
    : 0.3;
  return {
    baseUrl: setting("MEM0_BASE_URL"),
    apiKey: setting("MEM0_ADMIN_API_KEY"),
    minScore,
  };
}

export function parseArgs(argv) {
  const opts = { profile: undefined, dryRun: false, category: undefined, json: false, mode: undefined, cwd: process.cwd(), allowParallelCost: false, kind: "summary", remember: true };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case "--profile":
      case "-p":
        opts.profile = argv[++i];
        break;
      case "--category":
      case "-c":
        opts.category = argv[++i];
        break;
      case "--dry-run":
      case "-n":
        opts.dryRun = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--mode":
        opts.mode = argv[++i];
        break;
      case "--allow-parallel-cost":
        opts.allowParallelCost = true;
        break;
      case "--kind":
        opts.kind = argv[++i];
        break;
      case "--no-remember":
        opts.remember = false;
        break;
      case "--cwd":
        opts.cwd = resolve(argv[++i]);
        break;
      case "--context":
        opts.contextPath = resolve(argv[++i]);
        break;
      case "--schema":
        opts.schemaPath = resolve(argv[++i]);
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default:
        if (a.startsWith("-")) throw new Error(`unknown option "${a}"`);
        rest.push(a);
    }
  }
  opts._ = rest;
  return opts;
}

const USAGE = `gopilot — your Claude Code sessions, side by side

Sessions:
  gopilot home                     the overview screen
  gopilot new <folder>             start a session (--name <name>, --account <account>)
  gopilot open <name>              go to a session, or open it again (--folder <path> if the project moved)
  gopilot close <name>             stop a session; its conversation is kept
  gopilot list                     all sessions and what they do (--json)
  gopilot restore                  bring back every session that was open (--json)
  gopilot move <name> <account>    go on with another account, same conversation
  gopilot account add|list|remove|signin|default
  gopilot import                   copy your skills and instructions from Windows
  gopilot doctor                   check that everything works (--json)

Run coordinator:
  gopilot run [options] "<task prompt>"
  gopilot config doctor            validate router.json + models.json (fail-closed)

Options:
  -p, --profile <name>   routing profile [default: CLI > GOPILOT_PROFILE > deploy/.env > config/runtime.json]
  -c, --category <cat>   task class (inferred when the classifier has a high-confidence match)
  -n, --dry-run          print the governed plan without invoking any model
      --mode <mode>       execution mode override
      --allow-parallel-cost  approve the extra spend of a parallel mode (e.g. candidate-race)
      --cwd <path>        repository working directory [default: current directory]
      --context <path>    source document/context file (required for evidence-grounded doc-QA)
      --schema <path>     JSON schema for extraction output validation
      --kind <k>          Tier-2 memory kind for promotion on success: decision|summary|pref [default: summary]
      --no-remember       do not promote this run's result to Tier-2 memory
      --json             emit machine-readable JSON
  -h, --help             show this help

Notes:
  Live runs execute the resolved Claude, Codex, or Pi adapter. Use --dry-run to inspect
  routing, budgets, tools, retrieval, cache metadata, and validation policy first.`;

function renderPlan(res) {
  const p = res.plan;
  const lines = [
    `verdict:      ${res.verdict}`,
    `profile:      ${p.profile}`,
    `category:     ${p.category ?? "(none — judgment path)"}`,
    `route:        ${p.needsJudgment ? "LLM judgment (no deterministic rule)" : `${p.plane} / ${p.model}`}`,
    `tools:        ${p.tools.join(" ")}`,
    `context tier: ${p.contextTier}`,
    `sign-off:     ${p.signedOff ? "signed-off (multi-agent allowed)" : "NOT signed off"}`,
    `execution:    ${p.execution}${p.downgraded ? " (downgraded to safe single-agent default — D17)" : ""}`,
    `dispatched:   ${res.dispatched}`,
  ];
  if (p.fallback) lines.push(`fallback:     ${p.fallback.plane} / ${p.fallback.model}`);
  if (res.dispatched && res.result != null) {
    const result = typeof res.result === "string" ? res.result : (res.result.text ?? JSON.stringify(res.result, null, 2));
    lines.push("", "result:", result);
  }
  return lines.join("\n");
}

const SESSION_COMMANDS = new Set(["new", "open", "close", "list", "restore", "move"]);
const PARTS = { account: "accountsCli", import: "import", doctor: "doctor", _guard: "guard" };

// Runs a session command or a hook. Returns its exit code, or undefined when the
// command belongs to the run coordinator below.
async function sessionCommand([command, ...rest]) {
  if (command === "_event") return (await import("../src/sessions/events.mjs")).main(rest);
  if (SESSION_COMMANDS.has(command)) return (await import("../src/sessions/cli.mjs")).main([command, ...rest]);
  if (command === "home") return (await import("../src/home/home.mjs")).main(rest);
  if (command === "_plan") return (await import("../src/sessions/plan.mjs")).planMain(rest);
  if (command === "_ended") return (await import("../src/sessions/plan.mjs")).endedMain(rest);
  const { loadPart } = await import("../src/sessions/parts.mjs");
  if (command === "_scope") {
    // Prints the start of a command line, or nothing when there are no limits.
    const limits = await loadPart("limits");
    if (!limits) return 0;
    // Programs left behind by a killed server keep its unit, and its name, in use.
    if (rest[0] === "herdr") await limits.stopScope("herdr");
    process.stdout.write((await limits.scopeArgs(rest[0])).map((word) => `${word}\0`).join(""));
    return 0;
  }
  if (Object.hasOwn(PARTS, command)) {
    const part = await loadPart(PARTS[command]);
    if (part) return (await part.main(rest)) ?? 0;
    process.stderr.write(`gopilot ${command}: not available. Run the Go-pilot setup again.\n`);
    return 1;
  }
  return undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (command !== undefined) {
    let code;
    try { code = await sessionCommand(argv); }
    catch (err) {
      // Never 2 for a hook: Claude would then refuse the owner's message.
      if (command !== "_event") process.stderr.write(`gopilot ${command}: ${err.message}\n`);
      code = command === "_event" ? 0 : 1;
    }
    if (code !== undefined) { process.exitCode = code; return; }
  }
  let opts;
  try { opts = parseArgs(argv.slice(1)); }
  catch (err) { process.stderr.write(`gopilot: ${err.message}\n`); process.exitCode = 1; return; }

  if (opts.help || command === "help" || command === "--help" || command === "-h" || !command) {
    process.stdout.write(USAGE + "\n");
    process.exitCode = command ? 0 : 1;
    return;
  }

  const [{ runTask }, { validateConfig }, { createProcessDispatcher }, { selectProfile }, { classifyRisk }, { createTier2Adapter }] = await Promise.all([
    import("../src/coordinator/run.mjs"), import("../src/config/governance.mjs"), import("../src/dispatch/dispatch.mjs"),
    import("../src/config/profile.mjs"), import("../src/router/risk.mjs"), import("../src/memory/tier2.mjs"),
  ]);

  if (command === "config") {
    const sub = opts._[0];
    if (sub !== "doctor") {
      process.stderr.write(`gopilot config: unknown subcommand "${sub ?? ""}". Try: gopilot config doctor\n`);
      process.exitCode = 1;
      return;
    }
    const { ok, errors, warnings } = validateConfig();
    for (const w of warnings) process.stdout.write(`warning: ${w}\n`);
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok, errors, warnings }, null, 2) + "\n");
    } else if (ok) {
      process.stdout.write(`config doctor: OK — router + model registry are consistent (${warnings.length} warning(s)).\n`);
    } else {
      for (const e of errors) process.stderr.write(`error: ${e}\n`);
      process.stderr.write(`config doctor: FAILED — ${errors.length} error(s).\n`);
    }
    process.exitCode = ok ? 0 : 1;
    return;
  }

  if (command !== "run") {
    process.stderr.write(`gopilot: there is no command "${command}". To see them all, run: gopilot help\n`);
    // A hook of a later version, after a rollback: 2 would block the owner's message.
    process.exitCode = command.startsWith("_") ? 1 : 2;
    return;
  }

  const prompt = opts._.join(" ").trim();
  if (!prompt) {
    process.stderr.write('gopilot run: a task prompt is required, e.g. gopilot run --dry-run "add a dark mode toggle"\n');
    process.exitCode = 1;
    return;
  }

  let res;
  try {
    if (!new Set(["decision", "summary", "pref"]).has(opts.kind)) {
      throw new Error(`--kind must be decision, summary, or pref (received "${opts.kind}")`);
    }
    const profile = selectProfile({ cliProfile: opts.profile });
    const risk = classifyRisk(prompt);
    const category = opts.category || (risk.confidence === "high" ? risk.category : undefined);
    const context = opts.contextPath ? readFileSync(opts.contextPath, "utf8") : undefined;
    const schema = opts.schemaPath ? JSON.parse(readFileSync(opts.schemaPath, "utf8")) : undefined;
    const dispatch = createProcessDispatcher({ root: REPO_ROOT });
    const outputFormat = schema || /\bjson\b/i.test(prompt) ? "json" : undefined;
    // Promotion keeper kind (Gap 1): a passing run stores its result as this
    // kind. --no-remember omits the kind so promotion is skipped for this run.
    const memoryKind = opts.remember ? opts.kind : undefined;
    // Recall relevance floor (Gap 2): drop low-score hits so unrelated runs are
    // not polluted by weakly-related memories. Shell env overrides deploy/.env.
    const mem0 = resolveMem0Config();
    const memoryAdapter = mem0.baseUrl
      ? createTier2Adapter({ mode: "mem0", baseUrl: mem0.baseUrl, apiKey: mem0.apiKey })
      : undefined;
    res = await runTask(
      { category, prompt, context, schema, outputFormat, kind: memoryKind },
      {
        profile,
        dryRun: opts.dryRun,
        mode: opts.mode,
        allowParallelCost: opts.allowParallelCost,
        cwd: opts.cwd,
        adapter: memoryAdapter,
        recall: { minScore: mem0.minScore },
        dispatch,
        judgeRoute: (_task, { mapping }) => {
          const preferred = risk.confidence === "low" || risk.route === "frontier-final"
            ? "orchestrate"
            : risk.route === "kimi25" ? "doc-qa" : "summarize";
          const rule = mapping.categories?.[preferred] || mapping.categories?.orchestrate;
          if (!rule) throw new Error("judgment route could not resolve a governed default");
          return { ...rule, category: null, deterministic: false };
        },
        stateDir: resolve(opts.cwd, ".gopilot"),
        eventLogPath: resolve(opts.cwd, ".gopilot", "events.jsonl"),
        logPath: resolve(opts.cwd, ".gopilot", "metrics.jsonl"),
      },
    );
  } catch (err) {
    process.stderr.write(`gopilot: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(res, null, 2) + "\n");
  } else {
    process.stdout.write(renderPlan(res) + "\n");
  }
  process.exitCode = 0;
}

// The installed command is a link to this file, so compare the real paths.
function startedDirectly() {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (startedDirectly()) {
  main();
}
