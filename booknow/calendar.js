"use strict";

const by = (id) => document.getElementById(id);
const company = location.pathname.split("/").at(-1);
const office = company.split("-")[0];
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let saved;
let recovery;
let comparison;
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
  const hasConnection = Object.hasOwn(data, "connected");
  const paired = Object.hasOwn(data, "officeVersion");
  check(
    ["cedar-air", "maple-air"].includes(company) &&
      data.company === company &&
      Object.keys(data).length ===
        8 + Number(hasConnection) + 2 * Number(paired) &&
      (comparison === undefined || paired === comparison) &&
      (!paired ||
        (hasConnection &&
          typeof data.paused === "boolean" &&
          typeof data.officeVersion === "string" &&
          uuid.test(data.officeVersion) &&
          businessName ===
            (office === "cedar" ? "Cedar & Air" : "Maple Air"))) &&
      (recovery === undefined || recovery === hasConnection) &&
      (!hasConnection ||
        (typeof data.connected === "boolean" &&
          (data.connected || calendarId !== null))) &&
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
  if (requested) {
    const disconnect = requested.action === "disconnect";
    const toggle = Object.hasOwn(requested, "officeVersion");
    check(
      calendarId ===
        (disconnect || toggle ? saved.calendarId : requested.calendarId) &&
        (toggle
          ? paired &&
            data.connected === saved.connected &&
            data.paused === (requested.action === "pause") &&
            data.officeVersion !== saved.officeVersion &&
            version === saved.version
          : (!hasConnection || data.connected === !disconnect) &&
            version !== saved.version) &&
        ["businessName", "connection", "owner"].every(
          (key) => data[key] === saved[key],
        ) &&
        calendars.every(
          ({ id, name }, i) =>
            id === saved.calendars[i].id && name === saved.calendars[i].name,
        ),
    );
  }
  recovery = hasConnection;
  comparison = paired;
}

function selection() {
  return by("form").elements.calendarId.value;
}

function reviewLinks(visible) {
  by("review").hidden = !visible;
  for (const view of ["homeowner", "office"]) {
    if (visible)
      by(view).href = comparison
        ? "/company-demo/" + company + "/" + view
        : "/journey-demo/" + company + "/a/" + view;
    else by(view).removeAttribute("href");
  }
}

function showChoice() {
  const selected = saved.calendars.find((item) => item.id === selection());
  const offline = saved.connected === false;
  const dirty = selected && (offline || selected.id !== saved.calendarId);
  const currentState = saved.calendarId ? "SAVED" : "EMPTY";
  by("main").dataset.state = dirty
    ? "DIRTY"
    : offline
      ? "DISCONNECTED"
      : currentState;
  by("disconnect").hidden = !saved.connected || !saved.calendarId;
  by("disconnect").disabled = Boolean(dirty);
  by("impact").hidden = !offline && by("disconnect").hidden;
  by("save").disabled = !dirty;
  by("officeToggle").disabled = Boolean(dirty);
  reviewLinks(
    saved.calendarId && !dirty && (comparison || company === "cedar-air"),
  );
  if (offline) {
    by("status").textContent = selected
      ? "BookNow will verify access to " + selected.name + "."
      : "Choose a calendar to check its owner and access.";
    return;
  }
  by("status").textContent = dirty
    ? selected.name + " is selected. Save to apply this change."
    : saved.calendarId
      ? "Saved " + selected.name + " for " + saved.crew + "."
      : "Choose a calendar, then save your selection.";
}

