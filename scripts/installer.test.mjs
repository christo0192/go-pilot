import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { unitTestEnv } from "./run-tests.mjs";

const root = resolve(import.meta.dirname, "..");

test("env key writer treats shell metacharacters as literal data and uses mode 600", () => {
  const dir = mkdtempSync(join(tmpdir(), "gopilot-env-"));
  const envFile = join(dir, ".env");
  writeFileSync(envFile, "OTHER=kept\nWORKHORSE_GATEWAY_KEY=\n", { mode: 0o644 });
  const key = "sk-a&b|c$'\"d";
  const result = spawnSync(process.execPath, [join(root, "scripts/set-env-key.mjs"), envFile, "WORKHORSE_GATEWAY_KEY"], {
    env: { ...process.env, GOPILOT_WORKHORSE_KEY: key }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(envFile, "utf8"), `OTHER=kept\nWORKHORSE_GATEWAY_KEY=${key}\n`);
  if (process.platform !== "win32") assert.equal(statSync(envFile).mode & 0o777, 0o600);
});

test("env default migration preserves existing values and adds new keys idempotently", () => {
  const dir = mkdtempSync(join(tmpdir(), "gopilot-env-merge-"));
  const template = join(dir, ".env.example");
  const target = join(dir, ".env");
  writeFileSync(template, "EXISTING=template\nMEM0_BASE_URL=\nMEM0_MIN_SCORE=0.3\n");
  writeFileSync(target, "EXISTING=user-secret\n", { mode: 0o644 });

  for (let i = 0; i < 2; i += 1) {
    const result = spawnSync(process.execPath, [join(root, "scripts/merge-env-defaults.mjs"), template, target], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  }

  const migrated = readFileSync(target, "utf8");
  assert.match(migrated, /^EXISTING=user-secret$/m);
  assert.equal((migrated.match(/^MEM0_BASE_URL=/gm) || []).length, 1);
  assert.equal((migrated.match(/^MEM0_MIN_SCORE=0\.3$/gm) || []).length, 1);
  if (process.platform !== "win32") assert.equal(statSync(target).mode & 0o777, 0o600);
});

test("Windows setup pins every Linux command to Ubuntu and masks key entry", () => {
  const ps = readFileSync(join(root, "setup-windows.ps1"), "utf8");
  assert.match(ps, /& wsl\.exe -d \$Distro @Arguments/);
  assert.doesNotMatch(ps, /Read-Host[^\n]+WORKHORSE[^\n]+(?<!-AsSecureString)$/m);
  assert.match(ps, /Read-Host \$Prompt -AsSecureString/);
  assert.match(ps, /GOPILOT_WORKHORSE_KEY\/u/);
  assert.match(ps, /\$_ -replace "`0", ''/);
  assert.doesNotMatch(ps, /\.Replace\(\[char\]0, ''\)/);
  assert.match(ps, /Final one-click acceptance gate|install\.sh --one-click/);
  assert.match(ps, /Install-GoPilotApp\.ps1/);
  assert.match(ps, /Programs\\Go-pilot\\GoPilot\.ps1/);
  assert.match(ps, /resumable Go-pilot session/);
  // Seen in a real WSL run: with Windows line ends the Linux user was never created.
  assert.match(ps, /\$bootstrap -replace "`r", ''/);
  assert.doesNotMatch(ps, /gateway key is required/);
});

test("the downloadable batch bootstrap fetches its PowerShell companion", () => {
  const cmd = readFileSync(join(root, "setup.cmd"), "utf8");
  assert.match(cmd, /raw\.githubusercontent\.com\/christo0192\/go-pilot\/main\/setup-windows\.ps1/);
  assert.match(cmd, /%TEMP%\\GoPilotSetup/);
  assert.match(cmd, /copy \/Y "%~f0" "%SETUP_CMD%"/);
  assert.match(cmd, /pushd "%SETUP_DIR%"/);
});

test("elevation reruns the staged bootstrap without rebuilding a quoted argument string", () => {
  const ps = readFileSync(join(root, "setup-windows.ps1"), "utf8");
  assert.match(ps, /Start-Process -FilePath \$BootstrapPath -Verb RunAs/);
  assert.doesNotMatch(ps, /Start-Process powershell\.exe -Verb RunAs -ArgumentList/);
});

test("one-click setup installs both subscription CLIs and needs no gateway key", () => {
  const sh = readFileSync(join(root, "install.sh"), "utf8");
  assert.doesNotMatch(sh, /MISS[^\n]*WORKHORSE_GATEWAY_KEY/);
  assert.match(sh, /@anthropic-ai\/claude-code/);
  assert.match(sh, /@openai\/codex/);
  assert.match(sh, /merge-env-defaults\.mjs/);
  assert.match(sh, /up -d --build --remove-orphans/);
});

test("one-click rejects Ctrl-V and other malformed gateway keys", () => {
  const ps = readFileSync(join(root, "setup-windows.ps1"), "utf8");
  const sh = readFileSync(join(root, "install.sh"), "utf8");
  assert.match(ps, /Test-WorkhorseKey/);
  assert.match(ps, /\^sk-\[\\x21-\\x7E\]\+\$/);
  assert.match(ps, /right-click or Shift\+Insert rather than Ctrl\+V/);
  assert.match(sh, /WORKHORSE_GATEWAY_KEY=sk-\[\[:graph:\]\]\+/);
});

test("desktop launcher preserves a named headless Herdr session", () => {
  const session = readFileSync(join(root, "scripts/gopilot-session.sh"), "utf8");
  const launch = readFileSync(join(root, "scripts/oneclick-launch.sh"), "utf8");
  assert.match(session, /GOPILOT_HERDR_SESSION:-gopilot/);
  assert.match(session, /nohup setsid herdr --session "\$SESSION" server/);
  assert.match(session, /pane_is_idle_shell/);
  assert.match(session, /scripts\/pi-resume\.sh/);
  assert.doesNotMatch(launch, /herdr server[^-]/);
  assert.match(launch, /gopilot-session\.sh" attach/);
});

test("Pi recovery uses its dedicated persisted session store", () => {
  const resume = readFileSync(join(root, "scripts/pi-resume.sh"), "utf8");
  assert.match(resume, /\.local\/share\/gopilot\/pi-sessions/);
  assert.match(resume, /--session-dir "\$SESSION_DIR" --continue/);
});

test("voice installer pins and verifies both executable and model", () => {
  const ps = readFileSync(join(root, "desktop/windows/Install-GoPilotVoice.ps1"), "utf8");
  assert.match(ps, /v1\.9\.1/);
  assert.match(ps, /7d8be46ecd31828e1eb7a2ecdd0d6b314feafd82163038ab6092594b0a063539/);
  assert.match(ps, /bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30/);
  assert.match(ps, /Get-FileHash -Algorithm SHA256/);
});

test("Windows app installs a checksum-pinned Herdr terminal font on install and update", () => {
  const app = readFileSync(join(root, "desktop/windows/Install-GoPilotApp.ps1"), "utf8");
  const font = readFileSync(join(root, "desktop/windows/Install-GoPilotFont.ps1"), "utf8");
  assert.match(app, /Install-GoPilotFont\.ps1/);
  assert.match(font, /JetBrainsMonoNLNerdFontMono-Regular\.ttf/);
  assert.match(font, /ExpectedSha256/);
  assert.match(font, /Get-FileHash -Algorithm SHA256/);
  assert.match(font, /HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts/);
  assert.match(font, /JetBrainsMono NL Nerd Font Mono/);
  assert.match(font, /JetBrainsMonoNL NFM/);
  assert.match(font, /gopilot-font-backup/);
});

test("the Windows app never touches the Windows .claude folder and keeps sessions alive", () => {
  const app = readFileSync(join(root, "desktop/windows/Install-GoPilotApp.ps1"), "utf8");
  const launcher = readFileSync(join(root, "desktop/windows/GoPilot.ps1"), "utf8");
  for (const ps of [app, launcher]) assert.doesNotMatch(ps, /\.claude|CLAUDE_CONFIG_DIR|claudeConfig/);
  assert.match(app, /-u root --exec loginctl enable-linger \$LinuxUser/);
  // `--` hands the line to a Linux shell, which breaks paths with special characters.
  assert.doesNotMatch(launcher, /linuxUser -- |'--',/);
  // Start-Process joins arguments without quotes, so nothing may need them.
  assert.doesNotMatch(launcher, /'-lc'/);
});

test("a font that cannot be installed does not stop the Windows app", () => {
  const app = readFileSync(join(root, "desktop/windows/Install-GoPilotApp.ps1"), "utf8");
  assert.match(app, /try \{ & \(Join-Path \$InstallDir 'Install-GoPilotFont\.ps1'\) \}\s+catch \{ Write-Warning/);
});

test("voice paste is terminal-scoped and never submits Enter", () => {
  const ps = readFileSync(join(root, "desktop/windows/GoPilotVoice.ps1"), "utf8");
  assert.match(ps, /allowedProcesses/);
  assert.match(ps, /SendWait\('\^\+v'\)/);
  assert.doesNotMatch(ps, /SendWait\([^\n]*(?:ENTER|~)/i);
});

test("update policy validates candidates and only fast-forwards", () => {
  const sh = readFileSync(join(root, "scripts/gopilot-update.sh"), "utf8");
  const resolver = readFileSync(join(root, "scripts/gopilot-update-target.mjs"), "utf8");
  assert.match(sh, /tracked local changes detected/);
  assert.match(sh, /worktree add --quiet --detach/);
  assert.match(sh, /merge --ff-only/);
  assert.match(sh, /node scripts\/run-tests\.mjs unit/);
  assert.match(resolver, /run\.name === "CI"/);
  assert.match(resolver, /run\.conclusion === "success"/);
});

test("official Herdr skill is locked and installed for every frontier surface", () => {
  const lock = JSON.parse(readFileSync(join(root, "deploy/herdr-skill.lock.json"), "utf8"));
  const sh = readFileSync(join(root, "install.sh"), "utf8");
  assert.equal(lock.repository, "https://github.com/ogulcancelik/herdr");
  assert.match(lock.ref, /^v\d+\.\d+\.\d+$/);
  assert.match(lock.sha256, /^[0-9a-f]{64}$/);
  assert.match(sh, /herdr integration install "\$integration"/);
  assert.match(sh, /\.pi\/agent\/skills\/herdr/);
  assert.match(sh, /claude_config_dir\/skills\/herdr/);
  assert.match(sh, /codex_config_dir\/skills\/herdr/);
  assert.match(sh, /for integration in pi codex; do/);
  assert.match(sh, /CODEX_HOME/);
});

test("Pi resource merger preserves user settings and is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "gopilot-pi-settings-"));
  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify({ theme: "kept", skills: ["/user/skill"] }));
  const script = join(root, "scripts/install-pi-resources.mjs");
  for (let i = 0; i < 2; i += 1) {
    const result = spawnSync(process.execPath, [script, settings, root], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const merged = JSON.parse(readFileSync(settings, "utf8"));
  assert.equal(merged.theme, "kept");
  assert.deepEqual(merged.skills.filter(x => x === join(root, ".pi", "skills")), [join(root, ".pi", "skills")]);
  assert.deepEqual(merged.extensions, [join(root, ".pi", "extensions", "tool-call-repair.ts")]);
});

// ---------------------------------------------------------------------------
// Installer behaviour. The bash functions are real; the programs named in
// `stubs` (claude, npm, git.exe, sudo, docker...) are small stand-ins.
// ---------------------------------------------------------------------------
const noBash = process.platform === "win32" ? "install.sh runs on Linux and macOS only" : false;
const wslOnly = process.platform === "linux" ? false : "these functions only ever run inside WSL";

function writeStub(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
}
function sandbox(stubs = {}) {
  const home = mkdtempSync(join(tmpdir(), "gopilot-inst-"));
  const bin = join(home, "stubs");
  mkdirSync(bin);
  for (const [name, body] of Object.entries(stubs)) writeStub(join(bin, name), body);
  return { home, bin, env: { ...unitTestEnv(home), PATH: `${bin}:${process.env.PATH}`, USER: "tester" } };
}
function installSh(box, code, env = {}) {
  return spawnSync("bash", ["-c", `source "$INSTALL_SH"; ${code}`], {
    env: { ...box.env, INSTALL_SH: join(root, "install.sh"), ...env }, encoding: "utf8", input: "",
  });
}

test("install.sh forgets the Windows Claude folder an old launcher hands it", { skip: noBash }, () => {
  const r = installSh(sandbox(), 'printf %s "${CLAUDE_CONFIG_DIR-gone}"', { CLAUDE_CONFIG_DIR: "/mnt/c/Users/x/.claude" });
  assert.equal(r.stdout, "gone", r.stderr);
});

test("an old Claude Code is upgraded, a newer one is left alone", { skip: noBash }, () => {
  const npm = 'echo "$@" >> "$HOME/npm.log"; [ "$1" = install ] && echo "echo 2.1.358" > "$HOME/stubs/claude"; exit 0';
  for (const [version, upgraded] of [["2.1.215", true], ["2.0.999", true], ["2.1.358", false], ["2.2.0", false], ["3.0.1", false]]) {
    const box = sandbox({ npm, claude: `echo "${version} (Claude Code)"`, codex: "echo 1" });
    const r = installSh(box, "FULL=1; ensure_frontier_clis; claude_version");
    assert.equal(r.status, 0, r.stderr);
    const log = readFileSync(join(box.home, "npm.log"), "utf8");
    assert.equal(/install -g @anthropic-ai\/claude-code@2\.1\.358/.test(log), upgraded, `${version}: ${log}`);
    assert.equal(r.stdout.trim().split("\n").at(-1), upgraded ? "2.1.358" : version);
  }
});

test("an old Claude that stays first on PATH is a to-do, not a failed install", { skip: noBash }, () => {
  const box = sandbox({ npm: "exit 0", claude: "echo 2.1.215", codex: "echo 1" });
  const r = installSh(box, 'FULL=1; ensure_frontier_clis; printf "TODO %s\\n" "${TODOS[@]}"');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /TODO Update or remove the older Claude Code at .*stubs\/claude/);
});

test("inside WSL a program from the Windows drive does not count as installed", { skip: noBash }, () => {
  const r = installSh(sandbox(), `
    command() { if [[ "$1" == -v ]]; then printf %s "$FOUND"; else builtin command "$@"; fi; }
    for OS in wsl linux; do for FOUND in "/mnt/c/Users/x/AppData/Roaming/npm/claude" /usr/bin/claude; do
      if have claude; then printf "yes "; else printf "no "; fi; done; done`);
  assert.equal(r.stdout.trim(), "no yes yes yes", r.stderr);
});

test("the gopilot command starts from any folder, also when the path has spaces and quotes", { skip: noBash }, () => {
  const box = sandbox();
  const repo = join(box.home, "it's my & repo");
  mkdirSync(join(repo, "bin"), { recursive: true });
  // Stand-in for bin/gopilot.mjs: prints its arguments.
  writeFileSync(join(repo, "bin/gopilot.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const r = installSh(box, 'cd "$REPO"; install_gopilot_command; install_gopilot_command', { REPO: repo });
  assert.equal(r.status, 0, r.stderr);
  const run = spawnSync(join(box.home, ".local/bin/gopilot"), ["new", "/mnt/c/My Projects & more"], { env: box.env, encoding: "utf8", cwd: "/" });
  assert.equal(run.stdout.trim(), JSON.stringify(["new", "/mnt/c/My Projects & more"]), run.stderr);
});

test("somebody else's gopilot program is not replaced, an old Go-pilot link is", { skip: noBash }, () => {
  const box = sandbox();
  const target = join(box.home, ".local/bin/gopilot");
  writeStub(target, "echo mine");
  let r = installSh(box, 'install_gopilot_command; printf "TODO %s\\n" "${TODOS[@]}"');
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(target, "utf8"), /echo mine/);
  assert.match(r.stdout, /TODO Rename/);

  const linked = sandbox();
  const old = join(linked.home, "old/bin/gopilot.mjs");
  writeStub(old, "old");
  mkdirSync(join(linked.home, ".local/bin"), { recursive: true });
  symlinkSync(old, join(linked.home, ".local/bin/gopilot"));
  const before = readFileSync(old, "utf8");
  r = installSh(linked, "install_gopilot_command");
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(linked.home, ".local/bin/gopilot"), "utf8"), /written by install\.sh/);
  assert.equal(readFileSync(old, "utf8"), before, "the file behind the old link must stay");
});

test("the gopilot-auto skill reaches Claude, Codex and Pi and leaves other files alone", { skip: noBash }, () => {
  const box = sandbox();
  const repo = join(box.home, "repo");
  mkdirSync(join(repo, "skills/gopilot-auto"), { recursive: true });
  writeFileSync(join(repo, "skills/gopilot-auto/SKILL.md"), "new\n");
  writeFileSync(join(repo, "skills/gopilot-auto/auto.mjs"), "// auto\n", { mode: 0o755 });
  const targets = [".claude", ".agents"].map((d) => join(box.home, d, "skills/gopilot-auto"));
  for (const dir of targets) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "old\n");
    writeFileSync(join(dir, "notes.md"), "mine\n");
  }
  const r = installSh(box, 'cd "$HOME/repo"; FULL=1; install_auto_skill; cd "$HOME"; install_auto_skill');
  assert.equal(r.status, 0, r.stderr);
  for (const dir of targets) {
    assert.equal(readFileSync(join(dir, "SKILL.md"), "utf8"), "new\n");
    assert.equal(readFileSync(join(dir, "notes.md"), "utf8"), "mine\n");
    assert.equal(statSync(join(dir, "auto.mjs")).mode & 0o777, 0o644);
  }
});

// Stand-in for Git for Windows: answers like git.exe does, with Windows line ends.
const windowsGit = 'case "$3" in user.name) printf "Zoë Example\\r\\n";; user.email) printf "zoe@example.invalid\\r\\n";; core.autocrlf) printf "true\\r\\n";; *) exit 1;; esac';
function windowsBox(folder = "Program Files/Git") {
  const box = sandbox();
  const git = join(box.home, folder);
  writeStub(join(git, "cmd/git.exe"), windowsGit);
  writeStub(join(git, "mingw64/bin/git-credential-manager.exe"), "echo manager");
  box.env.PATH = `${join(git, "cmd")}:${box.env.PATH}`;
  return box;
}
const gitGlobal = (box, ...args) => spawnSync("git", ["config", "--global", ...args], { env: box.env, encoding: "utf8" }).stdout.trim();

test("missing git settings come from Windows, line endings only for /mnt/, nothing personal is shown", { skip: wslOnly }, () => {
  const box = windowsBox();
  const r = installSh(box, "OS=wsl; ensure_windows_git_settings; ensure_windows_git_settings");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(gitGlobal(box, "user.name"), "Zoë Example");
  assert.equal(gitGlobal(box, "user.email"), "zoe@example.invalid");
  assert.doesNotMatch(r.stdout + r.stderr, /Zoë|Example|zoe@/);
  assert.equal(gitGlobal(box, "core.autocrlf"), "", "a global line-ending setting would break Linux checkouts");
  assert.equal(gitGlobal(box, "--get-all", "includeIf.gitdir:/mnt/.path"), "~/.config/gopilot/git-windows.inc");
  const inc = (key) => spawnSync("git", ["config", "--file", join(box.home, ".config/gopilot/git-windows.inc"), key], { encoding: "utf8" }).stdout.trim();
  assert.equal(inc("core.autocrlf"), "true");
  const helper = spawnSync("bash", ["-c", inc("credential.helper")], { encoding: "utf8" });
  assert.equal(helper.stdout.trim(), "manager", `git runs the helper through a shell: ${helper.stderr}`);
});

test("the Windows sign-in helper runs from a folder with any legal name", { skip: wslOnly }, () => {
  const box = windowsBox("Program Files (x86)/Zoë's & Co $HOME;/Git");
  assert.equal(installSh(box, "OS=wsl; ensure_windows_git_settings").status, 0);
  const inc = join(box.home, ".config/gopilot/git-windows.inc");
  const value = spawnSync("git", ["config", "--file", inc, "credential.helper"], { encoding: "utf8" }).stdout.trim();
  // Git starts it with sh, which is not bash on Ubuntu.
  const helper = spawnSync("sh", ["-c", value], { encoding: "utf8" });
  assert.equal(helper.stdout.trim(), "manager", helper.stderr);
});

test("git settings the user already has stay as they are", { skip: wslOnly }, () => {
  const box = windowsBox();
  const inc = join(box.home, ".config/gopilot/git-windows.inc");
  mkdirSync(dirname(inc), { recursive: true });
  writeFileSync(inc, "# mine\n");
  gitGlobal(box, "user.name", "Kept");
  const r = installSh(box, "OS=wsl; ensure_windows_git_settings");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(gitGlobal(box, "user.name"), "Kept");
  assert.equal(gitGlobal(box, "user.email"), "zoe@example.invalid");
  assert.equal(readFileSync(inc, "utf8"), "# mine\n");
});

test("without Docker the installation goes on and says why that is fine", { skip: noBash }, () => {
  const box = sandbox({ sudo: "exit 1", brew: "exit 1" });
  const r = installSh(box, `
    have() { [[ "$1" != docker ]] && command -v "$1" >/dev/null; }
    ensure_docker; ensure_compose; printf "STATUS %s\\n" "$MEM0_STATUS"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /sessions work without it/);
  assert.match(r.stdout, /STATUS not started/);
});

test("Docker that does not start does not stop the Windows setup", { skip: noBash }, () => {
  const box = sandbox({ docker: "exit 1", systemctl: "exit 1", service: "exit 1", sleep: "exit 0" });
  const r = spawnSync("bash", [join(root, "scripts/oneclick-root.sh"), "post-restart"], { env: box.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Setup goes on/);
});

test("failing Go-pilot tests are a to-do in an update, not a half-finished installation", { skip: noBash }, () => {
  const r = installSh(sandbox({ node: "exit 1" }), 'run_smoke_tests; printf "GOES ON %s" "$TEST_RESULT"');
  assert.match(r.stdout, /GOES ON FAILED$/, r.stderr);
});

test("an empty gateway key is fine, a broken one is not", { skip: noBash }, () => {
  const box = sandbox();
  mkdirSync(join(box.home, "deploy"));
  const check = (line) => {
    writeFileSync(join(box.home, "deploy/.env"), line);
    return installSh(box, 'cd "$HOME"; gateway_key_ok').status;
  };
  assert.equal(check("WORKHORSE_GATEWAY_KEY=\n"), 0);
  assert.equal(check("OTHER=1\n"), 0);
  assert.equal(check("WORKHORSE_GATEWAY_KEY=sk-abc\n"), 0);
  assert.notEqual(check("WORKHORSE_GATEWAY_KEY=\u0016\n"), 0);
});

// `installBody` is what the stand-in for install.sh does after noting its call.
function updaterBox(installBody = "", stubs = {}) {
  const box = sandbox(stubs);
  const git = (cwd, ...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, env: box.env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  // A small repository stands in for Go-pilot: the updater is the real one, the
  // GitHub lookup, the unit tests and install.sh are recorders.
  const origin = join(box.home, "origin");
  mkdirSync(join(origin, "scripts"), { recursive: true });
  copyFileSync(join(root, "scripts/gopilot-update.sh"), join(origin, "scripts/gopilot-update.sh"));
  writeFileSync(join(origin, "scripts/gopilot-update-target.mjs"), `import { execFileSync } from "node:child_process";
const sha = execFileSync("git", ["-C", process.env.ORIGIN, "rev-parse", "main"], { encoding: "utf8" }).trim();
console.log(JSON.stringify({ ref: "origin/main", sha }));\n`);
  writeFileSync(join(origin, "scripts/run-tests.mjs"), `import { appendFileSync } from "node:fs";
if (process.env.TESTS_FAIL) process.exit(1);
appendFileSync(process.env.HOME + "/seen.log", "tests " + (process.env.CLAUDE_CONFIG_DIR ?? "unset") + " " + process.cwd() + "\\n");\n`);
  writeFileSync(join(origin, "scripts/routing-consistency.mjs"), "");
  // Its background program stands for anything an installation leaves running.
  writeFileSync(join(origin, "install.sh"), `sleep 15 >/dev/null 2>&1 &\necho "install \${CLAUDE_CONFIG_DIR-unset} $PWD" >> "$HOME/seen.log"\n${installBody}\n`);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "one");
  const first = git(origin, "rev-parse", "HEAD");
  const repo = join(box.home, "Go-pilot");
  git(box.home, "clone", "-q", origin, repo);
  writeFileSync(join(origin, "new.txt"), "two\n");
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "two");
  const second = git(origin, "rev-parse", "HEAD");

  const update = (args, env = {}) => spawnSync("bash", [join(repo, "scripts/gopilot-update.sh"), ...args], {
    env: { ...box.env, ORIGIN: origin, CLAUDE_CONFIG_DIR: join(box.home, "windows/.claude"), ...env }, encoding: "utf8",
  });
  return { box, git, origin, repo, first, second, update };
}

test("update and rollback run without the Windows Claude folder and not in /tmp", { skip: noBash }, () => {
  const { box, git, origin, repo, first, second, update } = updaterBox();
  let r = update(["--channel", "nightly", "--auto"], { TESTS_FAIL: "1" });
  assert.equal(r.status, 24, "a version that fails its tests must not be installed");
  assert.equal(git(repo, "rev-parse", "HEAD"), first);
  const hasLock = process.platform === "linux";
  const leftover = join(box.home, ".cache/gopilot/update.Cutoff");
  if (hasLock) git(repo, "worktree", "add", "-q", "--detach", leftover);
  r = update(["--channel", "nightly", "--auto"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(repo, "rev-parse", "HEAD"), second);
  assert.equal(existsSync(leftover), false, "what a cut-off update left on the disk is removed");
  if (hasLock) {
    const free = spawnSync("flock", ["-n", join(box.home, ".local/state/gopilot/update.lock"), "true"]);
    assert.equal(free.status, 0, "a program left running must not hold the lock");
  }
  r = update(["--rollback"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(repo, "rev-parse", "HEAD"), first);

  const seen = readFileSync(join(box.home, "seen.log"), "utf8").trim().split("\n");
  assert.equal(seen.length, 4);
  if (hasLock) {
    // Another update holds the lock for a second; ours must start after it.
    spawnSync("bash", ["-c", `exec 8>>"$HOME/.local/state/gopilot/update.lock"; flock 8
      (sleep 1; echo "other update done" >> "$HOME/seen.log") & exec 8>&-
      bash "$1" --channel nightly --auto`, "two", join(repo, "scripts/gopilot-update.sh")], { env: { ...box.env, ORIGIN: origin } });
    const later = readFileSync(join(box.home, "seen.log"), "utf8").trim().split("\n").slice(4);
    assert.deepEqual(later.map((x) => x.split(" ")[0]), ["other", "tests", "install"]);
  }
  for (const line of seen) assert.match(line, /^(tests|install) unset /);
  for (const line of seen.filter((x) => x.startsWith("tests"))) assert.match(line, /\.cache\/gopilot\/update\./);
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1, "no worktree is left behind");
  assert.equal(existsSync(join(box.home, "windows")), false);
});

test("an installation that was cut off is finished at the next start, and never blocks it for long", { skip: noBash }, () => {
  // Like the real install.sh: the mark stays when a part the sessions need is missing.
  const { box, git, repo, second, update } = updaterBox(
    'mark="$HOME/.local/state/gopilot/install-pending"; : > "$mark"; [ ! -e "$HOME/blocked" ] || exit 1; rm -f "$mark"',
    { curl: '[ ! -e "$HOME/offline" ]' });
  const installs = () => readFileSync(join(box.home, "seen.log"), "utf8").split("\n").filter((x) => x.startsWith("install")).length;
  const mark = join(box.home, ".local/state/gopilot/install-pending"), tried = join(box.home, ".local/state/gopilot/install-tried");
  const open = (env) => update(["--channel", "nightly", "--auto"], env);
  const blocked = join(box.home, "blocked"), offline = join(box.home, "offline");

  writeFileSync(blocked, "");
  let r = open();
  assert.equal(r.status, 22, "nothing usable is installed yet");
  assert.equal(git(repo, "rev-parse", "HEAD"), second);
  r = open();
  assert.equal(r.status, 22, r.stdout);
  assert.equal(installs(), 2, "already on the newest version, but the installation goes on");

  // From here on a working command, Claude and Herdr are there.
  mkdirSync(join(box.home, ".local/bin"), { recursive: true });
  for (const name of ["gopilot", "claude", "herdr"]) writeStub(join(box.home, ".local/bin", name), "exit 0");
  rmSync(tried);
  writeFileSync(offline, "");
  r = open();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no internet/i);
  assert.equal(installs(), 2, "without internet nothing is tried");
  rmSync(offline);
  r = open();
  assert.equal(r.status, 0, "a failed repair must not stop the start");
  assert.match(r.stdout, /Go-pilot works.*tries again/);
  assert.equal(installs(), 3);
  r = open();
  assert.equal(r.status, 0);
  assert.equal(installs(), 3, "the start right after a failed try is quick");
  r = update(["--channel", "nightly"]);
  assert.equal(r.status, 22, "Update Go-pilot tries at once and says that it did not work");
  assert.equal(installs(), 4);

  rmSync(blocked);
  const hourAgo = new Date(Date.now() - 3600_000);
  utimesSync(tried, hourAgo, hourAgo);
  r = open({ ORIGIN: join(box.home, "nowhere") }); // the version check is down, the downloads are not
  assert.equal(r.status, 0, r.stderr);
  assert.equal(installs(), 5);
  assert.equal(existsSync(mark), false);
  assert.equal(open().status, 0);
  assert.equal(installs(), 5, "a finished installation is not repeated");

  // Automatic updates may be off (after a rollback); the repair still runs.
  writeFileSync(mark, "");
  rmSync(tried, { force: true });
  r = update(["--repair"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(installs(), 6);
});

// A copy of Go-pilot with the real install.sh in an empty home. Stand-ins: npm and
// curl "download" tiny programs unless $HOME/no-<name> exists; Docker does not work.
function wholeInstall() {
  const program = (name, body) => `mkdir -p "$HOME/.npm-global/bin"; printf '%s\n' '#!/bin/sh' '${body}' > "$HOME/.npm-global/bin/${name}"; chmod +x "$HOME/.npm-global/bin/${name}"`;
  const herdr = '#!/bin/sh\ncase "$1" in --version) echo "herdr 0.7.3";; integration) echo "pi: current"; echo "codex: current";; esac\n';
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const box = sandbox({
    npm: `echo "npm $*" >> "$HOME/calls.log"
case "$*" in
  "prefix -g") echo "$HOME/.npm-global";;
  *claude-code@*) [ ! -e "$HOME/no-claude" ] || exit 1; ${program("claude", "echo 2.1.358")};;
  *pi-coding-agent@*) [ ! -e "$HOME/no-pi" ] || exit 1; ${program("pi", "echo 0.81.1")};;
  *codex@*) [ ! -e "$HOME/no-codex" ] || exit 1; ${program("codex", "echo 0.144.6")};;
