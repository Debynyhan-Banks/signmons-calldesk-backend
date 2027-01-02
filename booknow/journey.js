"use strict";

const by = (id) => document.getElementById(id);
const [, demo, company, service, view] = location.pathname.split("/");
const comparison = demo === "company-demo";
const maple = comparison && company === "maple-air";
const base = "/" + demo + "/" + company + "/";
const rule = comparison ? (maple ? "c" : "a") : service;
const perspective = comparison ? service : view;
const office = perspective === "office";
const requestOnly = rule === "c";
const zone = maple ? "America/Chicago" : "America/New_York";
const calendars = maple
  ? ["Maple service visits", "Maple overflow"]
  : ["Cedar service visits", "Cedar overflow"];
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const path = [
  "READY",
  "VERIFIED",
  ...(requestOnly ? ["REQUESTED", "APPROVED"] : []),
  "BOOKED",
  "CANCELLED",
];
const targets = {
  verify: "VERIFIED",
  request: "REQUESTED",
  approve: "APPROVED",
  confirm: "BOOKED",
  move: "BOOKED",
  cancel: "CANCELLED",
};
const conflicts = {
  INVALID_CODE: "That code didn’t match the sample.",
  PAUSED: "Online booking is paused. This attempt didn’t reserve a time.",
  REVIEW_CHANGED: "The approved service changed.",
  STALE: "This page is out of date.",
  UNAVAILABLE: "The crew is no longer available at this time.",
  SETUP_REQUIRED: "Approve this sample service in setup before trying it here.",
};
let saved;
let busy = false;

function check(ok) {
  if (!ok) throw new Error("Unverified test visit");
}

function match(row, expected) {
  check(
    Object.keys(row).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, val]) => row[key] === val),
  );
}

// The two sample businesses deliberately offer the same service. Do not
// display a substituted price, letterhead or notice from the other office.
function checkCompany({
  visit,
  color,
  exclusions,
  notice,
  state,
  reference,
  requestId,
}) {
  check(
    (maple || company === "cedar-air") &&
      visit.businessName === (maple ? "Maple Air" : "Cedar & Air") &&
      visit.serviceName === "Heating & cooling diagnostic" &&
      visit.feeCents === (maple ? 12500 : 9900) &&
      color === (maple ? "#92420e" : "#176650") &&
      exclusions ===
        (maple
          ? "Parts and repairs are extra."
          : "Repairs are quoted separately."),
  );
  if (state === "READY" || state === "VERIFIED") return check(notice === null);
  check(
    typeof notice === "string" &&
      notice.startsWith(visit.businessName + " · ") &&
      notice.includes(visit.serviceName) &&
      !(maple ? /cedar|\b44113\b|eastern/i : /maple|\b60601\b|central/i).test(
        notice,
      ),
  );
  const references = notice.match(/\b(?:RQ|BN)-[A-F0-9]{8}\b/g);
  check(references?.length === 1 && references[0] === (reference ?? requestId));
}

const nextTime = {
  start: "2027-01-19T14:30:00.000Z",
  end: "2027-01-19T15:30:00.000Z",
};

// A changed receipt must agree with the one alternate time, including its
// notification and reminder. A later refresh cannot return to the old date.
function checkMove(data, action) {
  const { move, state, visit, notice } = data;
  const { moved, alternative, reminder, officeVersion, calendarVersion } = move;
  check(
    comparison &&
      !maple &&
      Object.keys(move).length === 5 &&
      typeof moved === "boolean" &&
      (!moved || state === "BOOKED" || state === "CANCELLED") &&
      (moved || (!saved?.move?.moved && action !== "move")) &&
      typeof officeVersion === "string" &&
      uuid.test(officeVersion) &&
      (calendarVersion === null ||
        (typeof calendarVersion === "string" && uuid.test(calendarVersion))),
  );
  if (alternative !== null) {
    check(
      state === "BOOKED" &&
        !moved &&
        data.current &&
        !data.paused &&
        !data.bookingSuspended &&
        calendarVersion !== null,
    );
    match(alternative, nextTime);
  }
  if (state !== "BOOKED") return check(reminder === null);
  match(reminder, {
    channel: "email",
    due: new Date(Date.parse(visit.start) - 86400000).toISOString(),
    state: "SCHEDULED",
  });
  const date = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: zone,
  }).format(new Date(visit.start));
  check(
    notice.includes(date + " Eastern") &&
      notice.includes("$99 due at the visit."),
  );
}

