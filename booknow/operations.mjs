// One short-lived exercise. Only the office adapter sees visit records.
// Never put a request, booking identifier or exception in the support trail.
import { randomUUID } from "node:crypto";

const main = "cedar-main",
  overflow = "cedar-overflow";
const steps = [
  // Stage, observed destination, pause, last support event, permitted action.
  ["ready", main, false, null, "misroute"],
  ["alert", overflow, false, "detected", "pause"],
  ["paused", overflow, true, "paused", "escalate"],
  ["escalated", overflow, true, "escalated", "acknowledge"],
  ["acknowledged", overflow, true, "acknowledged", "rollback"],
  ["restored", main, true, "restored", "verify"],
  ["verified", main, true, "verified", "resume"],
  ["resolved", main, false, "resolved", null],
];

function matches(index, state) {
  const [, calendar, paused] = steps[index];
  return state?.calendar === calendar && state.paused === paused;
}

export function operations(offices) {
  let index = 0,
    version = randomUUID(),
    pending = false;
  let tail = Promise.resolve();
  function advance() {
    index++;
    version = randomUUID();
  }
  function result() {
    const [stage, calendar, paused] = steps[index];
    return {
      status: 200,
      body: {
        version,
        stage,
        calendar,
        paused,
        visit: "matched",
        request: "preserved",
        trail: steps.slice(1, index + 1).map((step) => step[3]),
      },
    };
  }

  async function inspect() {
    const actual = await offices.inspect();
    // A setting may already be saved when its reply is lost. Only a fresh
    // match to the pending change can advance the exercise. Never resend it.
    if (pending && matches(index + 1, actual)) advance();
    if (!matches(index, actual)) throw new Error("Office state changed");
    pending = false;
  }

  async function run(command) {
    const read = command === undefined;
    if (
      !read &&
      (command === null ||
        typeof command !== "object" ||
        Array.isArray(command) ||
        Object.keys(command).length !== 2 ||
        typeof command.action !== "string" ||
        typeof command.version !== "string" ||
        !steps.some((step) => step[4] === command.action))
    )
      return { status: 400, body: { code: "INVALID_ACTION" } };
    if (pending && !read)
      return { status: 409, body: { code: "CHECK_STATUS" } };
    await inspect();
    if (read) return result();
    const { action } = command;
    if (command.version !== version || action !== steps[index][4])
      return { status: 409, body: { code: "STALE" } };
    if (["misroute", "pause", "rollback", "resume"].includes(action)) {
      pending = true;
      await offices[action]();
      const previous = index;
      await inspect();
      if (index === previous) throw new Error("Change not observed");
    } else {
      // Escalation and backup acknowledgment simulate a missed handoff.
      // Verification above checks both offices under the active pause.
      advance();
    }
    return result();
  }
  // Serialize the read, any office write and its independent readback.
  // A second tab may only act on the version it actually reviewed.
  return (command) => {
    const work = tail
      .then(() => run(command))
      .catch(() => ({ status: 503, body: { code: "CHECK_OFFICES" } }));
    tail = work.then(() => {});
    return work;
  };
}
