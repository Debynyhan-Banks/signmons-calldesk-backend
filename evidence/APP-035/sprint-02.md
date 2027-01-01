# BookNow Sprint 2 · One private service

January 1, 2027 · APP-035 / 1A / P01 / BOOKNOW-S02 · Local review only

A fictional office can edit one diagnostic, save a draft, reopen it on a phone and approve the exact terms it reviewed. The homeowner card uses the business name and color without requiring a logo. No action on this screen offers a live visit.

[Desktop office and preview](setup-1440.png) · [Phone preview](setup-390.png) · [Narrow phone with office review](setup-320.png)

## Reproduce the outcome

Run `node booknow/setup-preview.mjs` in the focused backend on Node 24. Open [Business setup](http://127.0.0.1:4189/setup/cedar-air) on this computer. The [review steps](../../booknow/README.md#sprint-2--set-up-a-private-service) include a two-tab conflict. The CLI uses a sample owner. Anyone who can reach that local process acts as the fixture. Never share it over a network or use real information.

For the pictured offer, use Lakeview Heating & Air, #13586D, 53202, Central time, $119.50, 75 minutes and “Parts and repairs require a separate quote.” Select **Pay at visit**, choose **Crew 1**, save, acknowledge and approve. On a narrow window choose **Preview**. The third image shows a later $89 offer with **Office review** and **Office team**. No time is held.

| Check                | What we observed                                                                                                                                                                                                                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T04 · Office access  | The server supplied the test identity. Owner and admin could resume their own draft. Missing, disallowed, impersonated, inactive and wrong-company contexts failed. Even matching revision numbers did not allow cross-company reads or edits. A phone with an older $25 edit got HTTP 409 after desktop approval. Reload recovered $119.50.                  |
| T05 · One brand      | The 1440 px keyboard flow and 390 px touch preview matched on name, color, ZIP, time zone, fee, duration, rule and exclusions. The 320 px screen supported a second rule. The other office kept its distinct brand. No external requests were needed.                                                                                                         |
| T06 · Explicit terms | A draft without a rule or the required assignment could be saved but never approved. Editing cleared acknowledgement. Pay at visit required an assigned calendar and office review required a contact. The previous approved snapshot survived reapproval and restart. A test-only visit reference resolved the earlier fee by company and approval revision. |

## Engineering checks

- The lead integrated [the local server](../../booknow/setup-preview.mjs) and [HTTP tests](../../booknow/setup-preview.test.mjs). One specialist built [storage](../../booknow/setup-store.mjs) and [storage tests](../../booknow/setup-store.test.mjs). A second built the [form](../../booknow/setup.html), [behavior](../../booknow/setup.js) and [responsive styles](../../booknow/setup.css). An independent tester wrote and ran the [browser replay](../../booknow/setup-browser-qa.mjs). The lead reran it and reviewed the screenshots.
- Independent review found two issues before handoff. An absent context could default to the sample owner. A fractional-cent edit could round to the saved price and leave approval available. The CLI now supplies its owner explicitly. Missing context is denied and invalid prices require correction. Both have regression coverage.
- The supplemental 320 px browser check used maximum-length text, a white brand color and a $9,999.99 fee. Losing a successful save response locked edits until a read-only reload. The database advanced once, with no approval.
- Run the [local checks](../../booknow/README.md#local-checks). All 23 BookNow tests passed. The booking, request and setup browser suites passed at 1440, 390 and 320 px. ESLint and Prettier passed. In a disposable backend export with existing dependencies, TypeScript lint, Nest build, Prisma validation and 2,746 Jest tests in 134 suites passed. Three optional database tests stayed skipped. No production database access or migration.

## Limits and next evidence

The original in-memory booking demonstration at `70a2b98` and durable request demonstration at `905ceb1` did not test office setup. This section adds a third isolated preview. Approval changes neither previous demo. It uses the same role and tenant rules as [organization profiles](../../src/tenants/organization-profile.service.ts) with server-supplied fixture identities. It does not verify sign-in or a live company membership. SQLite on Node 24 is experimental. The ignored fixture retains private revisions and synthetic actor IDs until removed. Stop the server and move its isolated `tmp/booknow-s02` folder aside to start fresh.

No real customer, phone verification, crew calendar, availability, message, appointment, Google submission, payment or release. No new connected result. Sprint 1 is owner-accepted. Sprint 2 awaits owner review. Service eligibility before offering a time remains unproven. Sprint 3 has not begun.
