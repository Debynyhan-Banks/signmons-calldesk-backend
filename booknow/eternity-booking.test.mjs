import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openEternityBookingWorkflow } from "./eternity-booking.mjs";
import { openEternityTestOffice } from "./eternity-office.mjs";
import { sampleSchedule } from "./openings.mjs";

const date = "2027-01-05";
const asOf = "2027-01-05T12:00:00.000Z";
const slot = {
  start: "2027-01-05T14:30:00.000Z",
  end: "2027-01-05T15:30:00.000Z",
};
const request = (intent = randomUUID()) => ({
  intent,
  revision: 2,
  accepted: true,
  ...slot,
});
const invalid = {
  status: 400,
  code: "INVALID_REQUEST",
  message: "INVALID_REQUEST",
};
const stale = { status: 409, code: "STALE", message: "STALE" };
const occupied = { status: 409, code: "OCCUPIED", message: "OCCUPIED" };
const unavailable = {
  status: 409,
  code: "SCHEDULE_UNAVAILABLE",
  message: "SCHEDULE_UNAVAILABLE",
};
const workflowUnavailable = {
  status: 409,
  code: "WORKFLOW_UNAVAILABLE",
  message: "WORKFLOW_UNAVAILABLE",
};

function review(availability, bookingStatus = "NONE", canConfirm = false) {
  return {
    availability,
    openings: availability === "AVAILABLE" ? [slot] : [],
    canConfirm,
    bookingStatus,
  };
}

function fixture(t) {
  const office = openEternityTestOffice();
  t.after(office.close);
  const target = {
    ...office.selectionForCheck("eternity"),
    purpose: "dedicated-test",
    source: "synthetic-fixture",
    fixtureCalendarId: "fixture-calendar-a",
    fixtureDataOwner: "fixture-owner@example.invalid",
  };
  const sourceTarget = Object.freeze({ ...target });
  const visit = {
    company: "eternity",
    serviceId: "primary",
    revision: 2,
    terms: {
      rule: "A",
      requestContact: null,
      visitType: "service",
      tradeId: "hvac",
      templateId: "diagnostic-v1",
      feeCents: 0,
      durationMinutes: 60,
      calendarOwner: "crew-1",
      timeZone: "America/New_York",
      zip: "00000",
    },
    address: {
      company: "eternity",
      id: "fixture-property",
      label: "Fictional test property",
      zip: "00000",
      propertyType: "RESIDENTIAL",
      verified: true,
    },
    urgency: "STANDARD",
    system: "HEATING",
  };
  function base() {
    return {
      source: "synthetic-fixture",
      target: { ...sourceTarget },
      observedAt: "2027-01-05T11:59:30.000Z",
      schedule: { ...sampleSchedule(), company: "eternity", date, now: asOf },
    };
  }
  let source = base;
  let reads = 0;
  const settings = {
    office,
    target,
    visit,
    date,
    asOf,
    readSnapshot() {
      reads++;
      return source();
    },
  };
  const workflow = openEternityBookingWorkflow(settings);
  t.after(workflow.close);
  return {
    office,
    target,
    visit,
    settings,
    workflow,
    base,
    getReads: () => reads,
    setSource: (next) => (source = next),
  };
}

function busy(base) {
  const snapshot = base();
  snapshot.schedule.calendarBusy.push({
    // The fixed visit's travel interval is now busy.
    start: "2027-01-05T15:45:00.000Z",
    end: "2027-01-05T15:46:00.000Z",
  });
  return snapshot;
}

function otherRef(reference) {
  return reference === "BN-00000000" ? "BN-11111111" : "BN-00000000";
}

