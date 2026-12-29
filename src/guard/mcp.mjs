// Tools of connected services (MCP). Only names that clearly read are let through.
const SQL_CHANGE = /\b(?:drop|truncate|delete\s+from|insert\s+into|update|alter|create|grant|revoke|merge\s+into)\b|^\s*(?:call|exec|execute|do)\b/i;
// In the text of an ordinary search ("how to create a table") only a whole statement counts.
const STATEMENT = /(?:^|;)\s*(?:(?:drop|truncate|alter|create)\s+(?:or\s+replace\s+)?(?:table|database|schema|view|index|function)\s+\S+\s*(?:$|[;(]|as\b|add\b|drop\b|cascade\b)|delete\s+from\s+\S+\s*(?:$|;|where\b)|insert\s+into\s+\S+\s*(?:\(|values\b|select\b)|update\s+\S+\s+set\b|merge\s+into\b)/i;
const NOT_READING = new Set(["and", "or", "mark", "set", "delete", "remove", "clear"]);
// "with x as (delete from users returning *) select ..." changes data although it starts like a question.
const WITH = /^\s*(?:\/\*[^*]*\*\/\s*)?with\s+(?:recursive\s+)?[\w"]+\s*(?:\([^()]*\)\s*)?as\s+(?:(?:not\s+)?materialized\s+)?\(/i;
const WITH_CHANGE = /\b(?:delete\s+from|insert\s+into|update\s+\S+\s+set|merge\s+into)\b/i;
const changes = (x) => STATEMENT.test(x) || (WITH.test(x) && WITH_CHANGE.test(x.replace(/'[^']*'/g, "''")));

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
  const texts = [input?.sql, input?.query, input?.statement].filter((x) => typeof x === "string" && x.trim());
  if (queryTools.includes(words.join("_"))) {
    if (!texts.length) return ask("runs a database query that Go-pilot cannot read", "deletion");
    // A word inside quotes, as in "where action = 'update'", changes nothing.
    return texts.some((x) => SQL_CHANGE.test(x.includes("\\") ? x : x.replace(/'[^']*'/g, "''"))) ? ask("may change or delete data in a database", "deletion") : null;
  }
  // "slack_read_channel" of the server "slack" starts with its own name.
  const own = new Set([...server.toLowerCase().split(/[^a-z0-9]+/), ...topicWords]);
  let first = 0;
  while (first < words.length - 1 && own.has(words[first])) first += 1;
  const verbs = words.slice(first);
  const reads = !verbs.some((w) => NOT_READING.has(w))
    && (readWords.includes(verbs[0]) || (verbs.length === 2 && ["read", "search", "get", "fetch"].includes(verbs[1])));
  if (!reads) return ask("may change or send something in a connected service, where other people can see it");
  return texts.some(changes) ? ask("may change or delete data in a database", "deletion") : null;
}
