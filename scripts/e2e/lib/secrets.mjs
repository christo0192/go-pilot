// Dummy tokens and a made-up address, and the search for them. They are built at run time and never written to the repo,
// to this harness's own files, or to a command line.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, lstatSync } from "node:fs";
import { join, sep } from "node:path";

const seed = process.env.E2E_SEED ?? process.env.GITHUB_RUN_ID ?? "local";
const digest = (text) => createHash("sha256").update(`${seed}:${text}`).digest("hex");
export const tokenFor = (account) => [["sk", "ant", "oat01"].join("-"), "dummy", digest(account).slice(0, 40)].join("-");
export const addressFor = (account) => `planted.${digest(`mail:${account}`).slice(0, 10)}@${["example", "invalid"].join(".")}`;

// Every regular file under the roots, except inside `allowed`, that contains one of the words. Names the word's label, not the word.
export function searchFiles(roots, words, allowed = [], skip = () => false) {
  const hits = [], around = [], counts = { files: 0, unreadable: 0 }, needles = words.map(({ label, text }) => ({ label, bytes: Buffer.from(text) }));
  const inside = (path) => allowed.some((dir) => path === dir || path.startsWith(dir + sep));
  const visit = (path) => {
    if (inside(path) || skip(path)) return;
    let info; try { info = lstatSync(path); } catch { return; }
    if (info.isDirectory()) { let names = []; try { names = readdirSync(path); } catch { counts.unreadable++; } names.forEach((n) => visit(join(path, n))); return; }
    if (!info.isFile() || info.size > 400 << 20) return;
    let data; try { data = readFileSync(path); } catch { counts.unreadable++; return; }
    counts.files++;
    for (const n of needles) {
      const at = data.indexOf(n.bytes);
      if (at < 0) continue;
      hits.push(`${n.label} in ${path}`);
      let text = data.subarray(Math.max(0, at - 300), at + 200).toString("utf8");
      for (const w of words) text = text.replaceAll(w.text, `<${w.label}>`);
      around.push(`${path}\n    ${text.replace(/\s+/g, " ")}`);
    }
  };
  roots.filter((r) => existsSync(r)).forEach(visit);
  return { hits, around, ...counts };
}

// Names, sizes and content of a folder as one list; two equal lists mean byte-identical folders.
export function folderPrint(dir) {
  const list = [];
  const visit = (path, name) => {
    const info = lstatSync(path);
    if (info.isDirectory()) { list.push(`${name}/`); readdirSync(path).sort().forEach((n) => visit(join(path, n), `${name}/${n}`)); }
    else list.push(`${name} ${info.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "link"}`);
  };
  if (existsSync(dir)) visit(dir, ".");
  return list;
}
export function changes(before, after) {
  return [...after.filter((l) => !before.includes(l)).map((l) => `now ${l}`), ...before.filter((l) => !after.includes(l)).map((l) => `was ${l}`)];
}
