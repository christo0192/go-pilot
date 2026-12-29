// P4: every session uses its own account, and no login or address shows up anywhere else.
import { join } from "node:path";
import { HOME, loadState, OUT, REPO, run, saveOut, sh, userEnv } from "../lib/base.mjs";
import { calls, callsWith, fingerprint } from "../lib/apilog.mjs";
import { ask } from "../lib/herdr.mjs";
import { mark } from "../lib/marks.mjs";
import { accountDir, claudeOf, gopilot, INSTALL, record, refreshPanes } from "../lib/product.mjs";
import { addressFor, searchFiles, tokenFor } from "../lib/secrets.mjs";

export async function accountsApart() {
  const { sessions } = loadState();
  refreshPanes(sessions);
  const mine = (s) => calls().filter((c) => c.allMarks.includes(`MARK-UP${s.i}`));
  const wrong = sessions.flatMap((s) => mine(s).filter((c) => c.token !== fingerprint(tokenFor(s.account))).map(() => s.name));
  mark("P4", "requests that carried another account's login", wrong.length, "=", 0, "", [...new Set(wrong)].join(" "));
  const wave = sessions.flatMap((s) => callsWith(`MARK-SLOWA${s.i}`).slice(0, 1));
  mark("P4", "different logins in use at the same moment", new Set(wave.map((c) => c.token)).size, "=", 2, "", `${wave.length} requests`);
  // Switching: no logout, same conversation.
  const s = sessions[2], other = s.account === "work" ? "second" : "work", r = gopilot("move", s.name, other);
  refreshPanes([s]);
  mark("P4", "`gopilot move` to the other account: exit code", r.code, "=", 0, "", (r.err || r.out).slice(-300));
  const { toPrompt } = await import("../lib/herdr.mjs");
  await toPrompt(s.pane, `${s.name}-moved`);
  const ms = await ask(s, "MARK-MOVED"), call = callsWith("MARK-MOVED").at(-1);
  mark("P4", "after the move: answers", ms !== null, "=", true);
  mark("P4", "after the move: uses the other login and keeps the conversation", call?.token === fingerprint(tokenFor(other)) && call?.allMarks.includes(`MARK-UP${s.i}`), "=", true);
  gopilot("move", s.name, s.account);
  refreshPanes([s]);
  mark("P4", "after moving back: at a prompt", (await toPrompt(s.pane, `${s.name}-moved-back`)).ok, "=", true);
  const [c] = claudeOf(s);
  mark("P4", "record after moving back", record(s.name)?.account, "=", s.account, "", c?.configDir ?? "");
}

export async function nothingLeaked(extraFolder) {
  const names = ["work", "second"];
  const words = names.flatMap((n) => [{ label: `login of ${n}`, text: tokenFor(n) }, { label: `address of ${n}`, text: addressFor(n) }]);
  // What a leak would come from: is the planted address really what Claude would print?
  const shows = names.filter((n) => run("claude", ["auth", "status"], { env: userEnv({ CLAUDE_CONFIG_DIR: accountDir(n) }) }).out.includes(addressFor(n)));
  console.log(`(claude auth status prints the planted address for ${shows.length} of ${names.length} accounts)`);
  saveOut("doctor.txt", (() => { const r = gopilot("doctor"); return r.out + r.err; })());
  saveOut("list.txt", gopilot("list", "--json").out + gopilot("account", "list").out);
  saveOut("journal.txt", sh("journalctl --user --no-pager -n 20000 2>&1; journalctl --no-pager -n 20000 2>&1 | tail -20000"));
  saveOut("processes.txt", sh("ps -eww -o args"));
  const own = searchFiles(names.map(accountDir), words);
  mark("P4", "control: the search finds login and address inside the account folders", new Set(own.hits.map((h) => h.split(" in ")[0])).size, "=", 4);
  const roots = [HOME, "/tmp", "/var/tmp", REPO, INSTALL, OUT, process.env.XDG_RUNTIME_DIR, extraFolder].filter(Boolean);
  const found = searchFiles([...new Set(roots)], words, names.map(accountDir), (p) => p.includes(`${join("node_modules", "@")}`) || /\/\.npm\/_cacache$/.test(p));
  saveOut("leak-places.txt", `${found.around.join("\n")}\n`); // the words themselves are masked
  mark("P4", `login or address anywhere else (${found.files} files searched)`, found.hits.length, "=", 0, "", found.hits.slice(0, 6).join(" ; "));
  mark("P4", "files searched", found.files, ">=", 200);
}
