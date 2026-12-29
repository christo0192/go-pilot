// Reads a shell command the way a shell would, without running it.
//
// parseShell(text, {ps}) -> [item], in order:
//   {k:"cmd", words:[word], here:[word]}   here = text fed to it with << or <<<
//   {k:"sep", op}      ;  &&  ||  |  &
//   {k:"open", op} / {k:"close", op}     ( { if while ... and their ends
// A word is a list of parts:
//   "text" | {glob:"*"} | {name:"VAR", quoted} | {cmds:[item], quoted} | {unknown:true}
//
// One pass, no backtracking, no regular expression over the whole text, so the
// time grows in step with the length. Text a shell would refuse throws Unclear.

export class Unclear extends Error {}

export const UNKNOWN = "\uE000"; // stands for text that is only known when the command runs
const MAX_DEPTH = 60;
const OPENERS = new Set(["if", "while", "until", "for", "case", "select", "{"]);
const CLOSERS = new Set(["fi", "done", "esac", "}"]);
const MIDDLES = new Set(["then", "else", "elif", "do"]);
const isName = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);
const isSpace = (c) => c === " " || c === "\t" || c === "\r";

export function parseShell(text, { ps = false } = {}) {
  const parser = new Parser(text, ps);
  const items = parser.list(null, 0);
  if (parser.i < text.length) throw new Unclear("unmatched )");
  return items;
}

// The word as plain text, or null when a part is only known at run time.
export const literal = (word) => (word.every((p) => typeof p === "string") ? word.join("") : null);

class Parser {
  constructor(text, ps) {
    this.s = text;
    this.i = 0;
    this.ps = ps;
    this.pending = []; // here-documents whose text starts on the next line
  }

  deeper(depth) {
    if (depth >= MAX_DEPTH) throw new Unclear("nested too deeply");
    return depth + 1;
  }

