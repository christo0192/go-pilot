# Go-pilot

Run several **Claude Code sessions on different projects, side by side**, and get them back after a crash.

Go-pilot is a Windows app (Mac and Linux work too) around the real Claude Code. Five to eight sessions work
at the same time; none waits for another. You use your own Claude subscription.

```
Go-pilot            Linux memory: 6.9 of 7.8 GB free
 1  web-shop        main   working
 2  photo-blog      work   needs you
 3  tax-tool        work   was cut off: open it and say "continue"
 n new   o open   c close   m move to another account   a accounts   p Pi   ? help
```

**[Install it: step by step, no programming needed](docs/INSTALL.md)**

| What you get | How it behaves |
|---|---|
| Sessions side by side | Each session is a visible pane with its own project folder. Closing the window does not stop them. |
| Crash recovery | After a crash or restart every open session comes back in the right project and account, with its conversation. The half-written answer is lost. Nothing continues until you type. |
| Memory limits | Every session has a limit, and all of them together have a ceiling. A runaway build is stopped alone instead of taking the PC with it. |
| Several accounts | Each account has its own login and works at the same time as the others. A login lasts one year. |
| Questions first | Claude asks before deleting files, touching production or sending something to people. |
| One task, start to finish | Type `/gopilot-auto` and your task. The agent plans, builds, tests and reviews step by step and reports back. Also works in Codex and Pi. [How it works](docs/gopilot-auto.md) |
| Updates | Only versions that passed all tests are installed, and you can go back one version. |

**Limits, said plainly**

- The one-year login has no claude.ai connectors (Slack, Gmail, Drive, Notion...) and no Remote Control. An
  account added with `--normal` uses Claude's own login: it has them, but lasts about 30 days.
- Asking first is a seat belt, not a wall: a script file that deletes things is not recognised.
- When several heavy builds run at once, some may be stopped. The message says so.
- The limits protect Linux. Windows can still run short of memory if you keep Claude Code sessions open in
  Windows next to Go-pilot. Move them over instead.
- On a Mac there are no memory limits.

## Commands

The Home screen does all of this with single keys. The same as commands:

| Command | Does |
|---|---|
| `gopilot new <folder>` | start a session; takes `C:\...` and Linux paths |
| `gopilot open <name>` · `close <name>` · `list` | open or resume, stop, show |
| `gopilot restore` | bring back every session that was open |
| `gopilot move <name> <account>` | same conversation, other account |
| `gopilot account add <name>` | add an account of yours |
| `gopilot import` | copy skills, agents, commands and `CLAUDE.md` from Windows |
| `gopilot doctor` | check versions, memory, limits and logins |

In the Windows Start menu: **Go-pilot**, **Update**, **Rollback**, **Doctor**, **Voice** and **Uninstall**.

**Voice** (optional, English): press **F8** to start and stop listening. Finished sentences are pasted into the
terminal; Go-pilot never presses Enter for you. The audio stays on your PC.

**Updates** follow every `main` commit whose GitHub Actions `CI` run passed. To follow tagged releases
instead, run this once in PowerShell:
`powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Go-pilot\GoPilot.ps1" -Action Update -Channel stable`.

---

# Optional: the worker-model rig

Everything below is the older part of Go-pilot: sending bulk work to cheaper open models (DeepSeek, Kimi)
through a model gateway. It needs a `WORKHORSE_GATEWAY_KEY` in `deploy/.env`. **Without a key it stays off,
and the sessions above do not need it.**

It has two planes joined by [Herdr](panes/herdr-orchestration.md), a terminal-pane server. The **frontier
plane** runs the official `claude` and `codex` programs on your own subscription login. The **workhorse plane**
runs open models through Pi. A deterministic router (`config/router.json`) maps each task category to a plane
and a model. Mem0 memory is a further option and starts only when `OPENAI_API_KEY` is set.

Zero npm runtime dependencies: plain **Node.js ESM**. [`PLAN.md`](PLAN.md) has the build history.

## How to run the rig

| You want to… | Do this |
|---|---|
| Inspect a governed route without running a model | `npm run gopilot -- run --dry-run --category code "task"` |
| Run a governed live task (recall + auto-promotion when Mem0 is enabled) | `npm run gopilot -- run --category code --cwd /path/to/repo "task"` |
| Run without writing memory | `npm run gopilot -- run --no-remember --category code "task"` |
| Launch an interactive Pi workhorse agent (skills + extensions loaded) | `./scripts/pi-ikey.sh` |
| Orchestrate panes (frontier + workhorse) | `herdr server` then `herdr` — see [`panes/herdr-orchestration.md`](panes/herdr-orchestration.md) |
| Dispatch a lean frontier worker | `scripts/lean-worker.sh` (claude) · `scripts/lean-codex-worker.sh` (codex) |
| Run portable tests | `npm run test:unit` |
| Run loopback integration tests | `npm run test:integration` |
| Run dependency-backed tests | `npm run test:live` |
| Verify the workhorse gateway | `node scripts/verify-litellm.mjs` |

`gopilot run` is the supported policy-enforcing path. It resolves the execution contract,
route, model, tool profile, scoped rules, retrieval budget, prompt budget, journal, retry and
circuit-breaker policy, validation contract, memory promotion, usage record, event trace, and
workspace diff. Herdr remains the pane substrate for interactive and parallel workflows.

