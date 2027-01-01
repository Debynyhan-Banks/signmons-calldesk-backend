"use strict";

const by = (id) => document.getElementById(id);
const days = { open: "2027-02-16", lost: "2027-02-23", busy: "2027-03-02" };
const labels = {
  CONFIRMED: "Confirmed",
  PENDING: "Cancellation pending",
  CANCELLED: "Canceled",
  REPLACED: "Replacement confirmed",
};
const progress = Object.keys(labels);
const keys = Object.keys(days);
const sample = by("sample");
const currentCase = () => {
  const key = location.hash.slice(1);
  return Object.hasOwn(days, key) ? key : "open";
};
const validRef = (ref) =>
  typeof ref === "string" && /^BN-[0-9A-F]{8}$/.test(ref);
const seen = new Map();
let current;
let loading = false;

// Only the original, verified booking may be canceled. A stale desk can
// observe a later booking, but its reference must never become the target.
function verify(ok) {
  if (!ok) throw new Error("Unverified visit");
}
function validate(data, scenario, body) {
  const { reference, replacement, state, attempts, available, visit } = data;
  const day = days[scenario];
  const last = seen.get(scenario);
  verify(
    Object.keys(data).length === 7 &&
      data.scenario === scenario &&
      progress.includes(state) &&
      validRef(reference) &&
      typeof available === "boolean" &&
      attempts === (state === "CONFIRMED" ? 0 : 1) &&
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
  if (available) verify(state === "CANCELLED" && scenario !== "busy");
  if (state === "REPLACED")
    verify(
      scenario !== "busy" && validRef(replacement) && replacement !== reference,
    );
  else verify(replacement === null);
  if (body) verify(body.reference === reference && state !== "CONFIRMED");
  if (body?.action === "replace") verify(state === "REPLACED");
  if (last)
    verify(
      last.reference === reference &&
        progress.indexOf(state) >= progress.indexOf(last.state) &&
        (!last.replacement || last.replacement === replacement),
    );
}

function describe({ state, scenario, available }) {
  if (state === "CONFIRMED")
    return [
      "Your visit is booked. If your plans change, you can cancel it here.",
      "Booked",
      "The visit is on the crew calendar. The crew needs the next 30 minutes for travel.",
    ];
  if (state === "PENDING")
    return [
      "We haven’t confirmed your cancellation yet. Please wait before booking again.",
      "On hold",
      "The office is holding this time until it can verify the cancellation. Check the original calendar entry.",
    ];
  if (state === "REPLACED")
    return [
      "The original visit was canceled. Your new visit is confirmed for the same time.",
      "Booked",
      "The crew calendar shows one active visit under the new reference.",
    ];
  if (available)
    return [
      "Your visit was canceled. This time is available again if you’d like to book a new visit.",
      "Available",
      "Cancellation verified. The crew has time for the visit and travel.",
    ];
  return [
    "Your visit was canceled. This time is no longer available.",
    "Unavailable",
    scenario === "busy"
      ? "Cancellation verified. Another job now overlaps the crew’s travel time."
      : "Cancellation verified. The crew no longer has enough time for this visit and travel.",
  ];
}

function render(data) {
  const { visit, state, reference, available, attempts, replacement } = data;
  const date = new Date(visit.start);
  const timeZone = visit.timeZone;
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
  by("date").textContent = date.toLocaleDateString("en-US", {
    timeZone,
    dateStyle: "full",
  });
  by("time").textContent =
    clock.format(date) + " – " + clock.format(new Date(visit.end)) + " Eastern";
  by("service").textContent = visit.serviceName;
  by("fee").textContent = "$" + visit.feeCents / 100;
  by("reference").textContent = reference;
  by("replacement").textContent = replacement ?? "";
  by("receipt").hidden = !replacement;
  by("attempts").textContent = attempts;
  by("status").textContent = labels[state];
  const [message, slot, office] = describe(data);
  by("message").textContent = message;
  by("availability").textContent = slot;
  by("officeMessage").textContent = office;
  by("cancel").hidden = state !== "CONFIRMED";
  by("check").hidden = state !== "PENDING";
  by("review").hidden = !available;
  sample.dataset.state = state;
  by("panel").hidden = false;
}

const notices = {
  cancel: "Requesting cancellation…",
  check: "Checking the calendar…",
  replace: "Booking the replacement visit…",
};

async function update(body, focus) {
  if (loading) return;
  const scenario = currentCase();
  // A hash change must not move an open confirmation or fee agreement
  // into another visit, even before the hashchange handler runs.
  if (body && current?.scenario !== scenario) return update();
  loading = true;
  current = null;
  sample.dataset.scenario = scenario;
  sample.dataset.state = "LOADING";
  sample.setAttribute("aria-busy", "true");
  by("decision").hidden = by("error").hidden = by("panel").hidden = true;
  by("accepted").checked = false;
  by("replace").disabled = true;
  by("loading").textContent = notices[body?.action] ?? "Reading visit details…";
  by("loading").hidden = false;
  for (const key of keys)
    by(key).setAttribute("aria-pressed", key === scenario);
  for (const id of [...keys, "refresh"]) by(id).disabled = true;
  try {
    const response = await fetch("/api/cancel-demo/cedar-air/" + scenario, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    verify(response.status === 200);
    const data = await response.json();
    validate(data, scenario, body);
    render(data);
    current = data;
    seen.set(scenario, data);
  } catch {
    sample.dataset.state = "ERROR";
    by("error").textContent =
      "We couldn’t verify the latest status. Select Refresh to check the visit before making another change.";
    by("error").hidden = false;
  } finally {
    by("loading").hidden = true;
    for (const id of [...keys, "refresh"]) by(id).disabled = false;
    sample.setAttribute("aria-busy", "false");
    loading = false;
  }
  if (currentCase() !== scenario) return update();
  if (!current) by("error").focus();
  else if (body) by("status").focus();
  else if (focus) by(focus).focus();
}

for (const key of keys)
  by(key).onclick = () => {
    if (loading) return;
    history.replaceState(null, "", "#" + key);
    update(undefined, key);
  };
by("refresh").onclick = () => update(undefined, "refresh");
function decide(show) {
  if (current?.state !== "CONFIRMED") return;
  if (current.scenario !== currentCase()) return update();
  by("decision").hidden = !show;
  by("cancel").hidden = show;
  by(show ? "keep" : "cancel").focus();
}
by("cancel").onclick = () => decide(true);
by("keep").onclick = () => decide(false);
by("confirm").onclick = () => {
  if (current?.state === "CONFIRMED" && !by("decision").hidden)
    update({ action: "cancel", reference: current.reference });
};
by("check").onclick = () => {
  if (current?.state === "PENDING")
    update({ action: "check", reference: current.reference });
};
by("accepted").onchange = () => {
  by("replace").disabled = !current?.available || !by("accepted").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (current?.available && by("accepted").checked)
    update({
      action: "replace",
      reference: current.reference,
      revision: current.visit.revision,
      intent: crypto.randomUUID(),
      accepted: true,
    });
};
window.addEventListener("hashchange", () => update());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update();
});
update();
