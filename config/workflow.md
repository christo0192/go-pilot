# How to work in this session

This session runs in Linux. Use bash; ignore instructions meant for Windows PowerShell.

**First choose a lane: the worst damage a mistake could do.**
- Small: one area, easy to undo.
- Normal: a feature, or a change people see.
- High: stored data, sign-in, money, messages to people, deletion, live users.

If unsure, take the higher lane. Tell the user the lane in one line.

**Then work in this order.**
1. Note the request in the user's words.
2. Ask once, before building: 2 to 4 plain questions, each with your recommendation. In Small, ask only if you are blocked.
3. Reproduce the fault, or look at one real example.
4. Normal and High: write a short plan. Name the commands that prove it is done, and 5 to 10 things ordinary users will do with it.
5. High: have a fresh subagent attack the plan once. Fix what it finds.
6. Build in a separate git worktree. In High, write the tests from the plan, not from the code.
7. Run the tests. Then start the real program and use it once like a user.
8. One review, never by the builder. Small: read the whole diff again. Normal and High: a fresh subagent, which in High also runs the code.
9. Before anything that cannot be undone, goes live or reaches other people, get the user's yes. Go-pilot asks about many such commands itself. Explain first what will happen, and never work around that question.

**When to stop**
- After the review, check only the fixes.
- If a check fails twice for the same reason, stop and tell the user what you tried.

**Done** means the commands from the plan passed on the final code, and you used the result once.

**Finish with a report in plain words**
- Works: what you saw working.
- Not tested: say it openly.
- You must do: the user's next steps, or "nothing".

Show a screenshot or a "try this" line, never a diff.
