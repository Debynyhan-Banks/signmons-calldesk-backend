# Signmons BookNow · local preview

Run from the focused backend root in Node 22–24 with `node booknow/server.mjs`. The preview listens on IPv4 loopback only. It needs no install, credentials, database, provider or calendar. Keep the server local. The office list is intentionally unauthenticated and contains only synthetic records. Never publish this server.

## Rehearse an after-hours booking

1. Open [Cedar & Air](http://127.0.0.1:4187/book/cedar-air?source=google) in a fresh tab. This is a fictional Cleveland merchant. The link simulates a Google referral. A link using `?source=website` simulates a website referral. Other values fall back to direct. A draft retains its first source.
2. Choose the $129 seasonal tune-up. Try 00000, then **Use demo ZIP 44113**. Choose any available time, edit the arrival at review and confirm. The sample household is prefilled. No card or personal information is needed.
3. Refresh. Match the reference, price, Eastern time and simulated source in the [office view](http://127.0.0.1:4187/office/cedar-air). Expect one entry. Switch back to the booking tab, cancel, then refresh the office list. Expect one cancelled entry and a released time.
4. To test competition, open two fresh tabs independently, choose the same free slot and confirm in each. Expect one success. The other tab must choose a new time. A lost response offers a status check that never repeats the booking or cancellation.

Closing the tab loses access to that draft or receipt. Stop the process with Ctrl+C to discard all office records. After restarting, refresh the page and start a new demo. The preview has one merchant, one simulated calendar and no cross-device recovery. No Google registration, attribution token, analytics, customer contact, money or appointment is involved.

[Desktop](../evidence/APP-035/service-1280.png) · [Mobile](../evidence/APP-035/service-390.png) · [Office](../evidence/APP-035/office.png)

## Local checks

From the backend root with its existing development dependencies, run

```sh
node --test booknow/*.test.mjs
node_modules/.bin/eslint --config booknow/eslint.config.mjs booknow/
node_modules/.bin/prettier --check booknow/
node booknow/browser-qa.mjs
```

Browser QA uses a separate ephemeral server per viewport and requires an existing Playwright installation and Chromium. Set `PLAYWRIGHT_MODULE` to the absolute path to Playwright's `index.mjs` and `CHROME_PATH` to the Chrome executable if they aren't resolved by default. Optional `BOOKNOW_QA_DIR` writes diagnostic screenshots outside Git. The checked-in images are selected synthetic review evidence. See the paired governance ticket `TICKETS/APP-035.md` and `BOOKNOW_RESEARCH.md` for hypotheses, test criteria and release limits.
