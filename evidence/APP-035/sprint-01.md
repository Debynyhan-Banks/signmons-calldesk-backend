# BookNow Sprint 1 · January 1, 2027

**Scope** APP-035, local synthetic data. The owner accepted the booking prototype at `70a2b98` and authorized Sprint 1. The three checks below have local evidence. Owner review of this sprint remains separate.

[Run both previews](../../booknow/README.md) · [Desktop](request-1440.png) · [Mobile](request-390.png)

## T01 · Save a service rule and request

On the request server at `127.0.0.1:4188/requests`, a seasonal tune-up starts without a rule. A request before rule selection returns `RULE_REQUIRED`. Choose **Save rule** to store C, then **Send request**. The office sees the same reference as the household, marked **Awaiting review**. The receipt states that no time is reserved. No real contact or payment fields are accepted. The phone check is illustrative.

## T02 · Retry, restart and isolate

- `request-store.test.mjs` ran simultaneous writers in separate processes against a disposable database. Reopening it returned one rule and one request for the original company. The original source and reference survived. A changed replay was rejected.
- `request-api.test.mjs` exercised the same intent for Cedar and Maple on two server instances with a common database. Maple saw no Cedar rule, list entry or receipt. It could neither select Cedar in a payload nor revise Cedar’s record. A Maple submission received a different reference. No booking route is available in request mode. The booking demo retained identical availability and an empty office list.
- `request-browser-qa.mjs` checked desktop keyboard and touch interaction at 1440, 390 and 320 pixels. A lost response after commit at 390 pixels produced no false success. **Refresh** recovered the receipt. Restarting the server on the same port, reopening the database and reloading made no additional submission. An explicit replay kept the reference and count unchanged.
- Independent local QA repeated the lost-reply and restart scenario at 320 and 1440 pixels. Read-only inspection found one request and rule per company after both submitted, no slot or appointment tables and a successful integrity check. This establishes fixture isolation only. Office authentication and production storage remain unproven.

The first two tasks reached local browser proof in the same January 1 session, roughly 13:16–13:22 Eastern including parallel work. This measures elapsed time for a fixture, not staff hours or production scheduling effort. The planned start was January 4.

## T03 · Review scheduler reuse

The reviewed sources below are unchanged from `70a2b98`. The lead checked the compiled local eligibility, ZIP, policy and time-window functions with fictional inputs. Independent review compared the integration assumptions with the source.

| Area | Observed limit | Next test before integration |
| --- | --- | --- |
| Service and fee | [Intake](../../src/communications/customer-intake-draft.ts) allows maintenance. [Scheduling](../../src/scheduling/scheduling.service.ts) accepts standard residential heating or cooling diagnostics and repairs. With scheduling enabled a complete diagnostic passed and a maintenance job failed. The [payment gate](../../src/payments/payment-gate.policy.ts) returned `NOT_REQUIRED` for absent payment flags and `LOCKED` for an unpaid required deposit. | Keep the tune-up request-only. Prove that absent terms never select pay at visit, an unsupported job stays unscheduled and the contractor explicitly chooses the service rule. Never relabel maintenance as a repair. |
| Address | [ZIP coverage](../../src/communications/local-address.service.ts) returned fixture coverage for 44113, outside for 00000 and unknown for missing areas. An unknown address failed scheduling. [Readiness](../../src/jobs/booking-readiness-preview.service.ts) checks reviewed contact, address and policy. | Keep a ZIP separate from a verified address. Require complete reviewed details before scheduling and refuse unresolved service areas. |
| Time and capacity | [Candidate windows](../../src/scheduling/scheduling.service.ts) for Jan 5 started at 8, 11 and 2 Eastern and lasted three hours. The proposed one-crew exercise needs 9:30–11 including travel, limits and protected time. | Test partial overlaps, daylight saving, daily capacity and a dispatch race for the last opening. A request must consume zero time. |
| Calendar ownership | Tenant job checks exist, but [configuration](../../src/config/app.config.ts) and [journal reservations](../../src/scheduling/journaled-appointment-booking.service.ts) use one configured calendar and time zone. | Prove per-company ownership with separate fixtures, refuse a disconnected or wrong calendar and require a matching job and event before confirmation. No calendar was contacted. |

Retain the provisional 4–6 week assisted pilot and 8–10 week repeatable setup targets. A small local proof cannot shorten the calendar and access work. Revisit after one independently matched job and test event. The next proposed task is company-scoped office access with stale-edit and role checks. No Sprint 2 work or external action is implied.

## Validation and limits

Twelve BookNow tests and both browser suites passed. The accepted booking demo still passes ZIP recovery, edit, booking, office, reload and cancellation at all three widths. BookNow ESLint and Prettier passed. Backend lint, build, Prisma validation and 2,746 Jest tests across 134 suites passed in a disposable export using existing dependencies. Three opt-in database E2E tests stayed skipped. No production database or migration. Node 24 flags its built-in SQLite interface as experimental. The proof creates no production storage contract, verified caller, calendar event or real appointment.
