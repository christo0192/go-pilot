// What Windows itself still has: WSL takes its memory and disk from there.
import { execFile } from "node:child_process";
import { isWsl, windowsProgram } from "../accounts/windows.mjs";

// Bytes as whole numbers, so the Windows language cannot change the format.
const QUESTION = "$o=Get-CimInstance Win32_OperatingSystem; $d=[IO.DriveInfo]::new('C'); "
  + "'{0} {1} {2}' -f ([int64]$o.FreePhysicalMemory*1024),([int64]$o.FreeVirtualMemory*1024),$d.AvailableFreeSpace";

export function parseHealth(text) {
  const numbers = text.trim().match(/^(\d+) (\d+) (\d+)$/);
  if (!numbers) return null;
  const [ramFreeGB, commitFreeGB, diskFreeGB] = numbers.slice(1).map((n) => Math.round((Number(n) / 1024 ** 3) * 10) / 10);
  return { ramFreeGB, commitFreeGB, diskFreeGB };
}

// null without WSL, and when Windows does not answer within 5 seconds
export async function windowsHealth({ wsl = isWsl(), program = windowsProgram("powershell.exe"), args = ["-NoProfile", "-NonInteractive", "-Command", QUESTION], timeoutMs = 5000 } = {}) {
  if (!wsl) return null;
  return new Promise((done) => {
    const child = execFile(program, args, { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true }, (error, stdout) => done(error ? null : parseHealth(stdout)));
    child.stdin?.end();
    // A stopped Windows program can leave its output open; do not wait for that.
    setTimeout(() => done(null), timeoutMs + 500).unref();
  });
}
