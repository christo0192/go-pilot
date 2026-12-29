---
name: gopilot-orchestrate
description: Hand parts of a task in any project to the cheaper models (DeepSeek, Kimi) with pi-delegate and check the results. Use only when the model gateway is on and the user wants the cheaper models used.
---

<!-- TEMPLATE: install.sh copies this to ~/.claude/skills/gopilot-orchestrate/SKILL.md and fills in __GOPILOT_REPO__. -->

# Cheaper models

**Use this only when the model gateway is on.** It is off by default. If `pi-delegate --raw --class smoke deepseek "Answer with the word ok"` fails, do the work yourself and say so.

Never run a Claude model through Pi or with an API key: it costs extra money.

| Subtask | Model |
|---|---|
| code, edits, maths, summaries, drafts, unsure | `deepseek` |
| extraction, questions about long documents | `kimi25`, then `deepseek` |
| stored data, sign-in, money, deletion, review, final wording | you |

```bash
pi-delegate --repair --class coding --sandbox deepseek "<subtask>"   # edits files in a throwaway worktree
pi-delegate --repair --class extract --raw kimi25 "<subtask>"        # text only
```

1. Give each worker everything it needs: goal, excerpts, output form.
2. Check every result by running something. Read the diff before you apply it.
3. Wrong? Send it back once with the exact error, then the other model, then do it yourself.
4. Exit codes: 2 empty, 3 timeout, 4 error, 5 cut off, 6 model paused, 7 spending limit. Ask the user before you bypass 6 or 7.
5. Report which model did what.

Details: `__GOPILOT_REPO__/.claude/skills/orchestrate/SKILL.md`.
