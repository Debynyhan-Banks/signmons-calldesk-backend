# Signmons BookNow · local preview

Run from the focused backend root in Node 22–24 with `node booknow/server.mjs`. The preview listens on IPv4 loopback only. It needs no install, credentials, database, provider or calendar. Keep the server local. The office list is intentionally unauthenticated and contains only synthetic records. Never publish this server.

## G03 · Prepare the Eternity test office

The local office selects **Eternity-BookNow Test** for Crew 1 in Eastern time. Review the [desktop](../evidence/APP-035/g03-office-desktop.png) and [phone](../evidence/APP-035/g03-office-mobile.png) screens. The operator can check the destination before continuing. The label is local. An attended read-only test on January 2 matched the exact independently reviewed dedicated calendar and data owner; that one-time grant was removed. No current connected booking or event authority.

Use Node 24 in a disposable checkout with backend dependencies installed. The build replaces `dist`. To see the settings without opening a browser or starting a listener, run these commands from the backend root.

```sh
npm run build
node booknow/eternity-calendar.mjs
```

Look for the office, test calendar, **http://127.0.0.1:4219/oauth2/callback** and **Google access unverified. Booking disabled.** This exact redirect is registered for the dedicated Web application client in the isolated Google test project. The local command did not register it and does not read production or test credentials. Its unverified-access message describes this offline preview, not the prior one-time metadata verdict. Leave Firebase unchanged.