test("one lost confirmation response, rivals and explicit operator acceptance preserve one verified local ledger", (t) => {
  const { workflow, getReads, base, setSource } = fixture(t);
  const input = request();
  assert.equal(getReads(), 0);
  assert.deepEqual(workflow.review(), review("AVAILABLE", "NONE", true));
  assert.equal(getReads(), 1);
  assert.equal(workflow.status(input.intent), null);
  assert.equal(workflow.office(), null);

  // The caller discards the response. Recovery is readback of original intent.
  workflow.confirm(input);
  assert.equal(getReads(), 2);
  const pending = workflow.status(input.intent);
  assert.deepEqual(Object.keys(pending).sort(), [
    "end",
    "reference",
    "revision",
    "start",
    "state",
    "timeZone",
  ]);
  assert.match(pending.reference, /^BN-[0-9A-F]{8}$/);
  assert.deepEqual(pending, {
    reference: pending.reference,
    ...slot,
    timeZone: "America/New_York",
    revision: 2,
    state: "PENDING_ACCEPTANCE",
  });
  assert.deepEqual(workflow.confirm(input), pending);
  assert.equal(getReads(), 2);
  assert.throws(() => workflow.confirm(request()), occupied);
  assert.throws(
    () =>
      workflow.confirm({
        ...request(),
        start: "2027-01-05T15:00:00.000Z",
        end: "2027-01-05T16:00:00.000Z",
      }),
    invalid,
  );
  assert.equal(workflow.status(randomUUID()), null);
  assert.deepEqual(workflow.review(), review("HELD", "PENDING_ACCEPTANCE"));
  assert.equal(getReads(), 2);

  const first = workflow.office();
  assert.deepEqual(first.booking, pending);
  assert.deepEqual(first.job, {
    reference: pending.reference,
    jobId: first.job.jobId,
    state: "PENDING_ACCEPTANCE",
  });
  assert.deepEqual(first.mirror, {
    reference: pending.reference,
    jobId: first.job.jobId,
    eventId: first.mirror.eventId,
    state: "ACTIVE",
  });
  assert.notEqual(first.job.jobId, first.mirror.eventId);
  assert.equal(first.cancelAttempts, 0);
  assert.throws(() => workflow.accept(otherRef(pending.reference)), stale);
  assert.throws(() => workflow.reconcileCancellation(pending.reference), stale);
  assert.equal(getReads(), 2);

  // A competing busy interval prevents dispatcher acceptance, without
  // dropping the prior hold or reporting the mirror as a confirmed job.
  setSource(() => busy(base));
  assert.throws(() => workflow.accept(pending.reference), occupied);
  assert.deepEqual(workflow.office(), first);
  assert.equal(getReads(), 3);
  setSource(() => null);
  assert.throws(() => workflow.accept(pending.reference), unavailable);
  assert.deepEqual(workflow.office(), first);
  assert.equal(getReads(), 4);
  setSource(base);
  const confirmed = workflow.accept(pending.reference);
  assert.equal(confirmed.state, "CONFIRMED");
  assert.deepEqual(workflow.status(input.intent), confirmed);
  assert.equal(getReads(), 5);
  assert.deepEqual(workflow.accept(pending.reference), confirmed);
  assert.deepEqual(workflow.confirm(input), confirmed);
  assert.equal(getReads(), 5);
  const accepted = workflow.office();
  assert.deepEqual(accepted.booking, confirmed);
  assert.deepEqual(accepted.job, { ...first.job, state: "ACCEPTED" });
  assert.deepEqual(accepted.mirror, first.mirror);
  assert.equal(accepted.cancelAttempts, 0);
});

test("cancellation holds until verified reconciliation and never reuses the exhausted sample", (t) => {
  const { workflow, getReads, base, setSource } = fixture(t);
  const input = request();
  const pending = workflow.confirm(input);
  const ref = pending.reference;
  workflow.accept(ref);
  const accepted = workflow.office();
  assert.equal(getReads(), 2);
  assert.throws(() => workflow.cancel(otherRef(ref)), stale);
  workflow.cancel(ref); // simulate discarding the cancellation response
  const waiting = workflow.status(input.intent);
  assert.equal(waiting.state, "CANCELLATION_PENDING");
  assert.deepEqual(workflow.review(), review("HELD", "CANCELLATION_PENDING"));
  assert.deepEqual(workflow.cancel(ref), waiting);
  assert.deepEqual(workflow.confirm(input), waiting);
  assert.equal(getReads(), 2);
  const mirrorCancelled = workflow.office();
  assert.deepEqual(mirrorCancelled.booking, waiting);
  assert.deepEqual(mirrorCancelled.job, accepted.job);
  assert.deepEqual(mirrorCancelled.mirror, {
    ...accepted.mirror,
    state: "CANCELLED",
  });
  assert.equal(mirrorCancelled.cancelAttempts, 1);
  assert.throws(() => workflow.confirm(request()), occupied);
  assert.throws(() => workflow.accept(ref), stale);
  assert.throws(() => workflow.reconcileCancellation(otherRef(ref)), stale);
  assert.equal(getReads(), 2);

  // Reconcile the exact synthetic mirror and job identities; no extra cancel.
  workflow.reconcileCancellation(ref);
  const cancelled = workflow.status(input.intent);
  assert.equal(cancelled.state, "CANCELLED");
  assert.deepEqual(workflow.reconcileCancellation(ref), cancelled);
  assert.deepEqual(workflow.cancel(ref), cancelled);
  const final = workflow.office();
  assert.deepEqual(final.booking, cancelled);
  assert.deepEqual(final.job, { ...accepted.job, state: "CANCELLED" });
  assert.deepEqual(final.mirror, mirrorCancelled.mirror);
  assert.equal(final.cancelAttempts, 1);
  assert.equal(getReads(), 2);

  // Once reconciled, read current independent capacity rather than caching
  // the previous opening. The fixture can never create a second visit.
  assert.deepEqual(workflow.review(), review("AVAILABLE", "CANCELLED"));
  setSource(() => busy(base));
  assert.deepEqual(workflow.review(), review("NO_OPENINGS", "CANCELLED"));
  setSource(() => {
    throw new Error("Fictional unknown provider detail");
  });
  assert.deepEqual(workflow.review(), review("UNAVAILABLE", "CANCELLED"));
  assert.equal(getReads(), 5);
  assert.throws(() => workflow.confirm(request()), occupied);
  assert.deepEqual(workflow.confirm(input), cancelled);
  assert.deepEqual(workflow.office(), final);
  assert.equal(getReads(), 5);
});

