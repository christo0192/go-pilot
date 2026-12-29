// The one place that turns a record into words the owner reads.
import { isFolder } from "./folders.mjs";
import { isRunning } from "./plan.mjs";

const STARTING_MS = 20_000;

export function describe(rec, { running = isRunning(rec.name), folder = isFolder(rec.project), at = Date.now() } = {}) {
  if (running) {
    if (!rec.startedAt) {
      // Before Claude reports its start it can only be loading or asking something.
      return at - Date.parse(rec.plannedAt) < STARTING_MS
        ? { state: "starting", text: "starting" }
        : { state: "look", text: "waits for an answer in its window: open it" };
    }
    if (rec.turn === "asking") return { state: "asking", text: "needs you" };
    if (rec.turn === "busy") return { state: "busy", text: "working" };
    if (rec.cutOff) return { state: "cutoff", text: 'was cut off: open it and say "continue"' };
    return { state: "idle", text: "ready" };
  }
  if (rec.want === "closed") return { state: "closed", text: "closed" };
  if (!folder) return { state: "folder", text: "folder not found: open it to see what to do" };
  if (rec.lastEnd?.exit === 137) return { state: "stopped", text: "stopped, used too much memory: open it again" };
  return { state: "stopped", text: "stopped: open it again" };
}