function render(data, action) {
  saved = data;
  const offline = data.connected === false;
  const cedar = company === "cedar-air";
  document.body.dataset.office = company;
  document.title = "Crew calendar | " + data.businessName;
  by("brand").textContent = data.businessName;
  for (const key of ["owner", "connection", "crew"])
    by(key).textContent = data[key];
  by("assignment").hidden = false;
  by("summary").classList.toggle("offline", offline);
  by("connectionState").hidden = !recovery;
  by("connectionState").textContent = recovery
    ? offline
      ? "Disconnected"
      : "Connected"
    : "";
  by("calendarLabel").textContent = offline
    ? "Previous calendar"
    : "Saved calendar";
  by("mark").setAttribute("d", offline ? "M8 15h8" : "M8 15l3 3 5-5");
  if (offline) by("choice").setAttribute("aria-describedby", "impact");
  else by("choice").removeAttribute("aria-describedby");
  by("choice").textContent = offline
    ? "Reconnect a calendar"
    : "Choose a calendar";
  by("save").textContent = offline ? "Check and reconnect" : "Save calendar";
  by("officeControl").hidden = !comparison;
  if (comparison) {
    const request = cedar ? "" : " You can still receive requests.";
    by("impact").textContent =
      (offline
        ? "New bookings are paused."
        : "A disconnect stops new bookings.") + request;
    by("effect").textContent =
      "Only new visits use this calendar. Existing visits stay in place." +
      (offline ? " Reconnecting preserves any office pause." : "");
    by("officeStatus").textContent = data.paused
      ? "Office pause is on"
      : "Office pause is off";
    by("officeToggle").textContent = offline
      ? data.paused
        ? "Clear office pause"
        : "Keep paused after setup"
      : data.paused
        ? "Resume online booking"
        : "Pause online booking";
  } else if (cedar) {
    by("impact").textContent = offline
      ? "New bookings are paused. Customers can still request tune-ups. Existing visits stay on their original calendar."
      : "A disconnect pauses new bookings. Customers can still request tune-ups. Existing visits stay in place.";
    by("effect").textContent = offline
      ? "Choose the calendar for new visits. Reconnecting leaves any office pause in place."
      : "New diagnostic and tune-up bookings use the saved calendar. Existing visits stay on their original calendar.";
  } else {
    by("impact").textContent = offline
      ? "The previous calendar is unavailable. Choose one to reconnect."
      : "Test what happens when this office loses calendar access.";
    by("effect").textContent =
      "Choose a sample calendar for this crew. This office can test settings only. Booking is unavailable.";
  }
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
      radio.checked = !offline && id === data.calendarId;
      row.append(radio, name);
      return row;
    }),
  );
  showChoice();
  if (action === "pause" || action === "resume")
    by("status").textContent = data.paused
      ? "Office pause saved. Existing visits stay in place."
      : offline
        ? "Office pause cleared. The calendar is still disconnected."
        : "Online booking resumed.";
  if (action === "reconnect")
    by("status").textContent =
      "Reconnected " + by("current").textContent + " for " + saved.crew + ".";
  by("summary").hidden = false;
}

async function update(requested, focus = true) {
  if (busy) return;
  busy = true;
  by("main").setAttribute("aria-busy", "true");
  by("summary").hidden = by("error").hidden = true;
  reviewLinks(false);
  by("refresh").disabled = by("save").disabled = true;
  const action = requested?.action;
  const loading = requested
    ? "Saving calendar…"
    : "Checking calendar settings…";
  by("loading").textContent =
    {
      disconnect: "Simulating a disconnect…",
      pause: "Pausing online booking…",
      resume: "Checking office and calendar settings…",
      reconnect: "Checking calendar access…",
    }[action] ?? loading;
  by("loading").hidden = false;
  let target = by("status");
  let warning = requested?.officeVersion
    ? "We couldn’t verify the office pause. Select Refresh to check the saved status."
    : action
      ? "We couldn’t verify the connection. Select Refresh to check its status before trying again."
      : requested
        ? "We couldn’t verify the save. Select Refresh to check the saved calendar before trying again."
        : "We couldn’t verify this office’s calendar settings. Select Refresh to check again.";
  try {
    const response = await fetch("/api" + location.pathname, {
      ...(requested && {
        method: action ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: saved.version, ...requested }),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (response.status === 409 && data.code === "STALE") {
      warning = comparison
        ? "The office or calendar changed. Select Refresh to check both before trying again."
        : recovery
          ? "Calendar settings changed. Select Refresh to review the connection before trying again."
          : "The saved calendar changed. Your selection wasn’t saved. Select Refresh to review the latest settings.";
    } else if (response.status === 403 || response.status === 404) {
      warning =
        "This calendar is unavailable to this office. Ask an owner or admin to check access, then select Refresh.";
    }
    check(response.status === 200);
    validate(data, requested);
    render(data, action);
    if (data.connected === false && !requested?.officeVersion)
      target = by("choice");
  } catch {
    saved = null;
    by("main").dataset.state = "ERROR";
    by("brand").textContent = "BookNow";
    document.title = "Crew calendar | BookNow";
    by("assignment").hidden = true;
    by("options").replaceChildren();
    for (const key of [
      "current",
      "owner",
      "connection",
      "crew",
      "status",
      "connectionState",
      "officeStatus",
      "impact",
    ])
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
  const calendarId = selection();
  if (!saved.calendars.some((item) => item.id === calendarId)) return;
  if (saved.connected === false) update({ action: "reconnect", calendarId });
  else if (calendarId !== saved.calendarId) update({ calendarId });
});
by("officeToggle").addEventListener("click", () => {
  if (comparison && saved && !by("officeToggle").disabled)
    update({
      action: saved.paused ? "resume" : "pause",
      officeVersion: saved.officeVersion,
    });
});
by("disconnect").addEventListener("click", () => {
  if (saved?.connected && saved.calendarId && !by("disconnect").disabled)
    update({ action: "disconnect" });
});
by("refresh").addEventListener("click", () => update());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update(null, false);
});
update(null, false);