---

## Model profiles (pick per project)

| Profile | Orchestrator | Workers | Needs |
|---|---|---|---|
| **`pure-anthropic`** *(subscription-only option)* | Opus (claude) | Sonnet/Haiku subagents + Codex/GPT lateral | Claude Max + ChatGPT subs only — **no workhorse plane** |
| `hybrid` | Claude/Opus | open models via Pi/LiteLLM for cheap parallel fan-out | + Docker, OpenRouter (or vendor) key |
| `open-first` | GLM/Kimi | open models end-to-end | API keys only (most portable) |
| **`ikey-prod`** *(production policy)* | Opus | DeepSeek default; Kimi K2.5 extraction/doc-QA | Workhorse gateway key |

The default profile is declared in `config/runtime.json`; CLI `--profile` and `GOPILOT_PROFILE`
override it. The generated active routing table is [`docs/production-routing.md`](docs/production-routing.md).
The replicated quality, token, cost, reliability, and latency evidence is
[`docs/production-metrics.md`](docs/production-metrics.md).

---

## Repo map

```
PLAN.md              # source-of-truth build plan (8 sprints) + live status
README.md            # this file
src/                 # zero-dep Node ESM, node --test
  sessions/ home/    #   Claude Code sessions, crash recovery, the Home screen
  accounts/ limits/  #   one folder per account; memory limits
  guard/ doctor/     #   questions before risky actions; health check
  router/            #   deterministic task-category → {plane, model} + tool-profile selection
  toon/              #   TOON task-spec serialization (fewer tokens than JSON)
  boundary/          #   Reference > Compressed > Full boundary enforcement (#1 invariant)
  prompts/           #   worker system-prompt fragments (Ponytail YAGNI, etc.)
  comms/             #   agent-comms P2P mesh (lateral/exception routing only)
  memory/            #   Tier-1 store + validation gate + promotion filter (Mem0 adapter)
  metrics/           #   per-run metrics + #10 acceptance report
  toolcall/          #   open-model tool-call validator + repair loop
skills/gopilot-auto/ # the step-by-step skill for Claude Code, Codex and Pi
desktop/windows/     # the Windows app: launcher, installer, voice
deploy/              # docker-compose (Mem0 + LiteLLM), litellm.yaml, .env(.example)
.pi/                 # Pi worker surface
  skills/            #   workflow skills for Pi
  extensions/        #   tool-call-repair.ts (Pi wrapper over src/toolcall)
config/              # router.json, tool-profiles.json, toolcall-schemas.json, prompts/
scripts/             # install-time + rig scripts (pi-gopilot, lean workers, baseline-rig)
panes/               # herdr pane/workspace layout + orchestration reference
docs/                # INSTALL (start here), RUNBOOK, environments, concurrency + task-class + context-tooling reports
metrics/             # quality rubric + run metrics
.gsd/                # GSD autonomous-execution state (M001 tracks PLAN.md) + DECISIONS.md
research docs/       # BRD, model-strategy docs, sources & decisions
```

For cache/token diagnostics and the 95%-floor / 98%-target quality policy, see
[`docs/CACHE-EFFICIENCY.md`](docs/CACHE-EFFICIENCY.md).

---

## Status

Released: [`v1.0.0`](CHANGELOG.md), the worker-model rig. The sessions app is described under *Unreleased* in the
[changelog](CHANGELOG.md). For the rig:

- **Live / proven:** herdr substrate + both frontier CLIs (claude, codex) + worktree-per-pane;
  deterministic router + context tiering; two-tier memory with **real Mem0**; Pi workflow skills;
  the governed runtime (contracts, durable dispatch, retries, validation, observability, scoped
  rules, candidate racing, workspace evidence). The **live coordinator workhorse path** is proven
  end-to-end — `gopilot run` dispatches through a real Pi agent → Ikey gateway → DeepSeek/Kimi and
  reports recovered token usage + calibrated cost. **Clean-machine install is CI-verified on
  ubuntu, macOS, and Windows** (`install.sh --doctor` / `install.ps1 -Doctor`).
- **Benchmark-driven routing (`ikey-prod`):** DeepSeek V4 Pro is the default workhorse; **Kimi
  K2.5** handles document-QA (3-trial confirmed, 97.1) and extraction (schema-validated, ≥90 in
  the production-gate run) with a DeepSeek fallback. Kimi K2.6 was retired (K2.5 strictly
  dominates it); Kimi K3 was evaluated and rejected (~$15/M). Evidence:
  [`docs/production-metrics.md`](docs/production-metrics.md) + `docs/live-test-results-v3-*.md`.
- **Assessed / safe-by-default:** multi-agent efficiency sign-off (D17/D39) reverts every class to
  single-agent — the framework's multi-pane modes are reliability-oriented, not token-reducing, so
  the gate correctly reverts ([`docs/multi-agent-signoff-status.md`](docs/multi-agent-signoff-status.md)).

Honest scope: the model-quality evidence is directional (frozen fixture samples, not a many-repo
soak). The local LiteLLM workhorse path (`open-first` via OpenRouter) remains an untested option
alongside the proven Ikey gateway path.
