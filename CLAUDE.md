# Go-pilot

Go-pilot opens Claude Code sessions side by side in Linux (WSL), brings them back after a crash, and keeps several Claude accounts apart. An older part hands work to cheaper models (DeepSeek, Kimi) through a gateway.

## Working here

Follow `config/workflow.md`. Go-pilot gives it to every session it starts; if you were started another way, read it first. You do the work yourself.

Use the cheaper models only when the model gateway is on. It is off by default. The user says when it is on; then load the `orchestrate` skill.

## Billing: never break these

- Never run a Claude model through Pi or with an API key (`pi --model opus` and the like). That costs extra money. You are already the Claude path, paid by the subscription.
- DeepSeek and Kimi run only through `scripts/pi-delegate.sh`.
- GPT runs only through the `codex` program.

## Rules for this repository

- Node `.mjs` modules without any npm dependency. Bash scripts start with `set -euo pipefail`.
- Tests: `npm run test:unit`, `npm run test:integration`, `npm run test:live`. Also run `npm run check:routing` and `npm run check:desktop`. All must pass.
- Unit tests must pass on Linux, macOS and Windows, need no network and no installed tools, and use their own temporary `HOME`. The updater runs them on users' computers.
- For a new behaviour, write the failing test first and add a line to `scripts/e2e/mutations/`.
- The repository is public. Never commit a token, an email address, a person's name or a personal path.
- Never read, print or copy a Claude login, `.credentials.json` or an account's `settings.json`.
- Words in the hook commands of `config/session-settings.json` never change meaning: sessions that are already open keep using them after an update.
- Users read the messages. Write plain sentences, no jargon, no stack traces.

## Where things are

| Path | What |
|---|---|
| `bin/gopilot.mjs` | the `gopilot` command |
| `src/sessions`, `src/home` | sessions, restore, Home screen |
| `src/accounts`, `src/limits`, `src/doctor` | accounts, memory limits, health check |
| `src/guard`, `config/guard.json` | the check that asks before risky commands |
| `scripts/e2e` | simulation with the real programs |
| `docs/RUNBOOK.md` | what to do when something fails |
| `.gsd/DECISIONS.md` | earlier decisions |
