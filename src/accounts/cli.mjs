// gopilot account add|list|remove|signin|default
import {
  NAME, accountDir, changeAccount, ensureFolder, findAccount, listAccounts, readList, removeFolder,
  sessionsUsing, setDefault, settingsStamp,
} from "./accounts.mjs";
import { createAsk, isYes } from "./ask.mjs";
import { claudeLogin, claudeVersion, loginStatus } from "./claude.mjs";
import { isWsl, openInNotepad } from "./windows.mjs";

const OK = 0, FAILED = 1, USAGE_ERROR = 2, NOT_FOUND = 3, NEEDS_OWNER = 4;

const USAGE = `Claude accounts in Go-pilot

  gopilot account add <name>            add an account with a login that lasts one year
  gopilot account add <name> --normal   add an account with Claude's normal login (about 30 days)
  gopilot account list                  show the accounts and whether they are signed in
  gopilot account default <name>        use this account for new sessions
  gopilot account signin <name>         sign in again, or finish an "add" you stopped
  gopilot account remove <name>         remove an account from Go-pilot

<name> is a short word you choose, such as work or home. Not your email.
Small letters, digits and "-"; it starts with a letter; at most 20 characters.`;

const KIND = { year: "one-year login", normal: "normal login" };

export async function main(argv, {
  stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env,
  claude = { claudeLogin, claudeVersion, loginStatus }, notepad = openInNotepad, wsl = isWsl(),
} = {}) {
  const say = (text = "") => stdout.write(`${text}\n`);
  const complain = (text) => stderr.write(`${text}\n`);
  const { ask, close } = createAsk(stdin, stdout);
  const today = () => new Date().toISOString().slice(0, 10);

  // What was typed is never repeated in a message: it may be an email or a token.
  function wrongUsage(text) {
    complain(text);
    complain(`\n${USAGE}`);
    return USAGE_ERROR;
  }

  function claudeIsMissing() {
    if (!claude.claudeVersion({ env }).missing) return false;
    complain("Claude Code is not installed in this Linux yet. Run the Go-pilot installer again, then repeat this command.");
    return true;
  }

  const check = (name) => {
    const dir = accountDir(name, env);
    return claude.loginStatus(dir, { env, cwd: dir ?? undefined });
  };

  function finished(name) {
    const inUse = changeAccount(name, { addedOn: today(), untouched: undefined }, env);
    say();
    say(`Done. The account "${name}" is ready.`);
    say(inUse === name ? "New sessions use it by default." : `New sessions still use "${inUse}". To change that: gopilot account default ${name}`);
    say("The first session may show Claude's own screens first: a colour theme, safety notes, and \"Do you trust this folder?\". Choose Yes there.");
    say("Later Claude may ask whether auto mode should be your default. Both answers are fine: Go-pilot still asks before Claude deletes, publishes or sends something.");
    return OK;
  }

  async function yearLogin(name) {
    const account = findAccount(name, env);
    const renewing = account.addedOn !== null;
    const file = `${accountDir(name, env)}/settings.json`;
    const before = account.untouched ?? settingsStamp(name, env);
    // Saving without pasting changes only the time. A token is much longer than
    // the placeholder, but as long as the token it replaces.
    const same = (stamp) => (renewing ? stamp === before : stamp?.split("-")[0] === before.split("-")[0]);

    say("This login lasts one year. It cannot use the claude.ai connectors (Slack, Gmail, Drive, Notion and so on) or Remote Control. For those, use --normal, which lasts about 30 days.");
    say();
    say("Step 1 of 3: get a token");
    say(wsl ? "  Open Ubuntu from the Start menu. Use that new window, not a Go-pilot pane. Type:" : "  Open a new terminal window, not a Go-pilot pane. Type:");
    say("      claude setup-token");
    say("  Your browser opens. Check that it shows the Claude account you want for this name, then approve.");
    say("  The window then shows one long text that starts with sk-ant-. That is the token. Treat it like a password.");
    say();
    say("Step 2 of 3: save the token");
    say(notepad(file) ? "  Notepad opens with this account's settings file." : "  Open this account's settings file in a text editor.");
    say(`  The file: ${file}`);
    say(renewing
      ? "  Replace the old token after CLAUDE_CODE_OAUTH_TOKEN with the new one."
      : "  Replace the words PASTE-HERE with the token.");
    say("  Keep the quotation marks around it. The token must be on one line, without spaces. Then save and close.");
    say();

    let question = "Step 3 of 3: press Enter here when the file is saved (or type q to stop) ";
    for (;;) {
      const answer = await ask(question);
      say();
      let trouble;
      if (/^q/i.test(answer ?? "")) trouble = "Stopped.";
      else if (answer?.length > 10) trouble = "That looked like a token. Do not paste it in this window; put it in the settings file, save, and only then press Enter.";
      else if (same(settingsStamp(name, env))) trouble = "There is no new token in the settings file yet. Did you paste it and save the file?";
      else {
        const status = check(name);
        if (status.loggedIn) {
          say("Claude found a token. Only the first message in a session shows whether it is the right one.");
          say(`If Claude then says it is not logged in, or that the token is invalid, run: gopilot account signin ${name}`);
          return finished(name);
        }
        trouble = status.checked
          ? "Claude finds no login in that file. Usual reasons: a quotation mark is missing, or the token has a line break in it."
          : "Claude did not answer in time, so the login could not be checked. Try once more.";
      }
      complain(trouble);
      if (answer === null || /^q/i.test(answer)) {
        complain(`The account "${name}" is ${renewing ? "unchanged" : "not signed in yet"}. To go on later: gopilot account signin ${name}`);
        return NEEDS_OWNER;
      }
      question = "Correct the file, save it, and press Enter again (or type q to stop) ";
    }
  }

  function normalLogin(name) {
    say("Claude now opens its own login in your browser. Check that the browser shows the Claude account you want for this name.");
    say("This login lasts about 30 days; then sign in again with the same command.");
    say();
    const done = claude.claudeLogin(accountDir(name, env), { env });
    const status = check(name);
    if (done && status.loggedIn) {
      if (name !== "main") return finished(name);
      say('Done. The account "main" is signed in.');
      return OK;
    }
    complain(status.checked || !done ? "The login was not finished." : "Claude did not answer in time, so the login could not be checked.");
    complain(`To try again: gopilot account signin ${name}`);
    return NEEDS_OWNER;
  }

  async function add(name, kind) {
    const known = name === "main" || listAccounts(env, claude.loginStatus).some((account) => account.name === name);
    if (known) {
      complain(`There is already an account with that name. To sign in again: gopilot account signin ${name}`);
      return FAILED;
    }
    if (claudeIsMissing()) return FAILED;
    changeAccount(name, { kind }, env);
    return signIn(name);
  }

  async function signIn(name) {
    const account = findAccount(name, env);
    if (claudeIsMissing()) return FAILED;
    if (name === "main") return normalLogin(name);
    const lost = settingsStamp(name, env) === null;
    if (!ensureFolder(name, account.kind, env)) {
      say("Note: your main Claude settings could not be read, so this account starts with Claude's standard settings.");
    }
    if (account.kind === "normal") return normalLogin(name);
    if (lost) changeAccount(name, { addedOn: null, untouched: settingsStamp(name, env) }, env); // the token went with the old file
    return yearLogin(name);
  }

  function list() {
    readList(env); // a damaged list must not look like "no accounts"
    const accounts = listAccounts(env, claude.loginStatus);
    if (accounts.length === 0) {
      say("No account yet. Add one with: gopilot account add work");
      say('("work" is an example; choose any short name, but not your email.)');
      return OK;
    }
    const width = Math.max(...accounts.map((account) => account.name.length));
    for (const account of accounts) {
      const status = account.name !== "main" && !account.signedIn ? { checked: true, loggedIn: false } : check(account.name);
      const signIn = `run: gopilot account signin ${account.name}`;
      const state = !status.checked ? "could not be checked"
        : !status.loggedIn ? `not signed in, ${signIn}`
          : account.daysLeft === null ? "signed in"
            : account.daysLeft <= 0 ? `the year is over, ${signIn}`
              : `signed in, ${account.daysLeft} ${account.daysLeft === 1 ? "day" : "days"} left`;
      say(`${account.name.padEnd(width)}  ${KIND[account.kind].padEnd(KIND.year.length)}  ${state}${account.default ? "  (default)" : ""}`);
    }
    return OK;
  }

  async function remove(name) {
    if (name === "main") {
      complain("The account main cannot be removed: it is your normal Claude folder.");
      return FAILED;
    }
    const account = findAccount(name, env);
    const inUse = sessionsUsing(name, env);
    if (inUse.open.length > 0) {
      complain(`The account "${name}" is in use by: ${inUse.open.join(", ")}.`);
      complain("Close those sessions first (gopilot close <session>), or give them another account (gopilot move <session> <account>).");
      return FAILED;
    }
    say(`This removes the login and settings of "${name}" from this computer. Your conversations, skills and projects stay.`);
    if (inUse.closed.length > 0) say(`These closed sessions need another account before you open them again: ${inUse.closed.join(", ")}. For each: gopilot move <session> <account>`);
    const answer = await ask(`Remove "${name}"? Type yes or no: `);
    say();
    if (!isYes(answer)) {
      say("Nothing was removed.");
      return OK;
    }
    removeFolder(name, env);
    const next = changeAccount(name, null, env);
    say(`Removed. New sessions now use "${next}".`);
    if (account.kind === "year") say("The token itself stays valid until its year is over. If someone else may have seen it, end it in your settings on claude.ai.");
    return OK;
  }

  try {
    const [action, ...rest] = argv;
    const flags = rest.filter((word) => word.startsWith("-"));
    const names = rest.filter((word) => !word.startsWith("-"));
    if (["help", "--help", "-h"].includes(action) || flags.some((flag) => ["--help", "-h"].includes(flag))) {
      say(USAGE);
      return OK;
    }
    if (action === "list" && rest.length === 0) return list();
    if (!["add", "remove", "signin", "default"].includes(action)) return wrongUsage("Say what to do with the accounts.");
    if (names.length !== 1) return wrongUsage(names.length === 0 ? "The name of the account is missing." : "Give exactly one name, and nothing after it. Never type a token here.");
    if (flags.length > 0 && !(action === "add" && flags.every((flag) => flag === "--normal"))) return wrongUsage("That option does not exist here.");
    const [name] = names;
    if (!NAME.test(name)) return wrongUsage("That name cannot be used.");

    if (action === "add") return await add(name, flags.length > 0 ? "normal" : "year");
    if (action === "signin") return await signIn(name);
    if (action === "remove") return await remove(name);
    setDefault(name, env);
    say(`New sessions now use "${name}". Sessions that are already open keep their account.`);
    return OK;
  } catch (error) {
    if (error.code === "NO_ACCOUNT") {
      complain(error.message);
      return NOT_FOUND;
    }
    // Our own messages are safe to show. Others may quote a file, so only their code is.
    complain(["ACCOUNT", "ACCOUNT_LIST"].includes(error.code) ? error.message : `That did not work (${error.code ?? "unexpected problem"}). Run: gopilot doctor`);
    return FAILED;
  } finally {
    close();
  }
}