  // Commands up to `end` (")" or "`"), or to the end of the text.
  list(end, depth) {
    const items = [];
    let cmd = null;
    let cases = 0;
    const command = () => (cmd ??= { k: "cmd", words: [], here: [], files: [] });
    const finish = () => { if (cmd) items.push(cmd); cmd = null; };
    const sep = (op, size) => { finish(); items.push({ k: "sep", op }); this.i += size; };

    while (this.i < this.s.length) {
      const c = this.s[this.i];
      const next = this.s[this.i + 1];
      if (isSpace(c)) { this.i += 1; continue; }
      if (c === (this.ps ? "`" : "\\") && (next === "\n" || (next === "\r" && this.s[this.i + 2] === "\n"))) {
        this.i += next === "\n" ? 2 : 3;
        continue;
      }
      if (c === "\n") { sep(";", 1); this.bodies(depth); continue; }
      if (c === "#") { while (this.i < this.s.length && this.s[this.i] !== "\n") this.i += 1; continue; }
      if (c === "`" && end === "`") { finish(); this.i += 1; return items; }
      if (c === ")") {
        if (cases > 0) { sep(";", 1); continue; }
        finish();
        if (end !== ")") throw new Unclear("unmatched )");
        this.i += 1;
        return items;
      }
      if (c === ";") { sep(";", next === ";" ? 2 : 1); continue; }
      if (c === "&") {
        if (next === "&") { sep("&&", 2); continue; }
        if (next === ">") { this.redirect(command(), depth); continue; }
        sep("&", 1);
        continue;
      }
      if (c === "|") { sep(next === "|" ? "||" : "|", next === "|" || next === "&" ? 2 : 1); continue; }
      if (c === "(") {
        if (!this.ps && next === "(" && !cmd) { this.i += 2; command().words.push([":"], [this.arithmetic(depth)]); continue; }
        if (cmd && cmd.words.length === 1 && next === ")") { this.i += 2; cmd = null; continue; } // name() {
        if (cmd && !this.ps && literal(cmd.words[0] ?? []) === "for" && next === "(") { this.i += 2; command().words.push([this.arithmetic(depth)]); continue; }
        this.i += 1;
        if (cmd && this.ps) { command().words.push([{ cmds: this.list(")", this.deeper(depth)) }]); continue; }
        finish();
        items.push({ k: "open", op: "(" });
        for (const item of this.list(")", this.deeper(depth))) items.push(item);
        items.push({ k: "close", op: "(" });
        continue;
      }
      if (this.ps && (c === "{" || c === "}")) {
        finish();
        items.push({ k: c === "{" ? "open" : "close", op: "{" });
        this.i += 1;
        continue;
      }
      if (c === "<" || c === ">") {
        if (next === "(") { this.i += 2; command().words.push([{ cmds: this.list(")", this.deeper(depth)) }]); continue; }
        this.redirect(command(), depth);
        continue;
      }
      const from = this.i;
      const word = this.word(depth);
      const raw = this.s.slice(from, Math.min(this.i, from + 12));
      if (/^\d+$/.test(raw) && (this.s[this.i] === "<" || this.s[this.i] === ">")) { this.redirect(command(), depth); continue; }
      if (!this.ps && !cmd?.words.length) {
        if (raw === "case") cases += 1;
        if (raw === "esac") cases = Math.max(0, cases - 1);
        if (OPENERS.has(raw) || CLOSERS.has(raw) || MIDDLES.has(raw)) {
          finish();
          if (!OPENERS.has(raw)) items.push({ k: "close", op: raw });
          if (!CLOSERS.has(raw)) items.push({ k: "open", op: raw });
          // These two are followed by names, not by a command.
          if (raw === "for" || raw === "case" || raw === "select") command().words.push(word);
          continue;
        }
        if (raw === "!") continue;
        if (raw === "function") { // function name { ... }: the name is not a command
          this.blanks();
          this.word(depth);
          if (this.s.startsWith("()", this.i)) this.i += 2;
          continue;
        }
      }
      command().words.push(word);
    }
    finish();
    if (end !== null) throw new Unclear("text ended too early");
    if (this.pending.length) throw new Unclear("here-document without text");
    return items;
  }

