"use strict";

const by = (id) => document.getElementById(id);
const company = location.pathname.split("/").at(-1);
const office = company.split("-")[0];
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let saved;
let busy = false;

function check(ok) {
  if (!ok) throw new Error("Unverified calendar settings");
}

function label(value) {
  return typeof value === "string" && value.trim() && value.length <= 100;
}

// Never display an unrelated office or claim a save based on a partial reply.
// The server supplies the trusted office, owner and calendar choices.
function validate(data, requested) {
  const { businessName, connection, owner, calendars, calendarId, version } =
    data;
  check(
    ["cedar-air", "maple-air"].includes(company) &&
      data.company === company &&
      Object.keys(data).length === 8 &&
      data.crew === "Crew 1" &&
      [businessName, connection, owner].every(label) &&
      typeof version === "string" &&
      uuid.test(version) &&
      Array.isArray(calendars) &&
      calendars.length === 2 &&
      calendars.every(
        ({ id, name }, i) =>
          Object.keys(calendars[i]).length === 2 &&
          id === office + (i ? "-overflow" : "-main") &&
          label(name),
      ) &&
      calendars[0].name !== calendars[1].name &&
      (calendarId === null || calendars.some((item) => item.id === calendarId)),
  );
  if (requested)
    check(
      calendarId === requested &&
        version !== saved.version &&
        ["businessName", "connection", "owner"].every(
          (key) => data[key] === saved[key],
        ) &&
        calendars.every(
          ({ id, name }, i) =>
            id === saved.calendars[i].id && name === saved.calendars[i].name,
        ),
    );
}

function selection() {
  return by("form").elements.calendarId.value;
}

function reviewLinks(visible) {
  by("review").hidden = !visible;
  for (const view of ["homeowner", "office"]) {
    if (visible) by(view).href = "/journey-demo/" + company + "/a/" + view;
    else by(view).removeAttribute("href");
  }
}

function showChoice() {
  const selected = saved.calendars.find((item) => item.id === selection());
  const dirty = selected && selected.id !== saved.calendarId;
  by("main").dataset.state = dirty
    ? "DIRTY"
    : saved.calendarId
      ? "SAVED"
      : "EMPTY";
  by("save").disabled = !dirty;
  reviewLinks(saved.calendarId && !dirty && company === "cedar-air");
  by("status").textContent = dirty
    ? selected.name + " is selected. Save to apply this change."
    : saved.calendarId
      ? "Saved " + selected.name + " for " + saved.crew + "."
      : "Choose a calendar, then save your selection.";
}

function render(data) {
  saved = data;
  document.body.dataset.office = company;
  document.title = "Crew calendar | " + data.businessName;
  by("brand").textContent = data.businessName;
  for (const key of ["owner", "connection", "crew"])
    by(key).textContent = data[key];
  by("assignment").hidden = false;
  by("effect").textContent =
    company === "cedar-air"
      ? "New diagnostic and tune-up bookings use the saved calendar. Existing visits stay on their original calendar."
      : "Choose a sample calendar for this crew. This office can test settings only. Booking is unavailable.";
  by("current").textContent =
    data.calendars.find((item) => item.id === data.calendarId)?.name ??
    "No calendar selected";
  by("options").replaceChildren(
    ...data.calendars.map(({ id, name }) => {
      const row = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.id = "calendar-" + id.slice(office.length + 1);
      radio.name = "calendarId";
      radio.value = id;
      radio.checked = id === data.calendarId;
      row.append(radio, name);
      return row;
    }),
  );
  showChoice();
  by("summary").hidden = false;
}

async function update(requested, focus = true) {
  if (busy) return;
  busy = true;
  by("main").setAttribute("aria-busy", "true");
  by("summary").hidden = by("error").hidden = true;
  reviewLinks(false);
  by("refresh").disabled = by("save").disabled = true;
  by("loading").textContent = requested
    ? "Saving calendar…"
    : "Checking calendar settings…";
  by("loading").hidden = false;
  let target = by("status");
  let warning = requested
    ? "We couldn’t verify the save. Select Refresh to check the saved calendar before trying again."
    : "We couldn’t verify this office’s calendar settings. Select Refresh to check again.";
  try {
    const response = await fetch("/api" + location.pathname, {
      ...(requested && {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: saved.version, calendarId: requested }),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (response.status === 409 && data.code === "STALE") {
      warning =
        "The saved calendar changed. Your selection wasn’t saved. Select Refresh to review the latest settings.";
    } else if (response.status === 403 || response.status === 404) {
      warning =
        "This calendar is unavailable to this office. Ask an owner or admin to check access, then select Refresh.";
    }
    check(response.status === 200);
    validate(data, requested);
    render(data);
  } catch {
    saved = null;
    by("main").dataset.state = "ERROR";
    by("brand").textContent = "BookNow";
    document.title = "Crew calendar | BookNow";
    by("assignment").hidden = true;
    by("options").replaceChildren();
    for (const key of ["current", "owner", "connection", "crew", "status"])
      by(key).textContent = "";
    target = by("error");
    target.textContent = warning;
    target.hidden = false;
  } finally {
    by("loading").hidden = true;
    by("refresh").disabled = false;
    by("main").setAttribute("aria-busy", "false");
    busy = false;
  }
  if (focus) target.focus();
}

by("form").addEventListener("change", () => {
  if (saved && !busy) showChoice();
});
by("form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!saved || busy || by("save").disabled) return;
  const id = selection();
  if (id !== saved.calendarId && saved.calendars.some((item) => item.id === id))
    update(id);
});
by("refresh").addEventListener("click", () => update());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update(null, false);
});
update(null, false);
