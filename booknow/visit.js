"use strict";

// No fee, time or outcome survives a reload. Keep the standalone January 12
// review separate from the January 5 opening shared with the crew.
const by = (id) => document.getElementById(id);
const office = location.pathname.endsWith("/office");
const opening = "/eligibility-demo/cedar-air/visit";
const shared = [opening, opening + "/office"].includes(location.pathname);
const api = shared ? "/api" + opening : "/api/visit-demo/cedar-air";
const key = shared ? "booknow.opening.cedar-air" : "booknow.visit.cedar-air";
const date = shared ? "2027-01-05" : "2027-01-12";
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
let review;
let busy = false;

function requireValue(condition) {
  if (!condition) throw new Error("Could not verify visit");
}

function checkVisit(visit) {
  // These are the only terms the copy and sample household describe.
  requireValue(
    visit.company === "cedar-air" &&
      visit.businessName === "Cedar & Air" &&
      visit.serviceName === "Heating & cooling diagnostic" &&
      visit.timeZone === "America/New_York" &&
      visit.start === date + "T14:30:00.000Z" &&
      visit.end === date + "T15:30:00.000Z" &&
      visit.feeCents === 9900 &&
      visit.revision === 2,
  );
}

function checkReceipt(receipt) {
  checkVisit(receipt);
  requireValue(
    typeof receipt.reference === "string" &&
      /^BN-[\dA-F]{8}$/.test(receipt.reference),
  );
}

function format(visit) {
  const { timeZone } = visit;
  const day = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "full" });
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
  const start = new Date(visit.start);
  const end = new Date(visit.end);
  const fee = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
  }).format(visit.feeCents / 100);
  return {
    date: day.format(start),
    time: clock.format(start) + " – " + clock.format(end) + " Eastern",
    fee,
  };
}

