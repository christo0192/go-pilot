# M002: several Claude Code sessions side by side

Goal: 5 to 8 Claude Code sessions on different projects at the same time on a 16 GB PC, on the existing
Linux (WSL) and Docker setup, with several accounts, nothing queued, and nothing lost after a crash.

| Slice | Scope | Status |
|---|---|---|
| S01 | Session records, launch, restore, Home screen | in progress |
| S02 | Accounts, memory limits, doctor | in progress |
| S03 | Asking first (rules and hook), workflow text, shorter instructions | in progress |
| S04 | Install, update, Windows application, documentation | in progress |
| S05 | End-to-end simulation (Linux, real WSL2, update) and CI | in progress |
| S06 | The `gopilot-auto` skill: one task from request to report, for Claude Code, Codex and Pi | in progress |

Merge order into `feat/sessions`: S02, S03, S04, S06, then S01, then S05. One pull request to `main`, because the
updater follows every green main commit and must never deliver half of this.

## Pass marks (each shown by a test that runs the real programs)
- P1 8 sessions in 8 projects answer at the same time with at least 25 % of Linux memory left.
- P1b real WSL: six 1,500 MB programs start at once; the other sessions answer within 2 s, no machine-wide kill.
- P2 one runaway session is stopped alone. P2b the same for a runaway in a worker pane (real WSL).
- P3 everything killed mid-answer: one command brings all 8 back with project, account, conversation and the
  interrupted request; nothing is repeated without the user.
- P4 two accounts at once, no logout, no token or address in output, logs, state or repository.
- P5 an existing install updates without losing settings; a clean machine installs from nothing.
- P6 deletion, production and messages to people ask first, in the real permission engine.
- P7 existing tests pass; every new test fails when its feature is removed.
