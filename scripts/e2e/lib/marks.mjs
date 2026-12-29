// Pass marks: one line each with the measured value and the limit, so that a reader of the log can judge it.
import { appendFileSync } from "node:fs";
import { jsonLines, outFile } from "./base.mjs";

const RULES = {
  "<=": (value, limit) => value <= limit,
  ">=": (value, limit) => value >= limit,
  "=": (value, limit) => value === limit,
};

// A value that was not measured (null, undefined, NaN) never passes.
export function judgeMark({ value, rule, limit }) {
  if (value === null || value === undefined || Number.isNaN(value)) return false;
  if (!RULES[rule]) throw new Error(`unknown rule ${rule}`);
  return RULES[rule](value, limit);
}
export function markLine(m) {
  const unit = m.unit ? ` ${m.unit}` : "";
  const value = m.value === null || m.value === undefined || Number.isNaN(m.value) ? "NOT MEASURED" : `${m.value}${unit}`;
  return `${m.ok ? "PASS" : "FAIL"} ${m.id.padEnd(5)} ${m.what}: ${value} (must be ${m.rule} ${m.limit}${unit})${m.detail ? ` | ${m.detail}` : ""}`;
}
export function mark(id, what, value, rule, limit, unit = "", detail = "") {
  const m = { id, what, value: value ?? null, rule, limit, unit, detail: String(detail).slice(0, 600) };
  m.ok = judgeMark(m);
  console.log(markLine(m));
  appendFileSync(outFile("marks.jsonl"), `${JSON.stringify(m)}\n`);
  return m.ok;
}

// Green needs every expected pass mark to be present: a step that never ran is a failure, not a gap.
export function verdict(marks, expected) {
  const missing = expected.filter((id) => !marks.some((m) => m.id === id));
  const failed = marks.filter((m) => !judgeMark(m));
  return { ok: marks.length > 0 && missing.length === 0 && failed.length === 0, missing, failed };
}
export function printVerdict(expected) {
  const marks = jsonLines(outFile("marks.jsonl")), v = verdict(marks, expected);
  console.log(`\n===== PASS MARKS (${marks.length} lines) =====`);
  for (const m of marks) console.log(markLine({ ...m, ok: judgeMark(m) }));
  for (const id of v.missing) console.log(`FAIL ${id.padEnd(5)} never measured: the step for it did not run or stopped early`);
  console.log(v.ok ? "\nALL PASS MARKS MET" : `\n${v.failed.length} FAILED, ${v.missing.length} NEVER MEASURED`);
  return v.ok ? 0 : 1;
}
