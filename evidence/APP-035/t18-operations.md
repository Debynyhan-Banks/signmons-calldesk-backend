# T18 · Can the office stop and recover bookings?

APP-035 · Sprint 6 · January 1, 2027 · Backend `f0049f2` · Local evidence only

**Hold real bookings.** The office pause protects the [T16 sample day](t16.md). The [T17 booking paths](t17.md) use independent state. A paused day on screen cannot assure a dispatcher that all new visits have stopped.

## Observed on disposable data

Node 24.12.0. Started [journeyPreview](../../booknow/journey-preview.mjs) in a new temporary directory on an OS-assigned loopback port. Used the same server for both demos. Removed the test directories after closing the servers. Left saved previews untouched.

1. Prepared the diagnostic through verification and the tune-up through office approval. Paused the day from its office view. Confirming its previously open review returned 409 PAUSED. Confirming **each** separate journey returned 200 BOOKED. Each had one matching booking, job and local event. The day still read PAUSED.
2. Closed the server and copied the full journey directory. In the disposable original, changed only the diagnostic job from BOOKED to CANCELLED to simulate a partial update. On restart both diagnostic views returned 503 SETUP_UNAVAILABLE. The tune-up office record remained intact. The [HTTP handler](../../booknow/setup-preview.mjs) surfaced the error to the caller. No evidence showed an alert reaching support.
3. Reopened the clean copy with the same code. Both views matched the pre-fault data for both services, including the original reference and office identifiers. The day on this server reopened OPEN. Its [day store](../../booknow/day-store.mjs) defaults to memory here. The separate 4189 launcher supplies a persistent day file.

Five focused tests passed in [day storage](../../booknow/day-store.test.mjs) and [journey storage](../../booknow/journey-store.test.mjs) covering restart, interrupted writes, inconsistent records and missing tables. [Journey confirmation](../../booknow/journey-store.mjs) checks the approved service and available time independently of the day pause.

## How to repeat the comparison

Use the setup and review steps in [the journey QA](../../booknow/journey-browser-qa.mjs) and [the day QA](../../booknow/day-browser-qa.mjs) on **one new temporary server** from `journeyPreview`. Keep saved samples out of the test. Running each suite on its own cannot answer this question.

- Prepare A through VERIFIED and C through APPROVED. Read the day homeowner review before pausing. Keep each response’s own version and approved revision.
- Send pause to `/api/day-demo/cedar-air/office`. Try the three original confirmation requests with their own unchanged terms at the day homeowner route and at `/api/journey-demo/cedar-air/{a|c}/homeowner`. Read each office result. Repeat the same two journey confirmations and check the original references stay unchanged.
- Close the server before copying the whole directory. Keep a clean copy separate for recovery. On the disposable original only, model the single mismatched job above and reopen. Compare both services to the clean copy and remove only the test directories after closing the servers.

## Operating limits

- **Local recovery.** Stop the affected preview in its own session and verify it has closed. Preserve the entire stopped journey directory including setup and both visit files. Keep the separate day file with its own preview. Reopen only a known compatible copy in isolation. Read each existing reference, terms, time, state, job and event before considering any retry. Keep ambiguous visits unresolved. A code rollback alone cannot reconcile an external appointment.
- **Evidence needed from operations.** Demonstrate one office pause blocking new confirmations on both paths across restart while preserving existing work. Show a mismatch alert reaching a named responder, acknowledgment and escalation. Demonstrate an authorized rollback and independent job and provider calendar comparison before reopening. Hosted permissions, monitoring, support coverage and release recovery remain unverified.
