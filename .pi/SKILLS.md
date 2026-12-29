# Skills for Pi

Three skills for a session that runs in Pi. Claude Code sessions do not use them; they follow `config/workflow.md`.

| Skill | Does | Writes |
|---|---|---|
| `/skill:phase-0-align` | asks 2 to 4 questions and records what was agreed | `.pi/state/alignment.md` |
| `/skill:plan` | splits the work into steps, each with a check | `.pi/state/plan.md` |
| `/skill:execute` | does one step and runs its check | the change itself |

Use them in this order. `plan` is told to stop when nothing was agreed yet. That is an instruction to the model; no program enforces it.

Pi finds the skills in `.pi/skills/` when it runs in this repository and the project is trusted (`pi -a`). The installer also adds the folder to Pi's own settings, so they work in other projects.

`.pi/state/` holds files of the running work and is not committed.
