// The office writer lock protects both the approved editor revision and
// the pause decision until the visit commits in its own file.
import { isDeepStrictEqual } from "node:util";
import { journeyApproval, openJourneyStore } from "./journey-store.mjs";
import { journeyVisit } from "./visit-sample.mjs";

const company = "cedar-air";

function matches(approved, rule) {
  const t = approved?.terms;
  return (
    t?.rule === rule &&
    t.tradeId === "hvac" &&
    t.templateId === (rule === "A" ? "diagnostic-v1" : "hvac-tuneup-v1") &&
    t.durationMinutes === (rule === "A" ? 60 : 75) &&
    t.timeZone === "America/New_York" &&
    t.zip === "44113" &&
    t.visitType === "service" &&
    t.questionIds.length === 0
  );
}

function select(rows, rule) {
  const options = rows.filter(({ approved }) => matches(approved, rule));
  return options.length === 1 ? options[0] : null;
}

export function journeySessions(store, context, base, sampleDay, bindings) {
  const sessions = new Map();
  const services = () => store.list(context, company);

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
    if (!matches(approval, rule)) throw new Error("Unverified saved approval");
    const { color, exclusions } = approval.terms;
    return openJourneyStore(filename, {
      ...journeyVisit(approval),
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
      const day = sampleDay();
      return store.withOfficeLock((db) => {
        // Recheck the trusted local office even when the store is cached.
        const rows = services();
        const control = day.control();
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
