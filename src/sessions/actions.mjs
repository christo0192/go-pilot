// new, open, close, move and restore. Every function returns {code, text}:
// 0 ok, 1 failed, 3 not found, 4 needs the owner, 5 some of several failed.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { isFolder, toFolder } from "./folders.mjs";
import { createHerdr } from "./herdr.mjs";
import { lockOwner, withLock } from "./locks.mjs";
import { loadPart, needPart } from "./parts.mjs";
import { ROOT, tmpFor } from "./paths.mjs";
import { atWork, isRunning, preflight, runLock } from "./plan.mjs";
import { describe } from "./status.mjs";
import { createSession, getSession, readAll, updateSession } from "./store.mjs";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const BUSY = "another Go-pilot command is still opening or closing this session. Try again in a moment";
const result = (code, text) => ({ code, text });

const unknown = (name) => {
  const names = readAll().sessions.map((rec) => rec.name);
  return result(3, `There is no session called "${name}".${names.length ? ` You have: ${names.join(", ")}` : " Start one with: gopilot new <folder>"}`);
};

export function createActions(deps = {}) {
  const herdr = deps.herdr ?? createHerdr();
  const accountsPart = async () => deps.accounts ?? needPart("accounts");
  const limitsPart = async () => deps.limits ?? loadPart("limits");
  const wait = { appear: 20_000, stop: 8_000, start: 40_000, settle: 2_000, end: 2_000, ...deps.wait };
  const running = deps.isRunning ?? isRunning;
  const working = deps.atWork ?? atWork;

  // Like running(), but waits for a window that is only reporting the end of its
  // Claude: that session is about to be free, and must be started again.
  async function stillOpen(name) {
    for (const until = Date.now() + wait.end; running(name); await sleep(100)) {
      if (working(name) || Date.now() >= until) return true;
    }
    return false;
  }

  function show(name) {
    const workspace = herdr.workspaceOf(getSession(name)?.pane);
    return workspace !== null && herdr.focus(workspace);
  }

  // Right after Claude has ended, the window still needs a moment to report it.
  async function settled(pane) {
    let state = herdr.paneState(pane);
    for (const until = Date.now() + wait.settle; state === "busy" && Date.now() < until;) {
      await sleep(100);
      state = herdr.paneState(pane);
    }
    return state;
  }

  // A window of its own for the session: the old one when only its shell is left.
  async function windowFor(rec) {
    const old = herdr.workspaceOf(rec.pane);
    const mine = old && herdr.workspaces().find((w) => w.workspace_id === old)?.label === rec.name;
    const state = mine ? await settled(rec.pane) : null;
    if (state === "idle") return rec.pane;
    const pane = herdr.createWorkspace(rec.project, rec.name);
    if (state === "dead") herdr.closeWorkspace(old);
    return pane;
  }

  // Starts Claude for one record in its window. Two calls at once start it once.
  async function launch(name) {
    return withLock(`launch-${name}`, async () => {
      if (await stillOpen(name)) return { status: "running" };
      const rec = getSession(name);
      if (!rec) return { status: "failed", text: `"${name}" cannot be read` };
      if (rec.want !== "open") return { status: "failed", text: `"${name}" was closed` };
      const ready = await preflight(rec, { accounts: await accountsPart() });
      if (!ready.ok) {
        // What a killed Claude left running must still be stopped.
        await (await limitsPart())?.stopScope(`s-${name}`);
        return { status: ready.why, text: ready.text };
      }
      herdr.ensureServer();
      const pane = await windowFor(rec);
      updateSession(name, () => ({ pane }));
      const script = join(ROOT, "scripts", "gopilot-pane.sh").replaceAll("'", "'\\''");
      herdr.type(pane, `bash '${script}' ${name}`);
      const until = Date.now() + wait.appear;
      while (Date.now() < until) {
        const seen = getSession(name);
        if (seen?.plannedAt !== rec.plannedAt) return { status: "launched" };
        if (seen.want !== "open") return { status: "failed", text: `"${name}" was closed while it was starting` };
        await sleep(50);
      }
      return { status: "failed", text: `the window of "${name}" did not react. Open it in Herdr to see why, then try again` };
    }, { waitMs: 45_000, busy: BUSY });
  }

  async function untilStarted(name) {
    const until = Date.now() + wait.start;
    while (Date.now() < until) {
      const rec = getSession(name);
      if (rec?.startedAt && running(name)) return { status: "restored" };
      if (!running(name)) return { status: "failed", text: `Claude did not start in "${name}". Its window says why` };
      await sleep(200);
    }
    return { status: "waiting", text: `"${name}" waits for an answer in its window` };
  }

  // Stops Claude and everything it started. True when nothing is left.
  async function stop(name) {
    const limits = await limitsPart();
    const limited = Boolean(limits && await limits.scopeActive(`s-${name}`));
    if (limited) await limits.stopScope(`s-${name}`);
    // The window's script ends by itself after its Claude. Without a scope, or
    // when Claude is only just starting, it has to be told.
    for (const signal of limited ? [null, "SIGTERM", "SIGKILL"] : ["SIGTERM", "SIGKILL"]) {
      const owner = lockOwner(runLock(name));
      if (!owner) return true;
      if (signal) signalGroup(owner.pid, signal);
      const until = Date.now() + (signal ? 3000 : wait.stop);
      while (Date.now() < until) {
        if (!lockOwner(runLock(name))) return true;
        await sleep(100);
      }
    }
    return !lockOwner(runLock(name));
  }

  // Typed in an ordinary terminal, the command shows nothing of the session itself.
  const where = process.env.HERDR_ENV === "1" ? "" : " Look in the Go-pilot window.";
  const opened = (name, words) => result(0, show(name) ? `${words}${where}` : `${words} Its window is in the list on the left of Go-pilot.`);

  async function startNow(name, words) {
    const done = await launch(name);
    if (done.status === "running") return opened(name, `"${name}" is already open.`);
    if (done.status === "launched") return opened(name, words);
    return result(done.status === "failed" ? 1 : 4, done.text);
  }

  return {
    async newSession(typed, { name, account } = {}) {
      const folder = toFolder(typed);
      if (!folder || !isFolder(folder)) return result(4, `This folder was not found: ${folder ?? typed}\nCheck the path. You can paste one from Windows, such as C:\\Projects\\Shop`);
      const accounts = await accountsPart();
      if (!(await accounts.listAccounts()).some((entry) => entry.signedIn)) return result(4, "No Claude account is signed in yet. Press a in Home, or run: gopilot account add work");
      let chosen;
      try { chosen = await accounts.resolveAccount(account); }
      catch { return result(3, `There is no account called "${account ?? "default"}". To see yours, run: gopilot account list`); }
      const rec = createSession({ name: name ?? (basename(folder) || "project"), project: folder, account: chosen.name });
      const done = await startNow(rec.name, `"${rec.name}" is open.`);
      return { ...done, name: rec.name };
    },

    async open(name, { folder } = {}) {
      const rec = getSession(name);
      if (!rec) return unknown(name);
      let project = rec.project;
      if (folder !== undefined) {
        project = toFolder(folder);
        if (!project || !isFolder(project)) return result(4, `This folder was not found: ${project ?? folder}`);
      }
      if (await stillOpen(name)) {
        return project === rec.project
          ? opened(name, `"${name}" is already open.`)
          : result(1, `"${name}" is open in its old folder. Close it first: gopilot close ${name}`);
      }
      updateSession(name, () => ({ want: "open", project }));
      return startNow(name, `"${name}" is open.`);
    },

    async close(name) {
      if (!getSession(name)) return unknown(name);
      // First the wish, so that a session that is just starting stops by itself.
      updateSession(name, () => ({ want: "closed" }));
      return withLock(`launch-${name}`, async () => {
        const gone = await stop(name);
        const rec = updateSession(name, () => ({ want: "closed", turn: "idle", cutOff: false }));
        if (!gone) return result(1, `"${name}" did not stop. Close its window in Herdr`);
        try { rmSync(tmpFor(name), { recursive: true, force: true }); } catch {}
        const workspace = herdr.workspaceOf(rec?.pane);
        const mine = workspace && herdr.workspaces().find((w) => w.workspace_id === workspace)?.label === name;
        // Leave the window alone when the owner opened something else in it.
        if (mine && herdr.panes(workspace).length === 1 && await settled(rec.pane) === "idle") herdr.closeWorkspace(workspace);
        return result(0, `"${name}" is closed. Its conversation is kept: gopilot open ${name}`);
      }, { waitMs: 45_000, busy: BUSY });
    },

    async move(name, account) {
      const rec = getSession(name);
      if (!rec) return unknown(name);
      let chosen;
      try { chosen = await (await accountsPart()).resolveAccount(account); }
      catch { return result(3, `There is no account called "${account}". To see yours, run: gopilot account list`); }
      if (chosen.name === rec.account) return result(0, `"${name}" already uses the account "${chosen.name}".`);
      const wasRunning = running(name);
      if (wasRunning) {
        const gone = await withLock(`launch-${name}`, () => stop(name), { waitMs: 45_000, busy: BUSY });
        if (!gone) return result(1, `"${name}" did not stop, so it still uses "${rec.account}". Close it and try again`);
      }
      updateSession(name, () => ({ account: chosen.name }));
      if (!wasRunning) return result(0, `"${name}" will use the account "${chosen.name}" when you open it.`);
      return startNow(name, `"${name}" now uses the account "${chosen.name}", with the same conversation.`);
    },

    // Brings back every session that was open. Sends nothing to Claude.
    async restore() {
      return withLock("restore", async () => {
        const { sessions, broken } = readAll();
        const rows = await Promise.all(sessions.filter((rec) => rec.want === "open").map(async (rec) => {
          let done;
          try {
            done = await launch(rec.name);
            if (done.status === "launched") done = await untilStarted(rec.name);
          } catch (err) { done = { status: "failed", text: err.message }; }
          return { name: rec.name, result: done.status, text: done.text ?? "", pane: getSession(rec.name)?.pane ?? null, conversation: rec.conversation, account: rec.account };
        }));
        const bad = rows.filter((row) => !["running", "restored", "waiting"].includes(row.result)).length + broken.length;
        const all = rows.length + broken.length;
        const code = bad === 0 ? 0 : bad === all ? 1 : 5;
        const lines = rows.map((row) => row.text || `"${row.name}" ${row.result === "running" ? "is still open" : "is back"}.`);
        lines.push(...broken.map((file) => `This session file cannot be read and was left out: ${file}`));
        return { code, sessions: rows, broken, text: lines.join("\n") || "No sessions were open." };
      }, { waitMs: 45_000, busy: "Go-pilot is already bringing your sessions back. Look at Home in a moment" });
    },

    list() {
      const { sessions, broken } = readAll();
      return { sessions: sessions.map((rec) => ({ ...rec, running: running(rec.name), ...describe(rec, { running: running(rec.name) }) })), broken };
    },
  };
}

// The wrapper leads its own group when a shell started it, so Claude gets the
// signal too. Never signal a group that is not led by the wrapper itself.
function signalGroup(pid, signal) {
  let group = 0;
  try { group = Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" })); } catch {}
  try { process.kill(group === pid ? -pid : pid, signal); } catch {}
}