// Check each office row against the actual terms and the saved reference.
function validate(data, action) {
  const {
    state,
    version,
    visit,
    reference,
    requestId,
    records,
    current,
    paused,
    available,
    color,
    exclusions,
  } = data;
  const confirmed = state === "BOOKED" || state === "CANCELLED";
  const calendar = Object.hasOwn(data, "calendarName");
  const recovery = Object.hasOwn(data, "bookingSuspended");
  const rescheduling = Object.hasOwn(data, "move");
  const requested =
    requestOnly && path.indexOf(state) >= path.indexOf("REQUESTED");
  check(
    Object.keys(data).length ===
      (office ? 12 : 11) +
        Number(calendar) +
        Number(recovery) +
        Number(comparison) +
        Number(rescheduling) &&
      Object.hasOwn(data, "notice") === comparison &&
      (!comparison || recovery) &&
      (!recovery ||
        (typeof data.bookingSuspended === "boolean" &&
          (!office || calendar) &&
          (!data.bookingSuspended ||
            (!available &&
              (!office || confirmed || data.calendarName === null))))) &&
      (!calendar ||
        (office &&
          (data.calendarName === null
            ? !confirmed && !available
            : calendars.includes(data.calendarName)))) &&
      data.rule === rule.toUpperCase() &&
      path.includes(state) &&
      typeof version === "string" &&
      uuid.test(version) &&
      typeof current === "boolean" &&
      typeof paused === "boolean" &&
      typeof available === "boolean" &&
      (!available || (!paused && current && state !== "BOOKED")) &&
      typeof color === "string" &&
      /^#[0-9a-f]{6}$/i.test(color) &&
      typeof exclusions === "string" &&
      exclusions.trim() &&
      (confirmed
        ? typeof reference === "string" && /^BN-[0-9A-F]{8}$/.test(reference)
        : reference === null) &&
      (requested
        ? typeof requestId === "string" && /^RQ-[0-9A-F]{8}$/.test(requestId)
        : requestId === null),
  );
  check(
    Object.keys(visit).length === 8 &&
      visit.company === company &&
      typeof visit.businessName === "string" &&
      visit.businessName.trim() &&
      typeof visit.serviceName === "string" &&
      visit.serviceName.trim() &&
      Number.isSafeInteger(visit.revision) &&
      visit.revision > 0 &&
      Number.isSafeInteger(visit.feeCents) &&
      visit.feeCents >= 0 &&
      visit.feeCents <= 999999 &&
      visit.timeZone === zone &&
      visit.start ===
        (maple
          ? "2027-01-21T15:30:00.000Z"
          : requestOnly
            ? "2027-01-21T14:30:00.000Z"
            : data.move?.moved
              ? nextTime.start
              : "2027-01-12T14:30:00.000Z") &&
      visit.end ===
        (maple
          ? "2027-01-21T17:00:00.000Z"
          : requestOnly
            ? "2027-01-21T15:45:00.000Z"
            : data.move?.moved
              ? nextTime.end
              : "2027-01-12T15:30:00.000Z"),
  );
  if (comparison) checkCompany(data);
  if (rescheduling) checkMove(data, action);
  if (saved) {
    match(
      visit,
      data.move?.moved ? { ...saved.visit, ...nextTime } : saved.visit,
    );
    check(
      color === saved.color &&
        rescheduling === Object.hasOwn(saved, "move") &&
        (data.move?.moved === saved.move?.moved || version !== saved.version) &&
        calendar === Object.hasOwn(saved, "calendarName") &&
        recovery === Object.hasOwn(saved, "bookingSuspended") &&
        (!saved.reference || data.calendarName === saved.calendarName) &&
        exclusions === saved.exclusions &&
        (!saved.requestId || requestId === saved.requestId) &&
        (!saved.reference || reference === saved.reference) &&
        path.indexOf(state) >= path.indexOf(saved.state),
    );
  }
  // Replayed actions can return a later result, including a cancellation.
  if (action)
    check(
      version !== saved.version &&
        path.indexOf(state) >= path.indexOf(targets[action]),
    );
  if (!office) return;
  if (!confirmed) return check(records === null);
  const { booking, job, event } = records;
  const { jobId } = job;
  const { eventId } = event;
  check(
    Object.keys(records).length === 3 &&
      typeof jobId === "string" &&
      uuid.test(jobId) &&
      typeof eventId === "string" &&
      uuid.test(eventId) &&
      (!saved?.records ||
        (saved.records.job.jobId === jobId &&
          saved.records.event.eventId === eventId)) &&
      jobId !== eventId,
  );
  match(booking, { ...visit, reference, state });
  match(job, { ...booking, jobId });
  match(event, { ...job, eventId });
}

