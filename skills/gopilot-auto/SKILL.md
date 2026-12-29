---
name: gopilot-auto
description: Runs one development task from request to finished report without stopping in between, one step at a time, with proof for each step (look, plan, challenge, build, test, review, ship, report). Use only when the user asks for gopilot-auto or asks to run a task automatically from start to end. Not for questions or one-line edits.
compatibility: Needs a shell and Node.js 20 or later. Works in Claude Code, Codex, Pi and other agents that can read this file.
allowed-tools: Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" next) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" status) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" start *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" lane *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" done *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" skip *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" ask *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" answer *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" back *) Bash(node "${CLAUDE_SKILL_DIR}/auto.mjs" pause *)
hooks:
  Stop:
    - hooks:
        - type: command
          command: 'node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/gopilot-auto/auto.mjs" hook 2>/dev/null || true'
---

# gopilot-auto

The program `auto.mjs`, in the same folder as this file, runs the loop. It tells you one step, checks its proof and gives you the next. You do the work. Below, `AUTO` stands for `node "<this folder>/auto.mjs"`.

**Start** in the project folder, with the user's exact words. They are the text after the command, or their last message:

```
AUTO start "<the user's exact words>"
```

Text with quotes, backticks, `$` or line breaks goes in through `-`, in every command that takes text:

```
AUTO start - <<'END'
<text>
END
```

If the user says continue, or a run is already open: `AUTO next`.

**Then loop.** Do the step it prints, run the command it gives, read the next step, and go on. Do not wait for the user between steps and do not end your turn while it says NOT FINISHED. Stop only when it says:

- **waiting**: put the question to the user and end your turn. When they answer, run the `answer` line it printed, with their exact words, and go on.
- **stopped**: tell the user what you tried and what is still wrong.
- **finished**: give the user the report in plain words.

**Rules**

- Every line you give it is proof the user may read. Write what you did and saw, never what you expect. Never claim the user said something they did not.
- `--by agent` means a fresh agent or a separate session that did not build this. If you cannot start one, do it yourself and say `--by self`. The report will show that.
- Another agent's report is a claim: check it with a command before you act on it.
- If the user tells you to stop: `AUTO pause "<their words>"`. If they give the task up: `AUTO abandon`.
- If the code must change after the review: `AUTO back "<what and why>"`. Do not slip a change past the checks.
- If the work turns out riskier than you thought, `AUTO lane high "<reason>"`. It adds the missing steps.
- Always ask before deleting, publishing, spending money or messaging people, unless the request clearly allows it.
- Never copy passwords, keys or personal data into these files.
- `AUTO status` shows where you are.
