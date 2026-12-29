// gopilot doctor [--json]
import { runChecks } from "./checks.mjs";

const LABEL = { ok: "OK    ", warn: "CHECK ", fail: "FAILED", skip: "-     ", note: "Note  " };

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, checks = runChecks } = {}) {
  if (argv.some((word) => word !== "--json")) {
    const help = argv.includes("--help") || argv.includes("-h");
    (help ? stdout : stderr).write("gopilot doctor [--json]   checks this installation and says what to do\n");
    return help ? 0 : 2;
  }
  const results = await checks();
  const failed = results.filter((check) => check.status === "fail").length;
  const warned = results.filter((check) => check.status === "warn").length;
  if (argv.includes("--json")) {
    stdout.write(`${JSON.stringify({ ok: failed === 0, checks: results }, null, 2)}\n`);
    return failed === 0 ? 0 : 1;
  }
  for (const { status, text, fix } of results) {
    stdout.write(`${LABEL[status]}  ${text}\n`);
    if (fix) stdout.write(`        What to do: ${fix}\n`);
  }
  stdout.write(failed + warned === 0 ? "\nEverything is fine.\n" : `\n${failed} failed, ${warned} to look at.\n`);
  return failed === 0 ? 0 : 1;
}
