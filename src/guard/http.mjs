// curl, wget and "gh api": does the call send something, and to whom?
import { plain } from "./paths.mjs";
import { UNKNOWN } from "./shell.mjs";

const CURL_VALUE = "AbcCdDeEFhHKmoPQrtTuUwxXyYzZ";
const CURL_LONG_VALUE = new Set("--request --data --json --form --upload-file --url --url-query --header --output --user --user-agent --cookie --cookie-jar --max-time --connect-timeout --retry --retry-delay --write-out --proxy --cacert --cert --key --referer --range --resolve --config --dump-header --limit-rate".split(" "));

const hostOf = (url) => {
  const rest = url.replace(/^[a-z][a-z0-9+.-]{0,20}:\/\//i, "").split(/[/?#\\]/, 1)[0];
  const host = rest.slice(rest.lastIndexOf("@") + 1).toLowerCase();
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
};
const isLocal = (url) => /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\]|0\.0\.0\.0|[a-z0-9-]{1,63}\.localhost)$/.test(hostOf(url));
const sends = (urls, how) => {
  const away = urls.map(hostOf).filter((_, i) => !isLocal(urls[i]));
  if (urls.length && !away.length) return null;
  const host = away[0] && !away[0].includes(UNKNOWN) ? away[0] : "an address that is only known when the command runs";
  return { group: "people", reason: `${how} ${host}, outside this computer` };
};

export function curl(args) {
  const words = args.map(plain);
  const urls = [];
  let method = null;
  let body = false;
  let asQuery = false;
  const option = (key, value) => {
    if (key === "-X" || key === "--request") method = (value ?? UNKNOWN).toUpperCase();
    else if (/^(-d|-F|-T|--data.*|--json|--form.*|--upload-file)$/.test(key)) body = true;
    else if (key === "--url") urls.push(value ?? UNKNOWN);
  };
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (w.startsWith("--")) {
      const cut = w.indexOf("=");
      const key = cut < 0 ? w : w.slice(0, cut);
      if (key === "--get") asQuery = true;
      if (cut >= 0) option(key, w.slice(cut + 1));
      else if (CURL_LONG_VALUE.has(key) || key.startsWith("--data-") || key === "--form-string") { option(key, words[i + 1]); i += 1; } else option(key);
    } else if (w.startsWith("-") && w.length > 1) {
      for (let j = 1; j < w.length; j += 1) {
        if (w[j] === "G") asQuery = true;
        if (!CURL_VALUE.includes(w[j])) continue;
        const here = w.slice(j + 1);
        option(`-${w[j]}`, here || words[i + 1]);
        if (!here) i += 1;
        break;
      }
    } else urls.push(w);
  }
  const reads = method === null || /^(GET|HEAD|OPTIONS)$/.test(method);
  if (reads && (!body || asQuery)) return null;
  return sends(urls, method === "DELETE" ? "deletes something at" : "sends data to");
}

export function wget(args) {
  const words = args.map(plain);
  const method = words.map((w, i) => (w === "--method" ? words[i + 1] : /^--method=(.*)$/.exec(w)?.[1])).find(Boolean);
  const body = words.some((w) => /^--(post|body)-(data|file)/.test(w));
  if (!body && (!method || /^(GET|HEAD|OPTIONS)$/i.test(method))) return null;
  return sends(words.filter((w) => !w.startsWith("-")), "sends data to");
}

export function ghApi(args) {
  const words = args.map(plain);
  const at = words.findIndex((w) => w === "-X" || w === "--method");
  const method = (at >= 0 ? words[at + 1] : words.map((w) => /^(?:-X|--method=)(.+)$/.exec(w)?.[1]).find(Boolean))?.toUpperCase();
  const fields = words.some((w) => /^(-f|-F|--field|--raw-field|--input)/.test(w));
  if (words.includes("graphql")) {
    const text = words.join("\n");
    return /\bmutation\b|=@|--input/.test(text) || text.includes(UNKNOWN) ? { group: "people", reason: "may change something on GitHub, where others can see it" } : null;
  }
  if (method ? /^(GET|HEAD)$/.test(method) : !fields) return null;
  return { group: "people", reason: `${method === "DELETE" ? "deletes" : "changes"} something on GitHub, where others can see it` };
}
