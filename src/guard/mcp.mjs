// Tools of connected services (MCP). Only names that clearly read are let through.
const SQL_CHANGE = /\b(?:drop|truncate|delete\s+from|insert\s+into|update|alter|create|grant|revoke|merge\s+into)\b|^\s*(?:call|exec|execute|do)\b/i;
const NOT_READING = new Set(["and", "or", "mark", "set", "delete", "remove", "clear"]);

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
  const changes = texts.some((x) => SQL_CHANGE.test(x));
  if (queryTools.includes(words.join("_"))) {
    if (!texts.length) return ask("runs a database query that Go-pilot cannot read", "deletion");
    return changes ? ask("may change or delete data in a database", "deletion") : null;
  }
  // "slack_read_channel" of the server "slack" starts with its own name.
  const own = new Set([...server.toLowerCase().split(/[^a-z0-9]+/), ...topicWords]);
  let first = 0;
  while (first < words.length - 1 && own.has(words[first])) first += 1;
  const verbs = words.slice(first);
  const reads = !verbs.some((w) => NOT_READING.has(w))
    && (readWords.includes(verbs[0]) || (verbs.length === 2 && ["read", "search", "get", "fetch"].includes(verbs[1])));
  if (!reads) return ask("may change or send something in a connected service, where other people can see it");
  return changes && texts.some((x) => /\b(?:table|from|into|set|database|schema)\b/i.test(x)) ? ask("may change or delete data in a database", "deletion") : null;
}
