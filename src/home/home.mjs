// gopilot home: the overview screen. It only shows records and starts the same
// commands the owner can type, each in a process of its own, so a failing
// command cannot take the screen down.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { createActions } from "../sessions/actions.mjs";
import { loadPart } from "../sessions/parts.mjs";
import { ROOT, stateDir } from "../sessions/paths.mjs";
import { FIRST_START, clean, render } from "./view.mjs";

const REDRAW_MS = 3000;
const ACCOUNTS_MS = 600_000; // asking Claude about the login starts Claude
const WINDOWS_MS = 300_000; // each look starts PowerShell on a PC that may be short of memory
const RESTART = 75;
const NOT_FINISHED = 'The last update is not finished. Choose "Update Go-pilot" in the Start menu.'; // install.sh removes its mark at the end
const BIN = join(ROOT, "bin", "gopilot.mjs");

// Changes when an update has replaced the program under this screen.
function codeStamp() {
  let newest = 0;
  for (const folder of ["bin", "src/home", "src/sessions", "src/accounts", "src/limits"]) {
    try { for (const file of readdirSync(join(ROOT, folder))) newest = Math.max(newest, statSync(join(ROOT, folder, file)).mtimeMs); } catch {}
  }
  return newest;
}

export function runCommand(args, { file = process.execPath, first = [BIN] } = {}) {
  return new Promise((done) => {
    let text = "";
    const child = spawn(file, [...first, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (part) => { text += part; });
    child.stderr.on("data", (part) => { text += part; });
    child.on("error", () => done({ code: 1, text: "That did not start. Run: gopilot doctor" }));
    child.on("close", (code) => done({ code: code ?? 1, text: text.trim() }));
  });
}

// Everything the screen knows and does, without the terminal.
export function createHome({ list, run = runCommand, interactive = async () => {}, accountNames = () => [], leave = () => {} }) {
  const state = { rows: [], notes: [], message: "", question: null, help: false, working: "", noAccount: false, canImport: false, memory: null, windows: null };
  let lastInterrupt = 0;

  function refresh() {
    let found;
    try { found = list(); } catch { state.message = "The sessions could not be read just now. Home tries again."; return; }
    const open = found.sessions.filter((s) => s.state !== "closed"), closed = found.sessions.filter((s) => s.state === "closed");
    const rows = [...open, ...closed];
    // A question names a number: the numbers must not move while it is open.
    if (state.question) {
      const order = state.rows.map((row) => row.name), place = (row) => (order.includes(row.name) ? order.indexOf(row.name) : order.length);
      rows.sort((a, b) => place(a) - place(b));
    }
    state.rows = rows;
    state.broken = found.broken;
  }

  const ask = (label, then, hint) => { state.message = ""; state.question = { label, hint, value: "", then }; };

  async function start(doing, args, options) {
    state.message = state.working = doing;
    const done = await run(args, options);
    state.working = "";
    state.message = done.text || (done.code === 0 ? "" : "That did not work. Run: gopilot doctor");
    refresh();
  }

  function which(verb, then) {
    if (state.rows.length === 0) { state.message = "There are no sessions yet. Press n to start one."; return; }
    if (state.rows.length === 1) return then(state.rows[0]);
    ask(`${verb} which session? Type its number.`, (value) => {
      const row = /^\d+$/.test(value) ? state.rows[Number(value) - 1] : state.rows.find((r) => r.name === value);
      if (!row) { state.message = `There is no session "${value}". Type a number from 1 to ${state.rows.length}.`; return; }
      return then(row);
    });
  }

  const open = (row) => start(`Opening "${row.name}"...`, ["open", row.name]);
  const close = (row) => start(`Closing "${row.name}"...`, ["close", row.name]);

  const actions = {
    n: () => {
      if (state.noAccount) { state.message = "Sign in to Claude first: press a."; return; }
      ask("Folder of the project? You can paste a Windows path.", (folder) => {
        const accounts = accountNames();
        const create = (account) => start("Opening a new session...", ["new", ...(account ? ["--account", account] : []), "--", folder]);
        if (accounts.length < 2) return create();
        ask(`Which account? ${accounts.join(", ")}. Press Enter for the usual one.`, create);
        state.question.optional = true;
      }, FIRST_START);
    },
    o: () => which("Open", open),
    c: () => which("Close", (row) => {
      if (row.state === "closed") { state.message = `"${row.name}" is closed already.`; return; }
      if (!["busy", "asking", "starting", "look"].includes(row.state)) return close(row);
      ask(`"${row.name}" is not finished (${row.text}). Stop it now? Type y for yes.`, (answer) => {
        if (/^y(es)?$/i.test(answer)) return close(row);
        state.message = `"${row.name}" goes on.`;
      }, "The answer it is writing would be lost. The conversation is kept.");
    }),
    m: () => {
      const accounts = accountNames();
      if (accounts.length < 2) { state.message = "You have only one account here. To add another, press a."; return; }
      which("Move", (row) => ask(`Which account for "${row.name}"? ${accounts.join(", ")}`, (account) => start(`Moving "${row.name}"...`, ["move", row.name, account]),
        row.state === "busy" ? "It is working: the answer it is writing would be lost. The conversation is kept." : undefined));
    },
    a: () => interactive("accounts"),
    i: () => (state.canImport ? interactive("import") : undefined),
    p: () => start("Opening Pi...", [join(ROOT, "scripts", "gopilot-session.sh"), "pi"], { file: "bash", first: [] }),
    "?": () => { state.message = ""; state.help = true; },
  };

  async function submit() {
    const { then, value, optional } = state.question;
    if (!value.trim() && !optional) return;
    state.question = null;
    await then(value.trim());
  }

  // One chunk of keyboard input: a key, or a pasted text.
  async function input(chunk) {
    if (chunk === "\x03") {
      if (state.question || state.help) { state.question = null; state.help = false; return; }
      if (Date.now() - lastInterrupt < 3000) return leave();
      lastInterrupt = Date.now();
      state.message = "Press Ctrl+C again to leave Home. Your sessions keep running.";
      return;
    }
    if (state.question) {
      if (chunk === "\x1b") { state.question = null; return; }
      for (const char of clean(chunk.replace(/\x1b\[[0-9;?]*[~A-Za-z]/g, "").replace(/[\r\n]+/g, "\n").replace(/[\x7f\b]/g, "\ue000"))) {
        if (!state.question) return;
        if (char === "\n") { await submit(); return; }
        const letters = [...state.question.value];
        state.question.value = (char === "\ue000" ? letters.slice(0, -1) : [...letters, char]).join("");
      }
      return;
    }
    if (state.help) { state.help = false; return; }
    if ([...chunk].length !== 1) return;
    const key = chunk.toLowerCase(), row = /^[1-9]$/.test(key) ? state.rows[Number(key) - 1] : null;
    if (!row && !Object.hasOwn(actions, key)) return;
    if (state.working) { state.message = `Please wait: ${state.working}`; return; }
    state.message = "";
    await (row ? open(row) : actions[key]());
  }

  return { state, refresh, input };
}

export async function main() {
  const actions = createActions();
  const part = async (name) => { try { return await loadPart(name); } catch { return null; } };
  const [limits, accounts, importer, windows] = await Promise.all(["limits", "accounts", "import", "windows"].map(part));
  const out = process.stdout, screen = Boolean(out.isTTY && process.stdin.isTTY), dumb = process.env.TERM === "dumb";
  const colour = screen && !dumb && !process.env.NO_COLOR;
  const fixedNotes = [];
  let names = [], warnings = [], paused = false, shown = "", timer;

  const finish = (code) => {
    clearInterval(timer);
    if (screen && !dumb) out.write("\x1b[?25h\x1b[0m\r\n");
    if (code === 0 && screen) out.write("To come back to this screen, run: gopilot home\n");
    process.exit(code);
  };

  const home = createHome({
    list: () => actions.list(),
    accountNames: () => names,
    leave: () => finish(0),
    interactive: async (what) => {
      paused = true;
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      out.write(dumb ? "\n" : "\x1b[?25h\x1b[2J\x1b[H");
      try { await dialog(what); } catch {}
      process.stdin.setRawMode(true);
      process.stdin.on("data", onData);
      process.stdin.resume();
      paused = false; shown = "";
      await readAccounts();
      if (what === "import") await readImport();
    },
  });
  const { state } = home;

  async function readAccounts() {
    try {
      const all = accounts ? await accounts.listAccounts() : [];
      names = all.filter((account) => account.signedIn).map((account) => account.name);
      state.noAccount = names.length === 0;
      warnings = accounts ? await accounts.accountWarnings() : ["The accounts part is missing. Run the Go-pilot setup again."];
    } catch { warnings = ["The accounts could not be read. Run: gopilot doctor"]; }
  }

  // Asks Windows, which can block for some seconds: only while Home is on the
  // screen already, and not again and again.
  async function readImport() {
    try { state.canImport = Boolean(importer && await importer.importAvailable()); } catch { state.canImport = false; }
  }

  function draw() {
    if (paused) return;
    try {
      home.refresh();
      try { state.memory = limits ? limits.memory() : null; } catch { state.memory = null; }
      state.notes = [
        ...(state.broken ?? []).map((file) => `This session file cannot be read and was left out: ${file}`),
        ...(existsSync(join(stateDir(), "install-pending")) ? [NOT_FINISHED] : []),
        ...warnings, ...fixedNotes,
      ];
      const lines = render(state, { width: out.columns || 80, height: screen ? out.rows || 24 : 200, colour });
      const text = lines.join("\n");
      if (text === shown) return;
      shown = text;
      out.write(screen && !dumb ? `\x1b[?25l\x1b[H${lines.map((line) => `${line}\x1b[K`).join("\r\n")}\x1b[J` : `${text}\n`);
    } catch {
      out.write("Home could not draw this. It tries again in a moment.\r\n");
    }
  }

  async function dialog(what) {
    const child = (args) => new Promise((done) => {
      spawn(process.execPath, [BIN, ...args], { stdio: "inherit" }).on("close", done).on("error", done);
    });
    const question = async (text) => {
      const lines = createInterface({ input: process.stdin, output: out });
      // Ctrl+C goes back to Home. It must not end Home.
      const back = new Promise((done) => { lines.on("SIGINT", () => done("")).on("close", () => done("")); });
      try { return (await Promise.race([lines.question(text).catch(() => ""), back])).trim(); } finally { lines.close(); }
    };
    if (what === "import") { await child(["import"]); await question("\nPress Enter to go back to Home. "); return; }
    for (;;) {
      await child(["account", "list"]);
      const line = await question("\nType: add <name>, signin <name>, default <name> or remove <name>.\nChoose any short name, such as work. Not your email.\nPress Enter alone to go back to Home.\n> ");
      if (!line) return;
      const words = line.split(/\s+/);
      out.write("\n");
      if (!["add", "signin", "default", "remove", "list"].includes(words[0])) out.write(`"${words[0]}" is not one of the choices.\n`);
      else await child(["account", ...words]);
      out.write("\n");
    }
  }

  const onData = (chunk) => { home.input(chunk).catch((err) => { state.message = `That did not work: ${err.message}`; }).finally(draw); draw(); };

  process.on("SIGINT", () => {}); // meant for the program that Home has started
  if (screen) {
    if (!dumb) out.write("\x1b[2J");
    state.message = "Checking your accounts...";
    draw();
  }
  await readAccounts();
  state.message = "";
  if (!limits) fixedNotes.push("The memory part is missing. Run the Go-pilot setup again.");
  else {
    try {
      const made = await limits.ensureSlice();
      if (!made.ok) fixedNotes.push(`Memory limits are off: ${made.reason}.`);
      else if (!await limits.scopeActive("herdr")) fixedNotes.push("The memory limit for all windows together starts the next time Linux restarts.");
    } catch { fixedNotes.push("Memory limits could not be checked. Run: gopilot doctor"); }
  }
  if (!screen) { await readImport(); draw(); return 0; }

  const look = async () => { try { state.windows = windows ? await windows.windowsHealth() : null; } catch { state.windows = null; } };
  look();
  const stamp = codeStamp();
  let ticks = 0;
  timer = setInterval(() => {
    ticks += 1;
    if (ticks % (WINDOWS_MS / REDRAW_MS) === 0) look();
    if (ticks % (ACCOUNTS_MS / REDRAW_MS) === 0 && !paused) readAccounts();
    if (!paused && !state.question && !state.working && codeStamp() !== stamp) finish(RESTART);
    draw();
  }, REDRAW_MS);
  out.on("resize", () => { shown = ""; draw(); });
  out.on("error", () => process.exit(0));
  process.on("SIGTERM", () => finish(1)).on("SIGHUP", () => process.exit(1));
  process.stdin.setEncoding("utf8");
  process.stdin.setRawMode(true);
  process.stdin.on("data", onData).on("end", () => finish(0));
  process.stdin.resume();
  draw();
  setTimeout(() => readImport().then(draw), 200);
  return new Promise(() => {}); // until the owner leaves
}
