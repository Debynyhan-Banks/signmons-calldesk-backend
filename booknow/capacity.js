// Both proposals use the same sample day. Only the server can assign crew time.
const by = (id) => document.getElementById(id);
const choices = ["first", "second"];
const reasons = {
  PAUSED: "Online paused",
  OCCUPIED: "Time taken",
  BLOCKED: "Blocked",
  LIMIT: "Daily limit reached",
};
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "2-digit",
});
const time = (instant) => clock.format(instant).replace(/\s/g, "\u00a0");
const minutes = 60000;
let scenario = "overlap";
let current;
let busy = false;

async function request(body) {
  const response = await fetch("/api/capacity-demo/cedar-air/" + scenario, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  const data = await response.json();
  if (body) {
    const expected =
      response.status === 409
        ? [...Object.keys(reasons), "STALE", "CONFLICT"]
        : [body.action === "claim" ? "CLAIMED" : "UPDATED"];
    if (
      (response.status !== 200 && response.status !== 409) ||
      !expected.includes(data.code)
    )
      throw new Error();
    return data.code;
  }
  if (
    !response.ok ||
    data.scenario !== scenario ||
    typeof data.epoch !== "string" ||
    !data.epoch ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    typeof data.paused !== "boolean" ||
    typeof data.blocked !== "boolean" ||
    !(data.winner === null || choices.includes(data.winner)) ||
    !Array.isArray(data.choices) ||
    data.choices.length !== 2 ||
    data.choices.some(
      ({ id, source, start, end, reason }, index) =>
        id !== choices[index] ||
        source !== (index && scenario === "overlap" ? "phone" : "online") ||
        !(Date.parse(start) < Date.parse(end)) ||
        !(reason === null || Object.hasOwn(reasons, reason)),
    )
  )
    throw new Error();
  return {
    ...data,
    linked: response.headers.get("BookNow-Opening-Review") === "1",
  };
}

function drawVisit(choice) {
  const { id, source, start, end, reason } = choice;
  const won = current.winner === id;
  const until = time(Date.parse(end) + 30 * minutes);
  by("source-" + id).textContent =
    source === "online" ? "Online diagnostic" : "Phone visit";
  by("time-" + id).textContent =
    time(Date.parse(start)) + " – " + time(Date.parse(end));
  by("travel-" + id).textContent = "Travel until " + until;
  by("reason-" + id).textContent = won
    ? "Uses this time"
    : reason
      ? reasons[reason]
      : "Available";
  by(id).classList.toggle("won", won);
  by(id).disabled = won || Boolean(reason);
}

function drawTimeline(winner) {
  const agenda = by("timeline");
  agenda.replaceChildren();
  function row(time, label, style) {
    const item = document.createElement("li");
    const hour = document.createElement("span");
    hour.textContent = time;
    const title = document.createElement("strong");
    title.textContent = label;
    item.className = style;
    item.append(hour, title);
    agenda.append(item);
  }
  function period(later) {
    const noonVisit = winner?.id === "second" && scenario === "limit";
    if (!later && current.blocked) {
      row("10:00–10:30 AM", "Office block", "protected");
    } else if (winner && noonVisit === later) {
      const start = time(Date.parse(winner.start));
      const end = time(Date.parse(winner.end));
      row(
        start,
        (winner.source === "online" ? "Online diagnostic" : "Phone visit") +
          " until " +
          end,
        "used",
      );
      row(
        end,
        "Travel until " + time(Date.parse(winner.end) + 30 * minutes),
        "travel",
      );
    } else {
      row(later ? "12:00–1:30 PM" : "9:30–11:00 AM", "Unassigned", "free");
    }
  }
  row("8:00–9:30 AM", "Existing phone visit", "existing");
  period(false);
  row("11:00 AM–noon", "Dispatch", "protected");
  if (scenario === "limit") period(true);
}

function describeDay(winner, codes, action) {
  if (codes.includes("STALE"))
    return "The schedule changed. Review the updated day before trying again.";
  if (codes.includes("CONFLICT"))
    return "Block conflicts with an existing visit or its travel time. Nothing changed.";
  if (codes.includes("UPDATED")) {
    if (action === "pause" || action === "resume")
      return (
        (current.paused ? "Online paused." : "Online resumed.") +
        " Existing visits are unchanged."
      );
    if (action === "block" || action === "unblock")
      return (
        (current.blocked
          ? "Blocked from 10:00 to 10:30 AM."
          : "Office block removed.") + " Existing visits are unchanged."
      );
    if (action === "reset")
      return "Sample day restored. Try either visit or run both at once.";
  }
  if (winner) {
    const label =
      winner.source === "online" ? "online diagnostic" : "phone visit";
    const outcome =
      scenario === "overlap"
        ? "The other visit overlaps it."
        : "The daily online limit is one.";
    return (
      "The " +
      time(Date.parse(winner.start)) +
      " " +
      label +
      " took the opening. " +
      outcome
    );
  }
  if (current.paused)
    return "Online paused. Phone visits are still allowed where time permits.";
  if (current.blocked)
    return "Blocked from 10:00 to 10:30 AM. Existing visits are unchanged.";
  return "Select a visit to try it alone, or run both at once.";
}

function render(codes, action) {
  const { paused, blocked, winner } = current;
  const tuesday = scenario === "overlap";
  Object.assign(by("day").dataset, {
    scenario,
    paused,
    blocked,
    winner: winner ?? "",
  });
  by("date").textContent = tuesday
    ? "Tuesday, January 5, 2027"
    : "Wednesday, January 6, 2027";
  by("intro").textContent = tuesday
    ? "An online diagnostic and a phone visit need the same technician."
    : "Both times fit, but only one online visit is allowed for the day.";
  by("homeowner").hidden = !tuesday;
  by("visitRecords").hidden = !current.linked;
  by("resetHint").textContent = current.linked
    ? "Clear Tuesday’s test booking and crew changes. Keep the original phone visit."
    : "Restore this sample day and its original visits.";
  if (current.linked)
    by("intro").textContent +=
      " These controls test capacity only. Confirm in the homeowner view to create booking records.";
  current.choices.forEach(drawVisit);
  const selected = current.choices.find((item) => item.id === winner);
  drawTimeline(selected);
  by("status").textContent = describeDay(selected, codes, action);
  by("status").classList.toggle(
    "warning",
    codes.includes("STALE") || codes.includes("CONFLICT"),
  );
  by("runBoth").disabled =
    Boolean(winner) || current.choices.some(({ reason }) => reason);
  by("pause").textContent = paused ? "Resume online" : "Pause online";
  by("pauseHint").textContent = paused
    ? "Reopen eligible times for this day."
    : "Stop new online visits for this day. Keep existing visits.";
  by("block").textContent = blocked ? "Unblock time" : "Block time";
  by("blockHint").textContent = blocked
    ? "Remove the 10:00–10:30 AM block."
    : selected && (tuesday || winner === "first")
      ? "10:00–10:30 AM conflicts with a visit."
      : "Keep 10:00–10:30 AM free for the office.";
  by("day").hidden = false;
}

async function update(action, choice) {
  if (busy) return;
  busy = true;
  const trigger = document.activeElement;
  by("day").setAttribute("aria-busy", "true");
  by("error").hidden = true;
  by("loading").hidden = !by("day").hidden;
  for (const button of document.querySelectorAll("button"))
    button.disabled = true;
  for (const id of ["overlap", "limit"])
    by(id).setAttribute("aria-pressed", id === scenario);
  try {
    let codes = [];
    if (action) {
      const { epoch, revision } = current;
      if (action === "claim") {
        const attempts = (choice ? [choice] : choices).map((id) =>
          request({ action, choice: id, epoch }),
        );
        // Wait for both attempts before reading back. Never retry an unknown write.
        const results = await Promise.allSettled(attempts);
        if (results.some(({ status }) => status !== "fulfilled"))
          throw new Error();
        codes = results.map(({ value }) => value);
      } else codes = [await request({ action, epoch, revision })];
    }
    const state = await request();
    if (action && action !== "reset" && state.epoch !== current.epoch)
      codes.push("STALE");
    current = state;
    render(codes, action);
    for (const id of ["pause", "block", "reset"]) by(id).disabled = false;
  } catch {
    current = null;
    by("day").hidden = true;
    by("error").textContent = action
      ? "We couldn’t verify the change. Refresh to check the schedule before trying again."
      : "The schedule is unavailable. Refresh to try again.";
    by("error").hidden = false;
  } finally {
    busy = false;
    by("day").setAttribute("aria-busy", "false");
    by("loading").hidden = true;
    for (const id of ["overlap", "limit", "refresh"]) by(id).disabled = false;
  }
  if (!current) by("refresh").focus();
  else if (action) by("status").focus();
  else if (trigger?.tagName === "BUTTON") trigger.focus();
}

for (const id of ["overlap", "limit"])
  by(id).onclick = () => {
    scenario = id;
    by("day").hidden = true;
    update();
  };
for (const id of choices) by(id).onclick = () => update("claim", id);
by("runBoth").onclick = () => update("claim");
by("pause").onclick = () => update(current.paused ? "resume" : "pause");
by("block").onclick = () => update(current.blocked ? "unblock" : "block");
by("refresh").onclick = () => update();
by("reset").onclick = () => update("reset");
update();
