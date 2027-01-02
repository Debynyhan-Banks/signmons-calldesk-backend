// The office writer lock protects both the approved editor revision and
// the pause decision until the visit commits in its own file.
import { isDeepStrictEqual } from "node:util";
import { journeyApproval, openJourneyStore } from "./journey-store.mjs";
import { journeyVisit, rescheduleVisit } from "./visit-sample.mjs";

function matches(approved, rule, company) {
  const t = approved?.terms;
  const maple = company === "maple-air";
  const diagnostic = rule === "A" || maple;
  return (
    t?.rule === rule &&
    t.tradeId === "hvac" &&
    t.templateId === (diagnostic ? "diagnostic-v1" : "hvac-tuneup-v1") &&
    t.durationMinutes === (maple ? 90 : diagnostic ? 60 : 75) &&
    t.timeZone === (maple ? "America/Chicago" : "America/New_York") &&
    t.zip === (maple ? "60601" : "44113") &&
    t.visitType === "service" &&
    t.questionIds.length === 0
  );
}

export function journeySessions(
  store,
  context,
  base,
  sampleDay,
  bindings,
  comparisonCompany,
  { reschedule = false, external = false } = {},
) {
  if (external && !reschedule)
    throw new Error("Expected an appointment with reminders");
  if (reschedule && comparisonCompany !== "cedar-air")
    throw new Error("Expected the Cedar rescheduling office");
  const comparing = comparisonCompany !== undefined;
  const company = comparing ? comparisonCompany : "cedar-air";
  if (
    comparing &&
    (!["cedar-air", "maple-air"].includes(company) ||
      !bindings?.connectionState)
  )
    throw new Error("Unverified comparison office");
  const sessions = new Map();
  const services = () => store.list(context, company);

  function select(rows, rule) {
    const options = rows.filter(
      ({ serviceId, approved }) =>
        (!comparing || serviceId === "primary") &&
        matches(approved, rule, company),
    );
    return options.length === 1 ? options[0] : null;
  }

  function open(key, rows) {
    const filename = base === ":memory:" ? base : base + "." + key;
    const rule = key.toUpperCase();
    const pin = journeyApproval(filename);
    const chosen = pin ?? select(rows, rule);
    if (!chosen)
      throw Object.assign(new Error("Missing or ambiguous sample"), {
        status: 409,
        code: "SETUP_REQUIRED",
      });
    const { serviceId } = chosen;
    const approval = pin
      ? store.readApproval(context, company, pin.revision, serviceId)
      : chosen.approved;
    if (
      (comparing && serviceId !== "primary") ||
      !matches(approval, rule, company)
    )
      throw new Error("Unverified saved approval");
    const { color, exclusions } = approval.terms;
    return openJourneyStore(filename, {
      ...journeyVisit(approval, company),
      reschedule: reschedule ? rescheduleVisit(approval) : undefined,
      external,
      comparisonCompany,
      rule,
      serviceId,
      calendar: Boolean(bindings),
      color,
      exclusions,
      isCurrent() {
        const now = select(services(), rule);
        return (
          now?.serviceId === serviceId &&
          isDeepStrictEqual(now.approved, approval)
        );
      },
    });
  }

  return {
    handle(key, view, body) {
      // Only the server-supplied office chooses the comparison path. Neither
      // a matching service name nor a route key can select the other office.
      if (comparing && key !== (company === "cedar-air" ? "a" : "c"))
        throw Object.assign(new Error("Unknown service"), {
          status: 404,
          code: "NOT_FOUND",
        });
      const day = sampleDay();
      return store.withOfficeLock((db) => {
        // Recheck the trusted local office even when the store is cached.
        const rows = services();
        const control = day.control(db);
        if (bindings) {
          // Crew 1 is the only qualified crew in these two sample offers.
          // Re-read inside the same lock on every access, including retries.
          if (bindings.connectionState) {
            const connection = bindings.connectionState(db, company, "crew-1");
            control.disconnected = connection.disconnected;
            control.destination = connection.destination;
          } else control.destination = bindings.forVisit(db, company, "crew-1");
          control.verify = (saved) =>
            bindings.verifyDestination(db, company, "crew-1", saved);
        }
        if (!sessions.has(key)) sessions.set(key, open(key, rows));
        const session = sessions.get(key);
        return body === undefined
          ? session.read(view, control)
          : session.act(view, body, control);
      });
    },
    close() {
      for (const session of sessions.values()) session.close();
    },
  };
}
