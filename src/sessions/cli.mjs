// The session commands of the owner: new, open, close, list, move, restore.
import { createActions } from "./actions.mjs";

const USAGE = {
  new: "gopilot new <folder> [--name <name>] [--account <account>]",
  open: "gopilot open <name> [--folder <path>]",
  close: "gopilot close <name>",
  list: "gopilot list [--json]",
  move: "gopilot move <name> <account>",
  restore: "gopilot restore [--json]",
};
const OPTIONS = { new: ["--name", "--account"], open: ["--folder"] };
const WORDS = { new: 1, open: 1, close: 1, list: 0, move: 2, restore: 0 };

export function parse(command, argv) {
  const words = [], options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") { words.push(...argv.slice(i + 1)); break; }
    if (arg === "--json" && ["list", "restore"].includes(command)) options.json = true;
    else if (OPTIONS[command]?.includes(arg) && argv[i + 1] !== undefined) options[arg.slice(2)] = argv[++i];
    else if (arg.startsWith("-")) return null;
    else words.push(arg);
  }
  return words.length === WORDS[command] && words.every((word) => word.trim()) ? { words, options } : null;
}

export async function main([command, ...argv], actions) {
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(`${USAGE[command]}\n`); return 0; }
  const asked = parse(command, argv);
  if (!asked) { process.stderr.write(`Use it like this: ${USAGE[command]}\n`); return 2; }
  const { words, options } = asked;
  actions ??= createActions();
  let done;
  try {
    if (command === "new") done = await actions.newSession(words[0], options);
    else if (command === "open") done = await actions.open(words[0], options);
    else if (command === "close") done = await actions.close(words[0]);
    else if (command === "move") done = await actions.move(words[0], words[1]);
    else if (command === "restore") done = await actions.restore();
    else {
      const { sessions, broken } = actions.list();
      const width = Math.max(0, ...sessions.map((s) => s.name.length));
      const lines = sessions.map((s) => `${s.name.padEnd(width)}  ${s.account.padEnd(10)}  ${s.text}`);
      lines.push(...broken.map((file) => `This session file cannot be read: ${file}`));
      done = { code: 0, sessions, broken, text: lines.join("\n") || "No sessions yet. Start one with: gopilot new <folder>" };
    }
  } catch (err) {
    done = { code: 1, text: `That did not work: ${err.message}.` };
    if (options.json) done.sessions = [];
  }
  if (options.json) process.stdout.write(`${JSON.stringify({ code: done.code, sessions: done.sessions, broken: done.broken ?? [], text: done.text })}\n`);
  else (done.code === 0 ? process.stdout : process.stderr).write(`${done.text}\n`);
  return done.code;
}