For the [offline checks](../evidence/APP-035/g03-office.md), run the following commands in order. The final command uses local Playwright and Chromium as described [below](#g03--check-the-office-connection).

```sh
node --test booknow/eternity-office.test.mjs
node booknow/eternity-calendar-compatibility.mjs
node booknow/calendar-connection-browser-qa.mjs
```

The checks use temporary offices and simulated responses. Expect the fixed callback and disconnect checks to pass, then Cedar and Eternity at 1440, 390 and 320 px. No sign-in, user input or calendar configuration is needed. Keep port 4219 free for these checks. A busy port stops the test. The listener never switches to another port for Eternity.

## G03 · Prepare the trusted local caller

This is an offline check, not a Google sign-in. The private [preparation module](eternity-local-connection.mjs) requires an explicitly supplied owner-only credential file and an independently reviewed dedicated test target. It validates the current office selection before and after loading a fixture, returns only frozen in-memory start settings, and neither starts the listener nor requests consent. The [credential reader](eternity-credentials.mjs) refuses unsafe local storage and credentials for another project or callback.

In a disposable Node 24 checkout with dependencies installed, run the offline tests. To reproduce the compiled comparison, build that disposable checkout first as above. Keep 4219 free.

```sh
node --test booknow/eternity-credentials.test.mjs booknow/eternity-local-connection.test.mjs
node booknow/eternity-local-connection-compatibility.mjs
```

Expect 15 focused tests and **Synthetic trusted-caller comparison passed**. The comparison creates its own fictional owner-only fixture, checks preparation even with a busy port, and intercepts every provider request before exercising the existing local listener. It compares the fixed redirect and minimal scope set, one matched calendar and a wrong-account refusal. No real credential, account, calendar, or consent is used. See [local evidence](../evidence/APP-035/g03-local-connection.md).

Any subsequent real use requires a separate owner decision for an independently verified exact test calendar and data owner (an owner role by itself does not establish the data-owner identity), private credential use in memory, the three scopes `openid`, `email` and `https://www.googleapis.com/auth/calendar.calendarlist.readonly`, one read-only metadata check, owner consent, and temporary grant cleanup. The Google CalendarList scope permits subscribed-calendar metadata; BookNow must enforce only the one exact CalendarList GET and no list-all or event access. See [Google Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) and [CalendarList.get](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/get). Do not launch with real settings, publish, start booking, or retry uncertain live work. No token or verdict is persisted; if a temporary grant cannot be removed under the separate approval, tell the owner. G03 remains open.

**Attended check, January 2.** The first attempt was denied before consent after an unapproved account was selected; its cleanup was verified. Under fresh one-time owner authorization, the same isolated Testing app, exact dedicated calendar and data owner were reviewed and the same three scope declarations saved and confirmed. The owner selected the existing approved tester and completed consent. BookNow returned MATCHED for the exact secondary CalendarList metadata; the temporary app connection was removed, fresh account search found no exact connection, and local listener/disposable checkout cleanup was verified. This is a point-in-time metadata match, not a persistent connection, isolation proof or booking/event permission. G03 remains open. See [connected match and cleanup evidence](../evidence/APP-035/g03-local-connection.md#attended-read-only-metadata-match--january-2).

## G03 · Verify scheduling safeguards

From the focused backend root in Node 24, run:

```sh
node --test booknow/g03-scheduling-isolation.test.mjs
node --test booknow/approved-openings.test.mjs booknow/opening-confirmation.test.mjs booknow/capacity-store.test.mjs booknow/visit-store.test.mjs booknow/recovery-store.test.mjs
```

The new tests exercise the existing ephemeral IPv4-loopback Cedar HTTP preview with disposable synthetic data, not a connected calendar. A checked busy travel interval returns an empty openings list; unknown, failed, malformed or foreign capacity returns 503 without reusing a prior slot. Ordinary Eternity and Dispatch routes are absent and customer-supplied binding fields are refused. Existing local booking/job/mirror checks preserve overlap, retry and reconciliation rules. No real Dispatch acceptance, integrated Eternity crew-day, provider free/busy or calendar event proof. See [evidence and first integration gap](../evidence/APP-035/g03-scheduling-safeguards.md). Booking remains disabled for Eternity.

## G03 · Review the private synthetic availability connection

From the focused backend root, use Node 24 (or a supported Node runtime with the existing TypeScript stripping support). No build, listener, credential, external account, real merchant data or arguments are needed:

```sh
node booknow/eternity-scheduling-demo.mjs
node --test booknow/eternity-scheduling.test.mjs booknow/eternity-scheduling-demo.test.mjs
```

The operator review uses a disposable private Eternity office and an explicitly supplied fictional target, primary diagnostic revision 2, zero fee, fictional ZIP 00000, and a complete current synthetic snapshot. The adapter binds all eight selection fields, exact separate target/provenance and local fixture observation clock to the shared read-only scheduling projection. The fictional Jan 5 slot is 9:30–10:30 a.m. Eastern. Travel-only contention is a checked empty day; missing, failed, stale or foreign input is unavailable. Never present this as an actual merchant offer, verified provider availability, connected scheduler, or accepted appointment. The isolated app's earlier live metadata check was one-time and the grant was removed. Booking remains disabled, G03 stays open; no provider transport, public route, saved records or booking writes are introduced.

## G03 · Review the private synthetic booking lifecycle

From the focused backend root in Node 24:

```sh
node booknow/eternity-booking-demo.mjs
node --test booknow/eternity-booking.test.mjs booknow/eternity-booking-demo.test.mjs
```

This is one fictional isolated in-memory workflow, never a public booking route or dispatch provider. The private exact office-bound read-only projection supplies the known fictional Jan 5 opening. The actual local confirmation rechecks fresh capacity and selection under the writer transaction, commits matching synthetic booking, job and calendar mirror through the existing visit ledger, and recovers the original receipt after a discarded response. A rival or alternate overlapping request is refused. Mirror ACTIVE is separate from pending dispatcher acceptance; only an explicit simulated operator action confirms. A cancellation uses one exact simulated mirror attempt and holds the time until readback/reconciliation. It then reads capacity afresh without allowing a second booking in the exhausted sample. No actual Google events, private credentials, real customer or merchant terms. Live Booking DISABLED. Existing Cedar/Dispatch/runtime paths remain unchanged.

## G03 · Review the guarded availability-only reader

The internal TypeScript reader and guard are not connected to OAuth or the public/local booking fixture. Review their mocked entry point without credentials, provider access, a live calendar or events:

```sh
npm test -- --runInBand --runTestsByPath src/scheduling/google-calendar-freebusy-reader.spec.ts src/scheduling/booknow-availability-check.spec.ts
```

The mock guard requires a separately reviewed exact secondary target, current office selection, connection-bound verified identity and exact four-scope grant evidence supplied only by a future trusted caller. It first checks fresh metadata and then performs exactly one availability-only POST via injected transport. The documented [FreeBusy API](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query) returns busy intervals for a bounded query. Checked empty is different from unverified capacity. Wrong target/window, per-calendar errors, unexpected groups, missing busy field, stale binding or timeout fail closed; neither raw response nor calendar/account identifiers or event contents are returned. The 24-hour maximum and two bounded reads are local evidence, not a promise of connected scheduling. No actual access or provider scope change occurred. Existing metadata OAuth remains unchanged; future consent and verified actual transport require a separate approval before the exact read and cleanup. G03 remains open; live booking disabled.

## G03 · Review the one-time availability consent path

The private availability-specific loopback operator and OAuth transport are separate from the metadata-only path. In a disposable checkout, use only the mocked tests:

```sh
npm test -- --runInBand --runTestsByPath src/scheduling/booknow-availability-oauth.spec.ts src/scheduling/booknow-availability-connect.spec.ts
```

Keep port 4219 free. Expect 15 passing tests; no real consent, account, credentials or provider required. The owner-authorized attended check is for the fixed exact test calendar and January 5, 8 AM–noon Eastern only. Google availability permission is not per-calendar; the app restricts the target. The actual operation requires the owner personally approving consent and temporary grant removal afterward. No event access, real booking or deployment. See [evidence](../evidence/APP-035/g03-availability-consent.md).

## G03 · Check the office connection

Start with the [desktop sign-in page](../evidence/APP-035/g03-connect-desktop.png) and the simulated mobile results for a [match](../evidence/APP-035/g03-connect-match.png) and a [changed selection](../evidence/APP-035/g03-connect-stale.png). A match verifies calendar details for one check. It never enables booking. Review the [evidence and limits](../evidence/APP-035/g03-connect.md).

To reproduce offline, use a disposable checkout with backend dependencies installed and Node 24. The build replaces `dist`. The last command uses an installed Playwright and Chromium. If those are outside the checkout, set `PLAYWRIGHT_MODULE` to the installed Playwright module and `CHROME_PATH` to the local Chrome executable. No Google setup, credentials or appointment data are needed.

```sh
npm run build
node booknow/calendar-connection-compatibility.mjs
node booknow/calendar-connection-browser-qa.mjs
```

1. Expect **Calendar connection checks passed using a fictional office and simulated Google replies.** The test reads the current office selection from memory, intercepts the Google redirect and exercises one-use callbacks.
2. Expect passes at 1440, 390 and 320 px. The browser test replaces the Google redirect with a local callback and supplies fictional responses. For screenshots set `BOOKNOW_CONNECT_SHOTS` to an empty local directory.
3. Compare the matching screen with the changed-selection screen. A different account stops before a calendar lookup. Cancel ends the check without a sign-in. No test should open Google or ask for credentials.

The [operator entry point](../src/scheduling/booknow-calendar-connect.ts) has no default launcher, public route or link from the sample offices. A trusted caller supplies the reviewed target, an authorized office reader, and a Google web client. The operator port is fixed at 4219. Only the two sample offices may request an automatically assigned port for disposable tests. The browser cannot select a tenant or provide a calendar ID. Future connected use needs an independently verified office mapping, a matching registered callback and separate authorization. Never supply real settings to the examples.

## G03 · Verify the test calendar selection

Review the [offline results](../evidence/APP-035/g03.md) first. There is no new screen or connection button. This check pairs one saved office selection with one dedicated test calendar. The two fictional offices demonstrate separation. The test supplies every Google reply.

1. In a disposable backend checkout with dependencies installed, use Node 24 at the repository root. The build replaces the local `dist` directory. No provider configuration or account is needed.
2. Run the following commands in order. The last line should print **Calendar binding checks passed using in-memory offices and synthetic responses.**

```sh
node --test booknow/calendar-store.test.mjs
npm test -- --runInBand --runTestsByPath src/scheduling/booknow-calendar-binding.spec.ts src/scheduling/booknow-calendar-check.spec.ts src/scheduling/google-calendar-list-reader.spec.ts
npm run build
node booknow/calendar-binding-compatibility.mjs
```

3. Compare [the assertions](calendar-binding-compatibility.mjs) with the [checker](../src/scheduling/booknow-calendar-check.ts). Cedar’s matching selection succeeds. Maple’s selection cannot qualify Cedar. Changing the choice and returning to the same calendar invalidates the first version. Opening a new office is unnecessary. The test closes its in-memory database.

A match verifies only the supplied metadata at check time. The [previous booking review](#g02--confirm-the-offered-time) still uses a sample event. No live Google Calendar access, booking, email or pilot activation.

## G02 · Confirm the offered time

Open the [homeowner check](http://127.0.0.1:4204/eligibility-demo/cedar-air) and [crew schedule](http://127.0.0.1:4204/capacity-demo/cedar-air). Keep both on port 4204. This is a single in-memory example for a fictional Cedar & Air household. No real text, payment, Google event or appointment. Use only the sample values below.

1. Select **Heating & cooling diagnostic**. Enter **44113** and select **Check ZIP code**. Choose **101 Sample Lane**, **Residential**, **Heating** and **Standard visit**. Choose **Check eligibility**, then **Check openings**. Only the heating sample links to this review.
2. Select **Review this time**. Verify Tuesday, January 5, 2027, **9:30–10:30 a.m. Eastern** and **$99 due at the visit**. Reviewing does not hold time. Check the agreement and choose **Confirm test visit**.
3. Use **View office records** to match the reference on the booking, crew job and sample event. Open **Crew schedule** or refresh the crew tab. The diagnostic and travel use the crew through 11. The 10 a.m. phone visit cannot fit.
4. If a reply is missing, use **Check status** in the same tab. It reads the receipt without submitting again. The local [office records](http://127.0.0.1:4204/eligibility-demo/cedar-air/visit/office) are also available from the crew schedule.

To repeat, **Reset sample** under **Overlapping visits** clears Tuesday’s test booking and crew changes for every tab. Recheck the opening. Choose **Review new sample** if the old tab still remembers its previous submission. To test a conflict, select the **10 a.m. phone visit** in the crew tab before confirming online. The online attempt should stop without creating a booking. The crew’s **Run both** checks capacity alone. It never supplies customer agreement.

If closed, start this copy with Node 24 from the focused backend root. Stop with Ctrl+C to discard the sample. Keep this unauthenticated preview on the local device.

```sh
node --input-type=module -e '
import { createSetupServer } from "./booknow/setup-preview.mjs";
import { CEDAR, openSetupStore } from "./booknow/setup-store.mjs";
const store = openSetupStore(":memory:");
const server = createSetupServer({ store, context: CEDAR });
server.once("close", () => store.close());
server.listen(4204, "127.0.0.1", () => console.log("Cedar on http://127.0.0.1:4204/eligibility-demo/cedar-air"));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
'
```

[Results and screenshots](../evidence/APP-035/g02-confirm.md) · [Local checks](#local-checks). Run `node --test booknow/opening-confirmation.test.mjs` for independent writers and recovery. Use `BOOKNOW_CONFIRM_SHOTS=1 node booknow/opening-confirmation-browser-qa.mjs` for fresh screenshots in an isolated temporary directory.

## G02 · Align BookNow and dispatch openings

Use the existing [homeowner check](http://127.0.0.1:4203/eligibility-demo/cedar-air) and [crew controls](http://127.0.0.1:4203/capacity-demo/cedar-air) in two tabs. This isolated copy keeps the sample in memory. Use only the fictional details below. No sign-in, phone or calendar is needed.

1. In **Overlapping visits** choose **Reset sample** if the day has changed. In the homeowner tab choose **Heating & cooling diagnostic**, enter **44113** and select **Check ZIP code**.
2. Choose **101 Sample Lane**, **Residential**, **Heating** and **Standard visit**. Select **Check eligibility** and **Check openings**. Expect a $99 diagnostic on Tuesday, January 5, 2027 from **9:30 to 10:30 a.m. Eastern**. Travel occupies the crew until 11. The check reserves nothing.
3. In the office choose **Pause online**. Select **Check again** as the homeowner. Expect no opening. **Resume online** and check again to see the time return.
4. Select **Run both** under **Overlapping visits**. Only one competing visit fits alongside the original phone visit. **Check again** as the homeowner. The time is gone. Choose **Reset sample** to restore the day.

If the links are closed, start the same setup server from the focused backend root with Node 24. Stop it with Ctrl+C to discard this sample.

```sh
node --input-type=module -e '
import { createSetupServer } from "./booknow/setup-preview.mjs";
import { CEDAR, openSetupStore } from "./booknow/setup-store.mjs";
const store = openSetupStore(":memory:");
const server = createSetupServer({ store, context: CEDAR });
server.once("close", () => store.close());
server.listen(4203, "127.0.0.1", () => console.log("Cedar on http://127.0.0.1:4203/eligibility-demo/cedar-air"));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
'
```

For the [compiled comparison](scheduling-compatibility.mjs) use `node booknow/scheduling-compatibility.mjs` after a clean backend build. It checks both calculations against the expected time, including a conflict during travel. The browser shows the preview side. See [G02 results and limits](../evidence/APP-035/g02.md).

## Sprint 10 · Rehearse operational failures

Open the [calendar recovery drill](http://127.0.0.1:4202/operations.html). If closed, run `node booknow/operations-preview.mjs` with Node 24 from the focused backend root. No account, code or contact information is required. The local launcher creates a fresh pair of fictional offices. All tabs on this device share the same exercise.

1. Select **Switch to Cedar overflow**. Check the alert. New bookings still show **Open**. Cedar’s confirmed visit stays on Cedar service visits.
2. Select **Pause Cedar bookings**. Choose **Escalate to backup** to simulate a missed reply, then **Acknowledge as backup**. Look for both steps in the support trail. No message leaves the demo.
3. Select **Restore Cedar service visits**. Expect the original default calendar with bookings still **Paused**. Select **Verify both offices**. Check Cedar’s one confirmed visit and Maple’s approved request with no time reserved.
4. Select **Resume Cedar bookings**. Look for **Open** and seven entries ending in a resolved alert. Choose **Refresh** to check the same result again.

If the page loses a reply, **Refresh** reads the saved state without repeating the change. If verification keeps failing, stop the exercise. Never manually reopen the sample behind the page. This drill checks the offices on each request. It has no background monitoring, real support routing or hosted recovery.

Close the tabs and press Ctrl+C in the launcher to discard the run. Restart for a fresh drill. A forced exit may leave its own `tmp/full-journey-*` directory. Keep it separate from the other demos. Use fictional records only and keep the unauthenticated preview on loopback.

[Evidence and screenshots](../evidence/APP-035/t29.md) · [Local checks](#local-checks). Run `node --test booknow/operations*.test.mjs` for the office and controller checks. Use `BOOKNOW_OPS_SHOTS=1 node booknow/operations-browser-qa.mjs` for fresh local screenshots.

## Sprint 10 · Repeat the full journey

From the focused backend root with Node 24, run `node booknow/full-journey-preview.mjs` if the [two-office walkthrough](http://127.0.0.1:4201/full-journey.html) is closed. Each start creates two fictional offices and one shared setup in a new temporary directory. Follow the six links on this page. They open new tabs on this run’s ports. Keep the page open to return to the instructions. The code is **246810**. No phone or Google account is needed.

1. **Maple Air** — Open **Maple calendar** and select **Simulate disconnect**. Open **Maple homeowner**, verify the code and select **Request a visit**. In **Maple office**, select **Approve request**. Record the request number. The fee is $125 and no time is reserved.
2. **Cedar & Air** — Open **Cedar homeowner**, verify the code, agree to the $99 fee and confirm January 12 at 9:30 a.m. Eastern. Match the reference in **Cedar office**. Choose **Change time** as the homeowner, enter the code again, agree and confirm January 19. Match the same reference on the booking, job and calendar event. Choose **Cancel visit**, check the date and select **Confirm cancellation**. Refresh the office and check the canceled records and stopped sample reminder.
3. **Return to Maple** — Choose **Maple overflow** in the disconnected calendar and select **Check and reconnect**. Refresh the homeowner and office tabs. The same approved request can now be reviewed for January 21 at 9:30 a.m. Central. Leave the agreement unchecked. The office still has no booking.

If a reply is missing, choose **Refresh** before taking another action. This example has one household per company and only Cedar supports one move. Anyone on this device can open both offices. Never expose the launcher publicly. Close the tabs and press Ctrl+C in the launcher to discard this run. A forced exit may leave its own `tmp/full-journey-*` folder. Never reuse or replace the saved previews with these files.

[Results and screenshots](../evidence/APP-035/t28.md) · [Local checks](#local-checks). Set `BOOKNOW_FULL_SHOTS=1` with `node booknow/full-journey-browser-qa.mjs` to capture fresh desktop and phone examples under `tmp/`.

## Sprint 9 · Check accessibility and recovery

Open [guided setup](http://127.0.0.1:4199/guided-demo/cedar-air) with `node booknow/guided-preview.mjs` if needed. This private preview remembers saves. To start fresh without touching saved examples, run `node booknow/usability-preview.mjs` and open its **C owner**, **B receipt** and **B office** links. Use fictional details only. Close those tabs and stop the disposable launcher with Ctrl+C when done.

1. Set Chrome zoom to 200%, then 400%. At 1280 × 1024 the second setting gives 320 × 256 CSS pixels. Use Tab, Shift+Tab, Space and Enter. Check **Setup** and **Preview**, use the sample business and save. Resume at Service, fill sample terms and replace the fee with `118.`. Press Enter. The label, error and field should be visible together. Complete it as `118.50`. Verify **Back** and **Save and continue** preserve the edit. Stop before approving if you want to keep the draft editable.
2. On the [booking page](http://127.0.0.1:4187/book/cedar-air?source=website), use arrow keys to choose the seasonal tune-up. Enter ZIP `00000` and press Enter. Correct it to `44113`, select an opening and review the $129 fee and Eastern time. Confirm the demo once. Compare the reference with the [office](http://127.0.0.1:4187/office/cedar-air). Choose **Cancel visit**, then **Keep visit**. Focus should return to **Cancel visit**. Cancel once and refresh the office.
3. For a slow or missing reply, wait for **Check status** on the booking page or **Refresh** in setup. Use that control in the same tab before taking further action. If there is no matching result, check the office before starting over. The two new [local checks](#local-checks) simulate delays, mismatched replies and clock changes on disposable examples. Set `BOOKNOW_ACCESSIBILITY_SHOTS=1` for optional captures under `tmp/`.

See [defects, fixes and screenshots](../evidence/APP-035/t27.md). These checks use a local browser and fictional records. No participant study or accessibility certification.

## Sprint 9 · Prepare the usability review

To review the materials only, run `node booknow/usability-preview.mjs --review` from the focused backend with Node 24. Open the [review kit](http://127.0.0.1:4200/usability-review.html). Select a role to see its brief alone. **Back to review kit** restores the overview. Use **Moderator guide** for the prompts, handoffs and scoring rules. Print the overview for three separate role cards and a blank sheet, or open one card to print just that page. The guide prints separately. The materials also open offline from [usability-review.html](usability-review.html) with the adjacent HTML and CSS files.

For a fictional walkthrough, run `node booknow/usability-preview.mjs` without the flag. It prints five loopback addresses on temporary ports. Copy the complete URLs directly into fresh tabs. Use the original links for every new tab, including the website source. The booking page removes the query from the address bar.

- **A homeowner** has its own schedule. Follow the guide to correct the service ZIP and use a separate clean browser profile to take the time being reviewed.
- **B receipt** and **B office** share a second schedule. Duplicate the receipt tab at review before either confirmation. Confirm both, compare the reference, cancel from the first receipt and check the reopened time in a fresh tab.
- **C owner** starts blank. Check the private blue $129 diagnostic through the office match. This example never opens the saved 4199 setup. Run C before B when rehearsing both business roles.

Leave the sheet empty. There is no results endpoint. Close the tabs and stop the launcher with Ctrl+C between attempts. The in-memory schedules disappear and normal shutdown removes this run’s temporary owner directory. A forced exit can leave a `tmp/usability-test-*` directory. Inspect that specific directory before removing it. A new launch always uses a new one.

Run `node --test booknow/usability-preview.test.mjs` and `node booknow/usability-browser-qa.mjs` with the [local checks](#local-checks) environment. Set `BOOKNOW_USABILITY_SHOTS=1` for fictional screenshots. [Rehearsal evidence](../evidence/APP-035/t26.md). No recruitment, participant timing, publication or pilot action.

## Sprint 9 · Guide the first private booking

Run `node booknow/guided-preview.mjs` from the focused backend with Node 24. [Open guided setup](http://127.0.0.1:4199/guided-demo/cedar-air). The local process stands in for a signed-in owner. Use fictional information only. All tabs share one private trial. It has no publishing or customer contact feature.

1. Choose **Use sample business** or enter a fictional name, choose a color and select **Save and continue**. Check the homeowner preview alongside the form or use **Preview** on mobile.
2. Choose **Fill empty fields with sample terms**. Replace the fee with `118.` and choose **Save and exit**. Reopen the link. Expect the same unfinished fee, service and brand. Complete it as `118.50`, choose **Pay at visit** and continue.
3. Select **Use Crew 1** and continue. Check the service, exclusions, fee and January 12, 2027 visit from 9:30 to 10:30 a.m. Eastern. Use **Back** for changes. Accept the terms and choose **Approve private test**. This locks the sample terms for one test.
4. Enter **246810**, select **Verify code**, agree to the time and fee and choose **Confirm test visit**. Note the reference. Choose **Check office records** and compare the booking, job and calendar event. If a reply is lost, **Refresh** checks the saved result without repeating the action.

Restarting preserves the saved setup or visit. Stop the 4199 process to withdraw. Keep the whole stopped `tmp/booknow-s09/guided/` directory, including SQLite sidecars, in place. A missing or replaced visit file blocks the trial. Do not copy individual databases between examples. For a repeatable run with disposable samples use `node booknow/guided-browser-qa.mjs` in the [local checks](#local-checks) environment. Set `BOOKNOW_GUIDED_SHOTS=1` for screenshots. [T25 evidence](../evidence/APP-035/t25.md).

## Sprint 8 · Test concurrent changes

From the focused backend run `node booknow/external-preview.mjs --concurrent` on Node 24. This starts an independent copy of the local Cedar example on 4198. Keep it on loopback with synthetic data. The office and homeowner views share one sample visit. The change to the outside calendar is simulated. No messages, charges or real appointments.

1. In the [first homeowner tab](http://127.0.0.1:4198/company-demo/cedar-air/homeowner), verify with **246810**, agree and select **Confirm test visit** for January 12. Open a second copy of the same link and the [office view](http://127.0.0.1:4198/company-demo/cedar-air/office) in the same browser profile. Compare the references.
2. In the second homeowner tab choose **Cancel visit**. Leave the January 12 decision open. In the first tab choose **Change time**, enter **246810**, agree and select **Confirm new time**.
3. Check the second tab. The old decision closes. Both homeowner tabs and the office should show one January 19 visit, 9:30–10:30 a.m. Eastern, the same reference and a January 18 sample reminder. Same-origin tabs use BroadcastChannel when supported. Elsewhere use **Refresh**. Trying to cancel the old date from a separate profile should show an out-of-date warning.
4. Choose **Cancel visit** again. Check the date is now January 19 and select **Confirm cancellation**. Expect **Test visit canceled**, no scheduled reminder and the same reference in all three canceled office records. Refresh after a lost response to read the result without resubmitting.

For simultaneous submissions run `node --test booknow/concurrent-changes.test.mjs`. It holds two moves to the same offered time, an office edit or deletion and a cancellation against the original booking. For the browser exercise run `node booknow/concurrent-browser-qa.mjs` using the [local checks](#local-checks) environment. Set `BOOKNOW_CONCURRENT_SHOTS=1` to capture screens. These tests use disposable samples. [T24 evidence](../evidence/APP-035/t24.md).

To withdraw, stop the 4198 process. Preserve the whole stopped `tmp/booknow-s08/concurrent/` directory with SQLite sidecars. Restarting keeps the saved result. The earlier 4197 example has its own data.

## Sprint 8 · Check external calendar changes

From the focused backend run `node booknow/external-preview.mjs` with Node 24. This local demo on 4197 compares one Cedar job with a separate simulated calendar event in the same SQLite database. The provider is fictional. There is no Google connection, real login, customer contact or charge.

1. Open [Homeowner view](http://127.0.0.1:4197/company-demo/cedar-air/homeowner). Enter **246810**, select **Verify code**, agree to the sample terms and select **Confirm test visit**. Leave the tab open.
2. In another tab open [Office view](http://127.0.0.1:4197/company-demo/cedar-air/office). Compare the booking, job and event references. Select **Simulate time edit**. Under **Calendar time changed** compare the saved 9:30–10:30 a.m. Eastern visit with the calendar’s 10:30–11:30 a.m. time. The job stays on hold and the sample reminder stops.
3. The homeowner should see **Your visit needs review**, the same reference and a request to contact the office. Neither disputed time should appear. Tabs in the same browser and origin that support BroadcastChannel recheck after the simulation. Elsewhere use **Refresh**. If a reply goes missing, Refresh only reads the saved result.
4. In Office view choose **Simulate deletion**. Expect **Calendar event deleted** with the original job still held. Refresh both views. The homeowner should still see review, without a cancellation or a new confirmation. Check the event with the crew and homeowner before deciding which time to honor. This exercise ends at the discrepancy.

Changes persist after restart. To withdraw, stop the 4197 server. Preserve the entire stopped `tmp/booknow-s08/external/` directory and SQLite sidecars. Do not reuse a previous example. To repeat with fresh visits, run `node booknow/external-browser-qa.mjs` with the [local checks](#local-checks) environment. Set `BOOKNOW_EXTERNAL_SHOTS=1` to save screenshots in a new ignored `tmp/external-qa-*` directory. [T23 evidence](../evidence/APP-035/t23.md).

## Sprint 8 · Reschedule safely

Run `node booknow/reschedule-preview.mjs` from the focused backend using Node 24. Use this separate Cedar example on 4196. It supports one move of one direct diagnostic. The local reviewer assumes prior email permission and displays its own sample code. No real phone, calendar, email or charge.

1. Open the [homeowner view](http://127.0.0.1:4196/company-demo/cedar-air/homeowner). Enter **246810**, select **Verify code**, agree and **Confirm test visit** for January 12, 2027, 9:30–10:30 a.m. Eastern. Note the booking reference, $99 fee and January 11 sample reminder.
2. Select **Change time**. Compare the two dates. **Keep current time** leaves January 12 booked. Return to **Change time**, enter **246810** again and agree to the January 19 time and unchanged fee. Select **Confirm new time** once.
3. Expect **New time confirmed**, the same reference, January 19 at 9:30–10:30 a.m. Eastern and one January 18 reminder. In [Office view](http://127.0.0.1:4196/company-demo/cedar-air/office), check the booking, job and event against the same reference, time and **Cedar service visits**. The sample notice was never sent.
4. If the result is unclear, use **Refresh** to check what was saved. To reproduce a missing browser reply safely, use `node booknow/reschedule-browser-qa.mjs` with the [local checks](#local-checks) environment. It runs separate disposable examples. Set `BOOKNOW_MOVE_SHOTS=1` for captures in a new ignored `tmp/move-qa-*` directory.

To stop, close the 4196 listener. Keep the stopped `tmp/booknow-s08/reschedule/` directory together, including SQLite sidecars. Never reuse a Sprint 7 directory. [T22 test results and screenshots](../evidence/APP-035/t22.md).

## Sprint 7 · Compare two businesses

From the focused backend, run `node booknow/comparison-preview.mjs` with Node 24. Each loopback address represents one fictional office. Both offer **Heating & cooling diagnostic**. The first launch saves two different approval and calendar decisions. Later launches keep them. Never publish these unauthenticated examples.

1. Open [Cedar & Air](http://127.0.0.1:4194/company-demo/cedar-air/homeowner) and [Maple Air](http://127.0.0.1:4195/company-demo/maple-air/homeowner) in separate tabs. Verify each sample phone with **246810**.
2. Cedar offers 60 minutes for $99 in Eastern time. Review, check the agreement and select **Confirm test visit**. In **Office view**, compare the booking, job and event references. The original calendar should be **Cedar service visits**.
3. Maple offers 90 minutes for $125 in Central time. Select **Request a visit**. The sample notice shows a request number and no reserved time. Select **Office view**, **Approve request**, then **Homeowner view**. Review the time and fee, check the agreement and confirm. In **Office view**, check the separate booking number and **Maple overflow**. The customer notices are previews only.
4. Open **Calendar settings** in either office. Pause one office or simulate a disconnect. Refresh the other office. Its settings, notices and receipt should be unchanged. In a fresh example you can pause Maple before booking Cedar. To reopen Maple, reconnect explicitly if necessary, then clear its office pause. An older review requires fresh agreement.

Each office has one example visit. To repeat without touching the saved walkthrough, use `node booknow/comparison-browser-qa.mjs` with the [local checks](#local-checks) environment. Keep the stopped `tmp/booknow-s07/comparison/` directory together. Preserve all files on an unexpected error. See [T21 evidence](../evidence/APP-035/t21.md).

## Sprint 7 · Recover a disconnect

Run `node booknow/journey-preview.mjs --disconnect` from the focused backend using Node 24. Stay on **4193**. This separate office uses a simulated connection and two sample calendars. No Google sign-in, real appointment, message or payment.

1. Open [Crew calendar](http://127.0.0.1:4193/calendar-demo/cedar-air). Choose **Cedar service visits**, then **Save calendar**. Select **Simulate disconnect**. Check that the previous calendar is labeled and neither choice is selected.
2. Select **Try a test visit**. The diagnostic should say **Online booking paused** and show no time. Select **Tune-up**, verify the sample code **246810** and choose **Request a visit**. Select **Office view** and **Approve request**. Keep the request number. No time should be held.
3. Go to **Calendar settings**, choose **Cedar overflow** and select **Check and reconnect**. Open **Office view**, then **Tune-up** and **Homeowner view**. Check the same request number and review the time and $129 fee. Only a new agreement and **Confirm test visit** can book. In **Office view** the three references should match and the original calendar should be **Cedar overflow**.
4. To test a second outage, disconnect again. The existing booking stays in place. In [Office day](http://127.0.0.1:4193/day-demo/cedar-air/office), select **Keep paused after setup**. Reconnect in a second tab. The old **Clear office pause** must refuse. Refresh to see the pause before choosing **Resume online booking**.

After any uncertain response, select **Refresh** to read the saved result. Keep the stopped `tmp/booknow-s07/disconnect/` directory together. Earlier review copies have independent records. Run `node booknow/disconnect-browser-qa.mjs` with the [local checks](#local-checks) environment for a fresh disposable walkthrough. See [T20 evidence](../evidence/APP-035/t20.md).

## Sprint 7 · Bind each calendar

Start the isolated reviewer from this root with Node 24 and `node booknow/journey-preview.mjs --calendar`. Use port **4192** throughout. The office identity, calendars, code and visits are fictional. Leave real accounts and contact information out of the demo.

1. Open [Crew calendar](http://127.0.0.1:4192/calendar-demo/cedar-air). Check **Cedar & Air**, **Crew 1**, **Cedar office** and **Casey Reed**. A fresh office has no selection. [Office review](http://127.0.0.1:4192/journey-demo/cedar-air/a/office) asks for a calendar before confirmation.
2. Choose **Cedar service visits** and select **Save calendar**. Refresh and check the saved name. Select **Try a test visit**, enter **246810**, select **Verify code**, review the $99 terms, check the agreement and select **Confirm test visit**.
3. Open **Office view**. Compare the booking, job and event references. Under **Original calendar** expect **Cedar service visits**. Go to **Calendar settings**, save **Cedar overflow** and return to **Office view**. The confirmed diagnostic keeps its original calendar.
4. Select **Tune-up**. Its new review should show **Cedar overflow**. The homeowner must still request the visit, obtain office approval and agree to the current terms. A changed calendar invalidates an open final review. Refresh and check the details again. **Manage online booking** pauses both paths for this sample office.

The server retains choices and visits across restarts. Keep the stopped `tmp/booknow-s07/calendar/` directory together. Never mix it with earlier previews or remove one file to reset it. Run `node booknow/calendar-browser-qa.mjs` using the [local checks](#local-checks) environment for fresh disposable examples. See [T19 evidence](../evidence/APP-035/t19.md) for the access, restart and failure cases.

## Sprint 6 · Shared booking pause

Run `node booknow/journey-preview.mjs --shared-pause` from the focused backend with Node 24. Use only the links on **4191** for this walkthrough. This creates a separate synthetic office and leaves earlier samples intact. No login, account, message, appointment with a real customer or charge.

1. Open [Office day](http://127.0.0.1:4191/day-demo/cedar-air/office) and [Diagnostic](http://127.0.0.1:4191/journey-demo/cedar-air/a/homeowner) in separate tabs. Verify with **246810** and check the $99 agreement. Leave it unsubmitted.
2. Open [Tune-up](http://127.0.0.1:4191/journey-demo/cedar-air/c/homeowner). Verify with **246810**, select **Request a visit**, switch to **Office view**, then **Approve request**. Return to **Homeowner view** and check the $129 agreement. Leave it unsubmitted.
3. In Office day, select **Pause online booking**. Try **Confirm test visit** in each old tab. Both must refuse. Select **Refresh** in each. Check for the pause notice, no selectable time, the same request ID and no booking reference. Existing phone work and waiting requests stay visible to the office.
4. Select **Resume online booking**. Refresh each customer tab. Review the time and fee again. Only a fresh agreement can confirm if the time and terms are still available. An existing visit stays visible and cancelable even during another pause.

The pause survives restart in the same reviewer directory. Pages check on load, action or refresh. No background updates. The shared control covers this office day and these two full booking paths. Earlier isolated examples have their own records. Repeating the walkthrough after booking needs a fresh example. Run `node booknow/shared-pause-browser-qa.mjs` with the [local checks](#local-checks) environment for disposable cases.

Keep the stopped `tmp/booknow-s06/shared-pause/` directory together. The setup database owns approvals and the shared day. The two visit files retain their own records. Never run old and new server versions against the same directory. The standard journey launcher also uses the shared control when started with this code. [Results and screenshots](../evidence/APP-035/shared-pause.md).

## Sprint 6 · Verify the complete path

With Node 24 run `node booknow/journey-preview.mjs` from the backend root. This starts a separate loopback reviewer on 4190. Leave any earlier previews and their saved data in place. In [setup](http://127.0.0.1:4190/setup/cedar-air), check the two approved sample services. Select **Follow a test visit from start to finish**. Only this link uses the editor approvals for both full journeys. Older examples have independent records.

**Review.** In [Diagnostic](http://127.0.0.1:4190/journey-demo/cedar-air/a/homeowner), enter the displayed sample code **246810** and choose **Verify code**. Review the $99 fee and time, check the agreement and select **Confirm test visit**. Compare the three references in **Office view**. In **Homeowner view**, choose **Cancel visit** and **Confirm cancellation**. Verify the same three rows now say Canceled. In [Tune-up](http://127.0.0.1:4190/journey-demo/cedar-air/c/homeowner), verify the sample code, choose **Request a visit**, then **Office view** and **Approve request**. No time is held. Return to **Homeowner view**, agree to the $129 visit and repeat the confirmation, comparison and cancellation.

**Scope.** One simulated Cedar household in ZIP 44113. The diagnostic runs Tuesday, January 12, 2027, 9:30–10:30 a.m. Eastern. The office offers the tune-up for Thursday, January 21, 9:30–10:45 a.m. Eastern. A request or an approval alone never reserves that time. Only the original visit can be canceled. A canceled sample stays canceled even after a reload or late confirmation retry. If a response is lost, choose **Refresh** to check the saved outcome.

**Storage.** Keep the isolated files in ignored `tmp/booknow-s06/journey/` together. The first read of each path pins its approved terms. A later approval stops new work on an outdated review and preserves existing receipts. Run `node booknow/journey-browser-qa.mjs` for fresh disposable cases, including setup through the editor. Use the [local checks](#local-checks) environment. The displayed code exercises the decision only. The calendar is a local table. There are no texts, emails, account connections or charges. [T17 results and open checks](../evidence/APP-035/t17.md).

## Sprint 6 · Rehearse the office day

With Node 24 run `node booknow/setup-preview.mjs`. From [setup](http://127.0.0.1:4189/setup/cedar-air) select **Open the Cedar & Air office day**. The two views share one fictional Thursday, January 28, 2027 at 7 a.m. Eastern. The 8–9 a.m. phone visit leaves 30 minutes for travel. The tune-up request needs a reply by 5 p.m. and holds no time.

**Review.** Open the [Cedar & Air office day](http://127.0.0.1:4189/day-demo/cedar-air/office). Find Jordan’s 8 a.m. phone visit and Sam’s unscheduled website request. Select **Pause online booking** and **Homeowner view**. The opening should be hidden. Return via **Office view**, choose **Resume online booking**, then **Homeowner view**. Agree to the $99 diagnostic fee and select **Confirm test visit**. Compare the reference with Alex’s 9:30 a.m. visit in **Office view**. Expect two visits, one waiting request and zero openings. All times are Eastern.

**Try two tabs.** Before confirming a visit, open the [homeowner review](http://127.0.0.1:4189/day-demo/cedar-air/homeowner) separately. Pause in the office tab. A confirmation from the old page must stop. Choose **Refresh**, then resume at the office and refresh the customer page. Review the fee again. After a lost reply, use **Refresh** to check the saved result.

The existing visit and request are fixtures. The new test booking persists in the ignored `tmp/booknow-s06/day.sqlite` across restarts. If already booked, compare the saved receipt and office visit, then try pausing and resuming. For fresh cases use `node booknow/day-browser-qa.mjs`. Both views use one local reviewer, a preverified fictional household and a simulated source. No live calendar, referral, notification, charge or customer record. [T16 evidence](../evidence/APP-035/t16.md).

## Sprint 5 · Test reminder changes

Run `node booknow/setup-preview.mjs` with Node 24. Choose **Test Cedar & Air visit reminders** in [setup](http://127.0.0.1:4189/setup/cedar-air). The two independent fictional visits start with prior permission for email reminders. Phone verification alone never enables texts. Basic covers email reminders. Plus can also add a text for this visit.

**Review.** Open [Cedar & Air visit reminders](http://127.0.0.1:4189/reminder-demo/cedar-air). On **Basic**, select **Delivery failed** for email. Check that the office sees a follow-up and the visit stays booked. Switch to **Plus**. Check **Text me a reminder**, then **Save preferences** and **Simulate reschedule**. The old reminders should stop. Uncheck texts, save and choose **No reply** on the new email. Select **Refresh**. Expect the same booking reference, a follow-up and no active reminders. **New example** resets only the selected sample.

**Try a stale change.** Open Plus in two tabs on a fresh sample. In one tab save a text opt-in, then turn it off and save again. Try to enable texts in the older tab. It must ask you to refresh. After refreshing, the text reminder should still be stopped.

The ignored `tmp/booknow-s05/reminder.sqlite` persists both examples across restarts. One reminder per permitted channel is due 24 hours before a visit. Changes simulate the result of a completed move. The original booking examples remain separate. A failed or unanswered reminder stays in the history without an automatic retry. No contact details, timers, dispatch, calendar changes, fees or real customer records. [T15 evidence](../evidence/APP-035/t15.md).

## Sprint 5 · Route office requests

Run `node booknow/setup-preview.mjs` with Node 24. Choose **Open the Cedar & Air request inbox** from [setup](http://127.0.0.1:4189/setup/cedar-air). Two fictional households have already passed a simulated phone check. You play the office and the customer in this local exercise.

**Review.** Open the [Cedar & Air request inbox](http://127.0.0.1:4189/inbox-demo/cedar-air). Check Maya Chen’s January 20 reply deadline on both requests. Select **Approve request** for Alex and Sam. Neither has a reservation. On Alex’s card select **Review offer**. Check the January 21 visit from 9:30 to 10:45 a.m. Eastern and the $129 fee. As the sample customer, check the agreement and select **Confirm test visit**. Return to the inbox and reload. Expect one saved booking reference for Alex. Sam remains approved and needs another time.

**Try competing for one time.** Before confirming either offer, open the approved inbox in two tabs. Review a different request in each tab, confirm one and try to confirm the other. Check that the other request remains approved without a reservation. After a lost reply, use **Refresh inbox** to check what was saved.

The sample uses one crew and one time. The office assigns this visit separately from instant booking. A 75-minute tune-up leaves 30 minutes for travel. Parts and repairs are extra. No contact, payment, reminder or live calendar action. The local approvals and booking persist in the ignored `tmp/booknow-s05/inbox.sqlite` across restarts. If already booked, review the receipt or run `node booknow/inbox-browser-qa.mjs` for fresh disposable examples. See [T14 evidence](../evidence/APP-035/t14.md).

## Sprint 5 · Verify contact choice

Run `node booknow/setup-preview.mjs` with Node 24. From [setup](http://127.0.0.1:4189/setup/cedar-air) choose **Try a Cedar & Air phone check**. This isolated test uses a fictional number and one diagnostic on Tuesday, March 9, 2027 from 9:30 to 10:30 a.m. Eastern. Use only the example values shown here.

**Review.** Open the [Cedar & Air phone check](http://127.0.0.1:4189/contact-demo/cedar-air). Choose **Get sample code**. Try the fictional value `000000` three times, each time selecting **Verify code**. Reload, then choose **Get office help**. The office guide reserves no time and contacts nobody. Choose **Start over**, then **Get sample code**. Enter the displayed sample `246810` and select **Verify code**. Check that no visit is booked yet. Agree to the sample $99 fee, leave **Text me a reminder** unchecked and select **Confirm test visit**. Reload the same tab. Expect the same reference and reminders off.

- **Before confirmation.** A phone check, three unsuccessful entries and office help cannot book or hold the time. An incomplete entry does not use a try. The help path offers a sample conversation. It never sends an office request.
- **After confirmation.** **Check status** reads the saved result without booking again. The same tab can recover its receipt. A new independent tab sees the time is taken. Closing the original tab can lose access to the receipt. There is no reset for a booked visit.
- **Scope.** The browser keeps only the test intent in session storage. The ignored `tmp/booknow-s05/contact.sqlite` stores the attempt state and, on confirmation, the booking, job, calendar entry and reminder choice. No phone number or code is saved. No live verification, payment, text or reminder enrollment. Earlier demos use separate fixtures. Run `node booknow/contact-browser-qa.mjs` with the [browser settings](#local-checks) to exercise both reminder choices on disposable visits.

## Sprint 4 · Cancel and restore time

With Node 24 run `node booknow/setup-preview.mjs`. Open the [Cedar & Air cancellation demo](http://127.0.0.1:4189/cancel-demo/cedar-air) or choose **Cancel a Cedar & Air test visit** in [setup](http://127.0.0.1:4189/setup/cedar-air). Each case starts with a separate fictional 9:30–10:30 a.m. Eastern diagnostic plus 30 minutes of travel. The homeowner decision and the office view share this review page.

| Case                   | How to try it                                                                                                                                                                                                                                                       | Expected result                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Time restored · Feb 16 | Open two tabs. Choose **Cancel visit** and **Keep visit**. In both tabs choose **Cancel visit**. In the first, choose **Yes, cancel visit**. Agree to the $99 example fee and choose **Book replacement**. Now confirm the original cancellation in the second tab. | After refresh both tabs show the same replacement with a new reference. Only one cancellation attempt.  |
| Lost reply · Feb 23    | Choose **Cancel visit**, then **Yes, cancel visit**. Select **Refresh** or reload. Then select **Check calendar**.                                                                                                                                                  | The time stays held until the calendar confirms cancellation. The office checks availability again.     |
| New conflict · Mar 2   | Confirm cancellation.                                                                                                                                                                                                                                               | The original is canceled. Other work overlaps the last minute of travel, so the time stays unavailable. |

Results persist across restarts in the ignored `tmp/booknow-s04/cancel.sqlite` and `cancel.sqlite.calendar` files. Keep them together. The earlier visit and pending recovery examples have separate dates and files. A replacement is a new test booking. Only the original reference can be canceled here. No real appointment, message, verification, payment or calendar access.

## Sprint 4 · Recover missing replies

With Node 24, run `node booknow/setup-preview.mjs` and open the [Cedar & Air recovery demo](http://127.0.0.1:4189/recovery-demo/cedar-air) or select **Check a pending Cedar & Air visit** from [setup](http://127.0.0.1:4189/setup/cedar-air). This is a local office exercise. Each tab of the demo represents an independent Tuesday. All use a $99 diagnostic from 9:30 to 10:30 a.m. Eastern plus 30 minutes of travel. No real appointment, verification, payment or notification.

For a fresh example, check the sample fee agreement and select **Start test visit**. **Refresh** only reads the saved state. **Check calendar** looks up the original event and can finish a matching pending visit. It never adds a second event.

| Example                   | After starting | What to verify                                                                                                           |
| ------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Lost reply · January 19   | Pending        | Note the reference. Reload, then check the calendar. Expect confirmation with the same reference and one create attempt. |
| Time taken · January 26   | Unavailable    | The office’s new conflict prevents a booking. No hold for this visit and zero create attempts.                           |
| Save failed · February 2  | Pending        | The calendar saved one event. Check it to complete one matching job.                                                     |
| No match yet · February 9 | Pending        | Check twice and reload. The time stays held. No job or confirmation.                                                     |

Each case persists in `tmp/booknow-s04/recovery.sqlite` and its separate `.calendar` file. If someone has already used an example, review its current state. The [browser suite](recovery-browser-qa.mjs) runs fresh cases in a temporary directory. Keep the preview private. See [results and screenshots](../evidence/APP-035/t11.md).

## Sprint 4 · Confirm a test visit

Run `node booknow/setup-preview.mjs` with Node 24 in the focused backend. Refresh old tabs. The [Cedar & Air test visit](http://127.0.0.1:4189/visit-demo/cedar-air) is a private loopback demo. It uses a fixed sample household and a different Tuesday from the capacity exercise. There is no real phone check, text, calendar connection, dispatch or payment.

1. Open the visit directly or choose **Confirm a Cedar & Air test visit** in [setup](http://127.0.0.1:4189/setup/cedar-air). Check the heating diagnostic for Tuesday, January 12, 2027 from 9:30 to 10:30 a.m. Eastern. The $99 due at the visit excludes parts and repairs.
2. Check the fee agreement and choose **Confirm test visit** once. Note the reference. **Check status** and a reload of that tab should return it without submitting again.
3. Choose **View office records**. Compare the booking, job and sample calendar entry. Check the time, fee and reference on all three. **View record IDs** shows the same job ID on the job and event. Use **Homeowner view** to return.
4. The original tab can check its receipt after server restart. A fresh tab sees the time as taken. If already used, open the [office records](http://127.0.0.1:4189/visit-demo/cedar-air/office) to review the saved result. Only the submitting tab keeps the test intent. The local office view is available to this demo’s reviewer.

This single example persists in the ignored `tmp/booknow-s04/test-visit.sqlite` independently of the private setup. For a repeatable fresh run, use the disposable [browser test](visit-browser-qa.mjs) below. Resetting a Sprint 3 sample never releases this visit. See [T10 evidence and screenshots](../evidence/APP-035/t10.md).

## Sprint 3 · Shared capacity

Run `node booknow/setup-preview.mjs` with Node 24. Open the [Cedar & Air crew schedule](http://127.0.0.1:4189/capacity-demo/cedar-air) or choose **Try the Cedar & Air capacity demo** from [Cedar’s setup](http://127.0.0.1:4189/setup/cedar-air). Only the two fictional days in this preview share changes between tabs. Reset each sample before repeating a check.

1. In **Overlapping visits**, select **Run both**. The 60-minute online visit and 30-minute office visit overlap. Either can win. Check that only one was added and the earlier phone visit remains. Try **Block time** over the winner. The visit stays in place.
2. **Reset sample**. Follow the homeowner check below through **Check openings**. In the office, **Pause online**, then choose **Check again** in the homeowner tab. The opening disappears. **Resume online** and check again to see it return. **Block time** and **Unblock time** also change that opening. The homeowner view requires a fresh check.
3. In **Daily limit**, choose **Run both**. Both visits would fit on Wednesday. The online limit allows one. Switch back to Tuesday to verify its schedule independently.

Changes disappear on server restart. The saved setup and its private eligibility check stay separate. Review [the competing writes and office controls](../evidence/APP-035/t09.md).

## Sprint 3 · Check openings

Run `node booknow/setup-preview.mjs` with Node 24 from the focused backend root. Use fictional data only. The setup preview stays on loopback. Refresh old tabs after a restart.

1. Open [Cedar & Air](http://127.0.0.1:4189/eligibility-demo/cedar-air) and choose **Heating & cooling diagnostic**. Use sample ZIP **44113** and choose **Check ZIP code**.
2. Choose **101 Sample Lane**, **Residential**, **Heating** and **Standard visit**. Select **Check eligibility**, then **Check openings**.
3. With Tuesday’s capacity sample reset, expect one sample visit on **Tuesday, January 5, 2027, 9:30–10:30 a.m. Eastern**. The crew also needs 30 minutes to travel and wrap up. **Check again** recalculates the day. Neither action holds time.
4. Choose **Edit visit details**. The time clears. Choose **Change service or ZIP** and try **Seasonal tune-up** with the same address and visit details. It requires office review and offers no time.

This [sample schedule](openings.mjs) uses a fixed clock and simulated calendar. The [private check](http://127.0.0.1:4189/eligibility/cedar-air) uses the latest approved duration, so a longer diagnostic may have no opening. A missing schedule gives an error. See the [calculation and test evidence](../evidence/APP-035/t08.md).

## Sprint 3 · Check service eligibility

Start `node booknow/setup-preview.mjs` with Node 24. Refresh open tabs. Each link below opens one fictional company and its own approved examples. [Your saved services](http://127.0.0.1:4189/setup/cedar-air) stay separate. Use only sample data in this loopback preview. Never expose it publicly.

1. Open [Cedar & Air](http://127.0.0.1:4189/eligibility-demo/cedar-air). Choose **Heating & cooling diagnostic**. Check the $99 fee and 60-minute duration. Enter **00000** and choose **Check ZIP code**. Correct the ZIP to **44113** and check again.
2. Choose **101 Sample Lane**, **Residential**, **Heating** and **Standard visit**. Choose **Check eligibility**. The visit qualifies for **Check openings**.
3. Select **Edit visit details**. Try **202 Sample Plaza** and **Commercial**. The online path stops. Switch to **Seasonal tune-up** at the sample home for office review. Both services are HVAC.
4. Open [Oak Valley Tree Care](http://127.0.0.1:4189/eligibility-demo/oak-valley). The only offer is a $65 tree assessment. Use ZIP **44113**, **606 Sample Oak**, **Residential** and **Standard visit**. The office must review the estimate visit. Tree work would be quoted separately.
5. Open [Clover Pest Care](http://127.0.0.1:4189/eligibility-demo/clover-pest). Try the $85 pest inspection with ZIP **44113**, **707 Sample Elm**, **Residential** and **Standard visit**. Online scheduling is unavailable for this example. No request is sent.
6. To try your own approved examples, open **Check eligibility for approved services** in setup. The [private check](http://127.0.0.1:4189/eligibility/cedar-air) reads the latest approved versions. Only Cedar’s fictional Crew 1 covers the diagnostic template, ZIP 44113 and Eastern time in this exercise. New drafts stay private. Reapproval invalidates checks for older versions.

[Review the three demos](../evidence/APP-035/t07-demos.md) and the [earlier eligibility checks](../evidence/APP-035/t07.md). The earlier booking, request and office demos remain separate. Their times cannot demonstrate this eligibility check or actual availability.

## Sprint 2.1 · Intake and estimate visits

Run `node booknow/setup-preview.mjs` with Node 24 and open [Your services](http://127.0.0.1:4189/setup/cedar-air). Refresh old tabs. This private preview supplies a sample owner and accepts fictional data only. Use **Add service** to preserve previous work. Give your sample a distinct name if another draft or approval uses the default.

1. Choose **Tree service** → **Tree assessment** → **Estimate visit**. Review the description. Enter $65 for 45 minutes. Select both **Homeowner questions** and choose **Office team** for follow-up. Office review is required for estimates. Save the draft, acknowledge the terms and choose **Approve version**.
2. In the homeowner preview, choose **2–3 trees** and **Backyard**. On a phone, tap **Preview** first. Check that the sample summary shows the two answers and the fee covers only the estimate visit. The office would need to confirm the time. Work requires a separate quote.
3. Choose **Add service** → **Pest control** → **Pest inspection**. Keep **Service visit**, enter $85 for 45 minutes, enable the pest questions and select **Pay at visit** and **Crew 1**. Save and approve. Try **Ants** and **Indoors**. Reopen the tree assessment and verify its two questions remain selected and answers are blank.

Questions start off. A business can enable either, both or neither from the two suggestions for each template. Switching visit types clears the fee. Enter zero for a free estimate. Check any custom wording before approval. The preview never submits a request, stores answers, verifies a phone or reserves time. [Review the checks and screenshots](../evidence/APP-035/t06-3.md).

## Sprint 2.1 · Manage multiple services

Run `node booknow/setup-preview.mjs` from the focused backend using Node 24 and open [Your services](http://127.0.0.1:4189/setup/cedar-air). Refresh older tabs. The process supplies a sample owner to anyone who can reach it. Keep the server local and use fictional details only.

1. Select a service to edit or choose **Add service** to keep earlier work. Enter **Oak Valley Tree Care** and choose **Tree service** and **Tree assessment**. Call it **Single tree assessment** and describe a check of one tree. Enter $65 and 45 minutes. Select **Pay at visit** and **Crew 1**. Choose **Save draft**, acknowledge the terms and choose **Approve version**.
2. Choose **Add service**. The new form copies the selected business details and trade. Select **Tree assessment** again. Call this one **Whole yard assessment**, describe a walk around the yard and enter $125 and 75 minutes. Choose **Office review** and **Office team**. Save and approve.
3. Change the second fee to $139.50, save and approve again. Refresh the tab. Switch between the service cards and check each **Preview**. The first price and rule stay unchanged. Try leaving an unsaved edit, then choose **Keep editing** to retain your work.

Each service keeps its own business details and approval history. Switching templates within a service replaces unsaved offer details. A name used by another draft or its current approval stays reserved until that service is renamed and reapproved. A lost save reply or stale tab requires a reload. Reloading checks the selected ID without creating another offer. If no save reached storage, return to the service list before starting again.

[Review results and images](../evidence/APP-035/t06-2.md) · [Earlier template check](../evidence/APP-035/t06-1.md)

## Sprint 2.1 · Choose a trade and service

Start the Node 24 setup preview with `node booknow/setup-preview.mjs`. If an older setup preview is running, stop that process first and reload the page after restarting. Use [Business setup](http://127.0.0.1:4189/setup/cedar-air) with fictional details only. Anyone who can reach this loopback demo can act as its sample owner.

1. Change the business name to **Clover Pest Care**. Select **Pest control** and **Pest inspection**. Enter a sample $85 fee. Check the 45-minute suggestion, service description and exclusions.
2. Choose **Pay at visit** and **Crew 1**, then **Save draft**. Check the homeowner preview, acknowledge the terms and **Approve version**. Reload to confirm the same offer.
3. Change the trade to **Tree service**. Choose **Tree assessment**. The price, rule and office assignment must be empty. Change the name to **Oak Valley Tree Care**, enter $65 and 75 minutes, choose **Office review** and **Office team**, then save. The earlier approval remains intact. On a narrow screen tap **Preview**. It must say no time is reserved.

The [catalog](setup-catalog.mjs) contains 22 example services across 11 trades. Select an existing offer to edit, or choose **Add service** to start another. Switching templates replaces unsaved service details. Save first if you want to keep a revision. The office can adjust the duration and exclusions. No price or booking rule transfers to another service. The original Sprint 2 directions below use the Heating & cooling diagnostic.

[Review evidence and screenshots](../evidence/APP-035/t06-1.md)

## Sprint 2 · Set up a private service

Use Node 24 and run `node booknow/setup-preview.mjs`. Open [Business setup](http://127.0.0.1:4189/setup/cedar-air). This loopback process supplies a sample owner to anyone who can reach it. Use fictional business details only. The demo checks office permissions with fixtures and has no real login. Keep it private.

1. Change the sample fee to $119.50 and duration to 75 minutes. Save the draft. On a phone, choose **Preview**. Refresh and confirm the same fee and duration. Without a booking rule the draft cannot be approved.
2. Select **Pay at visit** and **Crew 1**, then save. Open the page in another tab. Acknowledge and approve the saved version in the first tab. Change the fee in the other tab and try to save. Expect a conflict. Choose **Reload saved version** to see the approved amount.
3. Switch to **Office review** and select **Office team**. Save and review the terms again. The previous approved snapshot stays available by revision. Neither version publishes a service or takes a calendar slot. A request for a [different business](http://127.0.0.1:4189/setup/maple-air) returns 404.

Stop with Ctrl+C. The private history survives in the ignored `tmp/booknow-s02/setup.sqlite` file. To start fresh while stopped, move the demo folder aside. Keep backups private. The [Sprint 2 review](../evidence/APP-035/sprint-02.md) covers the results and limitations.

## Sprint 1 · Reopen a request after restart

Run `node booknow/request-preview.mjs` with Node 24. This separate [local preview](http://127.0.0.1:4188/requests) uses Node’s built-in SQLite module, which may print an experimental warning. Use only the fictional data. Never expose either demo.

1. Choose **Save rule** for the seasonal tune-up if the office has not already enabled requests. Choose **Send request**. Match the reference in the office inbox and check **Awaiting review**. The simulated phone check sends nothing.
2. Choose **Replay same request**. Refresh the page in the same tab. Look for the same reference once and the message **Request received. No time is reserved.**
3. To test a restart manually, stop the request process with Ctrl+C and run the same command again. Reload that tab. The rule and receipt survive. A new tab can start a separate request. If a response is lost, choose **Refresh** before trying again.

The two demos use separate ports and routes. Only the request demo writes to the ignored local file `tmp/booknow-s01/requests.sqlite`. It persists across restarts until the fixture is removed. For a clean slate, stop the request process and move that demo folder aside. Tests use disposable directories. A server is bound to one fictional company. The office has no real sign-in and shares the local preview with the simulated household. Neither a calendar nor a customer account is connected.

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
node booknow/request-browser-qa.mjs
node booknow/setup-browser-qa.mjs
node booknow/trade-browser-qa.mjs
node booknow/services-browser-qa.mjs
node booknow/intake-browser-qa.mjs
node booknow/eligibility-browser-qa.mjs
node booknow/openings-browser-qa.mjs
node booknow/capacity-browser-qa.mjs
node booknow/opening-confirmation-browser-qa.mjs
node booknow/visit-browser-qa.mjs
node booknow/recovery-browser-qa.mjs
node booknow/cancel-browser-qa.mjs
node booknow/contact-browser-qa.mjs
node booknow/inbox-browser-qa.mjs
node booknow/reminder-browser-qa.mjs
node booknow/day-browser-qa.mjs
node booknow/journey-browser-qa.mjs
node booknow/shared-pause-browser-qa.mjs
node booknow/calendar-browser-qa.mjs
node booknow/disconnect-browser-qa.mjs
node booknow/comparison-browser-qa.mjs
node booknow/reschedule-browser-qa.mjs
node booknow/external-browser-qa.mjs
node booknow/concurrent-browser-qa.mjs
node booknow/guided-browser-qa.mjs
node booknow/usability-browser-qa.mjs
node booknow/accessibility-browser-qa.mjs
node booknow/guided-access-browser-qa.mjs
node booknow/full-journey-browser-qa.mjs
node booknow/operations-browser-qa.mjs
```

After a fresh backend build, run `node booknow/eligibility-compatibility.mjs` to compare T07 and T08 with compiled ZIP, eligibility and time-overlap checks. This check uses in-memory approvals and synthetic jobs. No database connection or calendar is required.

Browser QA uses a separate ephemeral server per viewport and requires an existing Playwright installation and Chromium. Set `PLAYWRIGHT_MODULE` to the absolute path to Playwright's `index.mjs` and `CHROME_PATH` to the Chrome executable if they aren't resolved by default. Optional `BOOKNOW_QA_DIR` writes diagnostic screenshots outside Git. The checked-in images are selected synthetic review evidence. See the paired governance ticket `TICKETS/APP-035.md` and `BOOKNOW_RESEARCH.md` for hypotheses, test criteria and release limits.