test("the unaccepted job stays pending when its mirror is cancelled until reconciliation", (t) => {
  const { workflow, getReads } = fixture(t);
  const input = request();
  const { reference } = workflow.confirm(input);
  assert.equal(workflow.cancel(reference).state, "CANCELLATION_PENDING");
  assert.equal(workflow.office().job.state, "PENDING_ACCEPTANCE");
  assert.deepEqual(workflow.review(), review("HELD", "CANCELLATION_PENDING"));
  assert.equal(workflow.reconcileCancellation(reference).state, "CANCELLED");
  assert.equal(workflow.office().job.state, "CANCELLED");
  assert.equal(workflow.office().cancelAttempts, 1);
  assert.equal(getReads(), 1);
});

test("fresh confirm refuses busy, unknown, stale or foreign capacity before creating any record", (t) => {
  const { workflow, setSource, getReads, base, office } = fixture(t);
  const input = request();
  setSource(() => busy(base));
  assert.throws(() => workflow.confirm(input), occupied);
  assert.equal(workflow.status(input.intent), null);
  assert.equal(workflow.office(), null);
  for (const source of [
    () => null,
    () => {
      throw new Error("Fictional private provider detail");
    },
    () => ({ ...base(), observedAt: "2027-01-05T11:58:59.999Z" }),
    () => ({
      ...base(),
      target: { ...base().target, fixtureCalendarId: "fixture-foreign" },
    }),
    () => ({
      ...base(),
      schedule: { ...base().schedule, company: "dispatch" },
    }),
    () => ({
      ...base(),
      schedule: { ...base().schedule, calendarBusy: undefined },
    }),
  ]) {
    setSource(source);
    assert.throws(() => workflow.confirm(input), unavailable);
    assert.equal(workflow.status(input.intent), null);
    assert.equal(workflow.office(), null);
  }
  assert.equal(getReads(), 7);
  setSource(() => {
    office.disconnect();
    return base();
  });
  assert.throws(() => workflow.confirm(input), unavailable);
  assert.equal(getReads(), 8);
  assert.throws(() => workflow.confirm(input), unavailable);
  assert.equal(getReads(), 8);
  assert.equal(workflow.office(), null);
});

test("invalid customer inputs and wrong revisions never consult the capacity source", (t) => {
  const { workflow, getReads } = fixture(t);
  const input = request();
  let getters = 0;
  const own = Object.defineProperty({ ...input }, "start", {
    enumerable: true,
    get() {
      getters++;
      return slot.start;
    },
  });
  for (const body of [
    undefined,
    null,
    [],
    own,
    { ...input, secret: "fictional-private" },
    { ...input, accepted: false },
    { ...input, accepted: "true" },
    { ...input, intent: input.intent + "\n" },
    { ...input, intent: "not-uuid" },
    { ...input, start: "2027-01-05T14:30:00Z" },
    { ...input, end: "2027-01-05T16:30:00.000Z" },
    { ...input, revision: "2" },
    Object.assign(Object.create({ hidden: true }), input),
    new Proxy(input, {
      ownKeys() {
        getters++;
        return [];
      },
    }),
  ])
    assert.throws(() => workflow.confirm(body), invalid);
  assert.throws(() => workflow.confirm({ ...input, revision: 1 }), stale);
  assert.throws(() => workflow.status(input.intent + "\n"), invalid);
  for (const method of ["accept", "cancel", "reconcileCancellation"]) {
    assert.throws(() => workflow[method]("BN-00000000\n"), invalid);
    assert.throws(() => workflow[method]("BN-00000000"), stale);
  }
  assert.equal(getters, 0);
  assert.equal(getReads(), 0);
  assert.equal(workflow.office(), null);
});

