"use strict";

const by = (id) => document.getElementById(id);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const steps = [
  {
    stage: "ready",
    title: "Try the wrong calendar",
    detail:
      "Switch the default for new Cedar bookings from Cedar service visits to Cedar overflow. Watch for an alert.",
    action: "misroute",
    button: "Switch to Cedar overflow",
  },
  {
    stage: "alert",
    event: "detected",
    log: "Wrong calendar detected. Alert assigned to primary support.",
    title: "Cedar is using the wrong calendar",
    detail:
      "The alert went to primary support. New bookings are still open. Pause Cedar while you investigate.",
    action: "pause",
    button: "Pause Cedar bookings",
  },
  {
    stage: "paused",
    event: "paused",
    log: "New Cedar bookings paused. Maple stayed open.",
    title: "Cedar bookings paused",
    detail:
      "Simulate a missed reply from primary support and pass the alert to backup support. No waiting required.",
    action: "escalate",
    button: "Escalate to backup",
  },
  {
    stage: "escalated",
    event: "escalated",
    log: "Primary support missed the alert. Backup support assigned.",
    title: "Backup support has the alert",
    detail:
      "Act as the backup responder and acknowledge the alert to take responsibility for the fix.",
    action: "acknowledge",
    button: "Acknowledge as backup",
  },
  {
    stage: "acknowledged",
    event: "acknowledged",
    log: "Backup support acknowledged the alert.",
    title: "Backup support acknowledged",
    detail:
      "Roll back Cedar’s default calendar to Cedar service visits. Keep new bookings paused for the record check.",
    action: "rollback",
    button: "Restore Cedar service visits",
  },
  {
    stage: "restored",
    event: "restored",
    log: "Cedar service visits restored while bookings stayed paused.",
    title: "Original calendar restored",
    detail:
      "Cedar is still paused. Check the original visit, job and calendar event against each other and verify Maple’s request.",
    action: "verify",
    button: "Verify both offices",
  },
  {
    stage: "verified",
    event: "verified",
    log: "Cedar visit, job and event matched. Maple request preserved.",
    title: "Both offices verified",
    detail:
      "Cedar’s visit still matches the original job and event. Maple’s request is unchanged. Reopen Cedar to finish the drill.",
    action: "resume",
    button: "Resume Cedar bookings",
  },
  {
    stage: "resolved",
    event: "resolved",
    log: "Cedar bookings resumed. Alert resolved.",
    title: "Cedar bookings resumed",
    detail:
      "Cedar is back on Cedar service visits. The original visit is intact and Maple’s request still has no time reserved.",
  },
];

let current;
let busy = false;

// Show only a complete, consistent snapshot. A write must advance exactly one step.
function verify(data, previous) {
  const index = steps.findIndex((step) => step.stage === data.stage);
  const wrongCalendar = [
    "alert",
    "paused",
    "escalated",
    "acknowledged",
  ].includes(data.stage);
  const paused = !["ready", "alert", "resolved"].includes(data.stage);
  if (
    index < 0 ||
    Object.keys(data).length !== 7 ||
    typeof data.version !== "string" ||
    !uuid.test(data.version) ||
    (previous &&
      (data.version === previous.version || index !== previous.index + 1)) ||
    data.calendar !== (wrongCalendar ? "cedar-overflow" : "cedar-main") ||
    data.paused !== paused ||
    data.visit !== "matched" ||
    data.request !== "preserved" ||
    !Array.isArray(data.trail) ||
    data.trail.length !== index ||
    !data.trail.every((event, i) => event === steps[i + 1].event)
  )
    throw new Error("Unverified rehearsal");
  return { index, version: data.version };
}

function render(data, index) {
  const step = steps[index];
  by("progress").textContent = step.action
    ? `Step ${index + 1} of ${steps.length - 1}`
    : "Drill complete";
  by("title").textContent = step.title;
  by("detail").textContent = step.detail;
  by("next").textContent = step.button || "";
  by("next").hidden = !step.action;
  by("bookings").textContent = data.paused ? "Paused" : "Open";
  by("calendar").textContent =
    data.calendar === "cedar-main" ? "Cedar service visits" : "Cedar overflow";
  by("empty").hidden = index > 0;
  by("trail").replaceChildren(
    ...steps.slice(1, index + 1).map(({ log }) => {
      const item = document.createElement("li");
      item.textContent = log;
      return item;
    }),
  );
  by("step").hidden = by("records").hidden = by("support").hidden = false;
}

async function update(previous, moveFocus) {
  if (busy) return;
  busy = true;
  current = null;
  by("main").dataset.stage = "loading";
  by("next").disabled = by("refresh").disabled = true;
  by("step").hidden =
    by("problem").hidden =
    by("next").hidden =
    by("records").hidden =
    by("support").hidden =
      true;
  by("loading").textContent = previous
    ? "Checking the result…"
    : "Checking both offices…";
  try {
    const response = await fetch("/api/operations", {
      method: previous ? "POST" : "GET",
      ...(previous && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: steps[previous.index].action,
          version: previous.version,
        }),
      }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      redirect: "error",
    });
    if (response.status !== 200) throw new Error("No verified reply");
    const data = await response.json();
    const state = verify(data, previous);
    render(data, state.index);
    current = state;
    by("main").dataset.stage = data.stage;
  } catch {
    by("main").dataset.stage = "error";
    by("problem").hidden = false;
  } finally {
    busy = false;
    by("loading").textContent = "";
    by("refresh").disabled = false;
    by("next").disabled = by("next").hidden;
  }
  if (!current) by("error").focus();
  else if (moveFocus) by("title").focus();
}

by("next").onclick = () => {
  if (current && steps[current.index].action) update(current, true);
};
by("refresh").onclick = () => update(undefined, true);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update();
});
update();