  redirect(cmd, depth) {
    const s = this.s;
    if (s.startsWith("<<<", this.i)) {
      this.i += 3;
      this.blanks();
      cmd.here.push(this.word(depth));
      return;
    }
    if (!this.ps && s.startsWith("<<", this.i)) {
      this.i += 2;
      const strip = s[this.i] === "-";
      if (strip) this.i += 1;
      this.blanks();
      const from = this.i;
      const end = literal(this.word(depth));
      if (!end) throw new Unclear("here-document without a name");
      this.pending.push({ cmd, end, strip, plain: /["'\\]/.test(s.slice(from, this.i)) });
      return;
    }
    while (this.i < s.length && "<>&|".includes(s[this.i])) this.i += 1;
    this.blanks();
    if ("(<>".includes(s[this.i] ?? "x")) return; // < <(command): the list reads it as a command
    if (this.i < s.length && !"\n;&|)".includes(s[this.i])) {
      const target = this.word(depth);
      cmd.files.push(target);
      const subs = target.filter((p) => p.cmds);
      if (subs.length) cmd.here.push(subs);
    }
  }

  blanks() {
    while (isSpace(this.s[this.i])) this.i += 1;
  }

  bodies(depth) {
    for (const { cmd, end, strip, plain } of this.pending.splice(0)) {
      const from = this.i;
      let to = this.s.length;
      while (this.i < this.s.length) {
        const start = this.i;
        const stop = this.s.indexOf("\n", start);
        const line = this.s.slice(start, stop < 0 ? this.s.length : stop).replace(/\r$/, "");
        this.i = stop < 0 ? this.s.length : stop + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === end) { to = start; break; }
      }
      const body = this.s.slice(from, to);
      if (plain) cmd.here.push([body]);
      else {
        const inner = new Parser(body, false);
        cmd.here.push(inner.quoted(null, this.deeper(depth)));
      }
    }
  }

  // Reads over $(( ... )) and (( ... )) and returns the commands in it, which only $( ) and ` ` can hold.
  arithmetic(depth) {
    const cmds = [];
    let open = 2;
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      this.i += 1;
      if (c === "(") open += 1;
      else if (c === ")") {
        open -= 1;
        if (open === 0) return cmds.length ? { cmds } : { unknown: true };
        // "((a); b)" is not a sum but a command in brackets.
        if (open === 1 && this.s[this.i] !== ")") throw new Unclear("not a sum");
      } else if (c === "`") cmds.push(...this.ticks(depth));
      else if (c === "$" && this.s[this.i] === "(" && this.s[this.i + 1] !== "(") {
        this.i += 1;
        for (const item of this.list(")", this.deeper(depth))) cmds.push(item);
        cmds.push({ k: "sep", op: ";" });
      }
    }
    throw new Unclear("text ended too early");
  }

  word(depth) {
    const parts = [];
    let text = "";
    const push = (part) => { if (text) parts.push(text); text = ""; if (part) parts.push(part); };
    const s = this.s;
    const escape = this.ps ? "`" : "\\";
    const start = this.i;
    let quoted = false;
    while (this.i < s.length) {
      const c = s[this.i];
      if (isSpace(c) || c === "\n" || ";&|<>)".includes(c)) break;
      if (this.ps && "{}(".includes(c)) break;
      if (c === "(") {
        if (!/^[A-Za-z_]\w*\+?=$/.test(s.slice(Math.max(start, this.i - 64), this.i))) break;
        this.i += 1; // NAME=(a b c): a list, not a command
        push({ cmds: this.list(")", this.deeper(depth)).filter((x) => x.k === "cmd").flatMap((x) => x.words.flat().flatMap((p) => p.cmds ?? [])) });
        parts.push({ unknown: true });
        continue;
      }
      if (c === escape) {
        if (s[this.i + 1] === "\n") { this.i += 2; continue; }
        text += s[this.i + 1] ?? "";
        this.i += 2;
        quoted = true;
        continue;
      }
      if (c === "'") {
        const end = s.indexOf("'", this.i + 1);
        if (end < 0) throw new Unclear("quote not closed");
        text += s.slice(this.i + 1, end);
        this.i = end + 1;
        quoted = true;
        continue;
      }
      if (c === '"') {
        this.i += 1;
        for (const part of this.quoted('"', this.deeper(depth))) typeof part === "string" ? (text += part) : push(part);
        quoted = true;
        continue;
      }
      if (c === "`" && !this.ps) {
        this.i += 1;
        push({ cmds: this.ticks(depth) });
        continue;
      }
      if (c === "$") {
        if (!this.ps && s[this.i + 1] === "'") {
          text += this.ansi();
          quoted = true;
          continue;
        }
        if (s[this.i + 1] === '"') { this.i += 1; continue; }
        const part = this.dollar(depth, false);
        typeof part === "string" ? (text += part) : push(part);
        continue;
      }
      if (!this.ps && (c === "*" || c === "?" || c === "[" || c === "{")) { push({ glob: c }); this.i += 1; continue; }
      if (c === "~" && this.i === start && !this.ps) { push({ name: "~" }); this.i += 1; continue; }
      if (c === UNKNOWN) { push({ unknown: true }); this.i += 1; continue; }
      text += c;
      this.i += 1;
    }
    push();
    if (!parts.length) parts.push("");
    if (!quoted && this.i === start) throw new Unclear("unexpected character");
    return parts;
  }

  // Inside double quotes, or a here-document (end = null).
  quoted(end, depth) {
    const parts = [];
    let text = "";
    const push = (part) => { if (text) parts.push(text); text = ""; parts.push(part); };
    const s = this.s;
    while (this.i < s.length) {
      const c = s[this.i];
      if (c === end) {
        if (this.ps && s[this.i + 1] === end) { text += end; this.i += 2; continue; }
        this.i += 1;
        if (text || !parts.length) parts.push(text);
        return parts;
      }
      if (this.ps ? c === "`" : c === "\\") {
        const next = s[this.i + 1] ?? "";
        if (next !== "\n") text += this.ps || '"\\$`'.includes(next) ? next : c + next;
        this.i += 2;
        continue;
      }
      if (c === "`") { this.i += 1; push({ cmds: this.ticks(depth), quoted: true }); continue; }
      if (c === "$") {
        const part = this.dollar(depth, true);
        typeof part === "string" ? (text += part) : push(part);
        continue;
      }
      if (c === UNKNOWN) { push({ unknown: true }); this.i += 1; continue; }
      text += c;
      this.i += 1;
    }
    if (end !== null) throw new Unclear("quote not closed");
    if (text || !parts.length) parts.push(text);
    return parts;
  }

  // `...`: a backslash before ` $ or \ is removed first, then it is read as a command.
  ticks(depth) {
    let inner = "";
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === "`") { this.i += 1; return new Parser(inner, false).list(null, this.deeper(depth)); }
      if (c === "\\" && "`$\\".includes(this.s[this.i + 1])) this.i += 1;
      inner += this.s[this.i];
      this.i += 1;
    }
    throw new Unclear("quote not closed");
  }

  ansi() {
    let text = "";
    this.i += 2;
    while (this.i < this.s.length && this.s[this.i] !== "'") {
      if (this.s[this.i] === "\\") {
        const next = this.s[this.i + 1];
        if (/[0-7xuUc]/.test(next ?? "")) text += UNKNOWN;
        else text += { n: "\n", t: "\t", r: "\r" }[next] ?? next ?? "";
        this.i += 2;
      } else { text += this.s[this.i]; this.i += 1; }
    }
    if (this.i >= this.s.length) throw new Unclear("quote not closed");
    this.i += 1;
    return text;
  }

  dollar(depth, quoted) {
    const s = this.s;
    const next = s[this.i + 1];
    if (next === "(") {
      if (!this.ps && s[this.i + 2] === "(") { this.i += 3; return { ...this.arithmetic(depth), quoted }; }
      this.i += 2;
      return { cmds: this.list(")", this.deeper(depth)), quoted };
    }
    if (next === "{") {
      this.i += 2;
      const from = this.i;
      while (isName(s[this.i])) this.i += 1;
      const name = s.slice(from, this.i);
      if (s[this.i] === "}") { this.i += 1; return { name, quoted }; }
      // ${NAME:-...} and the like: read it for commands inside, the value stays unknown.
      // "${NAME:+set}" shows only whether there is a value.
      const maybe = /^:?\+/.test(s.slice(this.i, this.i + 2)) ? undefined : name;
      const subs = [];
      while (this.i < s.length && s[this.i] !== "}") {
        const c = s[this.i];
        if (c === "\\") this.i += 2;
        else if (c === "`") { this.i += 1; subs.push(...this.ticks(depth)); }
        else if (c === "$") { const part = this.dollar(this.deeper(depth), quoted); if (part.cmds) subs.push(...part.cmds); }
        else this.i += 1;
      }
      if (this.i >= s.length) throw new Unclear("text ended too early");
      this.i += 1;
      return subs.length ? { cmds: subs, quoted, maybe } : { unknown: true, maybe };
    }
    if (isName(next)) {
      this.i += 1;
      const from = this.i;
      if (/\d/.test(next)) this.i += 1;
      else while (isName(s[this.i])) this.i += 1;
      if (this.ps && s[this.i] === ":") { this.i += 1; while (isName(s[this.i])) this.i += 1; }
      return { name: s.slice(from, this.i), quoted };
    }
    this.i += 1;
    if (next !== undefined && "@*#?$!-".includes(next)) { this.i += 1; return { unknown: true }; }
    return "$";
  }
}
