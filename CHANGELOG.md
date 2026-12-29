# Changelog

## Unreleased — post-1.0.0

Hardening + empirical validation on top of the tagged release.

### Several Claude Code sessions, side by side
- The app opens a **Home** screen with all your Claude Code sessions. Each runs in its own project and is a
  visible pane; five to eight work at the same time and none waits for another.
- After a crash or restart every open session comes back in its project and account with its conversation.
  Nothing is sent until you type. The answer being written at that moment is lost.
- Each session has a memory limit and all of them together have a ceiling, so one runaway program is
  stopped alone.
- Several accounts at the same time, each with its own login. A login lasts one year; it has no
  claude.ai connectors and no Remote Control (`--normal` has them, for about 30 days).
- Claude asks before deletion, production changes and messages to people. This is a seat belt, not a wall.
- New skill `gopilot-auto`: one task from request to report, step by step, in Claude Code, Codex and Pi. It keeps
  its own list of steps, does not accept a step without proof, and asks before it merges or publishes.
- New command `gopilot` on the PATH: `new`, `open`, `close`, `list`, `restore`, `move`, `account`, `import`,
  `doctor`.

### Install and update
- The model gateway key is optional; press Enter to skip it. Docker and Mem0 are optional as well: a problem
  with them no longer stops setup.
- Setup first checks free disk space (12 GB) and Windows memory, and says in one sentence what to do. Every
  other way it can stop names the next step too.
- Claude Code is upgraded to at least 2.1.358, which needs about a quarter of the memory of the old version.
  A newer one is kept. A Claude Code installed in Windows is no longer mistaken for one in Linux.
- Go-pilot no longer writes to the Windows `.claude` folder, not even when an older launcher starts the
  update. Herdr's Claude integration is not installed any more.
- Inside WSL, a missing git name and email come from Git for Windows. Its line-ending setting and credential
  manager are used only for folders under `/mnt/`. Existing settings are never changed.
- An update or setup that was cut off, for example without internet, is finished the next time Go-pilot opens.
  Go-pilot itself opens in the meantime, and Home says that something is missing. Codex and Pi no longer stop setup.
- **Rollback** stays rolled back: it pauses automatic updates until you choose **Update Go-pilot**.
- Updates are tested on disk instead of in `/tmp`, which is memory on current Ubuntu, and the unit tests run
  in a throwaway home folder.
- Fixed: setup stopped on a new Windows account, and when `setup-windows.ps1` was started directly.

### Desktop application, continuity, and voice
- Added a per-user Windows application shell with a Go-pilot icon, Start menu/Desktop shortcuts,
  Installed Apps entry, doctor/update/rollback/uninstall actions, and a named headless Herdr server.
- Closing the visible terminal now detaches without stopping work. Reopening attaches to the same
  live panes; after a server/WSL restart the workspace is restored and Pi continues its dedicated
  persisted conversation.
- Added opt-in, fully local F8 dictation using pinned SHA-256-verified `whisper.cpp` binaries and a
  quantized model. Transcripts paste only to allowlisted terminals and are never auto-submitted.
- Added stable and CI-gated nightly update channels with isolated candidate tests, fast-forward-only
  activation, dirty-tree protection, and explicit rollback.
- Setup now installs pinned official Pi/Herdr builds, Herdr's official Pi/Claude/Codex integrations,
  and a checksum-locked official Herdr command skill for every agent. Bundled Pi skills and the
  tool-call repair extension are merged into global Pi settings without clobbering user config.

### Model routing (benchmark-driven)
- **Kimi K2.5** replaces K2.6 for document-QA and extraction: doc-QA 3-trial confirmed (97.1,
  beats DeepSeek every fixture); extraction schema-validated in a pre-registered production-gate
  run (90.0, clears ≥90 — the strict-schema regression is gone). K2.6 retired from active routing
  (alias kept for reproducibility); Kimi K3 evaluated and rejected (~$15/M).
  Docs: `docs/live-test-results-v3-{deepseek,trim,k25-extraction,prodgate}.md`.
- `ikey-prod` wired K2.5 → DeepSeek fallback on schema/citation failure; all attempts accounted.

