// P4: every session uses its own account, and no login or address shows up anywhere else.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME, loadState, OUT, outFile, REPO, run, saveOut, sh, until, userEnv } from "../lib/base.mjs";
import { calls, callsWith, fingerprint } from "../lib/apilog.mjs";
import { ask, openPane, press, programs, toPrompt, type } from "../lib/herdr.mjs";
import { mark } from "../lib/marks.mjs";
import { accountDir, bashTask, claudeOf, gopilot, INSTALL, loginEnv, record, refreshPanes } from "../lib/product.mjs";
import { addressFor, searchFiles, tokenFor } from "../lib/secrets.mjs";

export async function accountsApart() {
  const { sessions } = loadState();
  refreshPanes(sessions);
  const mine = (s) => calls().filter((c) => c.allMarks.includes(`MARK-UP${s.i}`));
  const wrong = sessions.flatMap((s) => mine(s).filter((c) => c.token !== fingerprint(tokenFor(s.account))).map(() => s.name));
  mark("P4", "requests that carried another account's login", wrong.length, "=", 0, "", [...new Set(wrong)].join(" "));
  const wave = sessions.flatMap((s) => callsWith(`MARK-SLOWA${s.i}`).slice(0, 1));
  mark("P4", "different logins in use at the same moment", new Set(wave.map((c) => c.token)).size, "=", 2, "", `${wave.length} requests`);
  // Claude reads the login from the account's settings file; a command it starts must not get it. The other value of the
  // same file does arrive, which shows that the question was put the right way.
  const script = outFile("env.sh"), first = sessions[0];
  writeFileSync(script, "env > /dev/null; echo \"LOGIN=$(env | grep -c '^CLAUDE_CODE_OAUTH_TOKEN=') SERVER=$(env | grep -c '^ANTHROPIC_BASE_URL=')\"\n");
  bashTask("env", `bash '${script}'`);
  type(first.pane, "run MARK-ENV [[DO:env]]");
  const told = () => calls().find((c) => c.allMarks.includes("MARK-ENV") && c.result)?.result.text;
  await until(told, 15_000);
  mark("P4", "a command that Claude starts does not get the login (SERVER=1 is the control)", told()?.match(/LOGIN=\d+ SERVER=\d+/)?.[0] ?? "no result", "=", "LOGIN=0 SERVER=1");
  // Switching: no logout, same conversation.
  const s = sessions[2], other = s.account === "work" ? "second" : "work", r = gopilot("move", s.name, other);
  refreshPanes([s]);
  mark("P4", "`gopilot move` to the other account: exit code", r.code, "=", 0, "", (r.err || r.out).slice(-300));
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

// Claude itself writes the address of the signed-in account into its conversation files. Shown with a Claude that never
// met Go-pilot: own settings folder, own project, started by hand.
async function plainClaude() {
  const dir = join(HOME, "plain-claude"), project = join(HOME, "plain-project");
  mkdirSync(dir, { recursive: true }); mkdirSync(project, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ env: loginEnv("plain"), permissions: { defaultMode: "default" } }), { mode: 0o600 });
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: addressFor("plain"), organizationName: addressFor("plain") } }), { mode: 0o600 });
  const pane = openPane(project, "plain");
  const start = (more = "") => type(pane, `env -u HERDR_ENV -u GOPILOT_SESSION CLAUDE_CONFIG_DIR='${dir}' claude ${more}`);
  const search = () => searchFiles([join(dir, "projects")], [{ label: "address", text: addressFor("plain") }]), seen = [];
  const look = (when) => seen.push(`${when}: ${search().hits.length}`);
  // The things the eight sessions did as well: a message, a command, a longer answer, and going on after being killed.
  start();
  const ready = await toPrompt(pane, "plain"), answers = [ready.ok, await ask({ pane }, "MARK-PLAIN1") !== null];
  look("after a message");
  bashTask("plain", "echo hello");
  answers.push(await ask({ pane }, "MARK-PLAIN2", 6000, "[[DO:plain]]") !== null);
  press(pane, "enter"); // a question for the command, if there is one
  answers.push(await ask({ pane }, "MARK-PLAIN3") !== null);
  look("after a command");
  for (const pid of sh("pgrep -x claude").split("\n").filter(Boolean)) if (sh(`readlink /proc/${pid}/cwd`) === project) process.kill(Number(pid), "SIGKILL");
  await until(() => !/claude/.test(programs(pane).map((x) => x.name).join()), 5000);
  start("--continue");
  answers.push((await toPrompt(pane, "plain-again")).ok, await ask({ pane }, "MARK-PLAIN4") !== null);
  look("after going on");
  const found = search();
  saveOut("plain-places.txt", `${found.around.join("\n")}\n`);
  mark("P4", "control: Claude without Go-pilot writes the address into its own conversation files", found.hits.length > 0, "=", true, "", `${seen.join(", ")}; answered: ${answers.join(" ")}; files: ${found.files}`);
}

