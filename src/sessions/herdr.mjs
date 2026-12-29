// The few things Go-pilot asks of Herdr. Arguments always go as a list.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT } from "./paths.mjs";

const SHELLS = new Set(["bash", "zsh", "fish", "sh", "dash"]);

export function createHerdr({ session = process.env.GOPILOT_HERDR_SESSION || "gopilot", run = spawnSync } = {}) {
  const ask = (args) => {
    const done = run("herdr", ["--session", session, ...args], { encoding: "utf8", timeout: 10_000 });
    if (done.status !== 0) return null;
    try { return JSON.parse(done.stdout).result ?? {}; } catch { return {}; }
  };
  const panes = (workspace) => {
    const found = ask(["pane", "list", ...(workspace ? ["--workspace", workspace] : [])]);
    return found?.panes ?? found?.pane_list?.panes ?? [];
  };
  const workspaces = () => ask(["workspace", "list"])?.workspaces ?? [];
  const herdr = {
    // Starts the server when it is not running.
    ensureServer() {
      const done = run("bash", [join(ROOT, "scripts", "gopilot-session.sh"), "server"], { encoding: "utf8", timeout: 60_000 });
      if (done.status !== 0) throw new Error("the window manager (Herdr) did not start. Run: gopilot doctor");
    },
    running: () => ask(["workspace", "list"]) !== null,
    workspaces,
    panes,
    // The workspace a pane is in, or null when the pane is gone.
    workspaceOf: (pane) => (pane ? panes().find((p) => p.pane_id === pane)?.workspace_id ?? null : null),
    // idle: a shell that waits for a command. busy: something runs. dead: no program behind it.
    paneState(pane) {
      const info = ask(["pane", "process-info", "--pane", pane])?.process_info;
      if (!info) return "dead";
      return (info.foreground_processes ?? []).every((p) => SHELLS.has(p.name)) ? "idle" : "busy";
    },
    createWorkspace(cwd, label) {
      const pane = ask(["workspace", "create", "--cwd", cwd, "--label", label, "--no-focus"])?.root_pane?.pane_id;
      if (!pane) throw new Error("the window manager (Herdr) did not open a new window. Run: gopilot doctor");
      return pane;
    },
    type(pane, command) {
      ask(["pane", "send-keys", pane, "ctrl+u"]); // drop what the owner had half typed there
      if (ask(["pane", "run", pane, command]) === null) throw new Error("the session's window did not take the command. Try again");
    },
    focus: (workspace) => ask(["workspace", "focus", workspace]) !== null,
    closeWorkspace: (workspace) => ask(["workspace", "close", workspace]) !== null,
  };
  return herdr;
}