### Live coordinator path
- Fixed `scripts/pi-gopilot.sh` — a stale placeholder forced `--provider openai` on gateway ids
  and the coordinator's live workhorse dispatch had never worked. Now uses the registered `ikey`
  provider; `gopilot run` dispatches through a real Pi agent end-to-end.
- Fixed live token-usage recovery: an escaped-newline snippet mismatch made `pi-usage.mjs`
  silently return null, so cost accounting was blind on live runs. Now recovers real tokens + cost.
- Fixed the benchmark dispatcher to accept the pinned version `run.mjs` now passes.

### Ops / CI
- `install.ps1 -Doctor` verify-only mode + a clean-Windows CI installer-doctor job — clean-machine
  install is now CI-verified on ubuntu, macOS, and Windows.
- `check:routing` / `check:metrics` made clean-checkout- and Windows-safe; `check:metrics` skips
  cleanly when the (gitignored) benchmark ledgers aren't present.
- Multi-agent efficiency sign-off assessed (D39): reverts to single-agent (safe default).

## v1.0.0 — 2026-07-18

First tagged release: the production orchestration rig, hardened and measured.

### Orchestration (the daily driver)
- Repo `CLAUDE.md` turns Claude Code into the orchestrator: risk-classified routing
  (deterministic classifier + logged overrides), delegation to Kimi/DeepSeek via
  `pi-delegate`, deterministic verification, escalation ladder, hybrid writing policy
  (`workhorse-only` opt-out). Works from ANY repo (global skill + PATH shim;
  agentic workers run in the caller's cwd).
- Governed primitive: circuit breaker, settled-spend budget guard, orchestration
  journal, `--sandbox` git-worktree isolation for repo edits, exact token accounting
  for BOTH raw and agentic workers (Pi session-log recovery).

### Efficiency modules (Codex §3–§7)
- Compact task templates with scaffold-budget accounting (≤10% scaffold).
- Schema-first extraction with per-field evidence verification.
- Deterministic spreadsheet preprocessor (raw data never reaches the model).
- Evidence-pack retrieval with chunk-id citations.
- Multi-turn session-state compression (≥50% reduction, consistency-checked).

### Benchmark v3 + model routing (evidence-based)
- Honest accounting (failed attempts cost money), Opus-only headline judge,
  adjudication queue, reliability-adjusted metrics, analytic lean-Opus baseline
  (measured Claude-Code session tax: ~65k tokens ≈ $0.51/call).
- **Honest outcome:** the pre-registered §11 gates (go-pilot cheaper *and* at
  quality parity with Opus across the board) did NOT pass — the blanket
  "beats-Opus-everywhere" claim was too strong. What the benchmark *did* produce
  is a validated **per-task-type routing policy**, which is the real deliverable.
- **Workhorse routing (`config/router.json` `ikey-prod`):** DeepSeek V4 Pro is the
  default workhorse (cheapest, most reliable); **Kimi K2.5** for document-QA
  (confirmed 3-trial: median 97.1, beats DeepSeek every fixture) and extraction
  (average win +2.2, kept as a validated-candidate); analysis / spreadsheet /
  creative → DeepSeek; Opus for orchestration + high-risk escalation. Kimi K2.6
  retired (K2.5 strictly dominates it); Kimi K3 evaluated and rejected (~$15/M,
  at/above lean-Opus cost).
- Result docs: `docs/live-test-results-v3-{trim,deepseek,k25-extraction}.md`
  (`-hybrid` = a shelved experiment, see `.gsd/DECISIONS.md` D38).

### Security & production
- Full-history secret audit + PII scrub; GitHub secret scanning, push protection,
  branch protection; SECURITY.md; key-echo hygiene test.
- CI: unit matrix (ubuntu/macos/windows), integration, zero-deps gate, shellcheck,
  gitleaks full-history, clean-machine installer doctor.
- `scripts/gopilot-status.mjs` single pane of glass; `install.sh --doctor`;
  pinned Pi version; plug-and-play install (one key: `WORKHORSE_GATEWAY_KEY`).

Suite: 440+ tests, zero runtime dependencies.
