// Rescheduling. The office lock and journey transaction already cover these
// operations. Basic has one previously permitted, unsent email per time.
import { isDeepStrictEqual } from "node:util";
import { createVisitLedger } from "./visit-store.mjs";

const day = 86400000;
const at = (iso, days) => new Date(Date.parse(iso) + days * day).toISOString();
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function ensure(ok) {
  if (!ok) throw new Error("Unverified visit change");
}

export function prepareReschedule(db, fixture, tables, fresh) {
  const { visit, reschedule } = fixture;
  const start = at(visit.start, 7);
  const end = at(visit.end, 7);
  ensure(
    fixture.comparisonCompany === "cedar-air" &&
      fixture.rule === "A" &&
      reschedule.crew === fixture.crew &&
      isDeepStrictEqual(reschedule.visit, { ...visit, start, end }),
  );
  // The two readers check the same rows against different approved times.
  // There is no second booking, event or calendar destination.
  const { read } = createVisitLedger(db, reschedule);
  if (fresh)
    db.exec(`CREATE TABLE visit_reminders (
    reference TEXT NOT NULL REFERENCES bookings(reference),
    channel TEXT NOT NULL CHECK(channel='email'),
    due TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('SCHEDULED','STOPPED')),
    PRIMARY KEY (reference, channel, due)
  ) STRICT;
  CREATE UNIQUE INDEX current_email ON visit_reminders(reference)
    WHERE state='SCHEDULED'`);
  const reminders = db.prepare(
    "SELECT * FROM visit_reminders ORDER BY due LIMIT 3",
  );
  const insert = db.prepare(
    "INSERT INTO visit_reminders VALUES (?,'email',?,'SCHEDULED')",
  );
  const retire = db.prepare(
    "UPDATE visit_reminders SET state='STOPPED' WHERE reference=? AND due=? AND state='SCHEDULED'",
  );
  const changes = tables.map((table) =>
    db.prepare(
      "UPDATE " +
        table +
        " SET start=?,end=? WHERE reference=? AND start=? AND end=? AND state='BOOKED'",
    ),
  );

  function schedule(booking) {
    ensure(
      db.isTransaction &&
        insert.run(booking.reference, at(booking.start, -1)).changes === 1,
    );
  }

  function stop(booking) {
    ensure(
      db.isTransaction &&
        retire.run(booking.reference, at(booking.start, -1)).changes === 1,
    );
  }

  function replace(booking) {
    stop(booking);
    for (const change of changes)
      ensure(
        change.run(start, end, booking.reference, visit.start, visit.end)
          .changes === 1,
      );
    schedule({ reference: booking.reference, start });
  }

  // Never rely on the current connection alone for an earlier event.
  // A reconnect to its exact destination requires a fresh review. A
  // different calendar must not inherit the original booking.
  function canMove(row, control) {
    if (
      row.state !== "BOOKED" ||
      row.moved ||
      control.paused ||
      control.disconnected !== false ||
      !control.destination ||
      !isDeepStrictEqual(control.destination, {
        ...row.calendar,
        version: control.destination.version,
      })
    )
      return false;
    try {
      return reschedule.available(null) === true;
    } catch {
      return false;
    }
  }

  function verify({ reference, state }, moved, calendar, control, held) {
    if (moved) {
      const { version, officeVersion, calendarVersion } = moved;
      ensure(
        isDeepStrictEqual(moved, { version, officeVersion, calendarVersion }) &&
          [version, officeVersion, calendarVersion].every(
            (v) => typeof v === "string" && uuid.test(v),
          ) &&
          control.verify({ ...calendar, version: calendarVersion }) === true,
      );
    }
    const times = !reference
      ? []
      : moved
        ? [visit.start, start]
        : [visit.start];
    const expected = times.map((time, index) => ({
      reference,
      channel: "email",
      due: at(time, -1),
      state:
        state === "BOOKED" && !held && index === times.length - 1
          ? "SCHEDULED"
          : "STOPPED",
    }));
    const actual = reminders.all().map((row) => ({ ...row }));
    ensure(isDeepStrictEqual(actual, expected));
    if (state !== "BOOKED" || held) return null;
    const { channel, due, state: status } = actual.at(-1);
    return { channel, due, state: status };
  }

  function view(row, current, control) {
    return {
      moved: Boolean(row.moved),
      alternative: current && canMove(row, control) ? { start, end } : null,
      reminder: row.reminder,
      officeVersion: control.version,
      calendarVersion: control.destination?.version ?? null,
    };
  }
  return { read, stop, schedule, replace, canMove, verify, view };
}
