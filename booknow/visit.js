"use strict";

// Standalone review of the server's fixed synthetic visit. Never carry a fee,
// time or result between page loads. Only this tab's intent survives a reload.
const by = (id) => document.getElementById(id);
const office = location.pathname.endsWith("/office");
const api = "/api/visit-demo/cedar-air";
const key = "booknow.visit.cedar-air";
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
      visit.start === "2027-01-12T14:30:00.000Z" &&
      visit.end === "2027-01-12T15:30:00.000Z" &&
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
    ["OCCUPIED", "REVIEW_CHANGED"].includes(data.code)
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
    review = visit;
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

async function homeowner(confirming, revision) {
  let intent = sessionStorage.getItem(key);
  if (confirming && intent === null) {
    intent = crypto.randomUUID();
    sessionStorage.setItem(key, intent);
    const result = await request("/confirm", {
      intent,
      revision,
      accepted: true,
    });
    if (result.conflict) {
      sessionStorage.removeItem(key);
      if (result.conflict === "OCCUPIED")
        return show("occupied", "Time unavailable");
      return problem(
        "The visit details changed. Check status to review the latest terms.",
      );
    }
    checkReceipt(result.receipt);
    return showVisit(result.receipt, true);
  }
  if (intent !== null) {
    requireValue(uuid.test(intent));
    const { receipt } = await request("/status", { intent });
    if (receipt === null)
      return problem(
        "We couldn’t find a receipt for this tab. Check the office records before taking another step.",
      );
    checkReceipt(receipt);
    return showVisit(receipt, true);
  }
  const { visit, available } = await request("");
  checkVisit(visit);
  requireValue(typeof available === "boolean");
  if (!available) return show("occupied", "Time unavailable");
  showVisit(visit, false);
}

async function update(confirming = false, focus = false) {
  if (busy) return;
  busy = true;
  const revision = review?.revision;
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
  ])
    by(id).hidden = true;
  try {
    if (office) showOffice((await request("/office")).records);
    else await homeowner(confirming, revision);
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