function brand(color, name) {
  const [r, g, b] = color
    .slice(1)
    .match(/../g)
    .map((pair) => {
      const value = parseInt(pair, 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  const style = document.documentElement.style;
  style.setProperty("--brand", color);
  style.setProperty(
    "--on-brand",
    0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff",
  );
  by("brand").textContent = name;
  document.title = by("title").textContent + " | " + name;
}

function outcome({
  state,
  move,
  current,
  available,
  paused,
  calendarName,
  bookingSuspended,
}) {
  if (state === "CANCELLED")
    return [
      "Test visit canceled",
      available
        ? "The crew’s time is available again. No payment is due."
        : "The time is unavailable. No payment is due.",
    ];
  if (state === "BOOKED" && move?.moved)
    return [
      "New time confirmed",
      "The original time has been released. Your booking reference stays the same. No technician will be sent.",
    ];
  if (state === "BOOKED")
    return [
      "Test visit confirmed",
      "This visit is on the sample calendar. No technician will be sent.",
    ];
  if (!current)
    return [
      "Service changed",
      "These terms are out of date. No time is reserved.",
    ];
  if (
    office &&
    bookingSuspended &&
    !paused &&
    (!requestOnly || state === "APPROVED")
  )
    return [
      "Calendar disconnected",
      (requestOnly ? "The request is still approved. " : "") +
        "Reconnect in Calendar settings before confirming a time. No time is reserved.",
    ];
  if ((paused || bookingSuspended) && (!requestOnly || state === "APPROVED"))
    return [
      "Online booking paused",
      (requestOnly ? "The request is still approved. " : "") +
        "No time is reserved. Select Refresh later to check availability.",
    ];
  if (office && calendarName === null && (!requestOnly || state === "APPROVED"))
    return [
      "Calendar needed",
      "Choose a test calendar for Crew 1 before the homeowner can confirm a time.",
    ];
  if ((!requestOnly || state === "APPROVED") && !available)
    return [
      "Time unavailable",
      "No time is reserved. Select Refresh to check again.",
    ];
  if (office)
    return {
      READY: [
        "No booking yet",
        "Open Homeowner view to verify the sample phone.",
      ],
      VERIFIED: [
        "Phone verified",
        requestOnly
          ? "The homeowner can now send a request. No time is reserved."
          : "The homeowner has yet to confirm. No time is reserved.",
      ],
      REQUESTED: [
        "Request received",
        paused || bookingSuspended
          ? "Approval lets the homeowner review a time later. No time is reserved."
          : "After approval, we’ll check for a time the homeowner can review. No time is reserved.",
      ],
      APPROVED: [
        "Request approved",
        "Open Homeowner view for the final agreement. No time is reserved.",
      ],
    }[state];
  if (state === "READY")
    return [
      "Verify your phone",
      "Use the code below for the sample phone ending in 0142. No text will be sent.",
    ];
  if (state === "REQUESTED")
    return [
      "Request received",
      "No time is reserved. Open Office view to review the request.",
    ];
  if (state === "VERIFIED" && requestOnly)
    return [
      "Phone verified",
      "Send your request to the office for approval. No time is reserved.",
    ];
  return [
    requestOnly ? "Request approved" : "Phone verified",
    "No time is reserved. We’ll check availability again when you confirm.",
  ];
}

const money = (cents) =>
  (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 ? 2 : 0,
  });
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: zone,
  hour: "numeric",
  minute: "2-digit",
});
const interval = (visit) =>
  clock.format(new Date(visit.start)) +
  " – " +
  clock.format(new Date(visit.end)) +
  (maple ? " Central" : " Eastern");
