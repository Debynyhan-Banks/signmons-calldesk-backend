"use strict";

const by = (id) => document.getElementById(id);
const office = location.pathname.endsWith("/office");
const url = "/day-demo/cedar-air/";
const sources = {
  phone: "Phone",
  website: "Website",
  google: "Google (sample)",
};
const day = "2027-01-28T";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const zone = "America/New_York";
const clock = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: zone,
});
const time = (stamp) => clock.format(new Date(stamp));
const interval = ({ start, end }) => time(start) + " – " + time(end);
const fee = ({ feeCents }) => "$" + feeCents / 100;
let saved;
let busy = false;

function check(ok) {
  if (!ok) throw new Error("Unverified day");
}

// Reconcile only the server-selected terms for this fictional Thursday.
// An inconsistent schedule must not offer a time or imply a booking.
function same(row, expected) {
  check(
    Object.keys(row).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) => row[key] === value),
  );
}

function validate(data, action) {
  const { version, state, reference, visit, visits, requests, paused, shared } =
    data;
  const booked = state === "BOOKED";
  const recovery = Object.hasOwn(data, "calendarState");
  check(
    Object.keys(data).length ===
      (office ? 7 : 4) +
        Number(shared === true) +
        Number(data.calendarSetup === true) +
        2 * Number(recovery) &&
      (!recovery ||
        (data.calendarSetup &&
          typeof data.calendarVersion === "string" &&
          uuid.test(data.calendarVersion) &&
          ["ready", "disconnected", "unselected"].includes(
            data.calendarState,
          ))) &&
      (!saved || recovery === Object.hasOwn(saved, "calendarState")) &&
      (data.calendarSetup === undefined ||
        (shared && data.calendarSetup === true)) &&
      (!saved || saved.calendarSetup === data.calendarSetup) &&
      (shared === undefined || (office && shared === true)) &&
      (!saved || shared === saved.shared) &&
      typeof version === "string" &&
      uuid.test(version) &&
      ["OPEN", "PAUSED", "BOOKED", "UNAVAILABLE"].includes(state) &&
      (booked
        ? typeof reference === "string" && /^BN-[0-9A-F]{8}$/.test(reference)
        : reference === null),
  );
  same(visit, {
    company: "cedar-air",
    businessName: "Cedar & Air",
    serviceName: "Heating & cooling diagnostic",
    revision: 2,
    feeCents: 9900,
    timeZone: zone,
    start: day + "14:30:00.000Z",
    end: day + "15:30:00.000Z",
  });
  if (saved?.reference) check(reference === saved.reference);
  if (action) {
    check(version !== saved.version);
    if (action === "confirm") check(booked);
    else
      check(paused === (action === "pause") && reference === saved.reference);
  }
  if (!office) return;
  check(
    typeof paused === "boolean" &&
      (booked || paused === (state === "PAUSED")) &&
      Array.isArray(visits) &&
      visits.length === (booked ? 2 : 1) &&
      Array.isArray(requests) &&
      requests.length === 1,
  );
  same(visits[0], {
    ...visit,
    customer: "Jordan M.",
    reference: "BN-A1000001",
    source: "phone",
    start: day + "13:00:00.000Z",
    end: day + "14:00:00.000Z",
  });
  if (booked) {
    check(reference !== visits[0].reference);
    same(visits[1], {
      ...visit,
      customer: "Alex R.",
      source: "google",
      reference,
    });
  }
  same(requests[0], {
    reference: "RQ-301",
    customer: "Sam T.",
    source: "website",
    serviceName: "Seasonal tune-up",
    feeCents: 12900,
    contact: "Maya Chen",
    due: day + "22:00:00.000Z",
  });
}

function details(card, row) {
  card.querySelector(".name").textContent = row.customer;
  card.querySelector(".amount").textContent = fee(row);
  card.querySelector(".service").textContent = row.serviceName;
  card.querySelector(".source").textContent =
    "Source · " + sources[row.source] + " · " + row.reference;
}

function appointment(row, index) {
  const card = by("appointment").content.firstElementChild.cloneNode(true);
  details(card, row);
  card.querySelector(".time").textContent = interval(row);
  card.querySelector(".tag").textContent = index ? "Booked" : "Next arrival";
  return card;
}

