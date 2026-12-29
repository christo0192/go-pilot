// Decides whether deleting a path can cost the owner anything, and says in plain
// words what would be lost. All paths are Linux paths.
import { posix as path } from "node:path";
import { lstatSync, readlinkSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { UNKNOWN } from "./shell.mjs";

// Unquoted * ? [ { are kept as these marks, so that a quoted "*" stays a normal letter.
export const GLOBS = { "*": "\uE001", "?": "\uE002", "[": "\uE003", "{": "\uE004" };
const GLOB_MARK = /[\uE001-\uE004]/;
export const plain = (text) => text.replace(/[\uE001-\uE004]/g, (m) => "*?[{"[m.charCodeAt(0) - 0xe001]);

const git = (dir, args) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 3000, maxBuffer: 1 << 20, stdio: ["ignore", "pipe", "ignore"] });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};

export const realDisk = {
  isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
  exists: (p) => { try { lstatSync(p); return true; } catch { return false; } },
  linkTarget: (p) => { try { return lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null; } catch { return null; } },
  // The slash makes "dist/" in .gitignore match before the folder exists.
  ignored: (p, dir) => git(dir, ["check-ignore", "-q", "--", realDisk.exists(p) ? p : `${p}/`]).ok,
  // Every branch a push without a branch name could reach, or null when unreadable.
  pushBranches: (dir) => {
    const head = git(dir, ["symbolic-ref", "--short", "HEAD"]);
    if (!head.ok) return null;
    const push = git(dir, ["rev-parse", "--abbrev-ref", "@{push}"]);
    return [head.out, ...(push.ok ? [push.out.replace(/^[^/]*\//, "")] : [])];
  },
  gitHasCopy: (p, dir) => {
    const known = git(dir, ["ls-files", "--", p]);
    const changed = git(dir, ["status", "--porcelain", "--ignored", "--", p]);
    return known.ok && known.out !== "" && changed.ok && changed.out === "";
  },
};

// Follows links the way the system does, so "dist/link/../x" ends where it really ends.
export function realPath(full, disk, followLast) {
  const todo = full.split("/").filter((x) => x && x !== ".").reverse();
  let at = "/";
  let links = 0;
  while (todo.length) {
    const name = todo.pop();
    if (name === "..") { at = path.dirname(at); continue; }
    const next = path.join(at, name);
    const target = todo.length || followLast ? disk.linkTarget(next) : null;
    if (target === null) { at = next; continue; }
    if ((links += 1) > 40) return null;
    if (target.startsWith("/")) at = "/";
    todo.push(...target.split("/").filter((x) => x && x !== ".").reverse());
  }
  return at;
}

const inside = (p, root) => p.startsWith(root === "/" ? "/" : `${root}/`);

// One command can name hundreds of files in the same build folder, and git takes a few milliseconds each time.
function ignored(folder, project, ctx) {
  const known = (ctx.known ??= new Map());
  if (!known.has(folder)) {
    if (known.size >= 200) return false; // the hook has a time limit: ask instead
    known.set(folder, ctx.disk.ignored(folder, project));
  }
  return known.get(folder);
}

// null = nothing of value can be lost; otherwise {text, full} for the question.
export function riskyTarget(target, cwd, ctx) {
  const { disk } = ctx;
  const shown = plain(target);
  if (target.includes(UNKNOWN)) return { unknown: true };
  if (target === "") return null;
  const parts = target.split("/");
  const at = parts.findIndex((p) => GLOB_MARK.test(p));
  const fixed = at < 0 ? target : parts.slice(0, at).join("/") || (target.startsWith("/") ? "/" : ".");
  const absolute = fixed.startsWith("/");
  if (!absolute && cwd === null) return { unknown: true };
  const full = absolute ? fixed : `${cwd}/${fixed}`;
  const risk = { shown, glob: at >= 0, full: path.normalize(full) };
  if (at >= 0) {
    const rest = parts.slice(at);
    // "*/x" can go through a link, and "{a,/etc}" or "*/.." can leave the folder in front.
    if (rest.length > 1 || rest[0].includes("..")) return risk;
  }
  const real = realPath(full, disk, at >= 0 || target.endsWith("/"));
  if (real === null) return risk;
  if (at < 0) risk.full = real; // name the place that is really meant, not a link to it
  const project = realPath(ctx.projectDir, disk, true) ?? ctx.projectDir;

  for (const root of ctx.tempRoots) {
    const temp = realPath(root.path, disk, true);
    // A project that itself lives in a temp folder is still a project.
    if (!temp || real === project || inside(real, project) || inside(project, real)) continue;
    if (inside(real, temp)) return null;
    if (real === temp && at >= 0 && (root.own || !/^[\uE001-\uE004]+$/.test(parts[at]))) return null;
  }
  if (inside(real, project)) {
    const steps = real.slice(project.length + 1).split("/");
    const build = steps.findIndex((s) => ctx.rules.buildFolders.includes(s));
    if (build >= 0 && ignored(path.join(project, ...steps.slice(0, build + 1)), project, ctx)) return null;
  }
  return risk;
}

// "the folder reports, and git does not have a copy of everything in it"
export function describeRisk(risks, ctx) {
  if (risks.some((r) => r.unknown)) return "deletes files, but which ones is only known when the command runs";
  if (risks.length === 1 && !risks[0].glob) {
    const [{ full }] = risks;
    const name = nameOf(full, ctx);
    if (!ctx.disk.exists(full)) return `deletes ${name}, which does not exist right now`;
    const folder = ctx.disk.isDir(full);
    const what = `deletes the ${folder ? "folder" : "file"} ${name}`;
    if (ctx.disk.gitHasCopy(full, path.dirname(full))) return `${what}. Git has a copy`;
    return folder ? `${what}, and git does not have a copy of everything in it` : `${what}, and git does not have a copy of this version`;
  }
  const names = risks.map((r) => (r.glob ? (r.shown === "*" ? "everything in this folder" : `everything that matches ${r.shown}`) : nameOf(r.full, ctx)));
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  const copied = risks.length <= 5 && risks.every((r) => !r.glob && ctx.disk.gitHasCopy(r.full, path.dirname(r.full)));
  return `deletes ${names.slice(0, 3).join(", ")}${more}. Git ${copied ? "has a copy of all of it" : "may not have a copy of all of it"}`;
}

function nameOf(full, ctx) {
  const project = realPath(ctx.projectDir, ctx.disk, true) ?? ctx.projectDir;
  if (full === project) return `${full} (the whole project)`;
  return inside(full, project) ? full.slice(project.length + 1) : full;
}
