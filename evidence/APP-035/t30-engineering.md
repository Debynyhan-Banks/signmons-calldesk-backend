# BookNow · Can an office rely on the booking yet?

APP-035 · T30 engineering assessment · January 1, 2027 · Backend `8bad403` and planner at governance `fe8ee70`

**Hold real scheduling.** A dispatcher can verify one visit in the local examples. The registered scheduler cannot currently offer the exact opening shown in the sample. No connected appointment or independent provider receipt was established in this review.

## The first difference to resolve

In [Tuesday’s example](t08.md), a $99 residential diagnostic fits from **9:30 to 10:30 a.m. Eastern**. The crew needs travel time until 11. The [registered scheduler](../../src/scheduling/scheduling.module.ts) builds [three fixed weekday windows](../../src/scheduling/scheduling.service.ts) starting at 8 a.m., 11 a.m. and 2 p.m. None starts at 9:30. The [offline comparison](../../booknow/eligibility-compatibility.mjs) checks eligibility, ZIP coverage and overlap logic. Agreement on those checks cannot prove the same openings or a successful booking.

**Smallest result that would change this finding (G02).** In a future authorized local integration test, give the existing scheduling service the same fictional business, approved service version, fee, reviewed address, crew, time zone, notice, office work, busy periods and travel as [the sample day](../../booknow/openings.mjs). Require exactly that opening. Add a conflict during travel and require no opening. Keep the tune-up request-only. This would demonstrate agreement on availability for one example. A booking still needs a fresh capacity and pause check, one winner under contention and matching records before confirmation.

## Reproduce the difference

On January 5 the sample clock reads 7 a.m. Eastern. Two hours of notice exclude the 8 a.m. start. Before busy filtering, the compiled scheduler generated **11 a.m.–2 p.m.** and **2–5 p.m.**. Neither window matched the customer’s 9:30–10:30 a.m. visit. A separate 10:45–11 a.m. conflict removed the BookNow opening because the crew would be traveling. It does not affect the backend’s unfiltered list. Those two candidates are intermediate values, never a claim about free times in a real calendar.

This compares the preview’s final opening to the full set the backend could still offer for that date. Later filters can remove candidates but cannot add the missing start. The common inputs are the clock, zone, date and notice. The backend builder has no input for this crew’s hours or service length. The comparison never calls a provider, creates an application service, authenticates or reserves capacity.

To repeat at `8bad403`, use the focused backend root with Node 24 and a fresh local build (`npm run build`). The two lines of results should have no exact matches. Only the first should contain a preview opening, from 14:30 to 15:30 UTC. Reassess the decision if the code changes.

```sh
node --input-type=module <<'JS'
import { createRequire } from 'node:module'
import { sampleSchedule, calculateOpenings } from './booknow/openings.mjs'
const { SchedulingService } = createRequire(import.meta.url)(
  './dist/scheduling/scheduling.service.js'
)
const day = sampleSchedule()
const { company, calendarOwner, timeZone } = day
const terms = { company, calendarOwner, timeZone, durationMinutes: 60 }
const scheduler = Object.create(SchedulingService.prototype)
scheduler.config = {
  schedulingTimeZone: timeZone,
  schedulingMinNoticeMinutes: day.noticeMinutes,
  schedulingLookaheadDays: 1
}
const windows = scheduler.buildCandidates(new Date(day.now))
for (const travelConflict of [false, true]) {
  const extra = { start: '2027-01-05T15:45:00Z', end: '2027-01-05T16:00:00Z' }
  const calendarBusy = travelConflict ? [...day.calendarBusy, extra] : day.calendarBusy
  const { openings } = calculateOpenings({ ...day, calendarBusy }, terms)
  const common = openings.filter(o => windows.some(w =>
    w.start.toISOString() === o.start && w.end.toISOString() === o.end))
  console.log({ travelConflict, openings, windows: windows.map(w => w.label), common })
}
JS
```

