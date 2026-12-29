// gopilot import: copies skills, agents, commands and CLAUDE.md from the Windows
// .claude folder into Linux ~/.claude. It adds files and never changes one.
import {
  closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync,
  unlinkSync, writeSync,
} from "node:fs";
import { join, relative } from "node:path";
import { createAsk, isYes } from "./ask.mjs";
import { entryAt, gopilotPaths } from "./paths.mjs";
import { windowsHomeFolder } from "./windows.mjs";

const FOLDERS = ["skills", "agents", "commands"];
const FILES = ["CLAUDE.md"];
const IGNORED = new Set([".git", "node_modules"]);
// Names that hold settings, logins or keys, wherever they sit in a skill.
const PRIVATE = new RegExp(`^(?:${[
  "\\.claude\\.json", "\\.mcp\\.json", "settings(?:\\.local)?\\.json",
  "\\.?credentials.*", "\\.git-credentials", ".*credentials?\\.json", "client_secret.*\\.json", "service[-_]?account.*\\.json", "(?:secrets?|token)\\.json",
  "\\.env(?!\\.example$)(?:\\..*)?", ".+\\.env", "\\.netrc", "\\.npmrc", "\\.pypirc", "id_[a-z0-9]+", ".*\\.(?:pem|key|p12|pfx|ppk)",
].join("|")})$`, "i");
// A folder with one of these is a plugin or starts hooks by itself.
const PLUGIN = [".claude-plugin", join("hooks", "hooks.json")];
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

// A skill, agent or command can name hooks or servers in its header; Claude then starts them.
function startsPrograms(file) {
  const source = openSync(file, constants.O_RDONLY | NOFOLLOW);
  try {
    const block = Buffer.alloc(64 * 1024);
    const text = block.toString("utf8", 0, readSync(source, block, 0, block.length, 0)).replace(/^\uFEFF/, "");
    if (!/^---[ \t]*\r?\n/.test(text)) return false;
    const end = text.slice(3).search(/\n---/);
    return /^["']?(?:hooks|mcpServers)["']?[ \t]*:/m.test(end < 0 ? text : text.slice(0, end + 3));
  } finally {
    closeSync(source);
  }
}

const startsByItself = (path, isFolder) => (isFolder
  ? PLUGIN.some((mark) => entryAt(join(path, mark))) || (entryAt(join(path, "SKILL.md"))?.isFile() === true && startsPrograms(join(path, "SKILL.md")))
  : /\.md$/i.test(path) && startsPrograms(path));

function copyNew(from, to, block) {
  const source = openSync(from, constants.O_RDONLY | NOFOLLOW);
  let target;
  try {
    if (!fstatSync(source).isFile()) return false;
    let size = readSync(source, block, 0, block.length, null);
    // A script must stay runnable; Windows files do not say which ones are.
    const script = size > 1 && block[0] === 0x23 && block[1] === 0x21;
    target = openSync(to, "wx", script ? 0o700 : 0o600);
    while (size > 0) {
      for (let done = 0; done < size;) done += writeSync(target, block, done, size - done);
      size = readSync(source, block, 0, block.length, null);
    }
    return true;
  } catch (error) {
    // Half a file would be "already there" next time, and never be repaired.
    if (target !== undefined) unlinkSync(to);
    throw error;
  } finally {
    closeSync(source);
    if (target !== undefined) closeSync(target);
  }
}

// With write false it only counts, so the owner sees numbers before saying yes.
export function copyFiles(sourceFolder, targetFolder, { write = false } = {}) {
  const result = { copied: 0, kept: 0, links: 0, private: 0, plugins: 0, failed: 0, byName: {} };
  const root = realpathSync(sourceFolder);
  const block = write ? Buffer.allocUnsafe(256 * 1024) : null;
  let part;

  const guarded = (work) => {
    try {
      work();
    } catch (error) {
      if (error.code === "EEXIST") result.kept += 1;
      else result.failed += 1;
    }
  };

  function file(from, to) {
    if (entryAt(to)) { result.kept += 1; return; }
    if (part !== "CLAUDE.md" && startsByItself(from, false)) { result.plugins += 1; return; }
    if (write && !copyNew(from, to, block)) return;
    result.copied += 1;
    result.byName[part] = (result.byName[part] ?? 0) + 1;
  }

  function folder(from, to) {
    // The folder could have been swapped for a link since it was listed.
    if (realpathSync(from) !== join(root, relative(root, from))) { result.links += 1; return; }
    if (startsByItself(from, true)) { result.plugins += 1; return; }
    const there = entryAt(to);
    if (there && !there.isDirectory()) { result.kept += 1; return; } // a link or file of the owner's: not ours to fill
    if (!there && write) mkdirSync(to, { mode: 0o700 });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (IGNORED.has(entry.name)) continue;
      guarded(() => one(join(from, entry.name), join(to, entry.name), entry));
    }
  }

  function one(from, to, entry) {
    if (entry.isSymbolicLink()) result.links += 1;
    else if (PRIVATE.test(entry.name)) result.private += 1;
    else if (entry.isDirectory()) folder(from, to);
    else if (entry.isFile()) file(from, to);
  }

  if (write && !existsSync(targetFolder)) mkdirSync(targetFolder, { recursive: true, mode: 0o700 });
  for (const name of [...FOLDERS, ...FILES]) {
    part = name;
    const entry = entryAt(join(root, name));
    if (entry && (entry.isSymbolicLink() || entry.isDirectory() === FOLDERS.includes(name))) {
      guarded(() => one(join(root, name), join(targetFolder, name), Object.assign(entry, { name })));
    }
  }
  return result;
}

