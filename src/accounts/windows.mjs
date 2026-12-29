// The few things Go-pilot asks of the Windows side of WSL.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { runProgram } from "../limits/run.mjs";

const SYSTEM32 = "/mnt/c/Windows/System32";
const FALLBACK = {
  "powershell.exe": `${SYSTEM32}/WindowsPowerShell/v1.0/powershell.exe`,
  "notepad.exe": `${SYSTEM32}/notepad.exe`,
};

export function isWsl() {
  if (process.platform !== "linux") return false;
  try {
    return /microsoft/i.test(readFileSync("/proc/sys/kernel/osrelease", "utf8"));
  } catch {
    return false;
  }
}

// The Windows folders are not always on PATH in WSL.
export const windowsProgram = (name) => (existsSync(FALLBACK[name]) ? FALLBACK[name] : name);

export function openInNotepad(path) {
  if (!isWsl()) return false;
  const windowsPath = runProgram("wslpath", ["-w", path]).stdout.trim();
  if (!windowsPath) return false;
  const program = windowsProgram("notepad.exe");
  if (!existsSync(program)) return false;
  const child = spawn(program, [windowsPath], { detached: true, stdio: "ignore", cwd: "/mnt/c" });
  child.on("error", () => {}); // the file path is printed as well
  child.unref();
  return true;
}

let windowsHome; // does not change, and Windows needs seconds to answer

export function windowsHomeFolder() {
  if (windowsHome !== undefined) return windowsHome;
  windowsHome = null;
  if (isWsl()) {
    const answer = runProgram(windowsProgram("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('UserProfile')"], { timeoutMs: 10000 });
    const folder = answer.stdout.trim();
    if (answer.status === 0 && folder) windowsHome = runProgram("wslpath", ["-u", folder]).stdout.trim() || null;
  }
  return windowsHome;
}
