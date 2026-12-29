#!/usr/bin/env node
// Can every live measuring tool report a failure? Each check below builds a broken situation and expects it to be seen.
// Needs the real Herdr and a Linux user manager. The pure half is harness.test.mjs.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_URL, HERE, HOME, run, sh, until, userEnv } from "./lib/base.mjs";
import { calls, fingerprint, together } from "./lib/apilog.mjs";
import { ask, herdr, herdrUp, openPane, toPrompt, type } from "./lib/herdr.mjs";
import { clearKernelLog, kernelLog, outsideSlice, parseKills } from "./lib/kernel.mjs";
import { mark } from "./lib/marks.mjs";
import { meminfo } from "./lib/memory.mjs";
import { serve } from "./fake-api.mjs";
import { checkMutations } from "./mutate.mjs";

const expect = (what, ok, detail = "") => mark("SELF", what, !!ok, "=", true, "", detail);
const HOG = join(HERE, "hog.mjs");
const post = (text, token) => fetch(`${API_URL}/v1/messages`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ model: "m", stream: true, tools: [{ name: "Bash" }], messages: [{ role: "user", content: text }] }) }).then((r) => r.text());

const server = await serve();
if (!herdrUp()) { spawn("herdr", ["--session", "gopilot", "server"], { env: userEnv(), detached: true, stdio: "ignore" }).unref(); await until(herdrUp, 15_000); }

const pane = openPane(HOME, "selfcheck");
expect("a pane where nobody answers gives no time", (await ask({ pane }, "MARK-NOBODY", 2000)) === null);
expect("a pane that is not there gives no time", (await ask({ pane: "w99:p9" }, "MARK-GONE", 1000)) === null);
expect("a shell is not taken for a working Claude", !(await toPrompt(pane, "selfcheck", 2000)).ok);
type(pane, "sleep 1; printf 'REP%s\\n' 'LY(MARK-LATE)'"); // in two parts, so that the typed line is not the answer
expect("a late answer is measured as late", (await ask({ pane }, "MARK-LATE", 5000)) >= 900);

await Promise.all([post("MARK-Q1 [[SLOW:300]]", "a"), post("MARK-Q2 [[SLOW:300]]", "b")]);
await post("MARK-Q3 [[SLOW:300]]", "a"); await post("MARK-Q4 [[SLOW:300]]", "a");
const of = (...marks) => calls().filter((c) => marks.some((m) => c.newMarks.includes(m)));
expect("requests side by side arrive together", together(of("MARK-Q1", "MARK-Q2")).spread < 250);
expect("requests one after the other do not", together(of("MARK-Q3", "MARK-Q4")).spread >= 300);
expect("the wrong login is seen", of("MARK-Q2")[0].token === fingerprint("b") && of("MARK-Q2")[0].token !== fingerprint("a"));

const free = meminfo().availableMB, hog = spawn(process.execPath, [HOG, "600", "60"], { stdio: "ignore" });
const least = Math.min(free, ...(await (async () => { const seen = []; await until(() => { seen.push(meminfo().availableMB); return free - seen.at(-1) >= 450; }, 20_000, 200); return seen; })()));
expect("600 MB taken by a program are seen in the available memory", free - least >= 450, `${free} -> ${least} MB`);
hog.kill("SIGKILL");
clearKernelLog();
const scope = (...extra) => run("systemd-run", ["--user", "--scope", "-q", "--collect", ...extra, "-p", "MemoryMax=300M", "-p", "MemorySwapMax=0", process.execPath, HOG, "600", "1"]);
const stopped = scope(), kills = parseKills(kernelLog("selfcheck") ?? "");
expect("a program over its limit is stopped, and the kernel log shows it", stopped.code !== 0 && kills.length >= 1, `exit ${stopped.code ?? stopped.signal}, ${kills.length} kills`);
expect("a stop outside gopilot.slice is reported as outside", outsideSlice(kills).length === kills.length && kills.length > 0);

const tree = mkdtempSync(join(tmpdir(), "selfcheck-"));
mkdirSync(join(tree, "t"));
writeFileSync(join(tree, "a.mjs"), "export const add = (a, b) => a + b;\nexport const unused = 1;\n");
writeFileSync(join(tree, "t/a.test.mjs"), "import test from 'node:test';import assert from 'node:assert/strict';import{add}from'../a.mjs';test('adds',()=>assert.equal(add(1,2),3));");
const m = (find, replace) => ({ file: "a.mjs", find, replace, test: "t/a.test.mjs" }), quiet = () => {};
expect("a removed feature that its test notices is accepted", checkMutations(tree, [m("a + b", "a - b")], quiet).length === 0);
expect("a test that stays green without the feature is reported", /STILL GREEN/.test(checkMutations(tree, [m("unused = 1", "unused = 2")], quiet)[0]));
expect("a change that only breaks the file is reported", /not valid code/.test(checkMutations(tree, [m("a + b", "a +")], quiet)[0]));
expect("the test tree is left as it was", existsSync(join(tree, "a.mjs")) && checkMutations(tree, [m("a + b", "a * b")], quiet).length === 0);

herdr("workspace", "close", String(pane).split(":")[0]);
server.close(); server.closeAllConnections();
sh("herdr session stop gopilot");
process.exit(0);
