// The other parts of Go-pilot, loaded only when needed. A missing part gives
// null, so one broken piece does not take Home or a running session down.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./paths.mjs";

const FILES = {
  accounts: "src/accounts/accounts.mjs",
  accountsCli: "src/accounts/cli.mjs",
  import: "src/accounts/import.mjs",
  limits: "src/limits/limits.mjs",
  doctor: "src/doctor/cli.mjs",
  windows: "src/doctor/windows.mjs",
  settings: "src/guard/settings.mjs",
  guard: "src/guard/guard.mjs",
};

export async function loadPart(name) {
  const file = join(ROOT, FILES[name]);
  return existsSync(file) ? import(pathToFileURL(file).href) : null;
}

export async function needPart(name) {
  const part = await loadPart(name);
  if (!part) throw new Error("a part of Go-pilot is missing on this computer. Run the Go-pilot setup again");
  return part;
}
