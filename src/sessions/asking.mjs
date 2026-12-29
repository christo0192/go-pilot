// Who waits for the owner's answer. Helpers (subagents) work in the background
// while Claude asks something, and several can ask at once. So the record keeps
// who asked, and only that one's next sign of life ends its question.
const MAIN = "main";
const UNKNOWN = "?"; // a notification does not say who asked; anybody's sign of life ends it
const AGENT = /^[\w@.-]{1,64}$/;

const asker = (agent) => (agent === undefined || agent === null ? MAIN : AGENT.test(agent) ? String(agent) : UNKNOWN);

function open(rec) {
  if (rec.turn !== "asking") return [];
  const known = Array.isArray(rec.askers) ? rec.askers.filter((one) => AGENT.test(one) || one === UNKNOWN) : [];
  return known.length ? known : [UNKNOWN];
}

const NOBODY = { askers: [] };

// Each of these returns the fields to change in the record, or null.
export function asked(rec, input) {
  const before = open(rec);
  // PermissionRequest comes at once and says who asks. Notification comes
  // seconds later, for the same question.
  if (input.notification_type !== undefined) return before.length ? null : { turn: "asking", askers: [UNKNOWN] };
  const who = asker(input.agent_id);
  return before.includes(who) ? null : { turn: "asking", askers: [...before.filter((one) => one !== UNKNOWN), who].slice(-20) };
}

export function answered(rec, agent) {
  const before = open(rec);
  const left = before.filter((one) => one !== asker(agent) && one !== UNKNOWN);
  if (left.length === before.length) return null;
  return left.length ? { askers: left } : { turn: "busy", ...NOBODY };
}

// The main conversation ended its answer, or goes on with a helper's report.
// The questions of the helpers are still on the screen.
export function helpersOnly(rec, turn) {
  const left = open(rec).filter((one) => one !== MAIN && one !== UNKNOWN);
  return left.length ? { turn: "asking", askers: left } : { turn, ...NOBODY };
}

export const nobodyAsks = (turn) => ({ turn, ...NOBODY });