const localDate = (iso, dateStyle = "full") =>
  new Date(iso).toLocaleDateString("en-US", { dateStyle, timeZone: zone });

function record(name, row, move) {
  const item = by("row").content.firstElementChild.cloneNode(true);
  item.querySelector("b").textContent = name;
  item.querySelector("strong").textContent = row.reference;
  item.querySelector("p").textContent =
    (move ? localDate(row.start, "medium") + " · " : "") +
    interval(row) +
    " · " +
    money(row.feeCents);
  item.querySelector("span").textContent =
    row.state === "BOOKED" ? "Booked" : "Canceled";
  return item;
}

// Keep the reference and local time legible as one unit on narrow screens.
function showNotice(notice) {
  const parts =
    notice?.split(
      /(\b(?:RQ|BN)-[A-F0-9]{8}\b|\d{1,2}:\d{2} [AP]M (?:Eastern|Central))/,
    ) ?? [];
  by("notice").replaceChildren(
    ...parts.map((text, index) => {
      if (index % 2 === 0) return text;
      const unit = document.createElement("span");
      unit.textContent = text;
      return unit;
    }),
  );
  by("noticePreview").hidden = !notice;
}

function showChange(data, review) {
  const { move, visit, state } = data;
  by("moveReview").hidden = !review;
  by("changeTime").hidden = review || office || !move?.alternative;
  by("cancel").hidden = review || office || state !== "BOOKED";
  by("moveUnavailable").hidden =
    !move || state !== "BOOKED" || move.moved || Boolean(move.alternative);
  by("status").hidden = by("message").hidden = review;
  by("receipt").hidden = review || !data.reference;
  showNotice(review ? null : data.notice);
  const reminder = move?.reminder;
  by("reminder").hidden = review || !reminder;
  by("reminderDue").textContent = reminder
    ? localDate(reminder.due) +
      " at " +
      clock.format(new Date(reminder.due)) +
      " Eastern"
    : "";
  if (!review) return;
  const format = (slot) => localDate(slot.start) + "\n" + interval(slot);
  by("currentTime").textContent = format(visit);
  by("newTime").textContent = format(move.alternative);
  by("moveAgreement").textContent =
    "I agree to the new time and the same " +
    money(visit.feeCents) +
    " fee due at the visit.";
}

