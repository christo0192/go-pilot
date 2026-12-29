# Installing Go-pilot

Go-pilot lets you run several Claude Code sessions next to each other, each in its own project.
If the window closes or the PC crashes, the sessions come back.

These steps are for **Windows 11**. You do not need to know how to program.
Using a Mac or Linux? See [Mac](#mac) or [Linux and developers](#linux-and-developers).

**You need:** 16 GB of memory, 12 GB of free space on drive C:, an internet connection, and a Claude
subscription (Pro, Max, Team or Enterprise).

---

## Step 1. Make room on drive C:

1. Open **Settings > System > Storage**.
2. Look at the free space on **C:**. You need at least **12 GB free**.
3. Not enough? Open **Cleanup recommendations** and **Temporary files** on the same page and remove what
   you do not need. Emptying the Recycle Bin and the Downloads folder often helps most.

Setup checks this itself. With too little room it stops with one sentence and changes nothing.

## Step 2. Restart Windows

1. Save your work.
2. Choose **Start > Power > Restart**. Use *Restart*, not *Shut down*: only Restart really clears the memory.
3. After the restart, **do not open Claude Code in Windows**. Go-pilot can use half of the PC's memory, and
   both together can be too much.

## Step 3. Install

1. Right-click this link and choose **Save link as**:
   [setup.cmd](https://raw.githubusercontent.com/christo0192/go-pilot/main/setup.cmd).
   Save it in Downloads. The name must be `setup.cmd`, without `.txt` at the end.
2. Double-click `setup.cmd` in Downloads.
   - Windows may say **"Windows protected your PC"**, because the file is not signed. Choose
     **More info > Run anyway**.
   - Windows asks for permission. Choose **Yes**. A second window opens; setup runs there.
3. If a yellow line says Windows is short of memory, close that window and do step 2 first.
4. Setup asks for a **WORKHORSE_GATEWAY_KEY**. This is optional. **Press Enter to skip it.**
5. Wait. This takes about **10 to 20 minutes**, longer with slow internet. Many lines of text go by; that is normal.
6. If Windows has to restart, choose **Yes**. Sign in again and setup goes on by itself. Choose **Yes** once
   more when Windows asks for permission.

You are done when you see **READY**. The Go-pilot window opens. You also have **Go-pilot** in the Start menu
and on the desktop.

## Step 4. Sign in to Claude

Do this in Go-pilot's **Home** screen, also if you are already signed in to Claude in Windows. Go-pilot
runs in Linux and has its own login.

1. Press **a** and choose a short name for the account, for example `work`. Do not use your email address.
2. Follow the three lines on the screen:
   - Open **Ubuntu** from the Start menu (not a Go-pilot window), type `claude setup-token`, press Enter,
     and sign in in the browser. Ubuntu then shows a long code, called a token.
   - Notepad has opened a settings file. Replace `PASTE-HERE` with the token, save, and close Notepad.
   - Go back to Go-pilot and press **Enter**.

This login lasts **one year**. Go-pilot warns you 30 days before it ends.

> **What the one-year login cannot do:** it has no claude.ai connectors (Slack, Gmail, Drive, Notion and so
> on) and no Remote Control. If you need those, add an account with Claude's own login instead:
> `gopilot account add <name> --normal`. That one lasts about 30 days.

Treat the token like a password. Never send it to anybody. Go-pilot does not read, copy or send it.

You can add more accounts of your own in the same way. Each session shows which account it uses.

## Step 5. Take your own skills with you

If you used Claude Code in Windows, Home offers an **import**. It copies your `skills`, `agents`, `commands`
and `CLAUDE.md` to the Linux side. The Windows files stay as they are, and nothing that already exists in
Linux is replaced.

Not copied: logins, settings, plugins, MCP servers and hooks. Set up the ones you need again in Go-pilot.

## Step 6. Move your sessions over

Move them one at a time. **Do not keep the Windows sessions open next to the Go-pilot ones.** The PC does not
have the memory for both.

For each project:

1. In the old Windows session, ask: *"Write what we did, what is open and what comes next to HANDOVER.md."*
   Then close that session. Old conversations are not copied to Go-pilot.
2. In Go-pilot's Home, press **n** and type or paste the project folder, for example
   `C:\My Projects\Shop`.
3. Claude asks **"Do you trust the files in this folder?"** The marked answer is *No, exit*. Use the arrow
   keys to go to **Yes**, then press Enter. A new account may first show a colour theme and a safety page;
   press Enter there. Later Claude may ask whether *auto mode* should be your default. Both answers are fine:
   Go-pilot still asks before Claude deletes, publishes or sends something.
4. Type: *"Read HANDOVER.md and go on."*

If a project complains about its packages, its `node_modules` folder was probably installed by Windows. Then
ask Claude: *"Install the packages again for Linux."*

---

## Every day

Open **Go-pilot** from the Start menu. Home shows all your sessions:

```
Go-pilot            Linux memory: 6.9 of 7.8 GB free
 1  web-shop        main   working
!2  photo-blog      work   needs you
!3  tax-tool        work   was cut off: open it and say "continue"
 n new  o open  c close  m move to another account  a accounts  p Pi  ? help
```

- To open a session, press its number. **!** in front of the number means: look at this one.
- **needs you**: Claude has a question. Open the session and answer it.
- **ready**: Claude has finished and waits for your next message.
- **was cut off**: Claude was stopped in the middle of an answer. Open the session and type `continue`.
  Go-pilot never goes on by itself.
- Closing the Go-pilot window does **not** stop your sessions. To stop one, press **c** in Home. If
  it is still working, Home asks first. Its conversation is kept.
- **stopped, used too much memory**: open the session again; the conversation is still there.
- The first start after an update can take a few minutes before a window appears. Wait; do not click again.

**Give Claude a whole task**

Type `/gopilot-auto` and then your task, for example `/gopilot-auto add a search field to the shop`. Claude
works through it step by step without you typing "go on", asks before anything goes live, and ends with a
report. [More about it](gopilot-auto.md)

**Good to know**

- Claude asks you before it deletes files, touches production or sends something to people. This is a seat
  belt, not a wall: a script that deletes things is not recognised. Keep backups.
- After a crash you get back the whole conversation, except the answer Claude was writing at that moment.
- One session that uses too much memory is stopped alone. If several heavy jobs run at once, some of them
  are stopped, and the message says so.
- Projects on drive C: work, but are slower than projects inside Linux.

---

## When something goes wrong

First try **Start > Go-pilot > Go-pilot Doctor**. It changes nothing and lists what is wrong.

| You see | Do this |
|---|---|
| `Drive C: has ... GB free and Go-pilot needs 12 GB` | Do step 1, then open `setup.cmd` again. |
| `Windows has only ... GB of memory left to give` | Close the window, restart Windows (step 2), then open `setup.cmd` again without opening Claude Code first. |
| `Setup needs your permission` | Open `setup.cmd` again and choose **Yes** when Windows asks. |
| `Windows could not download Ubuntu` | Check the internet connection. If that is fine, virtualization may be off: ask the person who looks after your PC to switch it on in the BIOS. |
| Nothing happens after a restart | Open `setup.cmd` again. It keeps what is there and goes on. |
| `WSL command failed` or `FATAL` | Open `setup.cmd` again; most of these are a short loss of internet. If it stops at the same point twice, restart Windows once and try again. |
| A yellow line about **Docker** or **Mem0** | Nothing to do. They are only for an optional memory add-on. Your sessions work without them. |
| Go-pilot says you are not signed in | Press **a** in Home and do step 4 again. A wrong token only shows at your first message. |
| `conversation not found` | The saved conversation is gone, so the session was not opened. To start a new one in the same folder, press **n** in Home. |
| `folder not found` | The project folder was moved, renamed or deleted. Open the session: it says what to do. |
| Windows is slow or short of memory | Close Claude Code and other large programs in Windows. Go-pilot Doctor shows the numbers and what you can change. |
| "The last update is not finished" | A download did not work. Go-pilot still works. Check the internet connection, then choose **Start > Go-pilot > Update Go-pilot**. |
| It worked before an update | **Start > Go-pilot > Rollback Go-pilot** goes back one version and stops automatic updates. **Update Go-pilot** switches them on again. |

Still stuck? Copy the last ten lines of the setup window into a new
[issue](https://github.com/christo0192/go-pilot/issues). Leave out any key or token.

---

## Update, go back, remove

- **Update:** Go-pilot looks for a new version each time you open it, and only installs one that passed all
  tests. **Update Go-pilot** in the Start menu does it now. Your settings, accounts and sessions stay.
- **Go back:** **Rollback Go-pilot**. Accounts and session records stay; Claude Code itself stays on the
  newer version. A version from before sessions existed does not show them; they are there again after
  the next update.
- **Remove:** **Uninstall Go-pilot** removes the Windows app and keeps your Linux side. To remove Linux as
  well, and **with it every conversation, account and project stored there**, open PowerShell and run
  `wsl --unregister Ubuntu`. This cannot be undone. Projects on drive C: stay.

---

## Mac

1. Save [setup-macos.command](https://raw.githubusercontent.com/christo0192/go-pilot/main/setup-macos.command)
   in Downloads.
2. Open Terminal, type `bash ~/Downloads/setup-macos.command`, press Enter.
3. Press Enter at the key question to skip it. Your Mac may ask for your password once, for Homebrew.
4. Go on with steps 4 to 6.

On a Mac the memory limits per session do not work; Home and Doctor say so.

---

## Linux and developers

```bash
git clone https://github.com/christo0192/go-pilot.git ~/Go-pilot && cd ~/Go-pilot
./install.sh --full       # everything the app uses; safe to run again
./install.sh --doctor     # checks only, changes nothing
./install.sh --tools      # optional document tools, see trader-workflow.md
```

`install.sh --full` is also what every update runs. It:

- installs Node 22, Pi, Herdr and Codex in pinned versions, and Claude Code 2.1.358 when it is missing or
  older. A newer Claude Code is never replaced;
- writes the `gopilot` command to `~/.local/bin`;
- installs Herdr's integrations for Pi and Codex and its checksum-verified skill for Pi, Claude and Codex.
  It does not install Herdr's Claude integration and does not change Claude's settings;
- inside WSL, copies git `user.name` and `user.email` from Git for Windows when Linux has none, and uses
  Windows' line-ending setting and credential manager **only for folders under `/mnt/`**
  (`~/.config/gopilot/git-windows.inc`);
- creates `deploy/.env` when it is missing and adds new keys to an existing one without changing values;
- installs Docker if it can. Mem0 starts only when `OPENAI_API_KEY` is set in `deploy/.env`. Problems with
  either never stop the installation.

`setup-windows.ps1` options for unattended use: `-SkipGatewayKey`, `-RepoUrl <address or Linux path>`,
`-MinFreeGB <number>`.

`install.ps1` prepares a Windows checkout for working **on** Go-pilot. It does not install the sessions app.

Optional worker models: put `WORKHORSE_GATEWAY_KEY` in `deploy/.env`, see the [README](../README.md).
Remove Mem0 and its data with `docker compose -f deploy/docker-compose.yml down -v`.
