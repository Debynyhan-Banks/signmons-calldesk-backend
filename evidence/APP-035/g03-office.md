# BookNow · Prepare the Eternity test office

APP-035 / 1A / P01 / BOOKNOW-G03-OFFICE · January 2, 2027 · Local review

**Decision.** Debynyhan Banks said “great proceed” after the recommendation to prepare the local office and a fixed callback. The [client review](https://github.com/Debynyhan-Banks/Signmons-governance/blob/ba4fff05113ec370b4f194fbfc6911a7c390ac8b/TICKETS/APP-035.md#g03--check-the-office-connection) showed a Firebase redirect and no visible BookNow redirect. The [previous test](g03-connect.md) used fictional offices and system-assigned ports. This section prepares the two local prerequisites. No scope deviation.

## What the operator can check

1. [Desktop start](g03-office-desktop.png) and [mobile start](g03-office-mobile.png) identify **Eternity-BookNow Test** and **Crew 1 · Eastern time** before consent. Compare the [mobile stop after a disconnect](g03-office-stale.png). Screenshots use simulated responses. No Google page was visited.
2. Use the [offline instructions](../../booknow/README.md#g03--prepare-the-eternity-test-office). Running [the office summary](../../booknow/eternity-calendar.mjs) from a compiled checkout does not start a listener or use a client. It printed this output.

```text
Signmons BookNow · Local preparation only
Eternity · Crew 1 · America/New_York
Test calendar · Eternity-BookNow Test
Callback · http://127.0.0.1:4219/oauth2/callback
Google access unverified. Booking disabled.
```

3. Compare the callback exactly with the address in the [compiled comparison](../../booknow/eternity-calendar-compatibility.mjs). The one-time start link is private and temporary. Only the callback is fixed. No setup or sign-in is part of this review.

## What was exercised

| Check | Observed locally |
| --- | --- |
| [Office isolation](../../booknow/eternity-office.test.mjs) | The [profile](../../booknow/eternity-office.mjs) uses a separate [in-memory store](../../booknow/calendar-store.mjs). Each opening has a fresh version. The ordinary catalog rejects the pilot even with the same local tenant and slug. Cedar and Maple retain their original choices. |
| [One-time listener](../../src/scheduling/booknow-calendar-connect.ts) | The consent URL and simulated token exchange both used the exact callback above. A second listener on 4219 failed with EADDRINUSE. The first still worked. Port zero is reserved for Cedar and Maple QA. |
| Compiled office comparison | Synthetic identity and metadata produced MATCHED. A different office instance and a Cedar calendar substitution were refused before sign-in. A disconnect during the metadata read produced STALE. The two attempts made three simulated requests each. Replaying either callback returned 404. |
| [Browser](../../booknow/calendar-connection-browser-qa.mjs) | Cedar and Eternity each passed match, cancellation, stale selection and wrong account at 1440, 390 and 320 px. The [page](../../src/scheduling/booknow-calendar-page.ts) showed the pilot label only for the pilot. Keyboard and touch controls worked. No horizontal overflow, provider IDs or client details appeared. |

The study is a software check with simulated Google responses. It did not involve real participants. The test selection includes a local office, logical calendar ID and placeholder terms for the HVAC diagnostic. A displayed name cannot establish the Google calendar ID, data owner or exclusive access. The connector still requires a separate reviewed target. No production merchant settings, calendar data, appointments or credentials were used.

**Checks.** Independent QA and the lead verified the compiled office with six simulated Google requests. Consent and exchange used the identical callback. The busy port, stale version, foreign calendar, repeated callback and disconnect cases passed. The lead verified 24 browser cases across two offices and three widths. Node 24.12.0 passed 277 BookNow tests twice, 2,808 backend tests in 140 suites, five compiled comparisons, 32 Chrome suites and 33 governance tests. Prisma validation, lint, formatting, clean build, architecture, frozen baseline, paired documentation, link and whitespace checks passed. Three optional database tests skipped. SQLite and module detection warnings remain.

**Stop.** Close the listener and office to release the port and drop the temporary SQLite store. No provider change or migration to reverse. The next evidence would be a confirmed test project and compatible web client registration. Google setup, sign-in, event testing and pilot activation remain on hold. Leave Firebase, Dispatch and the Eternity website unchanged.
