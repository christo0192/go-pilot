// Turns what the owner typed or pasted into a Linux folder.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const WINDOWS = /^(?:[A-Za-z]:(?:[\\/]|$)|\\\\)/;

function wslpath(path) {
  const run = spawnSync("wslpath", ["-u", path], { encoding: "utf8", timeout: 5000 });
  return run.status === 0 ? run.stdout.replace(/\r?\n$/, "") : null;
}

export function toFolder(typed, { convert = wslpath, windows = process.platform === "win32", cwd = process.cwd() } = {}) {
  let path = String(typed).trim();
  // "Copy as path" in Windows Explorer adds quotes.
  const quoted = path.match(/^(["'])(.*)\1$/s);
  if (quoted) path = quoted[2];
  if (!path) return null;
  if (path === "~" || path.startsWith("~/")) return join(process.env.HOME || homedir(), path.slice(1));
  if (!windows && WINDOWS.test(path)) {
    const converted = convert(path);
    if (converted) return converted;
    const drive = path.match(/^([A-Za-z]):[\\/]?(.*)$/s);
    return drive ? join("/mnt", drive[1].toLowerCase(), drive[2].replaceAll("\\", "/")) : null;
  }
  return resolve(cwd, path);
}

export function isFolder(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
