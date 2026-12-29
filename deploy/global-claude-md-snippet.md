<!-- OPTIONAL: paste this into ~/.claude/CLAUDE.md if you use the cheaper models in other projects too.
     install.sh never edits that file for you. -->

## Go-pilot: cheaper models

Use DeepSeek and Kimi only when the model gateway is on, and only if the user asks for it or says that it is on. Otherwise do the work yourself and do not mention them.

When it is on, load the `gopilot-orchestrate` skill first. In short:

- `pi-delegate --repair --class <label> <deepseek|kimi25> "<subtask>"`. DeepSeek for code, maths and drafts; Kimi for extraction and long documents.
- You plan, check every result with a command, and put the work together. Never show the user an unchecked result.
- Stored data, sign-in, money and deletion stay with you.
- If `pi-delegate` is missing or fails, do the work yourself and say so.
- Never run a Claude model through Pi or with an API key. It costs extra money.
