# BookNow shared booking pause

APP-035 / 1A / P01 / BOOKNOW-S06-PAUSE · January 1, 2027 · Synthetic data on loopback

**Result.** One saved office decision now stops the sample day, direct diagnostic and approved tune-up at confirmation. Earlier tabs cannot reserve a visit after a pause or silently confirm after reopening. The customer must refresh, review the current terms and time, and agree again. The office can review requests without holding a time. Existing bookings and cancellation remain available. A separate day booking alone leaves the other reviews valid.

[Try it in three tabs](../../booknow/README.md#sprint-6--shared-booking-pause) · [Desktop office](pause-office-1440.png) · [Phone office](pause-office-390.png) · [Diagnostic](pause-diagnostic-320.png) · [Approved tune-up](pause-tune-up-390.png)

## What changed after the pilot review

[T18](t18-operations.md) showed the day refusing an older agreement while both other paths booked on that same server. Repeated the scenario against the repair, including a restart. The office decision now lives with the approved services in the reviewer's setup database. Every attempt to create work checks it on the server. The customer cannot supply an override. Tabs see changes on load, refresh or action. There is no polling.

| Case | Observed on disposable records |
| --- | --- |
| Pause with three agreements open, restart, attempt confirmation | All three returned 409 PAUSED. No booking, job or event was created in any ledger. Both service reviews hid the offered time and confirmation after refresh. |
| Resume with an older review, even when no one opened it while paused | 409 STALE. The new review had an unchecked agreement. Verification, request number and approval survived. After fresh agreement the two valid visits each had one booking, job and event. |
| Approve during pause or change a service fee | Approval remained unscheduled. A superseded fee stayed unavailable after reopening and returned REVIEW_CHANGED. Missing or conflicting capacity prevented a new booking. |
| Separate January 28 booking, then pause with the day booked | The January 12 and 21 reviews stayed valid until the pause. The office could still pause both services with no remaining opening on January 28. |
| Confirm and pause in competing processes | An earlier commit keeps its receipt. A pause that wins blocks the confirmation. Independent QA also checked 80 refusals while paused and nine stale reviews after reopening. |
| Pause after booking, retry and cancel | A repeat returned the original result. Cancellation preserved the IDs and marked the three rows canceled. The other visit, phone work and waiting request survived. |
| Missing control tables or inconsistent decision | 503 SETUP_UNAVAILABLE. The office did not reopen itself. A viewer and a different sample office could not initialize the shared day. |

## State and recovery

- [Setup](../../booknow/setup-store.mjs), [office day](../../booknow/day-store.mjs) and [journeys](../../booknow/journey.mjs) use the setup writer lock before opening a visit transaction. The decision stays stable through the local booking commit. Reads verify the office decision. A change to the pause setting rotates the decision. A booking of the separate sample day only rotates that day's review.
- [Final agreement](../../booknow/journey-store.mjs) binds the last unbooked review to the decision. A change rotates the review version on next access. An interrupted or rejected attempt cannot persist a new booking. Exact retries of existing receipts cannot recreate canceled work. An unclear reply requires reading the saved state first.
- The prior journey launcher kept its day in memory. An existing setup without day tables initializes a new local day on the first authorized access. A persisted SQLite schema marker prevents silently recreating a missing day thereafter. Independent generation of all ten prior A and C states using the earlier store showed the same records and references on opening with this code. Older final reviews require refresh. No service terms were replaced. No real migration ran.
- Keep the complete stopped reviewer directory, including setup and both visit files when created. On rollback, stop the new process and retain its files separately. Use the matching code and a compatible stopped copy in isolation. A prior binary cannot interpret an updated pending review. Do not point two versions at the same files, erase records to reopen or use a prior server for shared control. Verify all receipts and requests before any retry. Keep real use on hold.

## Verification and remaining work

**Checks.** Passed 179 BookNow tests, 18 Chrome suites, 2,746 backend tests across 134 suites, and 33 governance tests. Three optional database tests skipped. Passed lint, formatting, build, Prisma validation, architecture, baselines, paired documents, links and whitespace. Compiled eligibility agreed on 5,940 cases across 132 service versions and 16 time checks. No connected result.

- Started at backend `1e16331` and governance `a9aa963`. The storage implementer wrote [journey transaction tests](../../booknow/journey-store.test.mjs). The interface implementer updated both sets of HTML, CSS and JS and checked missing or inconsistent replies. The lead integrated the office lock, reviewer and server, [HTTP tests](../../booknow/setup-preview.test.mjs), existing journey browser assertions, evidence, contracts and paired handoffs. No live providers or merchant data.
- Independent QA added [shared browser QA](../../booknow/shared-pause-browser-qa.mjs), checked the integrated change after refinements and reran the affected suites. Chrome keyboard at 1440 and 768 px and touch at 390 and 320 px. The lead ran all [local checks](../../booknow/README.md#local-checks), inspected desktop and mobile screenshots and opened the new review launcher with synthetic records. The unchanged Nest backend used a disposable export and local dependencies for Prisma validation, lint, build and Jest. The final BookNow copy was also checked against that compiled backend under Node 24.12.0.
- The approval covers this repair after Sprint 6. No extra task is counted. The office switch applies to one local company, its day and two complete booking paths within the same reviewer. Other independent examples and older processes are outside this control. Existing visits retain their own service views. No combined schedule, remote access or real-world usability result is claimed.

**Handoff.** Stop for review of the repair. No local blocker. Sprint 7 T19, binding a test calendar to the right business and role, remains unstarted. The hosted pause and recovery drill, provider evidence, messaging consent and delivery, monitoring and support handoff, merchant terms and pilot permissions remain open. No pilot date established. No live access, appointments, spending or deployment. CallDesk stays parked at 4/8 accepted walkthrough milestones with AUTH_OUTCOME_UNKNOWN. No change to its overall estimate.