function windowsClaude(windowsHome) {
  const folder = windowsHome && join(windowsHome, ".claude");
  return folder && existsSync(folder) ? folder : null;
}

// The Windows .claude folder when it has something that Linux does not have yet.
export function importAvailable({ env = process.env, windowsHome = windowsHomeFolder() } = {}) {
  try {
    const source = windowsClaude(windowsHome);
    if (!source) return null;
    const { mainClaude } = gopilotPaths(env);
    const missing = [
      ...FILES.filter((name) => entryAt(join(source, name))?.isFile()),
      ...FOLDERS.flatMap((name) => {
        if (!entryAt(join(source, name))?.isDirectory() || entryAt(join(mainClaude, name))?.isSymbolicLink()) return [];
        return readdirSync(join(source, name), { withFileTypes: true })
          .filter((entry) => (entry.isFile() || entry.isDirectory()) && !IGNORED.has(entry.name) && !PRIVATE.test(entry.name)
            && !entryAt(join(mainClaude, name, entry.name)) && !startsByItself(join(source, name, entry.name), entry.isDirectory()))
          .map((entry) => join(name, entry.name));
      }),
    ].some((name) => !entryAt(join(mainClaude, name)));
    return missing ? source : null;
  } catch {
    return null;
  }
}

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function main(argv, {
  stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, windowsHome,
} = {}) {
  const say = (text = "") => stdout.write(`${text}\n`);
  const complain = (text) => stderr.write(`${text}\n`);
  if (argv.length > 0) {
    const help = argv.length === 1 && ["--help", "-h"].includes(argv[0]);
    (help ? say : complain)("gopilot import   copies skills, agents, commands and CLAUDE.md from Claude on Windows into Linux.\nIt asks first, and never changes a file that is already there.");
    return help ? 0 : 2;
  }
  const { ask, close } = createAsk(stdin, stdout);
  try {
    const source = windowsClaude(windowsHome === undefined ? windowsHomeFolder() : windowsHome);
    if (!source) {
      say("There is no Claude folder on Windows to copy from.");
      return 3;
    }
    const target = gopilotPaths(env).mainClaude;
    if (realpathSync(source) === (existsSync(target) ? realpathSync(target) : target)) {
      say("Linux already uses the Windows Claude folder, so there is nothing to copy.");
      return 0;
    }
    const plan = copyFiles(source, target);
    if (plan.copied === 0) {
      say(plan.failed > 0 ? "Some files on Windows could not be read, and there is nothing else to copy." : "Everything is already in Linux. Nothing to copy.");
      return plan.failed > 0 ? 1 : 0;
    }
    say("Go-pilot can copy these files from Claude on Windows into Linux:");
    for (const [name, files] of Object.entries(plan.byName)) say(`  ${name}${FOLDERS.includes(name) ? `: ${count(files, "file")}` : ""}`);
    if (plan.kept > 0) say(`${count(plan.kept, "file")} already in Linux will stay as they are.`);
    say("Nothing on Windows is changed.");
    if (!isYes(await ask("Copy them? Type yes or no: "))) {
      say("\nNothing was copied. To do it later: gopilot import");
      return 0;
    }
    const ownMemory = entryAt(join(source, "CLAUDE.md")) && entryAt(join(target, "CLAUDE.md"));
    const done = copyFiles(source, target, { write: true });
    say(`\nCopied ${count(done.copied, "file")}.${done.kept > 0 ? ` Kept ${count(done.kept, "file")} that Linux already had.` : ""}`);
    if (ownMemory) say("Linux already had a CLAUDE.md, so the one from Windows was not copied. If you want its rules too, add them to the Linux file yourself.");
    if (done.links > 0) say(`Left out: ${count(done.links, "link")} to another place on the disk.`);
    if (done.plugins > 0) say(`Left out: ${count(done.plugins, "item")} that ${done.plugins === 1 ? "starts" : "start"} programs by ${done.plugins === 1 ? "itself" : "themselves"} (plugins, or a header with hooks or servers).`);
    if (done.private > 0) say(`Left out: ${count(done.private, "file")} that may hold settings or a password.`);
    say("Not copied: plugins, MCP servers, hooks, settings and logins. Set up those you need again inside a session, with /plugin and /mcp.");
    if (done.failed > 0) {
      complain(`${count(done.failed, "file")} could not be copied. Close Claude on Windows, check the free disk space, then run: gopilot import`);
      return 1;
    }
    return 0;
  } catch (error) {
    complain(`The copy did not work (${error.code ?? "unexpected problem"}). Files already in Linux were not changed.`);
    return 1;
  } finally {
    close();
  }
}