export async function nothingLeaked(extraFolder) {
  await plainClaude();
  const names = ["work", "second"], login = (n) => [{ label: `login of ${n}`, text: tokenFor(n) }], address = (n) => [{ label: `address of ${n}`, text: addressFor(n) }];
  // What a leak would come from: is the planted address really what Claude would print?
  const shows = names.filter((n) => run("claude", ["auth", "status"], { env: userEnv({ CLAUDE_CONFIG_DIR: accountDir(n) }) }).out.includes(addressFor(n)));
  console.log(`(claude auth status prints the planted address for ${shows.length} of ${names.length} accounts)`);
  saveOut("doctor.txt", (() => { const r = gopilot("doctor"); return r.out + r.err; })());
  saveOut("list.txt", gopilot("list", "--json").out + gopilot("account", "list").out);
  saveOut("journal.txt", sh("journalctl --user --no-pager -n 20000 2>&1; journalctl --no-pager -n 20000 2>&1 | tail -20000"));
  saveOut("processes.txt", sh("ps -eww -o args"));
  const own = searchFiles(names.map(accountDir), names.flatMap((n) => [...login(n), ...address(n)]));
  mark("P4", "control: the search finds login and address inside the account folders", new Set(own.hits.map((h) => h.split(" in ")[0])).size, "=", 4);
  const roots = [...new Set([HOME, "/tmp", "/var/tmp", REPO, INSTALL, OUT, process.env.XDG_RUNTIME_DIR, extraFolder].filter(Boolean))];
  const packages = (p) => p.includes(`${join("node_modules", "@")}`) || /\/\.npm\/_cacache$/.test(p);
  // A login may be in the settings file of its own account and nowhere else, Claude's conversations included.
  const logins = names.map((n) => searchFiles(roots, login(n), [join(accountDir(n), "settings.json")], packages));
  const addresses = searchFiles(roots, names.flatMap(address), [...names.map(accountDir), join(HOME, ".claude/projects")], packages);
  saveOut("leak-places.txt", `${[...logins, addresses].flatMap((f) => f.around).join("\n")}\n`); // the words themselves are masked
  const talks = searchFiles([join(HOME, ".claude/projects")], names.flatMap(address));
  saveOut("address-in-conversations.txt", `${talks.around.join("\n")}\n`);
  console.log(`(the address is in ${talks.hits.length} of ${talks.files} of Claude's own conversation files)`);
  const all = logins.flatMap((f) => f.hits);
  mark("P4", `login anywhere but in its own account's settings file (${logins[0].files} files searched)`, all.length, "=", 0, "", all.slice(0, 6).join(" ; "));
  mark("P4", `address outside the account folders and Claude's own conversation files (${addresses.files} files searched)`, addresses.hits.length, "=", 0, "", addresses.hits.slice(0, 6).join(" ; "));
  mark("P4", "files searched", Math.min(logins[0].files, addresses.files), ">=", 200);
}
