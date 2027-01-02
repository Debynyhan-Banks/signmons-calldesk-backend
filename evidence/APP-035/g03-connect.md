# BookNow · One-time office calendar check

APP-035 / 1A / P01 / BOOKNOW-G03-CONNECT · January 2, 2027 · Local review only

**Decision.** Debynyhan Banks said “i approve proceed” after the test calendar metadata review. This covers local implementation and testing. The [earlier verifier](g03.md) accepted an injected calendar reply. The [approved account check](https://github.com/Debynyhan-Banks/Signmons-governance/blob/3acb483d298636188aba2ed6ac7c7ca56edb1318/TICKETS/APP-035.md#g03--verify-the-test-calendar-selection) identified Eternity-BookNow Test as a secondary calendar with an owner role and Eastern time. No BookNow sign-in, permission, calendar read or proof of exclusive use resulted from that inspection. No scope deviation.

## Review the operator flow

All captures below use synthetic inputs. The browser never reached Google. See [offline instructions](../../booknow/README.md#g03--check-the-office-connection).

1. [Desktop at 1440 px](g03-connect-desktop.png) explains the email and calendar-list permission before continuing. Cancel ends the attempt locally.
2. [Simulated mobile match](g03-connect-match.png) confirms the selection and states that booking is still disabled.
3. [Changed selection at 390 px](g03-connect-stale.png) shows why the earlier choice cannot be used.

The [browser test](../../booknow/calendar-connection-browser-qa.mjs) intercepted the local form redirect before any external navigation. It exercised a match, cancellation, a changed selection and a different Google account on each of 1440 × 900, 390 × 844 and 320 × 720. Twelve cases passed. It checked keyboard focus and Enter on desktop, phone taps, control size, overflow, expected headings, one submission, result URL and absence of fixture identifiers in the pages. These are simulated interactions. No participant or Google consent screen was observed.

## Independent integration check

The [compiled comparison](../../booknow/calendar-connection-compatibility.mjs) used real loopback HTTP, the recovery reader from [calendar-store](../../booknow/calendar-store.mjs), in-memory SQLite and fictional Google replies. Each row used a fresh sign-in. Each incorrect state returned 400. Repeating a consumed callback returned 404. The returned outcome and result screen agreed.

| Case | Simulated server requests | Outcome |
| --- | ---: | --- |
| Matching Cedar office, signed-in account and secondary calendar | 3 | MATCHED |
| Different verified account | 2 | UNAVAILABLE before any calendar request |
| Different calendar data owner | 3 | MISMATCH |
| Office switched away and back during the read | 3 | STALE despite the same logical ID |
| Disconnect before code exchange | 0 | STALE |

The first three checks left SQLite schema version, total change count and selection unchanged. Only the test harness changed the selection in the last two cases. QA checked the requested scopes, challenge and verifier, callback, single-use state, endpoints and absence of secrets, codes and target details from the output. The lead reran the integrated version. No fallback to Dispatch or a default calendar.

## Limits

The [private listener](../../src/scheduling/booknow-calendar-connect.ts) reads the office before starting and rechecks the selection through completion. It takes a separately reviewed target from a trusted caller. Only this caller supplies the Google web client. The [operator page](../../src/scheduling/booknow-calendar-page.ts) has no account, calendar or configuration fields. The [Google flow](../../src/scheduling/booknow-google-oauth.ts) uses the installed Google library for consent and S256 PKCE. The [response reader](../../src/scheduling/booknow-google-http.ts) caps each decoded body at 16 KiB and prevents automatic redirects. The [calendar read](../../src/scheduling/google-calendar-list-reader.ts) requests seven fields from one CalendarList entry. No event scope, event read, write or retry.

The local check gives up after five minutes, with 20 seconds for the provider sequence including an eight-second calendar limit. The result is visible for up to one minute. Closing the listener cancels unfinished work. BookNow persists no token or verdict. A future actual authorization could leave a Google grant in place. Discarding a token does not revoke that grant.

**Checks.** Independent QA and the lead verified five compiled outcomes with 11 simulated requests. The lead verified 12 browser cases across three widths. Passed 2,805 backend tests in 140 suites, 274 BookNow tests twice, 32 Chrome suites, four compiled comparisons, 33 governance tests, Prisma validation, lint, formatting, clean build, architecture, frozen baseline, paired documentation, link and whitespace checks. Three optional database tests skipped. Existing SQLite and module detection warnings remain.

**Next evidence.** The demo office catalog is fictional. No real office mapping or Google web client was configured or inspected. Hold for review and separate authorization to verify those prerequisites. A later independently matched BookNow calendar read still cannot establish exclusive use or [event recovery](t18-connections.md#calendar-and-booking--g02-and-g03). Verify isolation before any event test. No pilot, release, deployment, Google submission or payment change.
