// Draws Home as plain lines. No terminal control here, so tests can read it.

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
const charWidth = (char) => (/\p{M}/u.test(char) ? 0 : WIDE.test(char) ? 2 : 1);
export const widthOf = (text) => [...text].reduce((sum, char) => sum + charWidth(char), 0);
export const clean = (text) => String(text ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ");

export function cut(text, width) {
  if (widthOf(text) <= width) return text;
  let out = "", used = 0;
  for (const char of text) {
    if (used + charWidth(char) > width - 1) break;
    out += char; used += charWidth(char);
  }
  return `${out}…`;
}

export function wrap(text, width) {
  const lines = [];
  for (const part of clean(text).split("\n")) {
    let line = "";
    for (let word of part.split(" ")) {
      if (line && widthOf(line) + 1 + widthOf(word) > width) { lines.push(line); line = ""; }
      while (widthOf(word) > width) {
        let head = "";
        for (const char of word) { if (widthOf(head + char) > width) break; head += char; }
        if (!head) break;
        lines.push(head); word = word.slice(head.length);
      }
      line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
}

const KEYS = ["n new", "o open", "c close", "m move to another account", "a accounts", "p Pi", "? help"];
const NEEDS_LOOK = new Set(["asking", "look", "cutoff", "stopped", "folder"]);
// For a narrow window: the part that must not be cut off.
const SHORT = { cutoff: 'cut off: say "continue"', look: "open it: it asks you something", stopped: "stopped: open it", folder: "folder not found: open it" };
const COLOURS = { asking: 33, look: 33, cutoff: 33, stopped: 33, folder: 31, busy: 36, starting: 36, idle: 32, closed: 2 };

function footer(width) {
  const lines = [];
  for (const key of KEYS) {
    const last = lines.at(-1);
    if (last !== undefined && widthOf(`${last}  ${key}`) <= width) lines[lines.length - 1] = `${last}  ${key}`;
    else lines.push(cut(` ${key}`, width));
  }
  return lines;
}

const HELP = `Each session is Claude Code in one project, in a window of its own. The windows are in the list on the left. Closing the Go-pilot window stops nothing.

Press the number of a session to go to it.
 working     Claude is busy
 needs you   Claude asks you something
 ready       Claude waits for your next message
 cut off     it stopped in the middle: say "continue"
 closed      stopped by you; open it to go on

A "!" in front means: have a look.
When Claude asks "Trust this folder?", choose "Yes". "No, exit" closes it.
After a restart your sessions come back by themselves. None of them does anything until you type.
The same commands work in any window: gopilot help`;

export const WELCOME = `Welcome. Sign in to Claude first: press a.
The normal way is a login that lasts one year. It cannot use the claude.ai connectors (Slack, Gmail, Drive, Notion and so on) or Remote Control. For those there is a login of about 30 days.`;

export const FIRST_START = 'Claude may first ask "Trust this folder?": choose "Yes" ("No, exit" closes it). A new account shows a few welcome screens before that: read each one and press Enter. If Claude asks about "auto mode", both answers are fine: Go-pilot still asks before Claude deletes, publishes or sends something.';

export function render(model, { width = 80, height = 24, colour = false } = {}) {
  width = Math.max(20, width);
  const paint = (code, text) => (colour ? `\x1b[${code}m${text}\x1b[0m` : text);
  const gb = (mb) => (mb / 1024).toFixed(1);
  const top = [];
  const memory = model.memory ? `Linux memory: ${gb(model.memory.availableMB)} of ${gb(model.memory.totalMB)} GB free` : "";
  const title = "Go-pilot";
  top.push(paint(1, title) + (memory && width >= 20 + widthOf(memory) ? " ".repeat(12) + memory : ""));
  if (memory && width < 20 + widthOf(memory)) top.push(cut(memory, width));
  if (model.windows) {
    const { diskFreeGB, commitFreeGB } = model.windows;
    if (diskFreeGB < 5) top.push(...wrap(`! Windows is short of disk space: ${diskFreeGB.toFixed(1)} GB free on C:. Free some space soon.`, width));
    if (commitFreeGB < 3) top.push(...wrap(`! Windows is short of memory: ${commitFreeGB.toFixed(1)} GB left. Close programs in Windows.`, width));
  }

  const bottom = [];
  for (const note of model.notes ?? []) bottom.push(...wrap(`! ${note}`, width));
  if (bottom.length > 6) bottom.splice(5, bottom.length, cut("! There is more to look at. To see it all, run: gopilot doctor", width));
  if (model.message) bottom.push("", ...wrap(model.message, width).slice(0, 6));
  if (model.question) {
    const { label, value, hint } = model.question;
    bottom.push("", ...(hint ? wrap(hint, width) : []), ...wrap(label, width));
    let shown = clean(value);
    while (widthOf(shown) > width - 4) shown = [...shown].slice(1).join("");
    bottom.push(`> ${shown}_`, cut("Enter = go on   Esc = back", width));
  } else {
    bottom.push("", ...(model.help ? [cut("Press any key to go back", width)] : footer(width)));
  }

  let body = [];
  const space = Math.max(1, height - top.length - bottom.length - 1);
  if (model.help) body = ["", ...wrap(`${HELP}${model.canImport ? "\nPress i to copy your skills and instructions from Windows." : ""}`, width)].slice(0, space);
  else if (model.rows.length === 0) {
    const text = model.noAccount ? WELCOME : `No sessions yet. Press n and give the folder of a project.${model.canImport ? "\nPress i to copy your skills and instructions from Windows first." : ""}`;
    body = ["", ...wrap(text, width)].slice(0, space);
  } else {
    const fits = model.rows.length <= space ? model.rows : model.rows.slice(0, Math.max(1, space - 1));
    const digits = String(model.rows.length).length;
    const names = Math.min(Math.max(...model.rows.map((r) => widthOf(r.name))), Math.max(8, Math.floor(width * 0.3)));
    const accounts = width >= 60 ? Math.min(12, Math.max(...model.rows.map((r) => widthOf(clean(r.account))))) : 0;
    body = fits.map((row, i) => {
      const pad = (text, size) => { const short = cut(clean(text), size); return short + " ".repeat(Math.max(0, size - widthOf(short))); };
      const start = `${NEEDS_LOOK.has(row.state) ? "!" : " "}${String(i + 1).padStart(digits)}  ${pad(row.name, names)}  ${accounts ? `${pad(row.account, accounts)}  ` : ""}`;
      const left = Math.max(4, width - widthOf(start));
      const text = widthOf(row.text) > left ? SHORT[row.state] ?? row.text : row.text;
      return start + paint(COLOURS[row.state] ?? 0, cut(text, left));
    });
    if (fits.length < model.rows.length) body.push(cut(`   and ${model.rows.length - fits.length} more: gopilot list`, width));
    if (model.noAccount) body.push(...wrap("! No Claude account is signed in. Press a.", width));
  }
  return [...top, ...body, ...bottom].slice(0, Math.max(5, height - 1));
}
