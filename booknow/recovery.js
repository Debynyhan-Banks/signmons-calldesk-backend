"use strict";

const by = (id) => document.getElementById(id);
const api = "/api/recovery-demo/cedar-air/";
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const samples = {
  timeout: {
    date: "2027-01-19",
    intro: "The calendar will save this visit, but its reply will go missing.",
    pending:
      "The calendar didn’t reply. Check for the original event before confirming the visit.",
  },
  changed: {
    date: "2027-01-26",
    intro:
      "Another appointment will take this time before the calendar can save the visit.",
  },
  save: {
    date: "2027-02-02",
    intro:
      "The calendar will save the event, but the office won’t finish saving the booking.",
    pending:
      "The office couldn’t finish saving the booking. Check the original event to finish the job record.",
  },
  unknown: {
    date: "2027-02-09",
    intro:
      "The office won’t be able to verify this calendar entry, even after a check.",
    pending:
      "The calendar result is unclear. Keep the time on hold and check for the original event.",
  },
};
const labels = {
  READY: "Ready to test",
  PENDING: "Pending",
  CONFIRMED: "Confirmed",
  UNAVAILABLE: "Unavailable",
};
const homeowner = {
  READY:
    "Review the visit details and agree to the diagnostic fee before booking.",
  PENDING:
    "Please don’t book again. The office is checking your visit. Your time is on hold.",
  CONFIRMED: "Your test visit is confirmed. No technician will be sent.",
  UNAVAILABLE:
    "This time is taken. No visit was booked. Please choose a different time.",
};
const currentCase = () => {
  const key = location.hash.slice(1);
  return Object.hasOwn(samples, key) ? key : "timeout";
};
let current;
let busy = false;

// Display only reviewed synthetic terms. For instance, a successful HTTP
// response with a time or reference from a different case proves nothing.
function requireValue(condition) {
  if (!condition) throw new Error("Unverified sample");
}
function validate(data, scenario, body, previousChecks) {
  const { visit, state, held, attempts, checks, reference, jobId, eventId } =
    data;
  const day = samples[scenario].date;
  requireValue(
    Object.keys(data).length === 9 &&
      data.scenario === scenario &&
      typeof state === "string" &&
      Object.hasOwn(labels, state) &&
      Object.keys(visit).length === 8 &&
      visit.company === "cedar-air" &&
      visit.businessName === "Cedar & Air" &&
      visit.serviceName === "Heating & cooling diagnostic" &&
      visit.revision === 2 &&
      visit.feeCents === 9900 &&
      visit.timeZone === "America/New_York" &&
      visit.start === day + "T14:30:00.000Z" &&
      visit.end === day + "T15:30:00.000Z",
  );
  if (body?.action === "start")
    requireValue(
      state === (scenario === "changed" ? "UNAVAILABLE" : "PENDING"),
    );
  if (body?.action === "check")
    requireValue(reference === body.reference && checks > previousChecks);

  const confirmed = state === "CONFIRMED";
  if (confirmed || state === "PENDING") {
    requireValue(
      scenario !== "changed" &&
        held === true &&
        attempts === 1 &&
        typeof reference === "string" &&
        /^BN-[0-9A-F]{8}$/.test(reference) &&
        Number.isSafeInteger(checks) &&
        checks >= 0,
    );
  } else {
    requireValue(
      (state === "READY" ||
        (state === "UNAVAILABLE" && scenario === "changed")) &&
        held === false &&
        attempts === 0 &&
        checks === 0 &&
        reference === null,
    );
  }
  if (confirmed) {
    requireValue(
      scenario !== "unknown" &&
        checks >= 1 &&
        typeof jobId === "string" &&
        uuid.test(jobId) &&
        typeof eventId === "string" &&
        uuid.test(eventId) &&
        jobId !== eventId,
    );
  } else requireValue(jobId === null && eventId === null);
}

