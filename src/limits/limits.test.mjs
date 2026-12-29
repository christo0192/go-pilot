import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ceilingFor, createLimits } from "./limits.mjs";
import { runProgram } from "./run.mjs";

const MB = 1024 * 1024;
const WSL_8GB = { totalMB: 7940, availableMB: 7273 };

// Stands for systemctl and systemd-run of one user session. It keeps the
// ceiling, refuses OOMPolicy when told to, and answers with the kernel's limit.
function fakeSystemd({ max = null, tasks = 0, countsTasks = true, usedMB = 0, manager = true, oomPolicy = true, enforces = true, stubborn = false, slowFirst = false } = {}) {
  const state = { max, tasks, usedMB, calls: [], alive: true };
  const done = (stdout = "", status = 0) => ({ status, stdout, stderr: "", missing: false, timedOut: false });
  const run = (command, args) => {
    state.calls.push([command, ...args].join(" "));
    if (slowFirst && state.calls.filter((c) => c === state.calls.at(-1)).length === 1) return { ...done("", null), timedOut: true };
    if (!manager) return done("", 1);
    if (command === "systemd-run") {
      if (args.includes("OOMPolicy=continue") && !oomPolicy) return done("", 1);
      return done(enforces ? `${64 * MB}\n` : "max\n");
    }
    if (args[1] === "set-property") {
      state.max = Number(args.find((a) => a.startsWith("MemoryMax=")).match(/\d+/)[0]) * MB;
      return done();
    }
    if (args[1] === "show" && args[2] === "gopilot.slice") {
      return done(`MemoryMax=${state.max ?? "infinity"}\nMemoryCurrent=${state.usedMB * MB}\nTasksCurrent=${(countsTasks && state.tasks) || "[not set]"}\n`);
    }
    if (args[1] === "show") return done(`ActiveState=${state.alive ? "active" : "inactive"}\n`);
    if (args[1] === "stop" && !stubborn) state.alive = false;
    if (args[1] === "kill") state.alive = false;
    if (args[1] === "is-active") return done("", state.alive ? 0 : 3);
    return done();
  };
  return { state, run };
}

function limitsWith(options = {}, { memory = WSL_8GB, config, ...extra } = {}) {
  const systemd = fakeSystemd(options);
  const limits = createLimits({
    run: systemd.run,
    platform: "linux",
    uid: 1000,
    env: { HOME: "/home/someone" },
    readMemory: () => memory,
    readText: () => { if (config === undefined) throw new Error("no file"); return config; },
    ...extra,
  });
  return { limits, state: systemd.state };
}

const setCalls = (state) => state.calls.filter((c) => c.includes("set-property"));

test("the ceiling leaves Linux room, and is never under 2048 MB", () => {
  assert.equal(ceilingFor({ totalMB: 7940, availableMB: 7273 }), 6273);
  assert.equal(ceilingFor({ totalMB: 7940, availableMB: 7900 }), 7940 - 1191);
  assert.equal(ceilingFor({ totalMB: 4000, availableMB: 3900 }), 2900);
  assert.equal(ceilingFor({ totalMB: 2000, availableMB: 500 }), 2048);
});

test("an empty slice gets a ceiling and no swap", () => {
  const { limits, state } = limitsWith();
  assert.deepEqual(limits.ensureSlice(), { ok: true, ceilingMB: 6273, reason: null });
  assert.match(setCalls(state)[0], /gopilot\.slice MemoryMax=6273M MemorySwapMax=0/);
});

test("the ceiling is not touched while something runs in the slice", () => {
  const { limits, state } = limitsWith({ max: 6000 * MB, tasks: 12, usedMB: 5000 }, { memory: { totalMB: 7940, availableMB: 1500 } });
  assert.equal(limits.ensureSlice().ceilingMB, 6000);
  assert.equal(setCalls(state).length, 0);
  // the same when systemd does not count programs
  const uncounted = limitsWith({ max: 6000 * MB, tasks: 12, usedMB: 5000, countsTasks: false }, { memory: { totalMB: 7940, availableMB: 1500 } });
  assert.equal(uncounted.limits.ensureSlice().ceilingMB, 6000);
});

test("a slice without a ceiling that is in use never gets one below what it uses", () => {
  const { limits } = limitsWith({ tasks: 5, usedMB: 7000 }, { memory: { totalMB: 7940, availableMB: 300 } });
  assert.equal(limits.ensureSlice().ceilingMB, 7512);
});

