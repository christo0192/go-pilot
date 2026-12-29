---
name: orchestrate
description: Hand parts of a task to the cheaper models (DeepSeek, Kimi) through scripts/pi-delegate.sh, check each result, and put the work together. Use only when the model gateway is on and the user wants the cheaper models used; otherwise do the work yourself.
---

# Orchestrate

**Use this only when the model gateway is on.** It is off by default. The user says when it is on. Check with one small call; if it fails, do the work yourself and say so:

```bash
scripts/pi-delegate.sh --raw --class smoke deepseek "Answer with the word ok"
```

You plan, check and assemble. The cheaper models write drafts, code and extracts.

## Billing

- Never run a Claude model through Pi or with an API key. You are the Claude path.
- DeepSeek and Kimi run only through `scripts/pi-delegate.sh`. GPT runs only through `codex`.

## Which model

| Subtask | Model |
|---|---|
| code, repository edits, maths, reshaping data, summaries, drafts, unsure | `deepseek` |
| extraction with a schema, questions about long documents (send numbered excerpts) | `kimi25`, then `deepseek` |
| numbers from a spreadsheet | compute them yourself first, then `deepseek` |
| stored data, sign-in, money, deletion | you |
| code review of DeepSeek's work, final wording for a person | you |

`node scripts/classify.mjs "<subtask>"` suggests a route. It looks at the kind of output, not at the damage a mistake could do. `kimi26` exists only to repeat old benchmarks.

## Steps

1. Split the task into the fewest parts that can run alone. For each part, write the command that proves it is done.
2. Send only what a part needs. Workers share no memory with you:

   ```
   Objective: <one sentence>
   Context: <only the needed excerpts and earlier results>
   Output: ONLY <the exact form>
   Check: <what will be run on the answer>
   ```
3. Delegate:

   ```bash
   scripts/pi-delegate.sh --repair --class coding --sandbox deepseek "<subtask>"   # edits files in a throwaway worktree
   scripts/pi-delegate.sh --repair --class extract --raw kimi25 "<subtask>"        # text only, cheaper
   echo "<long subtask>" | scripts/pi-delegate.sh --repair --class coding deepseek -
   ```
   Always `--sandbox` for file edits: read the diff before you apply it. One worker at a time when memory is short.
4. Check the result with a command, never by the worker's word: run the tests, or `scripts/validate.mjs` (`json`, `numeric`, `citations`, `code`).
5. Wrong? Send it back once with the exact error, then try the other model, then do it yourself.
6. Report: the parts, which model did each, what was checked, what you had to redo.

If the user says `workhorse-only`, do not rewrite the text; only put it together.

## When a call fails

- Exit codes: 2 empty, 3 timeout, 4 error, 5 cut off, 6 model paused after repeated failures, 7 spending limit reached. Do not bypass 6 or 7 without the user's yes.
- Both models think before they answer. Never set a small token limit; the answer comes back empty.
- DeepSeek may say it is Claude. Ignore that.
- The gateway key is in `deploy/.env`. The scripts read it; never print it.
- Every call is logged in `scripts/baseline-rig/out/delegate-log.jsonl`.

## Worker panes

`pi-delegate.sh` opens a Herdr pane for each worker and closes it afterwards. If one stays behind, it is named `wk:<model>`; close only that one with `herdr pane close <pane-id>`. A worker writes its answer to a file and then creates `<file>.done`; reading the pane's screen is not reliable.
