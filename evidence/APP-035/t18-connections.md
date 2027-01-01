# T18 · BookNow connection review

APP-035 / 1A / P01 / BOOKNOW-S06-T18 · January 1, 2027 · Backend `f0049f2` · Governance `171e209`

**Basic has no verified provider path.** [T17](t17.md) matched each visit to a job and a calendar row in local SQLite. The [journey](../../booknow/journey-store.mjs) compares a displayed sample code and commits through the [local ledger](../../booknow/visit-store.mjs). Neither operation establishes a provider result. This source and evidence review made no external requests. Provider outcomes remain unknown.

## Calendar and booking · G02 and G03

The [registered scheduler](../../src/scheduling/scheduling.module.ts) checks the tenant’s accepted jobs, but [free/busy and event writes](../../src/scheduling/scheduling.service.ts) use the application’s configured calendar ID. The [journaled booking path](../../src/scheduling/journaled-appointment-booking.service.ts) is explicitly inactive. A local retry cannot establish recovery across two systems.

**Integration and QA.** Before instant booking, verify an authorized business, owner and calendar binding. Exclude access by another business. In an authorized test, independently match one BookNow reference, dispatch job and Google event by company, approved service, crew, fee on the job, time and zone. Check busy time and travel. Reconcile a lost reply without duplicating the event. Verify cancellation against the same event before offering the time again. A request alone can stay off the calendar. Office approval alone reserves nothing.

## Basic verification and email · G04

- **Phone.** [T13](t13.md) exercised attempts and help separately. The backend has a [Verify adapter](../../src/communications/twilio-verify.adapter.ts) and [durable checks](../../src/communications/durable-verification.service.ts). Messaging QA still needs an authorized test destination, code permission and budget, a provider result bound to the same business and session, expiry, attempt limits, assisted recovery and actual costs. Verification grants no reminder permission.
- **Email.** [T15](t15.md) modeled prior permission and failures with [no delivery client or timer](../../booknow/reminder-store.mjs). The backend [records appointment events](../../src/communications/appointment-email-intent.ts). Its [eligibility review](../../src/communications/appointment-email-eligibility.service.ts) explicitly blocks delivery when consent authority and expiry policy are unavailable. Messaging and the policy owner must resolve both, then demonstrate authorized confirmation, reminder, change and cancellation delivery, opt-out, stale reminder suppression, bounce handling, office follow-up and cost.

## Optional Plus texting

Keep appointment texts off. [Consent checks](../../src/communications/sms-consent.service.ts) and [delivery handling](../../src/communications/sms-delivery.service.ts) are reusable components. Before enabling Plus, messaging QA needs business-specific sender and campaign approval, separate customer consent, quiet hours, opt-out, delivery and failure outcomes, duplicate prevention, usage limits and spend evidence. This separate work is outside the Basic pilot decision.