function showOffice({
  visits,
  requests,
  visit,
  state,
  paused,
  shared,
  calendarSetup,
  calendarState,
}) {
  by("visits").replaceChildren(...visits.map(appointment));
  by("bookedCount").textContent = visits.length + " booked";
  const [request] = requests;
  details(by("requests"), request);
  by("assignee").textContent = request.contact;
  by("deadline").textContent = "Today, " + time(request.due) + " Eastern";
  const blocked =
    calendarState === "disconnected"
      ? "Calendar disconnected"
      : calendarState === "unselected"
        ? "Calendar needed"
        : "";
  by("mode").textContent = paused ? "Paused" : blocked || "On";
  by("mode").classList.toggle("blocked", Boolean(blocked));
  by("toggle").classList.toggle("resume", paused);
  by("toggle").textContent = paused
    ? "Resume online booking"
    : "Pause online booking";
  by("journeys").hidden = !shared;
  if (calendarSetup) {
    by("switch").href = "/calendar-demo/cedar-air";
    by("switch").textContent = "Calendar settings";
    by("impact").textContent = paused
      ? "Both services are paused. Existing visits and requests stay in place."
      : "Pause to stop new bookings for both services. Existing visits and requests stay in place.";
    if (blocked) {
      by("toggle").textContent = paused
        ? "Clear office pause"
        : "Keep paused after setup";
      const step =
        calendarState === "disconnected"
          ? "Reconnect the calendar"
          : "Choose a calendar";
      by("impact").textContent =
        step +
        (paused
          ? " and clear the office pause to allow new bookings. Requests stay open."
          : " to allow new bookings. Requests stay open. Set an office pause to keep bookings off afterward.");
    }
  } else if (shared)
    by("impact").textContent = paused
      ? "This day and both services below are paused for new bookings. After you resume, customers must review the time and fee again."
      : "Stop direct bookings and confirmations of approved requests for this day and both services below. Existing visits and requests stay in place.";
  else
    by("impact").textContent = paused
      ? "Resume to allow new bookings on this sample day only."
      : "Pausing affects this sample day only. Existing visits and requests stay in place.";
  const [count, slot] = {
    OPEN: ["1 opening", interval(visit) + " · " + fee(visit) + " diagnostic"],
    PAUSED: ["Online booking paused", "No new online visits while paused."],
    UNAVAILABLE: [
      "Availability unknown",
      "Check crew availability before promising a time.",
    ],
    BOOKED: ["0 openings", "Today’s online time is booked."],
  }[state];
  by("count").textContent = calendarSetup ? "Crew 1" : count;
  by("slot").textContent = calendarSetup
    ? "Open a service above to check its visit and calendar."
    : slot;
  by("office").hidden = false;
}

function showHomeowner({ visit, state, reference }) {
  const [outcome, description] = {
    OPEN: [
      "One opening",
      "No time held. We’ll check availability again when you confirm.",
    ],
    PAUSED: [
      "Online booking paused",
      "The office has paused new bookings. Check again later.",
    ],
    UNAVAILABLE: [
      "Availability unknown",
      "We couldn’t check the crew’s availability. Select Refresh to check again.",
    ],
    BOOKED: ["Test visit confirmed", "Your sample visit is booked."],
  }[state];
  by("service").textContent = visit.serviceName;
  by("outcome").textContent = outcome;
  by("description").textContent = description;
  const show = state === "OPEN" || state === "BOOKED";
  by("detail").hidden = by("feeRow").hidden = !show;
  by("fee").textContent = show ? fee(visit) : "";
  by("time").textContent = show ? interval(visit) + " Eastern" : "";
  by("review").hidden = state !== "OPEN";
  by("receipt").hidden = state !== "BOOKED";
  by("reference").textContent = reference ?? "";
  by("summary").hidden = false;
}

const conflicts = {
  PAUSED: "The office paused online booking.",
  STALE: "The schedule has changed.",
  UNAVAILABLE: "We couldn’t verify availability.",
  REVIEW_CHANGED: "The service details have changed.",
};

async function update(action, focus = true) {
  if (busy || (action && !saved)) return;
  busy = true;
  by("main").setAttribute("aria-busy", "true");
  by("accepted").checked = false;
  by("confirm").disabled = by("refresh").disabled = true;
  by("result").hidden =
    by("error").hidden =
    by("office").hidden =
    by("summary").hidden =
      true;
  by("loading").hidden = false;
  let target;
  let warning = "We couldn’t verify the latest status.";
  try {
    const payload = action ? { action, version: saved.version } : null;
    if (action === "resume" && saved.calendarVersion)
      payload.calendarVersion = saved.calendarVersion;
    if (action === "confirm") {
      payload.accepted = true;
      payload.revision = saved.visit.revision;
    }
    const reply = await fetch("/api" + location.pathname, {
      ...(payload && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const data = await reply.json();
    if (
      reply.status === 409 &&
      typeof data.code === "string" &&
      Object.hasOwn(conflicts, data.code)
    )
      warning = conflicts[data.code];
    check(reply.status === 200);
    validate(data, action);
    saved = data;
    if (!data.calendarSetup) {
      by("switch").href = url + (office ? "homeowner" : "office");
      by("switch").textContent = office ? "Homeowner view" : "Office view";
    }
    if (office) showOffice(data);
    else showHomeowner(data);
    by("main").dataset.state = data.state;
    if (focus) {
      target = by("result");
      target.textContent =
        {
          pause:
            "Online booking paused. Existing visits and requests are unchanged.",
          resume:
            data.calendarState && data.calendarState !== "ready"
              ? "Office pause cleared. Booking is still paused until calendar setup is complete."
              : "Online booking resumed. Existing visits and requests are unchanged.",
          confirm: "Test visit confirmed. Your booking reference is below.",
        }[action] ?? "Showing the latest sample schedule.";
      target.hidden = false;
    }
  } catch {
    by("main").dataset.state = "ERROR";
    target = by("error");
    target.textContent =
      warning + " Select Refresh to check the saved result before continuing.";
    target.hidden = false;
  } finally {
    by("refresh").disabled = false;
    by("loading").hidden = true;
    by("main").setAttribute("aria-busy", "false");
    busy = false;
  }
  target?.focus();
}

by("title").textContent = office ? "Office day" : "Your visit";
document.title = by("title").textContent + " | Cedar & Air";
by("toggle").onclick = () => update(saved.paused ? "resume" : "pause");
by("refresh").onclick = () => update();
by("accepted").onchange = () => {
  by("confirm").disabled = !by("accepted").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (!office && saved?.state === "OPEN" && by("accepted").checked)
    update("confirm");
};
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update(null, false);
});
update(null, false);
