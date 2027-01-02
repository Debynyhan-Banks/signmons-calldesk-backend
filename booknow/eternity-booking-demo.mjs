// Disposable private booking review: fictional local data only. This is not
// a live booking interface, a dispatch API, a provider connection or a route.
import { pathToFileURL } from "node:url";
import { openEternityTestOffice } from "./eternity-office.mjs";
import { openEternityBookingWorkflow } from "./eternity-booking.mjs";
import { sampleSchedule } from "./openings.mjs";

const date = "2027-01-05";
const asOf = "2027-01-05T12:00:00.000Z";
const observedAt = "2027-01-05T11:59:30.000Z";
const start = "2027-01-05T14:30:00.000Z";
const end = "2027-01-05T15:30:00.000Z";
const originalIntent = "11111111-1111-4111-8111-111111111111";
const rivalIntent = "22222222-2222-4222-8222-222222222222";
const overlapIntent = "33333333-3333-4333-8333-333333333333";
const zone = "America/New_York";

function syntheticTarget(selection) {
  return Object.freeze({
    ...selection,
    purpose: "dedicated-test",
    source: "synthetic-fixture",
    fixtureCalendarId: "fixture-calendar-a",
    fixtureDataOwner: "calendar-owner@example.invalid",
  });
}

function syntheticVisit(selection) {
  return Object.freeze({
    company: selection.company,
    serviceId: "primary",
    revision: 2,
    terms: Object.freeze({
      rule: "A",
      requestContact: null,
      visitType: "service",
      tradeId: "hvac",
      templateId: "diagnostic-v1",
      feeCents: 0,
      durationMinutes: 60,
      calendarOwner: selection.crew,
      timeZone: selection.timeZone,
      zip: "00000",
    }),
    address: Object.freeze({
      company: selection.company,
      id: "fixture-property",
      label: "Fictional test property",
      zip: "00000",
      propertyType: "RESIDENTIAL",
      verified: true,
    }),
    urgency: "STANDARD",
    system: "HEATING",
  });
}

function syntheticDay(selection) {
  const schedule = {
    ...sampleSchedule(),
    company: selection.company,
    calendarOwner: selection.crew,
    timeZone: selection.timeZone,
    date,
    now: asOf,
  };
  for (const key of ["calendarBusy", "officeWork", "protectedTime", "requests"])
    schedule[key] = Object.freeze(
      schedule[key].map((interval) => Object.freeze(interval)),
    );
  return Object.freeze(schedule);
}

function requireDemo(ok) {
  if (!ok) throw new Error("Fictional booking review unavailable");
}

function sameReceipt(a, b) {
  return (
    a != null &&
    b != null &&
    ["reference", "start", "end", "timeZone", "revision", "state"].every(
      (key) => a[key] === b[key],
    )
  );
}

function sameMatch(before, after) {
  return (
    before.booking.reference === after.booking.reference &&
    before.job.reference === after.job.reference &&
    before.job.jobId === after.job.jobId &&
    before.mirror.reference === after.mirror.reference &&
    before.mirror.jobId === after.mirror.jobId &&
    before.mirror.eventId === after.mirror.eventId
  );
}

function refused(fn, status, code) {
  try {
    fn();
  } catch (error) {
    return error?.status === status && error?.code === code;
  }
  return false;
}

function exactVisit(receipt, state) {
  return (
    typeof receipt?.reference === "string" &&
    receipt.reference.length > 0 &&
    receipt.state === state &&
    receipt.start === start &&
    receipt.end === end &&
    receipt.timeZone === zone &&
    receipt.revision === 2
  );
}

function linked(view, receipt) {
  return (
    sameReceipt(view?.booking, receipt) &&
    view.job.reference === receipt.reference &&
    view.mirror.reference === receipt.reference &&
    typeof view.job.jobId === "string" &&
    view.job.jobId.length > 0 &&
    view.mirror.jobId === view.job.jobId &&
    typeof view.mirror.eventId === "string" &&
    view.mirror.eventId.length > 0 &&
    view.mirror.eventId !== view.job.jobId
  );
}