function render(data) {
  const {
    state,
    visit,
    color,
    exclusions,
    available,
    paused,
    current,
    reference,
    requestId,
    records,
  } = data;
  const price = money(visit.feeCents);
  const suspended = paused || data.bookingSuspended;
  const timed =
    Boolean(reference) ||
    (current && available && (!requestOnly || state === "APPROVED"));
  brand(color, visit.businessName);
  by("method").textContent = requestOnly
    ? reference || state === "APPROVED"
      ? "Office approved"
      : "Office approval required"
    : state === "READY" && available
      ? "Book after phone verification"
      : "Direct booking";
  by("service").textContent = visit.serviceName;
  const minutes = (Date.parse(visit.end) - Date.parse(visit.start)) / 60000;
  by("duration").textContent = minutes + " minutes · One system";
  by("schedule").hidden = !timed;
  by("date").textContent = timed ? localDate(visit.start) : "";
  by("time").textContent = timed ? interval(visit) : "";
  by("due").textContent =
    state === "CANCELLED" ? "Original fee" : "Pay at visit";
  by("fee").textContent = price;
  by("exclusions").textContent = exclusions;
  by("source").hidden = !office;
  by("pauseControl").hidden = !office || comparison;
  by("destination").hidden = !office || !Object.hasOwn(data, "calendarName");
  by("calendarLabel").textContent = reference
    ? "Original calendar"
    : "Crew 1 calendar";
  by("calendarName").textContent =
    data.calendarName ??
    (data.bookingSuspended ? "Disconnected" : "None selected");
  by("connectionNote").hidden = !office || !data.bookingSuspended;
  by("connectionNote").textContent =
    office && data.bookingSuspended
      ? reference
        ? "Calendar disconnected. The original visit record is unchanged."
        : paused
          ? "Reconnect the calendar and resume office booking separately."
          : "New bookings are paused until the calendar is reconnected."
      : "";
  by("pauseControl").textContent = paused
    ? "Manage online booking (paused)"
    : "Manage online booking";
  by("pauseNote").hidden =
    !suspended ||
    !requestOnly ||
    !!reference ||
    state === "APPROVED" ||
    !current;
  by("status").setAttribute(
    "aria-describedby",
    by("pauseNote").hidden ? "message" : "message pauseNote",
  );
  const [title, message] = outcome(data);
  by("status").textContent = title;
  by("message").textContent = message;
  by("verification").hidden =
    office || !current || state !== "READY" || (!requestOnly && !available);
  by("request").hidden =
    office || !current || !requestOnly || state !== "VERIFIED";
  by("requestLine").hidden = !requestId;
  by("requestId").textContent = requestId ?? "";
  by("approve").hidden = !office || !current || state !== "REQUESTED";
  by("review").hidden =
    office || !timed || state !== (requestOnly ? "APPROVED" : "VERIFIED");
  by("agreement").textContent =
    "I agree to this time and the " + price + " fee due at the visit.";
  by("reference").textContent = reference ?? "";
  showChange(data, false);
  by("impact").textContent = suspended
    ? "You can’t undo this cancellation. Online booking is paused, so you can’t book another time now."
    : "The crew can give this time to someone else. You can’t undo this cancellation.";
  by("decision").hidden = true;
  by("records").hidden = !records;
  if (records)
    by("records")
      .querySelector("ul")
      .replaceChildren(
        record("Booking", records.booking, data.move),
        record("Job", records.job, data.move),
        record("Calendar event", records.event, data.move),
      );
  by("summary").hidden = false;
}

function codeError(show, move = false) {
  by(move ? "moveInvalid" : "invalid").hidden = !show;
  by(move ? "moveCode" : "code").setAttribute("aria-invalid", String(show));
}

function clearChange() {
  by("moveCode").value = "";
  by("moveAccepted").checked = false;
  by("confirmMove").disabled = true;
  codeError(false, true);
}

