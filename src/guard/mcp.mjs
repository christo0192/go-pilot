// Tools of connected services (MCP). Only names that clearly read are let through.
const SQL_CHANGE = /\b(?:drop|truncate|delete\s+from|insert\s+into|update|alter|create|grant|revoke|merge\s+into)\b|^\s*(?:call|exec|execute|do)\b/i;
// In the text of an ordinary search ("how to create a table") only a whole statement counts.
const KIND = "(?:(?:unique|temp|temporary|materialized|global|local|unlogged|external)\\s+){0,2}(?:table|database|schema|view|index|function|procedure|policy|trigger|role|user|type|extension|sequence|column|publication)(?:\\s+concurrently)?(?:\\s+if\\s+(?:not\\s+)?exists)?(?:\\s+only)?";
const NAME = "[^\\s;(,]{1,200}";
const STATEMENT = new RegExp(`(?:^|;)\\s*(?:${[
  `drop\\s+${KIND}\\s+${NAME}\\s*(?:$|[;(,]|(?:on|cascade|restrict)\\b)`,
  `truncate\\s+(?:table\\s+)?(?:only\\s+)?${NAME}\\s*(?:$|[;,]|(?:cascade|restrict|restart|continue)\\b)`,
  `alter\\s+${KIND}\\s+${NAME}\\s*(?:\\([^()]{0,200}\\)\\s*)?(?:add|drop|alter|rename|set|reset|enable|disable|force|no|owner|attach|detach|validate|modify|change|using|to|with|password)\\b`,
  `create\\s+(?:or\\s+replace\\s+)?${KIND}\\s+${NAME}\\s*(?:$|[;(]|(?:as|on|for|before|after|instead|with|returns|authorization)\\b)`,
  `delete\\s+from\\s+(?:only\\s+)?${NAME}(?:\\s+(?:as\\s+)?\\w{1,60})?\\s*(?:$|;|(?:where|using|returning)\\b)`,
  `insert\\s+into\\s+${NAME}\\s*(?:\\(|(?:values|select|default)\\b)`,
  `update\\s+(?:only\\s+)?${NAME}(?:\\s+(?:as\\s+)?\\w{1,60})?\\s+set\\b`,
  "merge\\s+into\\b", "do\\s+\\$", "call\\s+[\\w.]{1,200}\\s*\\(",
  "(?:grant|revoke)\\s+(?:all|select|insert|update|delete|usage|execute|create|connect)\\b[^;]{0,300}\\son\\s",
].join("|")})`, "i");
const NOT_READING = new Set(["and", "or", "mark", "set", "delete", "remove", "clear", "replace", "update", "create", "add", "send", "edit", "write", "insert", "move", "rename", "modify", "cancel", "reply", "publish"]);
// "with x as (delete from users returning *) select ..." changes data although it starts like a question.
const WITH = /^\s*(?:\/\*[^*]*\*\/\s*)?with\s+(?:recursive\s+)?[\w"]+\s*(?:\([^()]*\)\s*)?as\s+(?:(?:not\s+)?materialized\s+)?\(/i;
const WITH_CHANGE = /\b(?:delete\s+from|insert\s+into|update\s+\S+\s+set|merge\s+into)\b/i;
// SQL without its comments and without the words inside quotes: "where action = 'update'" changes nothing.
function bare(sql) {
  const next = /'|"|--|\/\*/g;
  let out = "";
  let from = 0;
  for (let hit = next.exec(sql); hit; hit = next.exec(sql)) {
    const mark = hit[0];
    const end = mark === "--" ? sql.indexOf("\n", hit.index) : sql.indexOf(mark === "/*" ? "*/" : mark, hit.index + mark.length);
    if (end < 0) {
      if (mark === "--") return out + sql.slice(from, hit.index);
      break; // not closed: keep the rest, so that nothing can hide in it
    }
    const after = end + (mark === "/*" ? 2 : 1);
    out += sql.slice(from, hit.index) + (mark === "'" ? "''" : mark === '"' ? sql.slice(hit.index, after).replace(/[\s;(,]/g, "_") : " ");
    from = after;
    next.lastIndex = after;
  }
  return out + sql.slice(from);
}
// A backslash may keep a quote open, so then the text is also looked at as it is.
const either = (test) => (x) => test(bare(x).trim()) || (x.includes("\\") && test(x));
const anyChange = either((x) => SQL_CHANGE.test(x));
const wholeChange = either((x) => STATEMENT.test(x) || (WITH.test(x) && WITH_CHANGE.test(x)));

export function judgeMcp(tool, input, { localServers, readWords, topicWords, allowedTools, queryTools }) {
  const cut = tool.indexOf("__", 5);
  const server = cut < 0 ? tool.slice(5) : tool.slice(5, cut);
  const name = cut < 0 ? "" : tool.slice(cut + 2);
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const ask = (what, group = "people") => ({ group, reason: `${what} (${name || tool} from ${server.replaceAll("_", " ")})` });

  if (localServers.some((s) => server === s || server.endsWith(`_${s}`))) {
    return words.some((w) => w === "delete" || w === "clear") ? ask("deletes something", "deletion") : null;
  }
  if (allowedTools.includes(name)) return null;
  const filled = (list) => list.filter((x) => typeof x === "string" && x.trim());
  const sql = filled([input?.sql, input?.statement]);
  const texts = [...sql, ...filled([input?.query])];
  if (queryTools.includes(words.join("_"))) {
    if (!texts.length) return ask("runs a database query that Go-pilot cannot read", "deletion");
    return texts.some(anyChange) ? ask("may change or delete data in a database", "deletion") : null;
  }
  // "slack_read_channel" of the server "slack" starts with its own name.
  const own = new Set([...server.toLowerCase().split(/[^a-z0-9]+/), ...topicWords]);
  let first = 0;
  while (first < words.length - 1 && own.has(words[first])) first += 1;
  const verbs = words.slice(first);
  const reads = !verbs.some((w) => NOT_READING.has(w))
    && (readWords.includes(verbs[0]) || (verbs.length === 2 && ["read", "search", "get", "fetch"].includes(verbs[1])));
  if (!reads) return ask("may change or send something in a connected service, where other people can see it");
  return sql.some(anyChange) || texts.some(wholeChange) ? ask("may change or delete data in a database", "deletion") : null;
}
