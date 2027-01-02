# BookNow · Confirm the time the homeowner saw

APP-035 · G02 confirmation · January 1, 2027 · Local synthetic check · Owner review pending

**Result.** One Cedar & Air household could confirm the same **January 5, 9:30–10:30 a.m. Eastern** diagnostic it saw in BookNow. The receipt, booking, crew job and simulated calendar showed **$99** and the same reference. The crew remained busy through 11. A competing online or phone visit could not take the same time.

[Try it locally](../../booknow/README.md#g02--confirm-the-offered-time) · [Opening](g02-opening-390.png) · [Agreement](g02-review-390.png) · [Receipt](g02-receipt-390.png) · [Office records](g02-records-390.png) · [Crew schedule](g02-crew-1440.png)

The 390 px evidence shows reference `BN-8F5EBB76` on the recovered receipt and three office records. The 1440 px crew image is from a separate run with the same day and terms. Each review creates its own reference.

## Scope and proof

Debynyhan Banks said “i reviewed and approve proceed” after [G02 availability](g02.md) and the recommended confirmation change. [T30](t30-engineering.md#the-first-difference-to-resolve) found the mismatch. G02 matched the two reads, while the saved Jan 12 test visit used a separate day. Starting from backend `8210917` and governance `088c224`, this section connects the Jan 5 opening to the existing capacity and visit logic. No scope deviation.

- One implementer extended the [crew store](../../booknow/capacity-store.mjs). Under the SQLite writer lock, the [existing ledger](../../booknow/visit-store.mjs) rechecks the offer and creates the three matching records. The same transaction records crew occupancy and links the original review to the receipt. A failed match rolls back all changes.
- A second implementer connected the [homeowner search](../../booknow/eligibility.js) and [visit review](../../booknow/visit.js). The heating sample requires a fresh $99 agreement. A lookup never reserves time. The tab stores the submission ID and sample epoch only when confirming. An uncertain outcome offers a status read.
- The lead integrated the [current offer check](../../booknow/opening-visit.mjs), [loopback routes](../../booknow/setup-preview.mjs), [crew controls](../../booknow/capacity.js) and [browser suite](../../booknow/opening-confirmation-browser-qa.mjs). Independent QA wrote [seven store and API tests](../../booknow/opening-confirmation.test.mjs). QA identified a review link on unrelated schedules. The fix and test exclude custom schedules, alternate capacity checks and the shared journey host.

| Check | Observed result |
| --- | --- |
| Two independent writers saw the same free time | Only one online confirmation succeeded. The second returned OCCUPIED. Direct reads found one booking, job and event with matching identifiers. |
| Competing phone visit | The shared day allowed one winner. Taking the phone slot before submitting online left no online receipt, job or event. |
| Pause, block, approval or price change | A paused day refused confirmation. Resuming did not restore the earlier agreement. A new review was needed. A changed fee or revision stopped the write. |
| Lost confirmation reply | The browser discarded a successful response after commit. Check status and reload read the same receipt without another submission. A replay after pause or reopening the test database returned the same outcome. |
| A mismatched job or missing event | A forced job discrepancy during confirmation rolled back the entire write. A missing event blocked later reads and replay. An interrupted sample reset preserved the prior records. |
| Reset and isolation | Resetting Tuesday cleared the linked example, rotated the day ID and invalidated the old agreement. The original phone job, Wednesday and separate Jan 12 visit remained independent. Cooling and private lookups had no link to this heating review. |

## Verification and limits

Run `node --test booknow/opening-confirmation.test.mjs` and `node booknow/opening-confirmation-browser-qa.mjs` from the focused backend root with Node 24 and [local browser settings](../../booknow/README.md#local-checks). Keyboard at 1440 px and touch at 390 and 320 px used a Pacific device clock. All showed Eastern service time. The browser check waited for each control to be enabled before proceeding.

Passed 272 BookNow tests in the worktree and isolated build, 31 Chrome suites, 2,750 backend tests across 134 suites, 33 governance tests, both compiled comparisons, Prisma validation, lint, formatting, clean build, architecture, baseline, paired documents, links and whitespace checks. Three optional database tests skipped. Node emitted the existing SQLite and module detection warnings.

**Review boundary.** This one fictional household uses an in-memory crew day, a simulated phone check and an event stored in the same transaction. No hosted access or connection to the production appointment path. Any local reviewer can open the office view. Reset or server shutdown clears the sample. No real Google event, customer verification, contact, payment, deployment or pilot. [Independent calendar verification](t18-connections.md#calendar-and-booking--g02-and-g03) remains open. Stop for owner review.
