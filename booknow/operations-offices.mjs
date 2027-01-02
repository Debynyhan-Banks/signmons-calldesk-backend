// Disposable local offices only. Reuse the real preview's version checks,
// saved visit validation and calendar controls. No caller selects an office.
import { isDeepStrictEqual } from "node:util";
import { openFullJourney } from "./full-journey-preview.mjs";

const main = "cedar-main";
const overflow = "cedar-overflow";
const failed = () => new Error("Office check failed");
function ensure(ok) {
  if (!ok) throw failed();
}

function office(origin, company) {
  const path = "/api/company-demo/" + company + "/";
  async function request(url, body, method = body ? "POST" : "GET") {
    const response = await fetch(origin + url, {
      method,
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    ensure(response.status === 200);
    return response.json();
  }
  return {
    calendar: (body, method) =>
      request("/api/calendar-demo/" + company, body, method),
    read: () => request(path + "office"),
    async seed() {
      const url = path + "homeowner";
      const initial = await request(url);
      const ready = await request(url, {
        action: "verify",
        version: initial.version,
        code: "246810",
      });
      const review = { version: ready.version, revision: ready.visit.revision };
      if (company === "cedar-air")
        return request(url, { ...review, action: "confirm", accepted: true });
      const { requestId, version } = await request(url, {
        ...review,
        action: "request",
      });
      return request(path + "office", {
        action: "approve",
        requestId,
        version,
      });
    },
  };
}

async function prepare(run) {
  const cedar = office(run.cedar, "cedar-air");
  const maple = office(run.maple, "maple-air");
  const booking = await cedar.seed();
  const request = await maple.seed();
  const visit = await cedar.read();
  const mapleSettings = await maple.calendar();
  let settings = await cedar.calendar();
  ensure(
    settings.connected &&
      !settings.paused &&
      settings.calendarId === main &&
      visit.state === "BOOKED" &&
      visit.reference === booking.reference &&
      visit.visit.feeCents === 9900 &&
      visit.calendarName === "Cedar service visits" &&
      visit.records.job.jobId === visit.records.event.jobId &&
      visit.external.status === "MATCHED" &&
      visit.move.reminder.state === "SCHEDULED" &&
      visit.move.alternative &&
      mapleSettings.connected &&
      !mapleSettings.paused &&
      mapleSettings.calendarId === "maple-overflow" &&
      request.state === "APPROVED" &&
      request.requestId &&
      request.records === null &&
      request.reference === null,
  );

  // Only the selection or the manual pause may rotate at each step. Keep
  // the intended change until a read verifies the result, even if a local
  // write committed and the response never reached the caller.
  const steps = [
    { action: "misroute", calendarId: overflow },
    { action: "pause", paused: true },
    { action: "rollback", calendarId: main },
    { action: "resume", paused: false },
  ];
  let step = 0,
    pending,
    busy = false;
  async function check(reply) {
    const current = await cedar.calendar();
    const changed = !isDeepStrictEqual(current, settings);
    if (changed) {
      ensure(pending);
      const { action, ...change } = pending;
      const key = change.calendarId ? "version" : "officeVersion";
      ensure(
        action === steps[step].action &&
          current[key] !== settings[key] &&
          isDeepStrictEqual(current, {
            ...settings,
            ...change,
            [key]: current[key],
          }),
      );
    }
    if (reply !== undefined)
      ensure(changed && isDeepStrictEqual(reply, current));
    // Check Maple's settings before reading the approval. A changed office
    // decision would otherwise prompt the preview to renew its review.
    ensure(isDeepStrictEqual(await maple.calendar(), mapleSettings));
    ensure(isDeepStrictEqual(await maple.read(), request));
    const { paused, officeVersion, version, calendarId } = current;
    // The office API checks row counts, matching IDs, original destination,
    // event times and reminder history on every read. Also pin the original
    // receipts so an internally consistent replacement cannot pass.
    const move = {
      ...visit.move,
      alternative:
        paused || calendarId !== main ? null : visit.move.alternative,
      officeVersion,
      calendarVersion: version,
    };
    ensure(isDeepStrictEqual(await cedar.read(), { ...visit, paused, move }));
    if (changed) {
      settings = current;
      step++;
    }
    pending = undefined;
    return { calendar: calendarId, paused };
  }
  async function runAction(action) {
    ensure(!busy);
    busy = true;
    try {
      if (!action) return await check();
      ensure(!pending && steps[step]?.action === action);
      await check();
      pending = steps[step];
      const { version, officeVersion } = settings;
      const reply = pending.calendarId
        ? await cedar.calendar(
            { version, calendarId: pending.calendarId },
            "PUT",
          )
        : await cedar.calendar({ action, version, officeVersion });
      return await check(reply);
    } catch {
      throw failed();
    } finally {
      busy = false;
    }
  }
  await check();
  return {
    dir: run.dir,
    cedar: run.cedar,
    maple: run.maple,
    close: run.close,
    inspect: () => runAction(),
    misroute: () => runAction("misroute"),
    pause: () => runAction("pause"),
    rollback: () => runAction("rollback"),
    resume: () => runAction("resume"),
  };
}

export async function openOperationsOffices() {
  let run;
  try {
    run = await openFullJourney();
    return await prepare(run);
  } catch {
    await run?.close();
    throw failed();
  }
}
