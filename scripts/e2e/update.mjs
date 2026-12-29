#!/usr/bin/env node
// P5: a PC with the July version (b07d3e9) updates to this version through its OLD updater, with the environment the old
// Windows launcher gives it. Steps: old | change | update | rollback, then `sessions.mjs verdict P5`.
// Stand-ins: a local git remote for GitHub's repository, fake-github.mjs for its API, a Linux folder for the Windows .claude.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE, HOME, loadState, note, outFile, readJson, run, saveOut, saveState, sh, until } from "./lib/base.mjs";
import { mark } from "./lib/marks.mjs";
import { INSTALL, RECORDS, recordNames } from "./lib/product.mjs";
import { changes, folderPrint } from "./lib/secrets.mjs";

const OLD = "b07d3e9", PORT = 8799, REMOTE = process.env.E2E_REMOTE ?? join(HOME, "remote.git"), WINDOWS = join(HOME, "stand-in-windows/.claude");
const git = (...args) => run("git", ["-C", INSTALL, ...args]).out.trim();
// `wsl -- env CLAUDE_CONFIG_DIR=<Windows .claude> bash gopilot-update.sh`: no login shell, so none of this script's own variables.
const launcherEnv = () => ({ HOME, USER: sh("id -un"), LOGNAME: sh("id -un"), SHELL: "/bin/bash", LANG: "C.UTF-8", TERM: "xterm-256color", PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", CLAUDE_CONFIG_DIR: WINDOWS, GOPILOT_GITHUB_API: `http://127.0.0.1:${PORT}` });
const claudeVersion = () => sh("claude --version").match(/\d+\.\d+\.\d+/)?.[0] ?? "none";
const atLeast = (have, want) => { const [a, b] = [have, want].map((v) => v.split(".").map(Number)); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; };
const KEEP = { "Herdr settings": ".config/herdr/config.toml", "deploy/.env": "Go-pilot/deploy/.env", "~/.claude/settings.json": ".claude/settings.json", "update channel": ".config/gopilot/update-channel" };
const kept = () => Object.fromEntries(Object.entries(KEEP).map(([k, f]) => [k, existsSync(join(HOME, f)) ? readFileSync(join(HOME, f), "utf8") : null]));

const STEPS = {
  // What setup.cmd did in July. The gateway key was required then; this one is made up at run time.
  old() {
    const target = sh(`git -C '${REMOTE}' rev-parse main`), old = sh(`git -C '${REMOTE}' rev-parse ${OLD}`);
    run("git", ["-C", REMOTE, "update-ref", "refs/heads/candidate", target]);
    run("git", ["-C", REMOTE, "update-ref", "refs/heads/main", old]);
    const clone = run("git", ["clone", "--quiet", REMOTE, INSTALL], { timeout: 300_000 });
    if (clone.code !== 0) throw new Error(clone.err);
    const r = run("bash", ["install.sh", "--one-click"], { cwd: INSTALL, timeout: 900_000, env: { ...process.env, GOPILOT_WORKHORSE_KEY: ["sk", "simulation", "0000"].join("-") } });
    saveOut("install-old.txt", r.out + r.err);
    mark("P5", "the July version installs: exit code", r.code, "=", 0, "", (r.err || r.out).slice(-300));
    if (r.code !== 0) saveOut("old-tests.txt", sh("node --test 2>&1 | grep -v '^[✔▶]'", { cwd: INSTALL, timeout: 300_000 }));
    note(`Node ${sh("node --version")}, Claude Code after the July install: ${claudeVersion()}`);
    saveState({ target, old });
  },
  // The owner's own changes, and a Windows Claude folder as it looks in real life.
  change() {
    const append = (f, text) => writeFileSync(join(HOME, f), `${existsSync(join(HOME, f)) ? readFileSync(join(HOME, f), "utf8") : ""}${text}`);
    append(KEEP["Herdr settings"], "\n# my own line\n");
    append(KEEP["deploy/.env"], "\nMY_OWN_SETTING=kept\n");
    writeFileSync(join(HOME, KEEP["~/.claude/settings.json"]), JSON.stringify({ model: "opus", permissions: { allow: ["Bash(ls *)"] } }, null, 2));
    mkdirSync(join(HOME, ".config/gopilot"), { recursive: true });
    writeFileSync(join(HOME, KEEP["update channel"]), "nightly\n");
    for (const d of ["skills/herdr", "skills/mine", "hooks", "projects/x", "agents"]) mkdirSync(join(WINDOWS, d), { recursive: true });
    writeFileSync(join(WINDOWS, "settings.json"), JSON.stringify({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "powershell -File x.ps1" }] }] } }));
    writeFileSync(join(WINDOWS, ".claude.json"), "{\"projects\":{}}");
    writeFileSync(join(WINDOWS, "CLAUDE.md"), "# mine\r\n");
    writeFileSync(join(WINDOWS, "skills/mine/SKILL.md"), "mine\r\n");
    writeFileSync(join(WINDOWS, "skills/herdr/SKILL.md"), "an older copy\n"); // the July app installer put one here
    writeFileSync(join(WINDOWS, "projects/x/a.jsonl"), "{}\n");
    saveState({ ...loadState(), windows: folderPrint(WINDOWS), kept: kept() });
  },
  async update() {
    const state = loadState(), log = openSync(outFile("fake-github.log"), "a");
    spawn(process.execPath, [join(HERE, "fake-github.mjs"), String(PORT), REMOTE], { detached: true, stdio: ["ignore", log, log] }).unref();
    await until(async () => (await fetch(`http://127.0.0.1:${PORT}/repos/a/b/commits/main`)).ok, 10_000);
    run("git", ["-C", REMOTE, "update-ref", "refs/heads/main", state.target]);
    const r = run("bash", [join(INSTALL, "scripts/gopilot-update.sh"), "--channel", "nightly", "--auto"], { cwd: HOME, env: launcherEnv(), timeout: 900_000 });
    saveOut("update.txt", r.out + r.err);
    if (r.code !== 0) saveOut("new-tests.txt", sh("node scripts/run-tests.mjs unit 2>&1 | grep -v '^[✔▶]'", { cwd: INSTALL, timeout: 300_000 }));
    mark("P5", "the old updater brings the new version: exit code", r.code, "=", 0, "", (r.out + r.err).slice(-400));
    mark("P5", "installed commit is the new one", git("rev-parse", "HEAD"), "=", state.target);
    STEPS.untouched("the update");
    const v = claudeVersion();
    mark("P5", `Claude Code is at least 2.1.358 (it is ${v})`, atLeast(v, "2.1.358"), "=", true);
    mark("P5", "the `gopilot` command answers", run("gopilot", ["list", "--json"]).code, "=", 0);
    mark("P5", "local changes in the installed copy", git("status", "--porcelain", "--untracked-files=no"), "=", "");
  },
  untouched(after, same = (now, before) => now === before) {
    const state = loadState(), diff = changes(state.windows, folderPrint(WINDOWS)), now = kept();
    mark("P5", `files changed in the Windows .claude folder by ${after}`, diff.length, "=", 0, "", diff.join(" ; "));
    for (const name of Object.keys(KEEP)) mark("P5", `${name} is as the owner left it after ${after}`, now[name] !== null && same(now[name], state.kept[name]), "=", true);
  },
  rollback() {
    // The smoke run in between wrote its own login into ~/.claude/settings.json, as an owner would: that is the text to keep now.
    const state = loadState(), before = recordNames().length;
    const main = join(HOME, KEEP["~/.claude/settings.json"]), own = readJson(outFile("update-state.json"));
    saveState({ ...own, ...state, windows: own.windows, kept: { ...own.kept, "~/.claude/settings.json": readFileSync(main, "utf8") } });
    const r = run("bash", [join(INSTALL, "scripts/gopilot-update.sh"), "--rollback"], { cwd: HOME, env: launcherEnv(), timeout: 900_000 });
    saveOut("rollback.txt", r.out + r.err);
    mark("P5", "rollback: exit code", r.code, "=", 0, "", (r.out + r.err).slice(-400));
    mark("P5", "rollback: the July version is back", git("rev-parse", "HEAD"), "=", own.old);
    // The July installer adds its own Herdr hook to ~/.claude/settings.json each time it runs; everything else must stay.
    // Herdr also sorts the keys when it writes the file, so the content is compared and not the order.
    const sorted = (v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
    const withoutHooks = (text) => { try { return JSON.stringify(sorted({ ...JSON.parse(text), hooks: undefined })); } catch { return text; } };
    STEPS.untouched("the rollback (apart from the July version's own hook)", (now, before) => withoutHooks(now) === withoutHooks(before));
    mark("P5", `rollback: session records are still in ${RECORDS.replace(HOME, "~")}`, recordNames().length, "=", before);
    mark("P5", "rollback: there were records to keep", before, ">=", 8);
    mark("P5", "rollback: the newer Claude stays", atLeast(claudeVersion(), "2.1.358"), "=", true);
  },
};
const step = process.argv[2];
if (!STEPS[step]) { console.error(`steps: ${Object.keys(STEPS).join(" ")}`); process.exit(2); }
try {
  note(`\n===== update step ${step}`);
  await STEPS[step]();
  if (step === "update") writeFileSync(outFile("update-state.json"), readFileSync(outFile("state.json")));
} catch (error) { mark("STEP", `update step ${step} ran to its end`, false, "=", true, "", String(error.stack).split("\n").slice(0, 3).join(" ")); }
process.exit(0);
