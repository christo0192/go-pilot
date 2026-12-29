# gopilot-auto: one task, from request to report

Give your AI agent one task. It works through every step by itself and comes back to you only when it needs an answer or when it is done.

## Start it
Open the project folder, then type:

| Program | Type |
|---|---|
| Claude Code | `/gopilot-auto add a login page` |
| Codex | `$gopilot-auto add a login page` |
| Pi (DeepSeek, Kimi and others) | `/skill:gopilot-auto add a login page` |

Say **continue** after a break or a crash. It picks up at the step where it stopped.

## What it does
It first decides how much damage a mistake could do, and picks a lane.

| Step | Small | Normal | High risk |
|---|---|---|---|
| Look at the real problem | yes | yes | yes |
| Ask you 2 to 4 questions, all at once | only if stuck | yes | yes |
| Write a plan | commands that prove it | yes | yes |
| Another agent attacks the plan | | yes | yes |
| Build | yes | yes | yes |
| Another agent writes tests | | main paths | every rule |
| Run the checks and the real program | yes | yes | yes |
| Review | reads it once | another agent | another agent |
| Try it like a real person | | yes | yes |
| Get your yes | | yes | yes |
| Publish, then use it once for real | if you asked | if you asked | if you asked |
| Report: works, not tested, what you must do | yes | yes | yes |

## What it will not do
- Move on without proof. A check counts only if it passed on exactly the current code.
- Invent your yes. It has to quote your own words before it merges or publishes.
- Hide gaps. Whatever was skipped, or checked only by the agent that built it, is named in the report.
- Go round in circles. After three reviews with serious problems, or five failed checks in a row, it stops and asks you.

## Limits
- Claude Code is sent back to work when it stops too early. Codex and Pi are only told to go on. To keep them going from outside, run this in a terminal:
  `node ~/.agents/skills/gopilot-auto/auto.mjs drive "add a login page" -- codex exec`
  The agent then works alone, with the permissions you gave that program.
- The proof is written by the agent. The program checks that it exists and matches the code, not that it is wise.
- One run per project folder. For a second task at the same time use a second worktree or folder.
- It needs an agent that can run commands on your computer. A chat website cannot do that.

Its notes are in `.gopilot/auto/` in your project. Git ignores them.