test("original office and approved binding remain pinned; stale acceptance cannot retarget the local ledger", (t) => {
  const { workflow, settings, office, getReads } = fixture(t);
  const input = request();
  const pending = workflow.confirm(input);
  const original = workflow.office();
  const second = openEternityTestOffice();
  t.after(second.close);
  settings.office = second;
  settings.target = {
    ...settings.target,
    version: second.selectionForCheck("eternity").version,
  };
  assert.throws(() => workflow.accept(pending.reference), unavailable);
  assert.equal(getReads(), 1);
  assert.deepEqual(workflow.office(), original);
  assert.deepEqual(workflow.status(input.intent), pending);
  settings.office = office;
  settings.target = {
    ...settings.target,
    version: office.selectionForCheck("eternity").version,
  };
  // Stale original selection must not accept even after caller restores settings.
  office.disconnect();
  assert.throws(() => workflow.accept(pending.reference), unavailable);
  assert.equal(getReads(), 1);
  assert.equal(
    workflow.cancel(pending.reference).state,
    "CANCELLATION_PENDING",
  );
  assert.equal(
    workflow.reconcileCancellation(pending.reference).state,
    "CANCELLED",
  );
  assert.deepEqual(workflow.office().job, {
    ...original.job,
    state: "CANCELLED",
  });
  assert.deepEqual(workflow.review(), review("UNAVAILABLE", "CANCELLED"));
  assert.equal(workflow.confirm(input).state, "CANCELLED");
  assert.throws(() => workflow.confirm(request()), occupied);
  assert.equal(workflow.office().cancelAttempts, 1);
  assert.equal(getReads(), 1);
});

test("missing, divergent or active mirror proof cannot reconcile or free a local hold", (t) => {
  // Synthetic fault injection only: alter readback from the private mirror
  // statement, not the actual store, ledger rows, or workflow API.
  const prepare = DatabaseSync.prototype.prepare;
  let fault = null;
  t.mock.method(DatabaseSync.prototype, "prepare", function (sql) {
    const statement = Reflect.apply(prepare, this, [sql]);
    if (sql !== "SELECT * FROM eternity_fixture_mirror LIMIT 2")
      return statement;
    return {
      all() {
        const rows = statement.all();
        if (!rows.length || !fault) return rows;
        if (fault === "missing") return [];
        if (fault === "duplicate") return [rows[0], rows[0]];
        if (fault === "event") return [{ ...rows[0], eventId: randomUUID() }];
        if (fault === "job") return [{ ...rows[0], jobId: randomUUID() }];
        if (fault === "state") return [{ ...rows[0], mirrorState: "ACTIVE" }];
        return rows;
      },
    };
  });
  const { workflow, getReads } = fixture(t);
  const input = request();
  const { reference } = workflow.confirm(input);
  workflow.accept(reference);
  workflow.cancel(reference);
  assert.equal(getReads(), 2);
  const held = workflow.office();
  for (const failure of ["missing", "duplicate", "event", "job", "state"]) {
    fault = failure;
    for (const operation of [
      () => workflow.review(),
      () => workflow.office(),
      () => workflow.status(input.intent),
      () => workflow.confirm(input),
      () => workflow.cancel(reference),
      () => workflow.reconcileCancellation(reference),
    ])
      assert.throws(operation, workflowUnavailable);
    fault = null;
    assert.deepEqual(workflow.office(), held);
    assert.deepEqual(workflow.review(), review("HELD", "CANCELLATION_PENDING"));
    assert.equal(getReads(), 2);
  }
  assert.equal(workflow.reconcileCancellation(reference).state, "CANCELLED");
  assert.equal(workflow.office().cancelAttempts, 1);
});

test("mutating settings during capacity read cannot retarget a confirmation; close retires only its DB", (t) => {
  const { workflow, settings, office, base, setSource, getReads } = fixture(t);
  const input = request();
  setSource(() => {
    settings.target.fixtureCalendarId = "fixture-different";
    return base();
  });
  assert.throws(() => workflow.confirm(input), unavailable);
  assert.equal(getReads(), 1);
  assert.equal(workflow.office(), null);
  workflow.close();
  workflow.close();
  assert.throws(() => workflow.review(), workflowUnavailable);
  assert.throws(() => workflow.status(input.intent), workflowUnavailable);
  assert.throws(() => workflow.confirm(input), workflowUnavailable);
  assert.ok(office.selectionForCheck("eternity"));
});

test("reentrant calls cannot claim, observe or close an in-flight local write", (t) => {
  const { workflow, base, getReads, setSource } = fixture(t);
  const input = request();
  const rival = request();
  setSource(() => {
    for (const attempt of [
      () => workflow.confirm(rival),
      () => workflow.status(input.intent),
      () => workflow.review(),
      () => workflow.office(),
      () => workflow.close(),
    ])
      assert.throws(attempt, workflowUnavailable);
    return base();
  });
  const result = workflow.confirm(input);
  assert.equal(result.state, "PENDING_ACCEPTANCE");
  assert.equal(getReads(), 1);
  assert.deepEqual(workflow.status(input.intent), result);
  assert.equal(workflow.status(rival.intent), null);
  assert.equal(workflow.office().booking.reference, result.reference);
  assert.equal(workflow.office().cancelAttempts, 0);
});
