// git commands that lose work, or that reach a live branch.
import { posix as path } from "node:path";
import { plain } from "./paths.mjs";
import { UNKNOWN } from "./shell.mjs";

const deletion = (reason) => ({ group: "deletion", reason });
const production = (reason) => ({ group: "production", reason });
const FORCED = "pushes with force, which can overwrite work of other people on the server";
const TAGS = "sends version tags to the server, which often starts a release";

// st.cwds = the folders the command may run in; st.moved = the branch was changed earlier in the command.
export function judgeGit(rest, st, io, ctx) {
  let words = rest.map(plain);
  let cwds = st.cwds;
  let at = 0;
  while (words[at]?.startsWith("-")) {
    if (words[at] === "-C") {
      const to = words[at + 1] ?? "";
      cwds = cwds.map((c) => (to.includes(UNKNOWN) || (c === null && !to.startsWith("/")) ? null : path.resolve(c ?? "/", to)));
    }
    if (/^(--git-dir|--work-tree)/.test(words[at])) cwds = [null];
    at += /^(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix)$/.test(words[at]) ? 2 : 1;
  }
  const sub = words[at];
  words = words.slice(at + 1);
  const stop = words.indexOf("--");
  const options = stop < 0 ? words : words.slice(0, stop);
  const paths = stop < 0 ? [] : words.slice(stop + 1);
  const has = (...names) => options.some((w) => names.includes(w));
  const short = (letters) => options.some((w) => /^-[A-Za-z]+$/.test(w) && [...letters].some((l) => w.includes(l)));
  const names = options.filter((w) => !w.startsWith("-"));
  if (has("--help", "-h")) return null;
  const say = (list) => (!list.length || list[0] === "." ? "this folder" : list.slice(0, 3).join(", ") + (list.length > 3 ? " and more" : "")).replaceAll(UNKNOWN, "...");
  const throwsAway = (list) => deletion(`throws away the changes in ${say(list)} that are not committed yet`);
  const isFile = (n) => n === "." || (!n.includes(UNKNOWN) && n.length < 4096 && cwds.some((c) => c !== null && ctx.disk.exists(path.resolve(c, n))));

  if (["checkout", "switch", "symbolic-ref"].includes(sub) || (sub === "branch" && short("mM"))) st.moved = true;
  switch (sub) {
    case "clean":
      return short("n") || has("--dry-run") ? null : deletion("deletes all files in this project that git does not track. Git has no copy of them");
    case "reset":
      return has("--hard") ? deletion("throws away every change that is not committed yet, and may take back commits") : null;
    case "checkout": {
      if (short("bB") || has("--orphan", "--track", "-t")) return null;
      if (has("--force") || short("f")) return deletion("switches branch and throws away every change that is not committed yet");
      const lost = paths.length ? paths : names.length > 1 ? names.slice(1) : names.filter(isFile);
      return lost.length ? throwsAway(lost) : null;
    }
    case "switch":
      return has("--discard-changes", "--force") || short("f") ? deletion("switches branch and throws away every change that is not committed yet") : null;
    case "restore":
      return (has("--staged") || short("S")) && !has("--worktree") && !short("W") ? null : throwsAway([...names, ...paths]);
    case "rm":
      return !(short("r") || has("--recursive")) || has("--cached", "--dry-run") || short("n") ? null
        : deletion(`deletes ${say([...names, ...paths])} and everything in it. Git only keeps what was committed`);
    case "stash":
      if (names[0] === "clear") return deletion("deletes all work that was put aside with git stash");
      return names[0] === "drop" ? deletion("deletes work that was put aside with git stash") : null;
    case "worktree":
      return names[0] === "remove" ? deletion(`deletes the work folder ${say(names.slice(1))}`) : null;
    case "branch":
      return short("D") || ((short("d") || has("--delete")) && (short("f") || has("--force")))
        ? deletion(`deletes the branch ${say(names)}, even if its work is not merged anywhere`) : null;
    case "push":
      return push(options, [...names, ...paths], cwds, st, io, ctx);
    default:
      return null;
  }
}

function push(options, names, cwds, st, io, ctx) {
  if (options.some((w) => w === "--dry-run" || w === "-n")) return null;
  if (options.some((w) => w.startsWith("--force") || w === "--mirror" || /^-[a-z]*f/.test(w))) return production(FORCED);
  if (options.some((w) => w === "--delete" || w === "--prune" || /^-[a-z]*d/.test(w))) return production("deletes a branch on the server");
  if (options.includes("--all") || options.includes("--branches")) return production("sends all branches to the server, the live branch too");
  if (options.includes("--tags") || options.includes("--follow-tags")) return production(TAGS);
  if (io.list) return production("pushes branches from a list that another command makes");
  const valued = new Set(options.filter((_, i) => /^(-o|--push-option|--receive-pack|--repo)$/.test(options[i - 1] ?? "")));
  const refs = names.filter((n) => !valued.has(n)).slice(1);
  const targets = [];
  for (const ref of refs) {
    if (ref.startsWith("+")) return production(FORCED);
    if (ref.startsWith(":")) return production("deletes a branch on the server");
    const to = ref.slice(ref.lastIndexOf(":") + 1).replace(/^refs\/heads\//, "");
    if (/^(?:refs\/tags\/|tag$|v?\d+\.\d)/.test(to)) return production(TAGS);
    if (to.includes(UNKNOWN)) return production("pushes to a branch that is only known when the command runs");
    targets.push(to === "HEAD" || to === "@" ? null : to);
  }
  if (!refs.length || targets.includes(null)) {
    if (st.moved) return production("changes the branch and then pushes it, so it may reach the live branch");
    for (const cwd of cwds) {
      const branches = cwd === null ? null : ctx.disk.pushBranches(cwd);
      if (!branches) return production("pushes, but Go-pilot cannot tell to which branch");
      targets.push(...branches);
    }
  }
  const hit = targets.find((t) => ctx.rules.protectedBranches.includes(t));
  return hit ? production(`sends the commits to ${hit}, the branch that others or an automatic deploy may use`) : null;
}
