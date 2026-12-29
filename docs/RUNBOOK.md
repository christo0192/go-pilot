# Runbook — common failures and fixes

Using the app and something is wrong? Start with
[When something goes wrong](INSTALL.md#when-something-goes-wrong). This page is for whoever looks deeper.

## Sessions app

First move: `bash ~/Go-pilot/install.sh --doctor` (changes nothing).

| Symptom | Likely cause | Fix |
|---|---|---|
| Doctor: `MISS Claude Code 2.1.358 or newer` | An older copy comes first on the Linux PATH | `command -v claude` shows which one. Update or remove it, then `./install.sh --full`. |
| `gopilot: command not found` | New shell not opened yet, or a file of that name existed | Open a new shell. The installer never replaces a `gopilot` that is not its own; rename that file and run it again. |
| Every file "modified" in a project under `/mnt/c` | Line endings: Windows git checked it out with `autocrlf` | `git config --get core.autocrlf` in the project should print Windows' value. If not, delete `~/.config/gopilot/git-windows.inc` and run `./install.sh --full`. |
| `git push` asks for a password under `/mnt/c` | Git for Windows' credential manager not found at install time | Install Git for Windows, delete `~/.config/gopilot/git-windows.inc`, run `./install.sh --full`. |
| Update does nothing | `main` has no finished green `CI` run yet, tracked files were changed, or a rollback paused updates | See `%LOCALAPPDATA%\Go-pilot\logs\launcher.log`, or run `bash ~/Go-pilot/scripts/gopilot-update.sh` in Ubuntu. |
| Update: exit 20 | Tracked files in `~/Go-pilot` were changed | `git -C ~/Go-pilot status`; commit or stash them elsewhere, then update again. |
| Update: exit 24 | The new version failed its tests on this PC | The installed version stays active. Report the output. |
| Update: exit 22 | New version is active, but a download failed afterwards | Run `./install.sh --full` again when the internet works. |

## Worker models (optional)

First move: `node scripts/gopilot-status.mjs` (gateway, spend, per-model failure rates, breakers, leaked
panes).

| Symptom | Likely cause | Fix |
|---|---|---|
| `[delegate breaker] X OPEN` | 3 consecutive failures on that model in 10 min | Wait out the 5-min cooloff (auto-reroutes to sibling meanwhile), or `--force-model` after checking `node scripts/gopilot-status.mjs`. Persistent → gateway/model issue, check `curl -s $GW/health`. |
| `[delegate budget] spend >= cap` (exit 7) | Settled gateway spend hit `GOPILOT_SPEND_CAP_USD` (default $7) | Raise the cap env var deliberately, or top up/rotate the key. `--allow-over-budget` for a single call. Spend is CUMULATIVE per key. |
| Delegation returns empty (exit 2) | Reasoning model burned the whole output budget (esp. Kimi) | `--repair` retries strict then swaps sibling automatically. Manual: raise `--max-tokens`, prefer deepseek. |
| Kimi 30–166s or timeout (exit 3) | K2.5 reasoning cannot be disabled and latency is inherently spiky | Expected. Keep K2.5 on validated extraction/doc-QA; use DeepSeek for latency-sensitive work. `--repair` reassigns mechanical failures. |
| Agentic usage `null` in ledger | Pi session log not found (concurrent identical tasks, or ~/.pi moved) | Harmless (latency/outcome still logged). Check `~/.pi/agent/sessions/` exists; distinctive task text disambiguates. |
| Worker edited the wrong repo | Called delegate from the wrong cwd (workers run in CALLER's dir) | `cd` to the target repo first, or `DELEGATE_CWD=/path`. Repo edits should use `--sandbox` anyway — review the diff before applying. |
| Leaked `wk:*` panes | Crash mid-delegation before cleanup | `herdr pane close <id>` / `herdr workspace close <id>`. Status command counts them. |
| `pi-delegate: command not found` | PATH shim missing | `./install.sh` (re-runs are safe), or call `scripts/pi-delegate.sh` by path. |
| Pi says "No models available" | ikey provider missing from `~/.pi/agent/models.json` | `./install.sh` or `scripts/pi-ikey.sh` re-installs it (path templated per machine). |
| Gateway 401 | Key rotated/expired in `deploy/.env` | Update `WORKHORSE_GATEWAY_KEY`; verify: `scripts/pi-delegate.sh --raw deepseek "say OK"`. |
| Gateway status says `fetch failed` and the key is one byte | Ctrl-V was captured as a control character by PowerShell's hidden prompt | Rerun `setup.cmd`, paste the replacement key with right-click or Shift+Insert, and do not press Ctrl-V. Current installers reject malformed/non-`sk-` keys. |
| Claude does not use the worker models in another repo | They are optional and off without a gateway key; Claude uses them only when you ask | With a key: `./install.sh` installs the skill. Ask for it by name, or paste `deploy/global-claude-md-snippet.md` into `~/.claude/CLAUDE.md`. |
| Windows Terminal says `Unable to find ... JetBrainsMono NL Nerd Font Mono` | Nerd Fonts v3 renamed that family to `JetBrainsMonoNL NFM` | Run **Update Go-pilot** or rerun `setup.cmd`; the app installer verifies the pinned v3.4.0 face, backs up Terminal settings, and migrates only the obsolete family reference. Close and reopen Windows Terminal afterward. |
| Cache hit appears inconsistent | Pi `CH` is the latest call while arrow counters are cumulative | Run `node scripts/gopilot-status.mjs`; it reports latest, cumulative, eligible-warm performance, and cold reasons separately. |
| Benchmark interrupted (quota/rate limit) | Max plan window exhausted mid-campaign | Nothing lost: re-run the exact same campaign command — the ledger checkpoint skips completed runs. |
| `deploy/.env` perms check fails on WSL | NTFS mount (`/mnt/c`) ignores chmod | Known WSL limitation; acceptable on a single-user box. Move the repo into the Linux filesystem for real 600 semantics. |

## Billing invariants (never break)
- Kimi/DeepSeek only via `pi-delegate` (Pi → gateway).
- NEVER `pi --model opus` or Claude via API — metered "extra usage". Claude Code IS the frontier path.

## Escalation
Wedged state you can't explain → capture `gopilot-status --json`, the last lines of
`scripts/baseline-rig/out/delegate-log.jsonl`, and open an issue titled `[incident]`.
