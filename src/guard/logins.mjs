// Finds commands that read a file holding the login of a Claude account.
import { posix as path } from "node:path";
import { UNKNOWN } from "./shell.mjs";

export const LOGIN_FILE = { group: "secrets", reason: "uses a file that holds the login of one of your Claude accounts" };
export const LOGIN_TEXT = /\.credentials\.json|accounts\/[^\s/]{1,64}\/settings\.json/;
// For text that Go-pilot cannot read, and for code in another language.
export const LOGIN_HINT = /CLAUDE_CONFIG_DIR|share\/gopilot/;

// These show names, not content.
const LOOKS_ONLY = new Set(["ls", "echo", "printf", "cd", "pushd", "test", "[", "[[", "stat", "du", "file", "tree", "basename", "dirname", "realpath", "readlink", "mkdir", "touch", "chmod", "rm", "rmdir", "git"]);
const COPIERS = new Set(["cp", "mv", "rsync", "ln", "install"]);
const DEEP = new Set(["rg", "ag", "ack"]);
const HOLDS = /^(?:settings.*|\.credentials.*|.*[*?[{\uE000].*)$/;

export const configDir = (ctx) => ctx.env.CLAUDE_CONFIG_DIR || `${ctx.home}/.local/share/gopilot/accounts/this`;

// "folder" = everything of an account, "file" = its login, null = something else.
function meaning(full, ctx) {
  const at = path.normalize(full).replace(/\/+$/, "");
  const base = `${ctx.home}/.local/share/gopilot`;
  if (at === base) return "folder";
  let rest = null; // what comes after the account's own folder
  if (at.startsWith(`${base}/`)) {
    const [first, account, ...more] = at.slice(base.length + 1).split("/");
    if (first !== "accounts" && !/[*?[{\uE000]/.test(first)) return null;
    if (account === undefined || !more.length) return "folder";
    rest = more;
  } else {
    // The owner's own ~/.claude keeps no login in settings.json; .credentials.json is found by its name.
    const config = path.normalize(configDir(ctx)).replace(/\/+$/, "");
    if (config === `${ctx.home}/.claude`) return null;
    if (at === config) return "folder";
    if (!at.startsWith(`${config}/`)) return null;
    rest = at.slice(config.length + 1).split("/");
  }
  return rest.length === 1 && HOLDS.test(rest[0]) ? "file" : null;
}

export function readsLogin(name, words, cwds, ctx) {
  if (name === "printenv" && words.includes("CLAUDE_CODE_OAUTH_TOKEN")) return true;
  if (LOOKS_ONLY.has(name) || (name === "find" && !words.some((w) => /^-(exec|ok)/.test(w)))) return false;
  const where = cwds.filter((c) => c !== null);
  const found = (word) => {
    // "--file=/x", "if=/x", "@/x"
    const text = word.replace(/^@|^[\w-]{1,40}=@?/, "");
    if (!text || text.length > 4096 || text.startsWith("-")) return null;
    if (text.startsWith("/")) return meaning(text, ctx);
    // A bare word only matters when the command runs inside such a folder.
    return text.startsWith(UNKNOWN) ? null : where.map((c) => meaning(`${c}/${text}`, ctx)).find(Boolean) ?? null;
  };
  if ((DEEP.has(name) || (/^[ef]?grep$/.test(name) && words.some((w) => /^-[A-Za-z]*[rR]|^--(dereference-)?recursive$/.test(w)))) && where.some((c) => meaning(c, ctx) === "folder")) return true;
  // Copying something into the folder reads nothing from it.
  const last = COPIERS.has(name) ? words.length - 1 : -1;
  return words.some((w, i) => { const what = found(w); return what === "file" || (what === "folder" && i !== last); });
}