function message({ state, scenario, checks }) {
  if (state === "READY") return samples[scenario].intro;
  if (state === "UNAVAILABLE")
    return "The time was taken before booking. No calendar entry was added for this visit.";
  if (state === "CONFIRMED")
    return "The booking and crew job match the original calendar event. No second event was created.";
  if (checks)
    return "The check couldn’t verify the event. Keep the time on hold for office review. Do not rebook.";
  return samples[scenario].pending;
}

function render(data) {
  const { visit, reference, state } = data;
  const timeZone = visit.timeZone;
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
  const start = new Date(visit.start);
  by("date").textContent = new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "full",
  }).format(start);
  by("time").textContent =
    clock.format(start) +
    " – " +
    clock.format(new Date(visit.end)) +
    " Eastern";
  by("service").textContent = visit.serviceName;
  by("fee").textContent = "$" + visit.feeCents / 100;
  by("status").textContent = labels[state];
  by("tracking").hidden = !reference;
  by("reference").textContent = reference || "";
  by("message").textContent = message(data);
  by("customer").textContent = homeowner[state];
  by("attempts").textContent = data.attempts;
  by("checks").textContent = data.checks;
  by("held").textContent = data.held ? "Yes" : "No";
  by("jobId").textContent = data.jobId || "";
  by("eventId").textContent = data.eventId || "";
  by("identifiers").hidden = state !== "CONFIRMED";
  by("review").hidden = state !== "READY";
  by("check").hidden = state !== "PENDING";
  by("sample").dataset.state = state;
  by("panel").hidden = false;
}

async function update(body, focus) {
  if (busy) return;
  const scenario = currentCase();
  // A fragment can change before the hashchange event retires the old form.
  // Never carry a fee agreement or a reference into a different sample.
  if (body && current?.scenario !== scenario) return update();
  const previousChecks = current?.checks;
  busy = true;
  current = null;
  const sample = by("sample");
  sample.dataset.scenario = scenario;
  sample.dataset.state = "LOADING";
  sample.setAttribute("aria-busy", "true");
  by("panel").hidden = by("error").hidden = true;
  by("loading").textContent =
    body?.action === "check"
      ? "Checking the original calendar event…"
      : body
        ? "Starting the test visit…"
        : "Reading visit details…";
  by("loading").hidden = false;
  by("identifiers").open = false;
  by("accepted").checked = false;
  by("start").disabled = true;
  for (const key of Object.keys(samples))
    by(key).setAttribute("aria-pressed", key === scenario);
  for (const button of document.querySelectorAll("button"))
    button.disabled = true;
  try {
    const response = await fetch(api + scenario, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    requireValue(response.status === 200);
    const data = await response.json();
    validate(data, scenario, body, previousChecks);
    render(data);
    current = data;
  } catch {
    sample.dataset.state = "ERROR";
    by("error").textContent =
      "We couldn’t verify this visit. Refresh to read its current status. Do not book again.";
    by("error").hidden = false;
  } finally {
    by("loading").hidden = true;
    for (const id of [...Object.keys(samples), "refresh", "check"])
      by(id).disabled = false;
    sample.setAttribute("aria-busy", "false");
    busy = false;
  }
  if (currentCase() !== scenario) return update();
  if (!current) by("error").focus();
  else if (body) by("status").focus();
  else if (focus) by(focus).focus();
}

for (const key of Object.keys(samples))
  by(key).onclick = () => {
    if (busy) return;
    history.replaceState(null, "", "#" + key);
    update(undefined, key);
  };
by("refresh").onclick = () => update(undefined, "refresh");
by("accepted").onchange = () => {
  by("start").disabled =
    busy || current?.state !== "READY" || !by("accepted").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (current?.state === "READY" && by("accepted").checked)
    update({
      action: "start",
      intent: crypto.randomUUID(),
      revision: current.visit.revision,
      accepted: true,
    });
};
by("check").onclick = () => {
  if (current?.state === "PENDING")
    update({ action: "check", reference: current.reference });
};
window.addEventListener("hashchange", () => update());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update();
});
update();
