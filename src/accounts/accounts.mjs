// Claude accounts as separate Claude folders. The account "main" is the normal
// ~/.claude folder with CLAUDE_CONFIG_DIR unset. Setting the variable to
// ~/.claude is not the same: Claude then looks for its state file elsewhere.
//
// Nothing here opens .claude.json, .credentials.json, or an account's
// settings.json after creating it: those can hold a token or an email.
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { loginStatus } from "./claude.mjs";
import { gopilotPaths } from "./paths.mjs";

export const NAME = /^[a-z][a-z0-9-]{0,19}$/;
export const YEAR_DAYS = 365;
export const WARN_DAYS = 30;
const SHARED = ["projects", "skills", "agents", "commands"];
const COPIED_SETTINGS = ["model", "permissions", "hooks", "statusLine", "outputStyle", "language", "enabledPlugins"];
const DAY_MS = 24 * 60 * 60 * 1000;

function problem(message, code = "ACCOUNT") {
  return Object.assign(new Error(message), { code });
}

const entryAt = (path) => lstatSync(path, { throwIfNoEntry: false });

function privateDir(path) {
  if (existsSync(path)) return;
  privateDir(dirname(path));
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

function writeNew(path, text) {
  const file = openSync(path, "wx", 0o600);
  try {
    writeSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

// ---- the list of accounts ----

function isAccount(entry) {
  return entry !== null && typeof entry === "object"
    && typeof entry.name === "string" && NAME.test(entry.name) && entry.name !== "main"
    && ["year", "normal"].includes(entry.kind)
    && (entry.addedOn === null || /^\d{4}-\d{2}-\d{2}$/.test(entry.addedOn));
}

export function readList(env = process.env) {
  const { accountsFile } = gopilotPaths(env);
  const unusable = (what, fix) => Object.assign(problem(`${what} ${fix}`, "ACCOUNT_LIST"), { what, fix });
  let text;
  try {
    text = readFileSync(accountsFile, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { v: 1, default: null, accounts: [] };
    throw unusable(`Go-pilot may not read its account list: ${accountsFile}.`, "Check that this file belongs to you.");
  }
  try {
    const list = JSON.parse(text);
    if (list.v === 1 && Array.isArray(list.accounts) && list.accounts.every(isAccount)) return list;
  } catch {
    // JSON's own message quotes the file, so it is not passed on
  }
  throw unusable(`Go-pilot's account list is damaged: ${accountsFile}.`,
    'Your logins are not affected. Rename that file, then run "gopilot account add <name>" again with the same names.');
}

function writeList(list, env) {
  const { accountsFile, configDir } = gopilotPaths(env);
  privateDir(configDir);
  const draft = `${accountsFile}.${process.pid}.tmp`;
  rmSync(draft, { force: true });
  writeNew(draft, `${JSON.stringify(list, null, 2)}\n`);
  renameSync(draft, accountsFile);
}

export function changeAccount(name, change, env = process.env) {
  const list = readList(env);
  const at = list.accounts.findIndex((account) => account.name === name);
  if (change === null) {
    if (at >= 0) list.accounts.splice(at, 1);
  } else if (at >= 0) {
    list.accounts[at] = { ...list.accounts[at], ...change };
  } else {
    list.accounts.push({ name, kind: "year", addedOn: null, ...change });
  }
  const usable = (wanted) => wanted === "main" || list.accounts.some((a) => a.name === wanted);
  if (!usable(list.default)) list.default = null;
  // The first account that is signed in becomes the default, also after a removal.
  list.default ??= list.accounts.find((a) => a.addedOn)?.name ?? null;
  writeList(list, env);
  return list.default ?? "main";
}

export function setDefault(name, env = process.env) {
  findAccount(name, env);
  writeList({ ...readList(env), default: name }, env);
}

// ---- reading ----

export function findAccount(name, env = process.env) {
  if (name === "main") return { name: "main", kind: "normal", addedOn: null };
  const found = typeof name === "string" && readList(env).accounts.find((account) => account.name === name);
  if (!found) throw problem("There is no account with that name. See: gopilot account list", "NO_ACCOUNT");
  return found;
}

export function accountDir(name, env = process.env) {
  if (name === "main") return null;
  if (!NAME.test(name)) throw problem("not an account name", "NO_ACCOUNT");
  return join(gopilotPaths(env).accountsDir, name);
}

export function resolveAccount(name, env = process.env) {
  let wanted = name;
  try {
    wanted ??= readList(env).default ?? "main";
    findAccount(wanted, env);
  } catch (error) {
    throw problem(error.message, "NO_ACCOUNT");
  }
  const configDir = accountDir(wanted, env);
  if (configDir && !entryAt(configDir)?.isDirectory()) {
    throw problem(`The folder of account "${wanted}" is missing. Run: gopilot account signin ${wanted}`, "NO_ACCOUNT");
  }
  return { name: wanted, configDir, projectsDir: join(configDir ?? gopilotPaths(env).mainClaude, "projects") };
}

// Which sessions name this account in their record.
export function sessionsUsing(name, env = process.env) {
  const { sessionsDir } = gopilotPaths(env);
  const found = { open: [], closed: [] };
  let files = [];
  try {
    files = readdirSync(sessionsDir).filter((file) => file.endsWith(".json"));
  } catch {
    return found;
  }
  for (const file of files) {
    try {
      const record = JSON.parse(readFileSync(join(sessionsDir, file), "utf8"));
      if (record.account === name) found[record.want === "closed" ? "closed" : "open"].push(file.slice(0, -".json".length));
    } catch {
      // an unreadable record is reported by doctor
    }
  }
  return found;
}

let mainAnswer; // Home asks every few seconds; Claude is asked once

function mainSignedIn(env, status) {
  const { mainClaude } = gopilotPaths(env);
  // Only whether the file exists. A login can also sit in the macOS Keychain or
  // in main's own settings, and only Claude can tell that.
  if (existsSync(join(mainClaude, ".credentials.json"))) return true;
  if (process.platform !== "darwin" && !existsSync(join(mainClaude, "settings.json"))) return false;
  if (status !== loginStatus) return status(null, { env }).loggedIn;
  return (mainAnswer ??= status(null, { env }).loggedIn);
}

export function daysLeft(account, now = Date.now()) {
  if (account.kind !== "year" || !account.addedOn) return null;
  return Math.ceil((Date.parse(account.addedOn) + YEAR_DAYS * DAY_MS - now) / DAY_MS);
}

export function listAccounts(env = process.env, status = loginStatus) {
  let list = { default: null, accounts: [] };
  try {
    list = readList(env);
  } catch {
    // accountWarnings() says so
  }
  const chosen = list.default ?? "main";
  const accounts = list.accounts.map((account) => ({
    name: account.name, kind: account.kind, addedOn: account.addedOn, signedIn: account.addedOn !== null,
    default: account.name === chosen, daysLeft: daysLeft(account),
  }));
  const signedIn = mainSignedIn(env, status);
  if (signedIn || list.default === "main" || sessionsUsing("main", env).open.length > 0) {
    accounts.push({ name: "main", kind: "normal", addedOn: null, signedIn, default: chosen === "main", daysLeft: null });
  }
  return accounts;
}

export function accountWarnings(env = process.env, now = Date.now()) {
  let list;
  try {
    list = readList(env);
  } catch (error) {
    return [error.message];
  }
  const warnings = [];
  for (const account of list.accounts) {
    const fix = `Run: gopilot account signin ${account.name}`;
    const left = daysLeft(account, now);
    if (!entryAt(accountDir(account.name, env))?.isDirectory()) warnings.push(`The folder of account "${account.name}" is missing. ${fix}`);
    else if (!account.addedOn) warnings.push(`Account "${account.name}" is not signed in yet. ${fix}`);
    else if (left !== null && left <= 0) warnings.push(`The one-year login of account "${account.name}" has ended. ${fix}`);
    else if (left !== null && left <= WARN_DAYS) warnings.push(`The one-year login of account "${account.name}" ends in ${left} ${left === 1 ? "day" : "days"}. ${fix}`);
  }
  return warnings;
}

// ---- creating ----

function settingsFromMain(env) {
  const path = join(gopilotPaths(env).mainClaude, "settings.json");
  if (!existsSync(path)) return { settings: {}, readable: true };
  try {
    const main = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    return { settings: Object.fromEntries(COPIED_SETTINGS.filter((key) => key in main).map((key) => [key, main[key]])), readable: true };
  } catch {
    return { settings: {}, readable: false };
  }
}

// Creates what is missing and leaves alone what is there, so an interrupted
// "add" can be finished later. Returns false when main's settings were unreadable.
export function ensureFolder(name, kind, env = process.env) {
  const { mainClaude, accountsDir } = gopilotPaths(env);
  const dir = accountDir(name, env);
  privateDir(accountsDir);
  privateDir(dir);
  if (!entryAt(dir).isDirectory()) throw problem(`This should be a folder, but is a link or a file: ${dir}`);

  let readable = true;
  const settingsPath = join(dir, "settings.json");
  if (!entryAt(settingsPath)) {
    const copy = settingsFromMain(env);
    readable = copy.readable;
    const login = kind === "year" ? { env: { CLAUDE_CODE_OAUTH_TOKEN: "PASTE-HERE" } } : {};
    writeNew(settingsPath, `${JSON.stringify({ ...login, ...copy.settings }, null, 2)}\n`);
  }
  const memory = join(dir, "CLAUDE.md");
  if (!entryAt(memory)) writeNew(memory, "@~/.claude/CLAUDE.md\n");

  for (const folder of SHARED) {
    const link = join(dir, folder);
    if (entryAt(link)) continue;
    // Claude cannot create a folder through a link that points at nothing.
    privateDir(join(mainClaude, folder));
    symlinkSync(join(mainClaude, folder), link, "junction");
  }
  return readable;
}

// Tells whether the owner saved the settings file, without opening it.
export function settingsStamp(name, env = process.env) {
  const file = statSync(join(accountDir(name, env), "settings.json"), { throwIfNoEntry: false });
  return file ? `${file.size}-${Math.round(file.mtimeMs)}` : null;
}

// ---- removing ----

function unlinkAll(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) removeLink(path);
    else if (entry.isDirectory()) unlinkAll(path);
  }
}

function removeLink(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (process.platform !== "win32") throw error;
    rmdirSync(path); // some Windows folder links need this; it never empties the target
  }
}

export function removeFolder(name, env = process.env) {
  const { mainClaude } = gopilotPaths(env);
  const dir = accountDir(name, env);
  if (dir === null) throw problem("The account main cannot be removed.");
  const entry = entryAt(dir);
  if (!entry) return;
  if (entry.isSymbolicLink()) return removeLink(dir);

  if (existsSync(mainClaude)) {
    const real = realpathSync(dir) + sep;
    const main = realpathSync(mainClaude) + sep;
    if (real.startsWith(main) || main.startsWith(real)) throw problem(`Nothing was removed: ${dir} is part of your main Claude folder.`);
  }
  // These are links. If one became a real folder, it holds the only copy.
  for (const folder of SHARED) {
    const path = join(dir, folder);
    if (entryAt(path)?.isDirectory() && readdirSync(path).length > 0) {
      throw problem(`Nothing was removed: this folder holds files that exist nowhere else: ${path}. Move them away first, then try again.`);
    }
  }
  unlinkAll(dir);
  rmSync(dir, { recursive: true });
}
