// The settings every Go-pilot session starts with (claude --settings <file>).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "config");

export const workflowPath = () => join(CONFIG, "workflow.md");

// A copy in the state folder, so an update of Go-pilot does not change the file
// under a running session. Several sessions may start at the same moment.
export function renderSettings({ stateDir }) {
  const settings = JSON.parse(readFileSync(join(CONFIG, "session-settings.json"), "utf8"));
  const file = join(stateDir, "session-settings.json");
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  try {
    if (readFileSync(file, "utf8") === text) return file;
  } catch {
    // not there yet
  }
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, file);
  return file;
}
