# BookNow · Three contractor demos

January 1, 2027 · APP-035 / 1A / P01 / BOOKNOW-S03-T07 · SCR-BN-005 · Local review

The [first T07 example](t07.md) put four eligibility cases under Cedar & Air. The owner noticed tree service at an HVAC company. This revision gives each trade a fictional company, mark, color and link. The two single-service pages show the offer directly. The customer never has to choose a company.

## Try it locally

Follow the [Node 24 setup preview instructions](../../booknow/README.md#sprint-3--check-service-eligibility). Refresh open tabs. Use sample ZIP **44113**, **Residential** and **Standard visit**. Choose **Heating** for the two HVAC services. Leave the browser on the result to compare the company, service and terms.

| Company                                                                   | Sample address  | Service               | Expected and observed result                                                           |
| ------------------------------------------------------------------------- | --------------- | --------------------- | -------------------------------------------------------------------------------------- |
| [Cedar & Air](http://127.0.0.1:4189/eligibility-demo/cedar-air)           | 101 Sample Lane | $99 diagnostic        | Eligible for a later availability check                                                |
| Cedar & Air                                                               | 101 Sample Lane | $129 seasonal tune-up | Office review required                                                                 |
| [Oak Valley Tree Care](http://127.0.0.1:4189/eligibility-demo/oak-valley) | 606 Sample Oak  | $65 tree assessment   | Office review required. The fee covers the estimate visit only.                        |
| [Clover Pest Care](http://127.0.0.1:4189/eligibility-demo/clover-pest)    | 707 Sample Elm  | $85 pest inspection   | Service unavailable online. No matching instant scheduling capability in this fixture. |

[HVAC at 1440 px](hvac-1440.png) · [Tree care at 390 px](tree-390.png) · [Pest control at 320 px](pest-320.png)

The [private check](http://127.0.0.1:4189/eligibility/cedar-air) still reads the [saved office](http://127.0.0.1:4189/setup/cedar-air). A business may approve services from multiple trades. This change applies only to the fictional company examples. It adds no trade limit to an office.

## What was verified

- The lead integrated [page and API routing](../../booknow/setup-preview.mjs) and [HTTP tests](../../booknow/setup-preview.test.mjs). Each call requires the local Cedar host context, even on cached reads. A different office cannot read these examples. Unknown demo names return 404. An offer ID from a different demo returns 409 on both checks. A foreign address stops the check. A private approval can share an ID and revision with the Cedar example without changing the demo's price, brand or result.
- One specialist isolated the [demo approvals](../../booknow/eligibility-preview.mjs) in [disposable databases](../../booknow/setup-store.mjs) and scoped [sample addresses](../../booknow/eligibility.mjs) to each company. Another handled the [page](../../booknow/eligibility.html), [theme](../../booknow/eligibility.css) and [interactions](../../booknow/eligibility.js). Neither the storage schema nor the saved office fixtures changed.
- An independent tester extended [browser QA](../../booknow/eligibility-browser-qa.mjs). At 1440, 390 and 320 pixels all three demos showed the expected API and visible choices, brand, price and addresses. Edit, reload, ZIP recovery, an interrupted approval, inconsistent replies and browser storage were checked. The lead reviewed the screenshots and reopened all three links on the running loopback server. The private check still showed one approved heating and cooling diagnostic. The saved SQLite file had the same SHA-256 digest before and after review.
- All 53 BookNow tests and seven [browser suites](../../booknow/README.md#local-checks) passed. The [offline compatibility check](../../booknow/eligibility-compatibility.mjs) repeated the existing Cedar and Maple cases against compiled ZIP and scheduling functions. Of 5,940 combinations across 132 approvals, two qualified, 96 required office review and 5,842 stopped. The new demos have separate fixture and HTTP coverage.
- An isolated export of the unchanged TypeScript backend at `e408276` passed schema validation, lint, build and 2,746 tests across 134 suites. Three optional database tests stayed skipped. BookNow lint and formatting, architecture checks, paired documentation and baselines, 33 governance tests, links and whitespace passed.

## Limits and recovery

These examples use synthetic service areas, identities and assignments. No participant research, production login, merchant eligibility, availability, appointment, request, payment or Google submission was verified. Node 24 SQLite is experimental. Use the preview only on loopback.

Stop the local setup server and preserve the ignored `tmp/booknow-s02` fixture. Revert just the paired demo revision and restart the previous preview against a copy. The two new links will stop resolving. The earlier T07, Sprint 2 setup and planner counts remain intact. T08 must still demonstrate one Tuesday 9:30 opening after all scheduling constraints.
