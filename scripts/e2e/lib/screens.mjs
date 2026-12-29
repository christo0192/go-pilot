// What is on a session's screen, judged like a person would. Pure functions: text in, word out.
const flat = (lines) => lines.join(" ").replace(/\s+/g, " ");

export function screenKind(lines) {
  const text = flat(lines);
  if (/Do you want to (proceed|make|create|allow)/i.test(text)) return "permission";
  if (/Yes, I accept/.test(text)) return "bypass";
  if (/Trust this folder\?|Do you trust/i.test(text)) return "trust";
  if (/Dark mode \(colorblind|run \/theme/i.test(text)) return "theme";
  if (/Make auto mode your default/i.test(text)) return "automode";
  if (/Press Enter to continue/i.test(text)) return "notes";
  if (/Select login method|Claude account with subscription|Anthropic Console account/i.test(text)) return "login";
  if (/shift\+tab|\? for shortcuts|for agents/i.test(text) || lines.some((line, i) => /^\s*❯\s*$/.test(line) && /─{8}/.test(lines[i - 1] ?? ""))) return "ready";
  return "other";
}
// The key a person presses next. Trust and bypass start on "No, exit": Enter alone would close Claude.
export function nextKey(kind, lines) {
  if (kind === "trust" || kind === "bypass") return /❯\s*(\d\.\s*)?Yes/.test(lines.join("\n")) ? "enter" : "down";
  // Asked at the second start of an account; the harness keeps the manual mode, so that its permission settings hold.
  if (kind === "automode") return /❯\s*(\d\.\s*)?No/.test(lines.join("\n")) ? "enter" : "down";
  return kind === "theme" || kind === "notes" ? "enter" : null;
}
// Which part of Go-pilot asked: its hook, its rule, or (null) something else in Claude.
export function askedBy(lines) {
  const text = flat(lines);
  if (/Go-pilot asks first|Go-pilot safety check could not run|Hook PreToolUse|requires confirmation for/i.test(text)) return "hook";
  if (/(ask|permission) rule/i.test(text)) return "rule";
  return null;
}
export const showsReply = (lines, mark) => lines.join("").replace(/\s+/g, "").includes(`REPLY(${mark})`);