esac`,
    curl: `echo "curl $*" >> "$HOME/calls.log"
for out; do :; done
case "$*" in
  *SKILL.md*) [ ! -e "$HOME/no-skill" ] || exit 22; echo skill > "$out";;
  *releases/download*) [ ! -e "$HOME/no-herdr" ] || exit 22; cp "$HOME/herdr-file" "$out";;
  *) exit 7;;
esac`,
    claude: "echo 2.1.215", docker: "exit 1", sudo: "exit 1", brew: "exit 1",
  });
  writeFileSync(join(box.home, "herdr-file"), herdr);
  const repo = join(box.home, "Go-pilot");
  for (const part of ["install.sh", "CLAUDE.md", "bin", "config", "deploy", "scripts", "skills", "src", ".pi"]) {
    if (existsSync(join(root, part))) cpSync(join(root, part), join(repo, part), { recursive: true, filter: (f) => !/mem0-src|deploy[\\/]\.env$/.test(f) });
  }
  writeFileSync(join(repo, "scripts/run-tests.mjs"), "");
  const lock = join(repo, "deploy/herdr-skill.lock.json");
  writeFileSync(lock, JSON.stringify({ ...JSON.parse(readFileSync(lock, "utf8")), sha256: sha("skill\n") }));
  // Not the PATH of this computer: once Go-pilot is installed, its programs are on it.
  box.env.PATH = [box.bin, dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  const env = { ...box.env, GOPILOT_HERDR_SHA256: sha(herdr), GOPILOT_RETRY_DELAY: "0", CLAUDE_CONFIG_DIR: "" };
  const install = (without = [], args = ["--full"]) => {
    for (const name of ["claude", "pi", "codex", "herdr", "skill"]) rmSync(join(box.home, `no-${name}`), { force: true });
    for (const name of without) writeFileSync(join(box.home, `no-${name}`), "");
    writeFileSync(join(box.home, "calls.log"), "");
    const r = spawnSync("bash", [join(repo, "install.sh"), ...args], { env, encoding: "utf8", input: "" });
    return { ...r, calls: readFileSync(join(box.home, "calls.log"), "utf8") };
  };
  return { box, install, mark: join(box.home, ".local/state/gopilot/install-pending") };
}

test("an installation without a part the sessions need is marked, fails, and is finished by the next one", { skip: noBash }, () => {
  for (const [missing, words] of [["claude", /Claude Code/], ["herdr", /Herdr/]]) {
    const { box, install, mark } = wholeInstall();
    let r = install([missing]);
    assert.notEqual(r.status, 0, `${missing}: ${r.stdout}`);
    assert.equal(existsSync(mark), true, missing);
    assert.match(r.stderr, words);
    assert.match(r.stderr, /open Go-pilot again/i);
    assert.doesNotMatch(r.stdout, /Go-pilot ready/);
    const command = spawnSync(join(box.home, ".local/bin/gopilot"), ["--help"], { env: box.env, encoding: "utf8" });
    assert.equal(command.status, 0, "every session needs the gopilot command, so it is there in any case");
    assert.ok(existsSync(join(box.home, ".claude/skills/gopilot-orchestrate/SKILL.md")), "the rest is still installed");
    const wanted = missing === "claude" ? /claude-code@/g : /releases\/download/g;
    assert.ok(r.calls.match(wanted).length >= 2, "a download that fails is tried again");
    r = install();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(existsSync(mark), false, r.stdout);
    assert.match(r.stdout, /Go-pilot ready/);
  }
});

test("an older Claude that starts instead of the new one is named with its place", { skip: noBash }, () => {
  const { box, install, mark } = wholeInstall();
  const older = join(box.home, ".local/bin/claude");
  mkdirSync(dirname(older), { recursive: true });
  writeFileSync(older, "#!/bin/sh\necho 2.1.215\n", { mode: 0o755 });
  const r = install();
  assert.notEqual(r.status, 0, r.stdout);
  assert.equal(existsSync(mark), true);
  assert.ok(r.stderr.includes(`an older one is at ${older}`), r.stderr);
});

test("a failed optional download never ends the installation and leaves no mark", { skip: noBash }, () => {
  const { box, install, mark } = wholeInstall();
  for (const args of [["--full"], ["--one-click"]]) {
    const r = install(["pi", "codex", "skill"], args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(existsSync(mark), false);
    assert.match(r.stdout, /TODO:[\s\S]*Herdr/);
    assert.ok(existsSync(join(box.home, ".claude/skills/gopilot-orchestrate/SKILL.md")));
  }
});

test("unit tests get a throwaway home and never the real Claude folder", () => {
  const env = unitTestEnv("/throwaway", { PATH: "/bin", HOME: "/real", CLAUDE_CONFIG_DIR: "/real/.claude", CODEX_HOME: "/real/.codex" });
  assert.equal(env.PATH, "/bin");
  assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
  assert.doesNotMatch(JSON.stringify(env), /real/);
});

test("PowerShell files are plain ASCII, or say that they are not", () => {
  // Windows PowerShell 5.1 reads a file without a byte-order mark in the PC's own
  // code page: one curly quote or long dash can break the script.
  const listed = ["setup-windows.ps1", "install.ps1", ...readdirSync(join(root, "desktop/windows")).filter((f) => f.endsWith(".ps1")).map((f) => `desktop/windows/${f}`)];
  assert.ok(listed.length >= 8);
  for (const file of listed) {
    const bytes = readFileSync(join(root, file));
    const marked = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    assert.ok(marked || bytes.every((b) => b < 128), file);
  }
});

test("no unfinished placeholder is left in what the user reads", () => {
  for (const file of ["README.md", "CHANGELOG.md", "docs/INSTALL.md", "docs/RUNBOOK.md", "setup.cmd", "setup-windows.ps1", "setup-macos.command", "install.sh"]) {
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /@@|TBD/, file);
  }
});

// ---------------------------------------------------------------------------
// Windows scripts, run by the real Windows PowerShell.
// ---------------------------------------------------------------------------
const noPowerShell = process.platform === "win32" ? false : "needs Windows PowerShell";
function powershell(command, env = {}) {
  return spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], {
    env: { ...process.env, ...env }, encoding: "utf8",
  });
}

test("setup checks this PC before it asks for permission or changes anything", () => {
  const ps = readFileSync(join(root, "setup-windows.ps1"), "utf8");
  const main = ps.slice(ps.indexOf("Go-pilot one-click setup"));
  const check = main.indexOf("Test-ThisPC");
  assert.ok(check > 0);
  for (const later of ["RunAs", "wsl.exe", "dism.exe", "Set-Resume"]) assert.ok(check < main.indexOf(later), later);
  assert.match(ps, /\{ 2 \} else \{ 12 \}/);
});

test("too little disk or memory gives one plain sentence with the next step", { skip: noPowerShell }, () => {
  // Loads only the functions of the script, so nothing is installed here.
  const load = `$a=[Management.Automation.Language.Parser]::ParseFile($env:PS1,[ref]$null,[ref]$null);
    $a.FindAll({$args[0] -is [Management.Automation.Language.FunctionDefinitionAst]},$true) | ForEach-Object { . ([scriptblock]::Create($_.Extent.Text)) };`;
  const run = (code) => {
    const r = powershell(load + code, { PS1: join(root, "setup-windows.ps1") });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  assert.match(run("Get-DiskProblem 1.75 12 'C:'"), /^Drive C: has 1.[78] GB free and Go-pilot needs 12 GB\. .*open setup\.cmd again\.$/);
  assert.equal(run("Get-DiskProblem 12 12 'C:'"), "");
  assert.match(run("Get-MemoryWarning 7.4 16"), /^Windows has only 7.4 GB .*Restart Windows.*$/);
  assert.equal(run("Get-MemoryWarning 10 16"), "");
});

test("after a rollback the next start does not install the same update again", { skip: noPowerShell }, () => {
  const dir = mkdtempSync(join(tmpdir(), "gopilot-app-"));
  copyFileSync(join(root, "desktop/windows/GoPilot.ps1"), join(dir, "GoPilot.ps1"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ distro: "Ubuntu", linuxUser: "x", repoLinuxPath: "/x", repoWindowsPath: dir, updateChannel: "nightly", autoUpdate: true, autoStartVoice: false }));
  // A function named wsl.exe stands in for WSL: it accepts everything and succeeds.
  // It says which commit is active, and `newer` is how far that is past the marked one.
  const act = (action, head = "a".repeat(40), newer = 0, code = 0) => {
    const r = powershell(`function Start-Process {}; function wsl.exe { $global:LASTEXITCODE = 0; if ($args -contains 'rev-parse') { $env:HEAD } elseif ($args -contains 'rev-list') { "0\`t$env:NEWER" } else { $global:LASTEXITCODE = [int]$env:RC; Write-Error 'why it stopped' } }; & (Join-Path $env:APP 'GoPilot.ps1') -Action ${action} -Silent`,
      { APP: dir, LOCALAPPDATA: dir, HEAD: head, NEWER: String(newer), RC: String(code) });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, "")).autoUpdate;
  };
  const mark = join(dir, "updates-paused.txt");
  assert.equal(act("Rollback"), false);
  assert.equal(act("Launch"), false);
  assert.equal(act("Update"), true);
  assert.equal(existsSync(mark), false);
  assert.match(readFileSync(join(dir, "Go-pilot/logs/launcher.log"), "utf8"), /why it stopped/, "the log the person is sent to has the reason");

  // After a rollback to July, July's launcher does the update and knows no mark.
  assert.equal(act("Rollback"), false);
  assert.equal(act("Launch", "b".repeat(40), 3), true, "one click on Update is enough");
  assert.equal(existsSync(mark), false);

  // 22: the older version is active, only one of its downloads did not work.
  assert.equal(act("Rollback", undefined, 0, 22), false, "it is a rollback all the same");
  assert.equal(existsSync(mark), true);
});

test("a line on the error stream does not make a good update look failed", { skip: noPowerShell }, () => {
  const dir = mkdtempSync(join(tmpdir(), "gopilot-sync-"));
  copyFileSync(join(root, "desktop/windows/GoPilot.ps1"), join(dir, "GoPilot.ps1"));
  mkdirSync(join(dir, "desktop/windows"), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ distro: "Ubuntu", linuxUser: "x", repoLinuxPath: "/x", repoWindowsPath: dir, updateChannel: "nightly", autoUpdate: true, autoStartVoice: false }));
  // Stand-in for the app installer: it complains, goes on, and ends with $env:RC.
  writeFileSync(join(dir, "desktop/windows/Install-GoPilotApp.ps1"), "[Console]::Error.WriteLine('only a remark')\r\nStart-Sleep -Milliseconds 300\r\nSet-Content (Join-Path $env:APP 'synced.txt') x\r\nexit [int]$env:RC\r\n");
  const update = (rc) => powershell("function wsl.exe { $global:LASTEXITCODE = 0 }; & (Join-Path $env:APP 'GoPilot.ps1') -Action Update -Silent; exit $LASTEXITCODE", { APP: dir, LOCALAPPDATA: dir, RC: rc });
  const good = update("0");
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.ok(existsSync(join(dir, "synced.txt")), "shortcuts and settings are refreshed");
  assert.equal(update("3").status, 1, "a refresh that really failed is not hidden");
  assert.match(readFileSync(join(dir, "Go-pilot/logs/launcher.log"), "utf8"), /only a remark/);
});

test("setup.cmd opened from a PowerShell 7 window still finds the basic commands", { skip: noPowerShell }, () => {
  // The real setup.cmd; the stand-in for setup-windows.ps1 only prints what it got.
  const dir = mkdtempSync(join(tmpdir(), "gopilot-setup-"));
  copyFileSync(join(root, "setup.cmd"), join(dir, "setup.cmd"));
  writeFileSync(join(dir, "setup-windows.ps1"), 'param($BootstrapPath, [switch]$SkipGatewayKey)\r\n"key=$SkipGatewayKey path=$env:PSModulePath"\r\nexit 0\r\n');
  const r = spawnSync("cmd.exe", ["/d", "/c", ".\\setup.cmd", "-SkipGatewayKey"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, TEMP: dir, TMP: dir, PSModulePath: "C:\\only-for-powershell-7" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /key=True path=/);
  assert.doesNotMatch(r.stdout, /only-for-powershell-7/);
});