async function request(path, body) {
  const response = await fetch(api + path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json();
  if (
    response.status === 409 &&
    path === "/confirm" &&
    (["OCCUPIED", "REVIEW_CHANGED"].includes(data.code) ||
      (shared && ["PAUSED", "STALE"].includes(data.code)))
  )
    return { conflict: data.code };
  requireValue(response.status === 200 && !data.code && !data.conflict);
  return data;
}

function show(id, title) {
  by("title").textContent = title;
  document.title = title + " | Cedar & Air";
  by(id).hidden = false;
  by("refresh").hidden = id === "review";
}

function problem(message) {
  by("error").textContent = message;
  show("error", office ? "Office records" : "Check your test visit");
}

function showVisit(visit, confirmed) {
  const { date, time, fee } = format(visit);
  by("service").textContent = visit.serviceName;
  by("date").textContent = date;
  by("time").textContent = time;
  by("fee").textContent = by("amount").textContent = fee;
  by("summary").hidden = false;
  if (confirmed) {
    by("reference").textContent = visit.reference;
    show("receipt", "Test visit confirmed");
  } else {
    show("review", "Review your visit");
  }
}

function showOffice(records) {
  if (records === null) return show("empty", "Office records");
  const { booking, job, event } = records;
  for (const row of [booking, job, event]) {
    checkReceipt(row);
    requireValue(row.reference === booking.reference);
  }
  requireValue(
    typeof job.jobId === "string" &&
      uuid.test(job.jobId) &&
      typeof event.eventId === "string" &&
      uuid.test(event.eventId) &&
      event.eventId !== job.jobId &&
      event.jobId === job.jobId,
  );
  by("officeService").textContent = booking.serviceName;
  for (const [id, label] of [
    ["booking", "Booking"],
    ["job", "Crew job"],
    ["event", "Calendar event"],
  ]) {
    const record = records[id];
    const { date, time, fee } = format(record);
    const name = document.createElement("b");
    name.textContent = label;
    const ref = document.createElement("strong");
    ref.textContent = record.reference;
    const when = document.createElement("p");
    when.append(date, document.createElement("br"), time);
    const amount = document.createElement("b");
    amount.textContent = fee;
    by(id).replaceChildren(name, ref, when, amount);
  }
  by("jobId").textContent = job.jobId;
  by("eventId").textContent = event.eventId;
  by("eventJobId").textContent = event.jobId;
  show("records", "Office records");
}

async function readReview() {
  const { visit, available, epoch, dayRevision } = await request("");
  checkVisit(visit);
  requireValue(typeof available === "boolean");
  if (shared)
    requireValue(
      typeof epoch === "string" &&
        uuid.test(epoch) &&
        Number.isSafeInteger(dayRevision) &&
        dayRevision >= 0,
    );
  return { visit, available, epoch, dayRevision };
}

async function homeowner(confirmation) {
  const saved = sessionStorage.getItem(key);
  if (confirmation && saved === null) {
    const intent = crypto.randomUUID();
    sessionStorage.setItem(
      key,
      shared ? JSON.stringify({ intent, epoch: confirmation.epoch }) : intent,
    );
    const result = await request("/confirm", {
      intent,
      ...confirmation,
      accepted: true,
    });
    if (result.conflict) {
      sessionStorage.removeItem(key);
      if (result.conflict === "OCCUPIED")
        return show("occupied", "Time unavailable");
      if (result.conflict === "PAUSED")
        return problem(
          "The office paused online booking. No visit was added. Check status after the office resumes booking.",
        );
      if (result.conflict === "STALE")
        return problem(
          "The crew schedule changed. No visit was added. Check status to review the time again.",
        );
      return problem(
        "The visit details changed. Check status to review the latest terms.",
      );
    }
    checkReceipt(result.receipt);
    return showVisit(result.receipt, true);
  }
  if (saved !== null) {
    const { intent, epoch } = shared ? JSON.parse(saved) : { intent: saved };
    requireValue(
      typeof intent === "string" &&
        uuid.test(intent) &&
        (!shared || (typeof epoch === "string" && uuid.test(epoch))),
    );
    const { receipt } = await request("/status", { intent });
    if (receipt === null) {
      // A lost reply alone cannot authorize a second attempt. A crew reset
      // starts a new sample day and invalidates the original review.
      if (shared && (await readReview()).epoch !== epoch) {
        by("newSample").hidden = false;
        return problem(
          "This sample was reset. The previous test visit has cleared. Review the new sample to start again.",
        );
      }
      return problem(
        "We couldn’t find a receipt for this tab. Check the office records before taking another step.",
      );
    }
    checkReceipt(receipt);
    return showVisit(receipt, true);
  }
  const { visit, available, epoch, dayRevision } = await readReview();
  if (!available) return show("occupied", "Time unavailable");
  review = { revision: visit.revision };
  if (shared) Object.assign(review, { epoch, dayRevision });
  showVisit(visit, false);
}

async function update(confirming = false, focus = false) {
  if (busy) return;
  busy = true;
  const confirmation = confirming ? review : null;
  review = null;
  by("accepted").checked = false;
  by("confirm").disabled = true;
  by("main").setAttribute("aria-busy", "true");
  by("title").textContent = office ? "Office records" : "Test visit";
  document.title = by("title").textContent + " | Cedar & Air";
  by("loading").textContent = confirming
    ? "Checking the time and saving the sample…"
    : "Checking visit details…";
  by("loading").hidden = false;
  for (const id of [
    "review",
    "summary",
    "records",
    "empty",
    "occupied",
    "receipt",
    "error",
    "refresh",
    "newSample",
  ])
    by(id).hidden = true;
  try {
    if (office) showOffice((await request("/office")).records);
    else await homeowner(confirmation);
  } catch {
    problem(
      office
        ? "We couldn’t verify the records. Refresh to check again."
        : "We couldn’t verify this sample. Check status before trying again.",
    );
  } finally {
    by("loading").hidden = true;
    by("main").setAttribute("aria-busy", "false");
    busy = false;
    if (focus) by("title").focus();
  }
}

by(office ? "homeowner" : "office").hidden = false;
if (office) by("intro").textContent = "Test data only. No live calendar.";
else by("refresh").textContent = "Check status";
if (shared) {
  by("office").href = opening + "/office";
  by("homeowner").href = opening;
  by(office ? "crewSchedule" : "backToOpenings").hidden = false;
  by("occupied").textContent =
    "The January 5 sample at 9:30 AM Eastern is unavailable. Check status for a fresh review.";
  by("empty").textContent =
    "No online test visit is saved for January 5. Check the crew schedule for other work.";
  by("receipt").querySelector("p:last-child").textContent =
    "No technician will be sent. Resetting the crew sample clears this test visit.";
  by("newSample").onclick = () => {
    if (busy || by("newSample").hidden) return;
    sessionStorage.removeItem(key);
    update(false, true);
  };
}
by("refresh").onclick = () => update(false, true);
by("accepted").onchange = () => {
  by("confirm").disabled = busy || !review || !by("accepted").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (!office && review && by("accepted").checked) update(true, true);
};
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update();
});
update();