function hasSlot(view) {
  return (
    view.openings.length === 1 &&
    view.openings[0].start === start &&
    view.openings[0].end === end
  );
}

export function runEternityBookingDemo() {
  const office = openEternityTestOffice();
  let workflow;
  try {
    const selection = office.selectionForCheck("eternity");
    requireDemo(selection);
    const target = syntheticTarget(selection);
    const snapshotTarget = syntheticTarget(selection);
    const schedule = syntheticDay(selection);
    let snapshotReads = 0;
    workflow = openEternityBookingWorkflow({
      office,
      target,
      visit: syntheticVisit(selection),
      date,
      asOf,
      readSnapshot() {
        snapshotReads++;
        // Explicit independent fixture binding, not an echo of the request.
        return Object.freeze({
          source: "synthetic-fixture",
          target: snapshotTarget,
          observedAt,
          schedule,
        });
      },
    });

    const initial = workflow.review();
    requireDemo(
      initial.availability === "AVAILABLE" &&
        initial.bookingStatus === "NONE" &&
        initial.canConfirm === true &&
        hasSlot(initial),
    );
    const request = Object.freeze({
      intent: originalIntent,
      revision: 2,
      accepted: true,
      start,
      end,
    });

    // Deliberately discard the successful reply, then use the original intent
    // to recover the same receipt. A synthetic mirror is not dispatch consent.
    void workflow.confirm(request);
    const pending = workflow.status(originalIntent);
    const pendingOffice = workflow.office();
    requireDemo(
      exactVisit(pending, "PENDING_ACCEPTANCE") &&
        sameReceipt(workflow.confirm(request), pending) &&
        linked(pendingOffice, pending) &&
        pendingOffice.job.state === "PENDING_ACCEPTANCE" &&
        pendingOffice.mirror.state === "ACTIVE",
    );

    const readsBeforeHold = snapshotReads;
    const blocked = workflow.review();
    requireDemo(
      snapshotReads === readsBeforeHold &&
        blocked.availability === "HELD" &&
        blocked.canConfirm === false &&
        blocked.bookingStatus === "PENDING_ACCEPTANCE",
    );
    requireDemo(
      refused(
        () => workflow.confirm({ ...request, intent: rivalIntent }),
        409,
        "OCCUPIED",
      ) &&
        refused(
          () =>
            workflow.confirm({
              ...request,
              intent: overlapIntent,
              start: "2027-01-05T15:00:00.000Z",
              end: "2027-01-05T16:00:00.000Z",
            }),
          400,
          "INVALID_REQUEST",
        ) &&
        workflow.status(rivalIntent) === null &&
        workflow.status(overlapIntent) === null &&
        sameMatch(pendingOffice, workflow.office()) &&
        sameReceipt(pending, workflow.status(originalIntent)),
    );

    const confirmed = workflow.accept(pending.reference);
    const confirmedOffice = workflow.office();
    requireDemo(
      exactVisit(confirmed, "CONFIRMED") &&
        sameReceipt(confirmed, workflow.status(originalIntent)) &&
        linked(confirmedOffice, confirmed) &&
        sameMatch(pendingOffice, confirmedOffice) &&
        confirmedOffice.job.state === "ACCEPTED" &&
        confirmedOffice.mirror.state === "ACTIVE" &&
        workflow.review().availability === "HELD",
    );

    const cancelling = workflow.cancel(confirmed.reference);
    const cancelledMirror = workflow.office();
    const readsBeforeCancelHold = snapshotReads;
    const held = workflow.review();
    requireDemo(
      exactVisit(cancelling, "CANCELLATION_PENDING") &&
        sameReceipt(cancelling, workflow.status(originalIntent)) &&
        sameReceipt(cancelling, workflow.cancel(confirmed.reference)) &&
        linked(cancelledMirror, cancelling) &&
        sameMatch(confirmedOffice, cancelledMirror) &&
        cancelledMirror.job.state === "ACCEPTED" &&
        cancelledMirror.mirror.state === "CANCELLED" &&
        cancelledMirror.cancelAttempts === 1 &&
        snapshotReads === readsBeforeCancelHold &&
        held.availability === "HELD" &&
        held.bookingStatus === "CANCELLATION_PENDING" &&
        held.canConfirm === false &&
        workflow.office().cancelAttempts === 1,
    );

    const cancelled = workflow.reconcileCancellation(confirmed.reference);
    const finalOffice = workflow.office();
    const readsBeforeRelease = snapshotReads;
    const released = workflow.review();
    requireDemo(
      exactVisit(cancelled, "CANCELLED") &&
        sameReceipt(cancelled, workflow.status(originalIntent)) &&
        linked(finalOffice, cancelled) &&
        sameMatch(cancelledMirror, finalOffice) &&
        finalOffice.job.state === "CANCELLED" &&
        finalOffice.mirror.state === "CANCELLED" &&
        finalOffice.cancelAttempts === 1 &&
        snapshotReads === readsBeforeRelease + 1 &&
        released.availability === "AVAILABLE" &&
        released.bookingStatus === "CANCELLED" &&
        released.canConfirm === false &&
        hasSlot(released) &&
        sameReceipt(
          cancelled,
          workflow.reconcileCancellation(confirmed.reference),
        ) &&
        sameReceipt(cancelled, workflow.status(originalIntent)) &&
        sameReceipt(cancelled, workflow.confirm(request)) &&
        refused(
          () => workflow.confirm({ ...request, intent: rivalIntent }),
          409,
          "OCCUPIED",
        ) &&
        workflow.status(rivalIntent) === null &&
        sameMatch(finalOffice, workflow.office()) &&
        workflow.office().cancelAttempts === 1 &&
        workflow.review().canConfirm === false,
    );

    // Return a deliberately minimal review summary; no reference, intent,
    // calendar/office/target, fee, job ID or event ID is exposed.
    return Object.freeze({
      initialAvailability: initial.availability,
      openings: initial.openings.length,
      pendingState: pending.state,
      pendingJobState: pendingOffice.job.state,
      pendingMirrorState: pendingOffice.mirror.state,
      originalReceiptRecovered: true,
      sameIdentities: true,
      rivalRefused: true,
      overlapRefused: true,
      confirmedState: confirmed.state,
      simulatedJobState: confirmedOffice.job.state,
      cancelPendingState: cancelling.state,
      cancelAttempts: finalOffice.cancelAttempts,
      heldDuringCancellation: true,
      finalState: cancelled.state,
      finalAvailability: released.availability,
      finalCanConfirm: released.canConfirm,
    });
  } finally {
    try {
      workflow?.close();
    } finally {
      office.close();
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 2) {
    console.error("No arguments accepted for the synthetic review.");
    process.exitCode = 2;
  } else {
    try {
      const result = runEternityBookingDemo();
      console.log(
        [
          "Signmons BookNow · SYNTHETIC private booking review",
          "Fictional January 5, 2027: 9:30–10:30 AM Eastern",
          "Initial: " +
            result.initialAvailability +
            " · " +
            result.openings +
            " opening",
          "Lost reply: original receipt recovered · same identities",
          "Rival and overlapping request: refused",
          "Local booking: " +
            result.pendingState +
            " · job " +
            result.pendingJobState +
            " · mirror " +
            result.pendingMirrorState,
          "Explicit simulated dispatch acceptance: " + result.confirmedState,
          "Cancellation: " +
            result.cancelPendingState +
            " · held · " +
            result.cancelAttempts +
            " synthetic cancellation attempt",
          "Reconciled: " +
            result.finalState +
            " · " +
            result.finalAvailability +
            " · rechecked capacity",
          "One-sample fixture exhausted; live Booking DISABLED. No Google or actual dispatch actions.",
        ].join("\n"),
      );
    } catch {
      console.error(
        "Synthetic booking review unavailable. Live Booking DISABLED.",
      );
      process.exitCode = 1;
    }
  }
}