test("a session gets its own limit inside the slice", () => {
  const { limits } = limitsWith();
  assert.deepEqual(limits.scopeArgs("s-shop-site"), [
    "systemd-run", "--user", "--scope", "-q", "--collect",
    "--unit=gopilot-s-shop-site", "--slice=gopilot.slice",
    "-p", "MemoryMax=2382M", "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue",
  ]);
  assert.ok(limits.scopeArgs("herdr").includes("--unit=gopilot-herdr"));
});

test("the limit is at least 1536 MB, follows sessionMemoryMB, and stays under the ceiling", () => {
  const limitOf = (options) => limitsWith({}, options).limits.scopeArgs("s-a").find((a) => a.startsWith("MemoryMax="));
  assert.equal(limitOf({ memory: { totalMB: 4000, availableMB: 3900 } }), "MemoryMax=1536M");
  assert.equal(limitOf({ config: '{"sessionMemoryMB":3000}' }), "MemoryMax=3000M");
  assert.equal(limitOf({ config: '{"sessionMemoryMB":90000}' }), "MemoryMax=6273M");
  for (const config of ['{"sessionMemoryMB":0}', '{"sessionMemoryMB":"x"}', "not json", "null"]) {
    assert.equal(limitOf({ config }), "MemoryMax=2382M", config);
  }
});

test("OOMPolicy is left out where systemd refuses it", () => {
  const args = limitsWith({ oomPolicy: false }).limits.scopeArgs("s-a");
  assert.ok(args.includes("MemorySwapMax=0"));
  assert.ok(!args.includes("OOMPolicy=continue"));
});

test("a busy machine that answers late still gets limits", () => {
  const args = limitsWith({ slowFirst: true }).limits.scopeArgs("s-a");
  assert.ok(args.includes("MemoryMax=2382M") && args.includes("OOMPolicy=continue"));
});

test("no user session, no real limit, or no Linux: an empty answer and a plain reason", () => {
  const cases = [
    limitsWith({ manager: false }),
    limitsWith({ enforces: false }),
    limitsWith({}, { platform: "darwin" }),
    limitsWith({}, { platform: "win32" }),
  ];
  for (const { limits } of cases) {
    const slice = limits.ensureSlice();
    assert.equal(slice.ok, false);
    assert.equal(slice.ceilingMB, null);
    assert.match(slice.reason, /without/);
    assert.deepEqual(limits.scopeArgs("herdr"), []);
  }
});

test("a session name cannot smuggle in another unit or option", () => {
  const { limits } = limitsWith();
  for (const unit of ["", "s-", "gopilot", "s-A", "s-a b", "s-a.service", "--slice=x", "s-../x", undefined, "s-a\n"]) {
    assert.throws(() => limits.scopeArgs(unit), /not a Go-pilot session name/);
    assert.throws(() => limits.stopScope(unit), /not a Go-pilot session name/);
  }
});

test("stopScope kills what ignores a polite stop, and says whether it worked", () => {
  const polite = limitsWith();
  assert.equal(polite.limits.scopeActive("s-a"), true);
  assert.equal(polite.limits.stopScope("s-a"), true);
  assert.equal(polite.limits.scopeActive("s-a"), false);
  assert.ok(!polite.state.calls.some((c) => c.includes("SIGKILL")));

  const stubborn = limitsWith({ stubborn: true });
  assert.equal(stubborn.limits.stopScope("s-a"), true);
  assert.ok(stubborn.state.calls.some((c) => c.includes("--signal=SIGKILL gopilot-s-a.scope")));
});

test("memory() reads what Linux can still give, and works on every system", () => {
  const text = "MemTotal:        8130560 kB\nMemFree:          100000 kB\nMemAvailable:    7447552 kB\n";
  assert.deepEqual(createLimits({ platform: "linux", readText: () => text }).memory(), { totalMB: 7940, availableMB: 7273 });
  const here = createLimits().memory();
  assert.ok(here.totalMB > 0 && here.availableMB >= 0);
});

test("runProgram answers for a missing program and stops one that hangs", () => {
  assert.equal(runProgram("gopilot-no-such-program").missing, true);
  const started = Date.now();
  const hung = runProgram(process.execPath, ["-e", "setTimeout(()=>{},15000)"], { timeoutMs: 300 });
  assert.equal(hung.timedOut, true);
  assert.equal(hung.status, null);
  assert.ok(Date.now() - started < 10000);
});

test("the database containers have a memory limit", () => {
  const compose = readFileSync(new URL("../../deploy/docker-compose.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const service = (name) => compose.split(new RegExp(`^  ${name}:$`, "m"))[1].split(/^ {2}\w+:$|^\w+:$/m)[0];
  assert.match(service("mem0"), /^ {4}mem_limit: 1g\b/m);
  assert.match(service("postgres"), /^ {4}mem_limit: 512m\b/m);
});