async function update(action, fields, focus = true) {
  if (busy || (action && !saved)) return;
  busy = true;
  by("main").setAttribute("aria-busy", "true");
  by("method").textContent = "";
  showNotice(null);
  by("error").hidden = by("summary").hidden = by("records").hidden = true;
  by("loading").hidden = false;
  by("accepted").checked = false;
  by("confirm").disabled = by("refresh").disabled = true;
  by("code").value = "";
  codeError(false);
  clearChange();
  let target;
  let warning =
    action === "move"
      ? "We couldn’t verify the time change. Don’t submit it again."
      : "We couldn’t verify the latest status.";
  let setup = false;
  try {
    const response = await fetch("/api" + location.pathname, {
      ...(action && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: saved.version, ...fields }),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (
      response.status === 409 &&
      typeof data.code === "string" &&
      Object.hasOwn(conflicts, data.code)
    ) {
      if (action === "move" && data.code === "PAUSED")
        warning = "Time changes are paused. This change wasn’t saved.";
      else if (comparison && data.code === "SETUP_REQUIRED")
        warning = "The office hasn’t approved this service.";
      else {
        warning = conflicts[data.code];
        setup = data.code === "SETUP_REQUIRED";
      }
    }
    check(response.status === 200);
    validate(data, action);
    render(data);
    saved = data;
    by("main").dataset.state = data.state;
    if (focus) target = by("status");
  } catch {
    by("main").dataset.state = "ERROR";
    by("setup").hidden = !setup;
    by("warning").textContent =
      warning +
      (setup
        ? ""
        : " Select Refresh to check the saved result before continuing.");
    target = by("error");
    target.hidden = false;
  } finally {
    by("refresh").disabled = false;
    by("loading").hidden = true;
    by("main").setAttribute("aria-busy", "false");
    busy = false;
  }
  target?.focus();
}

by("title").textContent = office ? "Office review" : "Your visit";
by("location").textContent = "Sample home · " + (maple ? "60601" : "44113");
if (comparison) {
  document.body.dataset.office = company;
} else {
  by("services").hidden = false;
  for (const id of ["a", "c"]) by(id).href = base + id + "/" + perspective;
  by(rule).setAttribute("aria-current", "page");
  by("setup").href = "/setup/cedar-air";
  by("pauseControl").href = "/day-demo/cedar-air/office";
}
if (office) by("calendarSetup").href = "/calendar-demo/" + company;
by("switch").href =
  base + (comparison ? "" : rule + "/") + (office ? "homeowner" : "office");
by("switch").textContent = office ? "Homeowner view" : "Office view";
by("refresh").onclick = () => update();
by("code").oninput = () => codeError(false);
by("verification").onsubmit = (event) => {
  event.preventDefault();
  if (by("verification").hidden) return;
  const code = by("code").value.trim();
  if (!/^[0-9]{6}$/.test(code)) {
    codeError(true);
    by("code").focus();
    return;
  }
  update("verify", { code });
};
by("request").onclick = () =>
  update("request", { revision: saved.visit.revision });
by("approve").onclick = () => update("approve", { requestId: saved.requestId });
by("accepted").onchange = () => {
  by("confirm").disabled = !by("accepted").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (!by("review").hidden && by("accepted").checked)
    update("confirm", { revision: saved.visit.revision, accepted: true });
};
by("changeTime").onclick = () => {
  if (busy || !saved?.move?.alternative || office) return;
  clearChange();
  showChange(saved, true);
  by("moveTitle").focus();
};
by("keepTime").onclick = () => {
  clearChange();
  showChange(saved, false);
  by("changeTime").focus();
};
by("moveCode").oninput = () => codeError(false, true);
by("moveAccepted").onchange = () => {
  by("confirmMove").disabled = !by("moveAccepted").checked;
};
by("moveReview").onsubmit = (event) => {
  event.preventDefault();
  if (
    busy ||
    by("moveReview").hidden ||
    !by("moveAccepted").checked ||
    !saved?.move?.alternative ||
    office
  )
    return;
  const code = by("moveCode").value.trim();
  if (!/^[0-9]{6}$/.test(code)) {
    codeError(true, true);
    by("moveCode").focus();
    return;
  }
  const { officeVersion, calendarVersion, alternative } = saved.move;
  update("move", {
    officeVersion,
    calendarVersion,
    reference: saved.reference,
    revision: saved.visit.revision,
    start: alternative.start,
    accepted: true,
    code,
  });
};
function decide(show) {
  by("decision").hidden = !show;
  by("changeTime").hidden = show || !saved.move?.alternative;
  by("cancel").hidden = show;
  by(show ? "keep" : "cancel").focus();
}
by("cancel").onclick = () => decide(true);
by("keep").onclick = () => decide(false);
by("confirmCancel").onclick = () =>
  update("cancel", { reference: saved.reference });
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update(null, null, false);
});
update(null, null, false);
