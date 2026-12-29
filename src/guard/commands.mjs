// Walks through a parsed command and finds the first part the owner should be asked
// about. Returns {group, reason} or null. It never runs anything from the command.
import { posix as path } from "node:path";
import { judgeGit } from "./git.mjs";
import { curl, ghApi, wget } from "./http.mjs";
import { GLOBS, describeRisk, plain, riskyTarget } from "./paths.mjs";
import { LOGIN_FILE, LOGIN_HINT, LOGIN_TEXT, configDir, readsLogin } from "./logins.mjs";
import { UNKNOWN, Unclear, literal, parseShell } from "./shell.mjs";

const DELETERS = new Set(["rm", "rmdir", "unlink", "shred", "rimraf"]);
const PS_DELETERS = new Set(["remove-item", "ri", "rm", "del", "erase", "rd", "rmdir"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash", "fish"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const INTERPRETERS = new Set(["python", "python3", "node", "ruby", "perl", "php", "deno", "bun"]);
const DATABASES = new Set(["psql", "mysql", "mariadb", "sqlite3", "duckdb", "sqlcmd", "bq", "clickhouse-client", "supabase", "prisma", "wrangler"]);
const AUTO_TEXT = new Set(["start", "lane", "done", "skip", "back", "pause", "ask", "answer", "next", "status", "abandon"]);
const SQL = /\b(?:drop\s+(?:table|database|schema|view|column|index|type|function|role|user|policy|trigger|materialized)|truncate\s+["\w]+|delete\s+from)\b/i;
// Calls that delete, in the languages of INTERPRETERS. 2 = the path, when it is written out in full.
const CODE_DELETES = /(?:\b(?:rmtree|rmSync|rimraf|rm_rf|rm_r|remove_entry_secure|remove_tree|unlinkSync|rmdirSync|removedirs|unlink|rmdir|os\.remove|File\.delete)|\bfs\w{0,20}(?:\.promises)?\.rm|\brm(?=\s{0,9}\(.{0,200}\brecursive\b))\s{0,99}\(\s{0,99}(?:(['"])([^'"\\\n]{1,500})\1\s{0,99}[,)])?/g;
const PATH_BEFORE = /\bPath\(\s{0,9}(['"])([^'"\\\n]{1,500})\1\s{0,9}\)\.$/;
const LISTED = /(?:^|[^\w.-])(rm|rmdir|unlink|shred|rimraf|remove-item|del|git|gh|npm|curl|wget|psql|terraform|kubectl|supabase|vercel|fly|flyctl|docker|bq|gsutil|gcloud|aws|prisma|dropdb|wrangler|rsync|wsl|find|docker-compose|podman|tofu|redis-cli|rmtree|rmSync|gopilot)(?![\w.-])/i;

// Programs that start another program: which of their options take a value,
// and how many plain words come before the command.
const WRAPPERS = {
  sudo: { value: "-u -g -h -p -C -T -r -t -D -R --user --group --host --prompt --chdir", assign: true },
  doas: { value: "-u -C" },
  env: { value: "-u -C --unset --chdir", assign: true },
  timeout: { value: "-s -k --signal --kill-after", skip: 1 },
  nice: { value: "-n --adjustment" },
  ionice: { value: "-c -n -p --class --classdata" },
  nohup: {}, coproc: {}, setsid: {}, builtin: {}, busybox: {}, rtk: {}, caffeinate: {},
  stdbuf: { value: "-i -o -e" },
  time: { value: "-f -o" },
  command: { stop: ["-v", "-V"] },
  exec: { value: "-a" },
  xargs: { value: "-I -n -P -L -d -E -s -a --replace --max-args --max-procs --max-lines --delimiter --arg-file", list: true },
  parallel: { value: "-j --jobs -a --arg-file", list: true },
  "systemd-run": { value: "-p -u -M -H --property --unit --slice --machine --description" },
  strace: { value: "-e -o -p -s" },
  npx: { value: "-p --package" }, bunx: {}, uvx: { value: "--from" },
};
const LAUNCHERS = [ // "pnpm dlx vercel", "uv run psql"
  { cmd: ["pnpm", "yarn", "npm", "bun"], word: ["dlx", "exec", "x", "run", "run-script"], scripts: true },
  { cmd: ["uv", "poetry", "pipenv", "bundle"], word: ["run", "exec"] },
];
const BEHIND_DASHES = new Set(["dotenv", "doppler", "op", "mise", "direnv", "wsl"]); // "dotenv -- supabase db push"

// What starts or types a command in tmux, and which of its options take a value.
const TMUX_STARTS = Object.fromEntries([
  ["new new-session", "ceFfnstxy"], ["neww new-window", "ceFnt"], ["splitw split-window", "ceFlpt"],
  ["respawnp respawn-pane respawnw respawn-window", "cet"], ["run run-shell", "cdt"], ["popup display-popup", "bcdehSstTwxy"], ["send send-keys", "cNt"],
].flatMap(([names, valued]) => names.split(" ").map((n) => [n, valued])));
const PRINTERS = new Set(["echo", "printf"]);

const deletion = (reason) => ({ group: "deletion", reason });
const union = (a, b) => { const all = [...new Set([...a, ...b])]; return all.length > 4 ? [null] : all; };
// "vercel@latest", "/usr/bin/rm" and "@scope/tool@1.2" without what surrounds the name.
const bareName = (word) => word.replace(/^.*[/\\]/, "").replace(/^([^@]+)@.*$/, "$1").replace(/^(python|ruby|perl|php)[\d.]+$/, "$1");
const isDeleter = (word) => DELETERS.has(bareName(plain(word ?? "")));
const NPM_OPTIONS = "-C -w -F -p -c --prefix --dir --cwd --workspace --filter --package --call";

export function judgeCommand(text, ctx, { ps = false } = {}) {
  if (LOGIN_TEXT.test(text)) return LOGIN_FILE;
  try {
    return new Walk(ctx).text(text, { cwds: [ctx.cwd], ps });
  } catch (error) {
    // Text a shell would refuse, or that is nested absurdly deep: ask if a listed word is in it.
    if (!(error instanceof Unclear) && !(error instanceof RangeError)) throw error;
    if (LOGIN_HINT.test(text)) return LOGIN_FILE;
    const word = LISTED.exec(text)?.[1];
    return word ? deletion(`could not be read fully by Go-pilot, and "${word}" is in it. Look at it before you allow it`) : null;
  }
}

class Walk {
  constructor(ctx) {
    this.ctx = ctx;
    this.depth = 0;
  }

  // Text for a shell. A new shell knows no variables; eval and trap know those of `from`.
  text(text, { cwds, ps = false, remote = false, from = null }) {
    if ((this.depth += 1) > 8) throw new Unclear("nested too deeply");
    const items = parseShell(text, { ps });
    const counts = new Map(from?.counts);
    countAssignments(items, counts);
    const found = this.items(items, { cwds, ps, remote, counts, scope: { vars: new Map(), up: from?.scope ?? null }, strict: false, moved: from?.moved });
    this.depth -= 1;
    return found;
  }

  items(items, st) {
    const blocks = [];
    let pipe = [];
    let last = null;
    let here = st.cwds;
    let chain = { first: true, start: st.cwds, before: st.cwds, names: [] };
    // After "a && b;" it is not known whether b ran.
    const endChain = (sure) => {
      if (!sure && !st.strict) {
        st.cwds = union(chain.before, st.cwds);
        for (const name of chain.names) st.scope.vars.set(name, null);
      }
      chain = { first: true, start: st.cwds, before: st.cwds, names: [] };
    };
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.k === "sep") {
        // Parts of a pipe, and what runs in the background, have a shell of their own.
        if (item.op === "&") {
          st.cwds = chain.start;
          for (const name of chain.names) st.scope.vars.set(name, null);
        } else if (item.op === "|" || pipe.length) st.cwds = here;
        // Only a command that makes text of its own is worth keeping: "echo x | tee log | bash".
        if (item.op !== "|") pipe = [];
        else if (last && (!pipe.length || last.here.length || PRINTERS.has(literal(last.words[0] ?? [])))) pipe = [last];
        if (item.op === "||") endChain(["exit", "return"].includes(literal(items[i + 1]?.words?.[0] ?? [{}])));
        else if (item.op === ";" || item.op === "&") endChain(false);
        if (item.op !== "|") here = st.cwds;
        last = null;
      } else if (item.k === "open") {
        endChain(false);
        blocks.push({ op: item.op, cwds: st.cwds });
        st.scope = { vars: new Map(), up: st.scope };
        here = st.cwds;
      } else if (item.k === "close") {
        endChain(false);
        const block = blocks.pop();
        if (block) {
          const { vars, up } = st.scope;
          st.scope = up;
          // The block may not have run, or ran in its own shell.
          if (block.op !== "(") for (const name of vars.keys()) up.vars.set(name, null);
          st.cwds = block.op === "(" ? block.cwds : union(block.cwds, st.cwds);
        }
        chain.start = chain.before = here = st.cwds;
      } else {
        const found = this.command(item, st, pipe, chain);
        if (found) return found;
        last = item;
        chain.first = false;
      }
    }
    return null;
  }

  command(item, st, pipe, chain) {
    for (const word of [...item.words, ...item.here]) {
      for (const part of word) {
        const found = part.cmds && this.items(part.cmds, { ...st, scope: { vars: new Map(), up: st.scope } });
        if (found) return found;
      }
    }
    const files = item.files.map((w) => plain(this.expand(w, st)));
    if (files.length && !st.remote && readsLogin("<", files, st.cwds, this.ctx)) return LOGIN_FILE;
    if (!item.words.length) return null;
    let words = item.words;
    const declares = ["export", "declare", "local", "readonly", "typeset"].includes(literal(words[0]));
    let at = declares ? 1 : 0;
    const values = [];
    for (; at < words.length; at += 1) {
      const name = /^([A-Za-z_]\w*)(\+?)=/.exec(typeof words[at][0] === "string" ? words[at][0] : "");
      if (!name) break;
      values.push([name[1], name[2] ? null : this.value([words[at][0].slice(name[0].length), ...words[at].slice(1)], st)]);
    }
    if (at === words.length) {
      for (const [name, value] of values) {
        st.scope.vars.set(name, st.counts.get(name) > 1 || pipe.length ? null : value);
        if (!chain.first) chain.names.push(name);
      }
      return null;
    }
    if (declares) return null;
    words = words.slice(at);
    if (st.ps && words.length > 2 && literal(words[1]) === "=") words = words.slice(2); // $x = Remove-Item y

    const args = words.map((w) => this.expand(w, st));
    if (!["test", "[", "[["].includes(plain(args[0])) && words.some((w) => w.some((p) => (p.name ?? p.maybe) === "CLAUDE_CODE_OAUTH_TOKEN"))) return LOGIN_FILE;
    if (args[0].includes(UNKNOWN)) {
      const inner = words[0].flatMap((p) => p.cmds ?? []).flatMap((x) => x.words ?? []);
      if (inner.some((w) => isDeleter(literal(w)))) return deletion("deletes files, but which ones is only known when the command runs");
    }
    const feed = [...item.here.map((w) => this.expand(w, st)), ...pipe.flatMap((c) => this.printed(c, st))].map(plain);
    return this.run(args, st, { feed, chain });
  }

  // What "echo text |" or "cat <<END |" hands to the next command.
  printed(cmd, st) {
    const [name, ...rest] = cmd.words.map((w) => plain(this.expand(w, st)));
    if (name === "echo" || name === "printf") return [rest.join(" ").replace(/\\n/g, "\n")];
    return cmd.here.map((w) => this.expand(w, st));
  }

  lookup(name, st) {
    if (name === "~" || name === "HOME") return { text: this.ctx.home };
    for (let scope = st.scope; scope; scope = scope.up) if (scope.vars.has(name)) return scope.vars.get(name);
    if (name === "PWD" && st.cwds.length === 1 && st.cwds[0]) return { text: st.cwds[0] };
    if (name === "CLAUDE_CONFIG_DIR" && !st.counts.has(name)) return { text: configDir(this.ctx) };
    if (name === "TMPDIR" && !st.counts.has(name) && this.ctx.env.TMPDIR) return { text: this.ctx.env.TMPDIR };
    return null;
  }

  // The value of NAME=..., or null when it is only known at run time.
  value(parts, st) {
    if (parts[0] === "") parts = parts.slice(1);
    const cmd = parts.length === 1 && parts[0].cmds?.length === 1 ? parts[0].cmds[0] : null;
    const name = cmd?.words?.length ? literal(cmd.words[0]) : null;
    if (name === "pwd") return this.lookup("PWD", st);
    if (name === "mktemp") {
      const rest = cmd.words.slice(1).map((w) => this.expand(w, st));
      if (rest.some((w) => /^(-p|--tmpdir)/.test(w))) return null;
      const template = rest.find((w) => !w.startsWith("-"));
      if (template && !rest.some((w) => /^-\w*t/.test(w))) {
        return template.includes(UNKNOWN) || !template.startsWith("/") ? null : { text: template, fragile: true };
      }
      return { text: `${this.ctx.env.TMPDIR ?? "/tmp"}/mktemp-result`, fragile: true };
    }
    const text = parts.length ? this.expand(parts, st) : "";
    return text.includes(UNKNOWN) ? null : { text: plain(text).replace(/^~(?=\/|$)/, this.ctx.home) };
  }

  expand(word, st) {
    let out = "";
    let fragile = false;
    for (const part of word) {
      if (typeof part === "string") out += part;
      else if (part.glob) out += GLOBS[part.glob];
      else if (part.name) {
        const value = this.lookup(part.name, st);
        fragile ||= Boolean(value?.fragile);
        out += value === null || (!part.quoted && part.name !== "~" && /[\s*?[]/.test(value.text)) ? UNKNOWN : value.text;
      } else out += part.maybe === "CLAUDE_CONFIG_DIR" ? configDir(this.ctx) : UNKNOWN; // "${CLAUDE_CONFIG_DIR:-...}"
    }
    if (fragile && /[\uE001-\uE004]/.test(out)) return UNKNOWN; // if mktemp failed, "$T"/* is /*
    if (word[0]?.name === "~" && typeof word[1] === "string" && !word[1].startsWith("/")) return UNKNOWN; // ~someone
    return out;
  }

  run(args, st, io, level = 0) {
    if (level > 20) throw new Unclear("nested too deeply");
    if (!args.length) return null;
    const again = (rest, ioMore = {}, stMore = {}) => this.run(rest, { ...st, ...stMore }, { ...io, ...ioMore }, level + 1);
    const shell = (text, more = {}) => this.text(plain(text), { remote: st.remote, ...more, cwds: more.cwds ?? st.cwds });
    if (args[0] === "--") return again(args.slice(1));
    const command = plain(args[0]);
    let name = bareName(command).replace(/\.exe$/i, "");
    if (st.ps || /\.exe$/i.test(command)) name = name.toLowerCase();
    const rest = args.slice(1);
    const words = rest.map(plain);

    if (!st.remote && !Object.hasOwn(WRAPPERS, name) && !SHELLS.has(name) && readsLogin(name, words, st.cwds, this.ctx)) return LOGIN_FILE;
    if (name === "cd" || name === "pushd") return this.cd(rest, st, io.chain);
    if (name === "popd") { st.cwds = [null]; return null; }
    if (name === "set") { if (words.some((w) => /^-[a-z]*e/.test(w))) st.strict = true; return null; }
    if (name === "source" || name === "." || (name === "printf" && words[0] === "-v")) { // may change any variable
      for (let scope = st.scope; scope; scope = scope.up) for (const key of scope.vars.keys()) scope.vars.set(key, null);
      return null;
    }
    if (["read", "mapfile", "readarray", "unset", "getopts"].includes(name)) { for (const w of words) st.scope.vars.set(w, null); return null; }

    if (st.ps && PS_DELETERS.has(name)) {
      const what = words.filter((w) => !/^[-/]/.test(w)).slice(0, 3).join(", ").replaceAll(UNKNOWN, "...");
      return deletion(`deletes ${what || "files"} on Windows`);
    }
    if (DELETERS.has(name)) return this.remove(name, rest, st, io);
    if (name === "find") return this.find(rest, st, again);
    if (name === "git") return judgeGit(rest, st, io, this.ctx);
    if (name === "curl") return curl(rest);
    if (name === "wget") return wget(rest);
    if (name === "gh" && words[0] === "api") return ghApi(rest.slice(1));

    if (name === "eval" || (st.ps && (name === "iex" || name === "invoke-expression"))) return shell(rest.join(" "), { ps: st.ps, from: st });
    if (name === "trap") return words.length > 1 && !words[0].startsWith("-") ? shell(rest[0], { from: st }) : null;
    if (SHELLS.has(name)) {
      let at = words.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w));
      if (at < 0) return words.includes("-s") || !words.some((w) => !w.startsWith("-")) ? this.fed(io, shell) : null;
      do at += /o$/.test(words[at]) ? 2 : 1; while (/^[-+]/.test(words[at] ?? ""));
      return at < rest.length ? shell(rest[at]) : null;
    }
    if (name === "su") { const at = words.indexOf("-c"); return at >= 0 && at + 1 < rest.length ? shell(rest[at + 1]) : null; }
    if (name === "script") return this.script(rest, words, again, shell);
    if (name === "tmux") return this.tmux(rest, words, again, shell);
    if (name === "screen") return again(rest.slice(skipOptions(words, "cehpStTX")));
    if (POWERSHELLS.has(name)) return this.powershell(rest, words, io, shell);
    if (name === "cmd") {
      const at = words.findIndex((w) => /^\/{1,2}[ck]$/i.test(w));
      return at >= 0 ? shell(rest.slice(at + 1).join(" "), { ps: true }) : null;
    }
    if (name === "ssh") {
      const at = afterOptions(words, "-B -b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w") + 1;
      const far = { cwds: [null], remote: true };
      const found = at < rest.length ? shell(rest.slice(at).join(" "), far) : null;
      return found ?? (at >= rest.length || SHELLS.has(path.basename(words[at])) ? this.fed(io, (t) => shell(t, far)) : null);
    }
    if (name === "herdr") { // herdr pane run <pane> <command>
      const at = words.indexOf("run");
      if (at > 0 && words[at - 1] === "pane") return shell(rest.slice(at + 2).join(" "), { cwds: [null] });
    }
    if (name === "watch") return shell(rest.slice(afterOptions(words, "-n --interval")).join(" "));
    if (name === "flock") {
      const at = afterOptions(words, "-w -E --timeout --conflict-exit-code") + 1;
      return words[at] === "-c" ? shell(rest[at + 1] ?? "") : again(rest.slice(at));
    }
    if (["docker", "podman", "kubectl", "docker-compose"].includes(name)) {
      const at = words.findIndex((w) => w === "exec" || w === "run");
      const start = at < 0 ? -1 : words.findIndex((w, i) => i > at + 1 && (isDeleter(w) || SHELLS.has(path.basename(w)) || DATABASES.has(w) || INTERPRETERS.has(bareName(w)) || w === "find"));
      if (start > 0) return again(rest.slice(start), {}, { cwds: [null], remote: true });
    }
    // Go-pilot's own "check" and "drive" run a command, one word of theirs as a whole
    // command line. What the other words of auto.mjs get is text, not code.
    const own = name === "node" ? afterOptions(words, "") : -1;
    const loads = words.slice(0, Math.max(own, 0)).some((w) => /^(?:-[a-zA-Z]*[epr]|--(?:eval|print|require|import|loader|experimental-loader))(?:$|=)/.test(w));
    if (own >= 0 && !loads && /(^|\/)auto\.mjs$/.test(words[own] ?? "")) {
      const word = words[own + 1], dashes = words.indexOf("--", own), first = own + 2;
      if (word === "check" || word === "drive") {
        const at = word === "drive" ? (dashes < 0 ? words.length : dashes + 1)
          : words[first] === "--drop" ? words.length : first + (words[first] === "--" ? 1 : 0);
        return at === words.length - 1 ? shell(rest[at]) : again(rest.slice(at));
      }
      if (AUTO_TEXT.has(word)) return null;
    }

    const wrapper = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : null;
    if (wrapper) {
      let at = 0;
      for (; at < words.length; at += 1) {
        const w = words[at];
        if (wrapper.stop?.includes(w)) return null;
        if (name === "env" && /^(-S|--split-string)/.test(w)) return shell(rest.slice(at).join(" ").replace(/^(-S|--split-string=?)/, ""));
        if (name === "npx" && /^(-c|--call)$/.test(w)) return shell(rest[at + 1] ?? "");
        if (w === "--") { at += 1; break; }
        if (w.startsWith("-") && w !== "-") { if (wrapper.value?.split(" ").includes(w)) at += 1; } else if (!(wrapper.assign && /^[A-Za-z_]\w*=/.test(w))) break;
      }
      return again(rest.slice(at + (wrapper.skip ?? 0)), wrapper.list ? { list: true } : {});
    }
    const launcher = LAUNCHERS.find((l) => l.cmd.includes(name));
    if (launcher) {
      const first = afterOptions(words, NPM_OPTIONS);
      const next = first + 1 + afterOptions(words.slice(first + 1), NPM_OPTIONS);
      const starts = launcher.word.includes(words[first]);
      const script = /^run(-script)?$/.test(words[first]) ? words[next] : name === "npm" ? null : words[first];
      if (launcher.scripts && this.ctx.rules.liveScripts.some((s) => script?.startsWith(s)) && !words.includes("--dry-run")) {
        return { group: "production", reason: `runs the project's script "${script.slice(0, 40).replaceAll(UNKNOWN, "...")}", which may change what is live` };
      }
      if (starts) {
        const call = words.slice(first, next).findIndex((w) => w === "-c" || w === "--call");
        return call < 0 ? again(rest.slice(next)) : shell(rest[first + call + 1] ?? "");
      }
      // "yarn prisma migrate reset" runs a tool of the project, "yarn rm lodash" only removes a package.
      if ((name === "yarn" || name === "pnpm") && first < words.length && !DELETERS.has(words[first])) {
        const found = again(rest.slice(first));
        if (found) return found;
      }
    }
    if (BEHIND_DASHES.has(name) && words.includes("--")) return again(rest.slice(words.indexOf("--") + 1));

    if ((DATABASES.has(name) || INTERPRETERS.has(name)) && SQL.test([...words, ...io.feed].join("\n"))) {
      return deletion("deletes data from a database (DROP, TRUNCATE or DELETE)");
    }
    if (INTERPRETERS.has(name) && (io.feed.length || words.some((w) => /^(?:-[a-zA-Z]{0,3}[cep]|--eval|--print)(?:$|\W)/.test(w) || /^-[ce]./.test(w)))) {
      const code = [...words, ...io.feed].join("\n");
      if (LOGIN_HINT.test(code) && /settings|credentials/.test(code)) return LOGIN_FILE;
      const found = this.code(code, st);
      if (found) return found;
    }
    const flagged = (flags) => words.some((w) => flags.some((f) => w === f || w.startsWith(`${f}=`)));
    const rule = this.ctx.rules.commands.find((r) => r.cmd.split("|").includes(name) && hasWords(r.valued ? without(words, r.valued) : words, r.words)
      && (!r.anywhere || words.some((w) => r.anywhere.includes(w))) && (!r.mentions || words.some((w) => w.includes(r.mentions)))
      && (!r.flags || flagged(r.flags)) && !(r.unless && flagged(r.unless)));
    return rule && !words.includes("--help") ? { group: rule.group, reason: rule.says } : null;
  }

  // script -qc 'command' log, or on macOS: script -q log command
  script(rest, words, again, shell) {
    for (let i = 0; i < words.length; i += 1) {
      if (words[i].startsWith("--command=")) return shell(rest[i].slice("--command=".length));
      if (words[i] === "--command" || /^-[aefqr]*c$/.test(words[i])) return shell(rest[i + 1] ?? "");
    }
    return again(rest.slice(skipOptions(words, "EIOBTmot") + 1));
  }

  // "tmux new -d 'command'", "tmux send-keys -t x 'command' Enter"; ";" separates tmux commands.
  tmux(rest, words, again, shell) {
    let from = skipOptions(words, "cfLST");
    while (from < words.length) {
      const semi = words.indexOf(";", from);
      const end = semi < 0 ? words.length : semi;
      const valued = TMUX_STARTS[words[from]];
      if (valued !== undefined) {
        const at = from + 1 + skipOptions(words.slice(from + 1, end), valued);
        const typed = rest.slice(at, end).filter((w) => !/^(?:Enter|KPEnter|C-[a-z])$/.test(w));
        const found = typed.length ? shell(typed.join(" "), { cwds: words.slice(from, at).some((w) => /^-[a-zA-Z]*c/.test(w)) ? [null] : undefined }) : null;
        if (found) return found;
      }
      from = end + 1;
    }
    return null;
  }

  // Code in another language. A path that is written out in full is judged like "rm path".
  code(code, st) {
    const paths = new Set();
    let unclear = false;
    for (const call of code.matchAll(CODE_DELETES)) {
      const target = call[2] ?? PATH_BEFORE.exec(code.slice(Math.max(0, call.index - 540), call.index))?.[2];
      if (target) paths.add(target);
      if (!target || paths.size > 100) { unclear = true; break; }
    }
    if (unclear || (paths.size && (st.remote || code.includes("chdir")))) return deletion("runs a piece of code that deletes files or folders. Go-pilot cannot tell which ones");
    const risks = this.risks([...paths], st);
    return risks.length ? deletion(describeRisk(risks, this.ctx)) : null;
  }

  // Commands that arrive on standard input.
  fed(io, shell) {
    for (const text of io.feed) {
      const found = shell(text);
      if (found) return found;
    }
    return null;
  }

  powershell(rest, words, io, shell) {
    if (words.some((w) => /^-e(nc|c|ncodedcommand)?$/i.test(w))) return deletion("runs a hidden (encoded) PowerShell command that Go-pilot cannot read");
    let at = 0;
    for (; at < words.length && words[at].startsWith("-") && words[at] !== "-"; at += 1) {
      if (/^-c/i.test(words[at])) { at += 1; break; }
      if (/^-f/i.test(words[at])) return null; // a script file
      if (/^-(ex|ep|w|v|o|inp|config)/i.test(words[at])) at += 1;
    }
    if (at >= words.length || words[at] === "-") return this.fed(io, (t) => shell(t, { ps: true }));
    return shell(rest.slice(at).join(" "), { ps: true });
  }

  cd(rest, st, chain) {
    const to = rest.find((w) => !/^-[LPe]*$/.test(w)) ?? (rest.includes("-") ? UNKNOWN : this.ctx.home);
    const next = union([], st.cwds.map((cwd) => (/[\uE000-\uE004]/.test(to) || (cwd === null && !to.startsWith("/")) ? null : path.resolve(cwd ?? "/", to))));
    // Going to a folder that is there always works, so the old folder no longer counts.
    if (chain.first && next.every((d) => d !== null && this.ctx.disk.isDir(d))) chain.before = next;
    st.cwds = next;
    return null;
  }

  risks(targets, st) {
    const risks = [];
    for (const target of targets) {
      for (const cwd of st.cwds) {
        const risk = riskyTarget(target, cwd, this.ctx);
        if (risk) { risks.push(risk); break; }
      }
      if (risks.length > 20) break;
    }
    return risks;
  }

  remove(name, rest, st, io) {
    if (io.list) return deletion("deletes files from a list that another command makes, so which ones is not known yet");
    const targets = [];
    let options = true;
    for (let i = 0; i < rest.length; i += 1) {
      const word = plain(rest[i]);
      if (!options || !word.startsWith("-") || word.length === 1) targets.push(rest[i]);
      else if (word === "--") options = false;
      else if (word === "--help" || word === "--version") return null;
      else if (name === "shred" && /^-[ns]$/.test(word)) i += 1;
    }
    if (!targets.length) return null;
    if (st.remote) return deletion(`deletes ${targets.map(plain).slice(0, 3).join(", ").replaceAll(UNKNOWN, "...")} on another machine or inside a container`);
    const risks = this.risks(targets, st);
    return risks.length ? deletion(describeRisk(risks, this.ctx)) : null;
  }

  find(rest, st, again) {
    const words = rest.map(plain);
    let at = 0;
    while (/^-[HLPO]/.test(words[at] ?? "")) at += 1;
    const starts = [];
    for (; at < words.length && !/^[-(!]/.test(words[at]); at += 1) starts.push(rest[at]);
    const followsLinks = words.some((w) => w === "-L" || w === "-follow" || w === "-files0-from");
    const removes = () => {
      const within = (starts.length ? starts : ["."]).map((s) => `${s.replace(/\/+$/, "")}/${GLOBS["*"]}`);
      if (!st.remote && !followsLinks && !this.risks(within, st).length) return null;
      const where = starts.map(plain).join(", ").replaceAll(UNKNOWN, "...");
      return deletion(`deletes every file that the search finds in ${!where || where === "." ? "this folder" : where}`);
    };
    for (; at < words.length; at += 1) {
      if (words[at] === "-delete") { const found = removes(); if (found) return found; }
      if (!/^-(exec|execdir|ok|okdir)$/.test(words[at])) continue;
      let end = at + 1;
      while (end < words.length && words[end] !== ";" && !(words[end] === "+" && words[end - 1] === "{}")) end += 1;
      const inner = rest.slice(at + 1, end);
      const found = isDeleter(inner[0])
        ? removes() ?? again(inner.filter((w) => !plain(w).includes("{}")))
        : again(inner.map((w) => (plain(w).includes("{}") ? UNKNOWN : w)), {}, { cwds: [null] });
      if (found) return found;
      at = end;
    }
    return null;
  }
}

function countAssignments(items, counts) {
  for (const item of items) {
    if (item.k !== "cmd") continue;
    for (const word of [...item.words, ...item.here]) {
      const name = typeof word[0] === "string" && /^([A-Za-z_]\w*)\+?=/.exec(word[0])?.[1];
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
      for (const part of word) if (part.cmds) countAssignments(part.cmds, counts);
    }
    if (item.words.length > 1 && literal(item.words[0]) === "for") counts.set(literal(item.words[1]), 2);
  }
}

function afterOptions(words, valued) {
  let at = 0;
  while (words[at]?.startsWith("-")) at += valued.split(" ").includes(words[at]) ? 2 : 1;
  return at;
}

// Where the options end; `valued` are the letters whose value may be the next word ("-ds name").
function skipOptions(words, valued) {
  let at = 0;
  while (/^-./.test(words[at] ?? "")) {
    if (words[at] === "--") return at + 1;
    const letter = words[at].startsWith("--") ? -1 : [...words[at]].findIndex((l) => valued.includes(l));
    at += letter > 0 && letter === words[at].length - 1 ? 2 : 1;
  }
  return Math.min(at, words.length);
}

const without = (words, valued) => words.filter((w, i) => !valued.includes(w) && !valued.includes(words[i - 1]));

// True when the plain words start with `wanted`. A word right after an option may be that option's value.
export function hasWords(words, wanted) {
  let found = 0;
  for (let i = 0; i < words.length && found < wanted.length; i += 1) {
    if (words[i].startsWith("-")) continue;
    if (wanted[found].split("|").some((x) => (x.endsWith("*") ? words[i].startsWith(x.slice(0, -1)) : x === words[i]))) found += 1;
    else if (!(i > 0 && words[i - 1].startsWith("-") && !words[i - 1].includes("="))) return false;
  }
  return found === wanted.length;
}