## Comparison with the planner

Each row cites earlier local evidence against the **Tests** sheet. These exercises used different fixtures. A success in one fixture cannot establish that all controls operate together.

| Sprint and tasks | What the evidence establishes |
| --- | --- |
| [1 · T01–T03](sprint-01.md) | One explicit rule and request survived retry and restart, used no slot and stayed isolated. The reuse review identified service and scheduling limits. |
| [2 · T04–T06](sprint-02.md) | Test identities enforced office roles. Brand and required terms survived reload. A stale edit failed and the earlier approval remained available. |
| 2.1 · [T06.1](t06-1.md), [T06.2](t06-2.md), [T06.3](t06-3.md) | Separate checks covered trade choices, multiple offers, intake and estimate terms. A template alone gives no crew the ability to take that job. |
| 3 · [T07](t07.md), [T08](t08.md), [T09](t09.md) | Eligibility stopped unsupported work. One Tuesday opening fit. Overlapping claims and a daily limit each allowed only one winner. |
| 4 · [T10](t10.md), [T11](t11.md), [T12](t12.md) | The visit, job and event matched. Recovery checked for a saved event before confirming. Unknown stayed pending. Cancellation protected a replacement. |
| 5 · [T13](t13.md), [T14](t14.md), [T15](t15.md) | Phone verification and reminder permission were separate. Two approved requests held zero slots. Only one agreed booking won. Failed or unanswered reminders kept the visit booked. |
| 6 · [T16](t16.md), [T17](t17.md), [T18](t18.md) | Office and homeowner views matched locally. The first pause missed two paths. The [shared pause repair](shared-pause.md) subsequently blocked both through restart. |
| 7 · [T19](t19.md), [T20](t20.md), [T21](t21.md) | Calendar selection, simulated disconnect and explicit reconnection respected company boundaries. Requests survived loss of instant booking. |
| 8 · [T22](t22.md), [T23](t23.md), [T24](t24.md) | A move retained one reference. Outside changes required review. Competing actions could not create a second visit. |
| 9 · [T25](t25.md), [T26](t26.md), [T27](t27.md) | Private setup resumed and matched a booking. The usability materials were rehearsed. Keyboard, zoom and delayed-response defects were corrected. Participant success remains unmeasured. |
| 10 · [T28](t28.md), [T29](t29.md) | Maple kept an unscheduled request while Cedar moved and canceled a visit. A separate recovery drill restored Cedar’s calendar under pause without duplicating work. |

## Other engineering decisions

| Gate | Decision and evidence still needed |
| --- | --- |
| G03 · Calendar | **Hold connected booking.** The [scheduler](../../src/scheduling/scheduling.service.ts) scopes accepted jobs by tenant but uses one configured calendar and zone. Integration and QA need authorized business and crew ownership, independent event readback against the job, conflict refusal, one event after a lost reply and verified cancellation. |
| G04 · Contact | **Hold live messaging.** The [local journey](../../booknow/journey-store.mjs) checks a sample code. [Email eligibility](../../src/communications/appointment-email-eligibility.service.ts) blocks delivery pending consent authority and expiry rules. Messaging needs separate verification and reminder permissions, authorized destinations, delivery, opt-out, quiet hours, retry, failure and cost evidence. |
| G05 · Operations | **Hold hosted use.** The [recovery drill](t29.md) checks on demand and simulates support. Operations needs hosted access checks, a pause across all booking paths, actual alert receipt and escalation, a staffed owner and verified restore before reopening. |
| G08 · Repeatable setup | **Hold self-service rollout.** [Two fictional offices](t21.md) use local calendar choices. Integration needs two independently authorized companies, provider review requirements checked, cross-company refusal, revoked access recovery and preserved original event destinations. |

The [earlier connection review](t18-connections.md) remains relevant. Each connected check needs its own authorization. No real data, access, publication, payment or enrollment is part of this assessment.
