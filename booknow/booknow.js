"use strict";
const app = document.querySelector("#app");
const office = location.pathname === "/office/cedar-air";
const api = "/api/cedar-air/";
const key = "booknow.cedar-air.v1";
const by = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const referral = params.get("source");
const source = ["google", "website"].includes(referral) ? referral : "direct";
if (location.search || location.hash)
  history.replaceState({}, "", location.pathname);
const paths = {
  diagnostic:
    '<path d="M13 5a5 5 0 0 0-6 6L2 16a3.5 3.5 0 0 0 5 5l5-5a6 6 0 0 0 7-7l-4 4-4-4 4-4Z" transform="translate(1 -1)"/>',
  tuneup:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  air: '<path d="M3 9h10a3.5 3.5 0 1 0-3.5-3.5M2 13h17a2.5 2.5 0 1 0-2.5-2.5M5 17h8a2.5 2.5 0 1 1-2.5 2.5"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h3m3 0h2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  money:
    '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20m-16 5h3"/>',
  user: '<circle cx="12" cy="7" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
};
const icon = (name) =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  paths[name] +
  "</svg>";
const descriptions = {
  diagnostic: "Find out why your system isn’t working.",
  tuneup: "Get your system ready for the season.",
  air: "Check airflow, filtration and humidity.",
};
const names = { google: "Google link", website: "Website", direct: "Direct" };
const fmt = (
  date,
  options = { weekday: "long", month: "long", day: "numeric" },
) =>
  new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
    ...options,
    timeZone: "America/New_York",
  });
const escapeText = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
let data,
  state,
  busy = false;
const service = (id) => data.services.find((s) => s.id === id);
const dayFor = (slot) =>
  data.days.find((d) => d.slots.some((s) => s.id === slot));
const fresh = () => ({
  step: 1,
  service: "diagnostic",
  zip: "",
  source,
  intent: crypto.randomUUID(),
});
const save = () => sessionStorage.setItem(key, JSON.stringify(state));
async function request(name, body) {
  const options = { signal: AbortSignal.timeout(10000) };
  if (body) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const res = await fetch(api + name, options);
  const obj = await res.json();
  if (!res.ok) throw new Error(obj.error);
  return obj;
}
function view(title, markup) {
  document.title = title + " | Cedar & Air";
  app.innerHTML = markup;
  const h = app.querySelector("h2");
  if (window.scrollY > 0) window.scrollTo(0, 0);
  if (h) {
    h.tabIndex = -1;
    h.focus({ preventScroll: true });
    const { top, bottom } = h.getBoundingClientRect();
    const { offsetTop, height } = window.visualViewport;
    if (top < offsetTop + 8 || bottom > offsetTop + height - 8)
      h.scrollIntoView({ block: "center" });
  }
}
function progress(step) {
  return (
    '<ol class="steps" aria-label="Booking progress">' +
    ["Service", "Time", "Review"]
      .map(
        (label, i) =>
          `<li class="${i + 1 < step ? "done" : ""}" ${i + 1 === step ? 'aria-current="step"' : ""}><span>${i + 1 < step ? icon("check") : i + 1}</span>${label}</li>`,
      )
      .join("") +
    "</ol>"
  );
}
const nextButton = (text, id = "continue", disabled = false) =>
  `<button class="primary" id="${id}" ${disabled ? "disabled" : ""}>${text}${icon("arrow")}</button>`;
const previous = () =>
  `<button class="link" id="back">${icon("back")}Back</button>`;
const feedback = '<p id="message" role="alert"></p>';
const status = '<p id="pending" role="status"></p>';
function waiting(message) {
  app.querySelectorAll("button").forEach((el) => (el.disabled = true));
  by("message").textContent = "";
  by("pending").textContent = message;
  by("pending").scrollIntoView({ block: "nearest" });
}
function showServices() {
  state.step = 1;
  save();
  view(
    "Step 1 of 3 · Service",
    progress(1) +
      `<h2>Choose a service</h2>
 <form id="services" novalidate><fieldset><legend class="sr">Choose a service</legend>
 ${data.services.map((s) => `<label class="service"><input type="radio" name="service" value="${s.id}" ${state.service === s.id ? "checked" : ""}><span class="tile">${icon(s.id)}</span><span class="description"><strong>${escapeText(s.name)}</strong><small>${descriptions[s.id]}</small></span><span class="price">$${s.price}<small>${s.duration} min</small></span><span class="radio"></span></label>`).join("")}
 </fieldset>
 <div class="row"><label for="zip">Service ZIP code</label><button type="button" class="link" id="example">Use demo ZIP 44113</button></div>
 <div class="zipbox">${icon("pin")}<input id="zip" type="text" autocomplete="off" inputmode="numeric" placeholder="5-digit ZIP code" maxlength="5" aria-describedby="message"></div>
 ${feedback}${nextButton("See available times")}</form>`,
  );
  const input = by("zip");
  input.value = state.zip;
  // The native radio is visually hidden. Keep its whole label in view.
  by("services").addEventListener("focusin", (e) =>
    e.target.closest(".service")?.scrollIntoView({ block: "nearest" }),
  );
  by("services").onchange = (e) => {
    if (e.target.name === "service") {
      state.service = e.target.value;
      save();
    }
  };
  input.oninput = () => {
    input.removeAttribute("aria-invalid");
    by("message").textContent = "";
  };
  by("example").onclick = () => {
    input.value = "44113";
    input.oninput();
    input.focus();
  };
  by("services").onsubmit = (e) => {
    e.preventDefault();
    const zip = input.value.trim();
    if (!data.zips.includes(zip)) {
      input.setAttribute("aria-invalid", "true");
      by("message").textContent = /^[0-9]{5}$/.test(zip)
        ? "This ZIP is outside our demo service area. Try 44113."
        : "Enter a five-digit ZIP code, such as 44113.";
      input.focus();
      by("message").scrollIntoView({ block: "nearest" });
      return;
    }
    state.zip = zip;
    showTimes();
  };
}
function showTimes(alert = "") {
  state.step = 2;
  const day =
    data.days.find((d) => d.date === state.date) ||
    data.days.find((d) => d.slots.some((s) => s.available)) ||
    data.days[0];
  state.date = day.date;
  if (!day.slots.some((s) => s.id === state.slot && s.available))
    state.slot = null;
  save();
  const selected = service(state.service);
  view(
    "Step 2 of 3 · Time",
    progress(2) +
      `<h2>Choose a time</h2><p class="lede">${escapeText(selected.name)} · $${selected.price} at visit</p>${feedback}
 <div class="row"><strong>${fmt(day.date, { month: "long", year: "numeric" })}</strong><small>Eastern time</small></div>
 <div class="dates">${data.days.map((d) => `<button data-date="${d.date}" aria-label="${fmt(d.date)}" aria-pressed="${state.date === d.date}">${fmt(d.date, { weekday: "short" })}<b>${fmt(d.date, { day: "numeric" })}</b></button>`).join("")}</div>
 <div class="row"><strong>Arrival time</strong><small>${selected.duration}-minute visit</small></div>
 <div class="times">${day.slots.map((s) => `<button data-slot="${s.id}" aria-pressed="${s.id === state.slot}" ${s.available ? "" : "disabled"}>${s.time}</button>`).join("")}</div>
 <div class="actions">${previous()}${nextButton("Review visit", "continue", !state.slot)}</div>`,
  );
  by("message").textContent =
    alert ||
    (!day.slots.some((s) => s.available)
      ? "This day is full. Choose another date."
      : "");
  app.querySelectorAll("[data-date]").forEach(
    (button) =>
      (button.onclick = () => {
        if (button.dataset.date === state.date) return;
        state.date = button.dataset.date;
        state.slot = null;
        const y = scrollY;
        showTimes();
        window.scrollTo(0, y);
        app.querySelector("[aria-pressed=true][data-date]").focus();
      }),
  );
  app.querySelectorAll("[data-slot]").forEach(
    (button) =>
      (button.onclick = () => {
        state.slot = button.dataset.slot;
        save();
        app
          .querySelectorAll("[data-slot]")
          .forEach((el) =>
            el.setAttribute("aria-pressed", String(el === button)),
          );
        by("continue").disabled = false;
        by("message").textContent = "";
      }),
  );
  by("back").onclick = showServices;
  by("continue").onclick = () => showReview();
}
function summary(s, date, time, zip, editable, cancelled = false) {
  const edit = (id, text) =>
    editable ? `<button class="link" id="${id}">${text}</button>` : "";
  return `<div class="summary">
 <div>${icon(s.id)}<div><strong>${escapeText(s.name)}</strong><small>${s.duration} minutes · Repairs quoted separately</small></div>${edit("edit-service", "Edit service")}</div>
 <div>${icon("calendar")}<div><strong>${fmt(date)}</strong><small>Arrival at ${time} Eastern</small></div>${edit("edit-time", "Edit time")}</div>
 <div>${icon("user")}<div><strong>Alex Morgan · ${zip}</strong><small>Sample household · Demo details only</small></div></div>
 <div>${icon("money")}<div><strong>${cancelled ? "Nothing due" : "Due at visit"}</strong><small>${cancelled ? "Visit cancelled" : "No payment today"}</small></div><b>$${cancelled ? 0 : s.price}</b></div></div>`;
}
function showReview() {
  const day = dayFor(state.slot);
  if (!day) return showTimes("That date has passed. Choose a new time.");
  const s = service(state.service);
  const time = day.slots.find((slot) => slot.id === state.slot).time;
  state.step = 3;
  save();
  view(
    "Step 3 of 3 · Review",
    progress(3) +
      `<h2>Review your visit</h2>${summary(s, day.date, time, state.zip, true)}
 <p class="note">This demo reserves a sample time only. No technician will be dispatched.</p>${feedback}${status}
 <div class="actions">${previous()}${nextButton("Confirm demo booking", "confirm")}</div>`,
  );
  by("edit-service").onclick = showServices;
  by("edit-time").onclick = by("back").onclick = () => showTimes();
  by("confirm").onclick = () => submit("bookings");
}
async function submit(action) {
  if (busy) return;
  busy = true;
  state.pending = action;
  save();
  const { intent, service, zip, slot, source, reference } = state;
  const payload =
    action === "cancel"
      ? { intent, reference }
      : { intent, service, zip, slot, source };
  waiting(action === "cancel" ? "Checking cancellation…" : "Checking booking…");
  try {
    const { booking } = await request(action, payload);
    if (
      !matchesVisit(booking) ||
      (action === "cancel" && booking.status !== "cancelled")
    )
      return uncertain(action);
    state.pending = null;
    state.reference = booking.reference;
    state.step = 4;
    save();
    receipt(booking);
  } catch (error) {
    if (
      action === "bookings" &&
      ["SLOT_TAKEN", "INVALID_SLOT"].includes(error.message)
    ) {
      state.pending = null;
      state.slot = null;
      state.step = 2;
      save();
      try {
        data = await request("availability");
        showTimes("This time is no longer available. Please choose another.");
      } catch {
        loadError();
      }
    } else if (
      error.message === "BOOKING_NOT_FOUND" ||
      error.message === "INTENT_CONFLICT"
    ) {
      resetMessage();
    } else {
      uncertain(action);
    }
  } finally {
    busy = false;
  }
}
function resetMessage() {
  view(
    "Check the office view",
    `<h2>Check the office view</h2><p class="lede">We couldn’t match a saved visit. Check the office list before starting over.</p><a href="/office/cedar-air">Office view</a><button class="primary" id="again">Start a new demo</button>`,
  );
  by("again").onclick = startAgain;
}
function uncertain(action, failedRead = false) {
  view(
    "Status unknown",
    `<h2>We couldn’t verify the ${action === "cancel" ? "cancellation" : "booking"}</h2><p>Checking status won’t book or cancel a visit.</p>${feedback}${status}${nextButton("Check status", "retry")}`,
  );
  if (failedRead) {
    by("message").textContent =
      "Status is still unknown. Check your connection before trying again.";
    by("message").scrollIntoView({ block: "nearest" });
  }
  by("retry").onclick = async () => {
    waiting("Checking status…");
    try {
      await recover();
    } catch {
      uncertain(action, true);
    }
  };
}
// Availability starts tomorrow. Today's visit still belongs to this tab.
// Match the saved Eastern date and hour without consulting the rolling list.
function matchesVisit(booking) {
  const slot = /^(\d{4}-\d{2}-\d{2})-(\d{2})$/.exec(state.slot);
  if (!slot || typeof booking?.reference !== "string") return false;
  const hour = Number(slot[2]);
  return (
    /^BN-[A-F0-9]{10}-\d{6,}$/.test(booking.reference) &&
    (!state.reference || booking.reference === state.reference) &&
    booking.service === state.service &&
    booking.zip === state.zip &&
    booking.price === service(state.service).price &&
    booking.source === state.source &&
    booking.date === slot[1] &&
    booking.time === `${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}` &&
    ["confirmed", "cancelled"].includes(booking.status)
  );
}
// A status check must never create a visit or complete a cancellation.
async function recover() {
  const { booking } = await request("status", { intent: state.intent });
  if (booking === null) return resetMessage();
  if (!matchesVisit(booking)) return uncertain(state.pending, true);
  const cancelPending = state.pending === "cancel";
  state.pending = null;
  state.step = 4;
  state.reference = booking.reference;
  save();
  receipt(booking);
  if (cancelPending && booking.status === "confirmed")
    by("message").textContent =
      "Your visit is still confirmed. Choose Cancel visit to try again.";
}
function receipt(record) {
  const cancelled = record.status === "cancelled";
  const heading = cancelled ? "Demo visit cancelled" : "Demo visit confirmed";
  view(
    heading,
    `<div class="outcome">${icon(cancelled ? "calendar" : "check")}<span>Demo only · <strong id="reference">${escapeText(record.reference)}</strong></span></div><h2>${heading}</h2>
 ${summary(service(record.service), record.date, record.time, record.zip, false, cancelled)}
 <p class="note">${cancelled ? "You released this time. No charge was made." : "No real appointment was made. You can find this reference in the office view."}</p>
 ${feedback}${status}<div id="controls" class="actions">${cancelled ? "" : '<button class="link" id="cancel">Cancel visit</button>'}${nextButton("Book another visit", "again")}</div>`,
  );
  by("again").onclick = startAgain;
  if (!cancelled)
    by("cancel").onclick = () => {
      by("controls").innerHTML =
        '<button class="link" id="keep">Keep visit</button><button class="primary" id="yes-cancel">Yes, cancel visit</button>';
      by("message").textContent =
        "Cancel this demo visit and release the time?";
      by("keep").focus();
      by("keep").onclick = () => {
        receipt(record);
        by("cancel").focus();
      };
      by("yes-cancel").onclick = () => submit("cancel");
    };
}
function startAgain() {
  sessionStorage.removeItem(key);
  location.replace("/book/cedar-air");
}
function loadError() {
  view(
    "Cannot load preview",
    '<h2>Can’t load the preview</h2><p>Check the local server and reload this page. Your selections will stay in this tab.</p><button class="primary" id="reload">Reload</button>',
  );
  by("reload").onclick = () => location.reload();
}
async function showOffice() {
  const { bookings } = await request("office");
  const active = bookings.filter((b) => b.status === "confirmed");
  view(
    "Office view",
    `<div class="row"><h2>Office view</h2><button id="reload" class="link">Refresh</button></div><p class="lede">Cedar &amp; Air · Cleveland · Eastern time</p>
 <div class="counts"><div><b>${active.length}</b>Confirmed</div><div><b>${active.filter((b) => b.source === "google").length}</b>Via Google link</div><div><b>${bookings.length - active.length}</b>Cancelled</div></div>
 <h3>Demo appointments</h3>
 ${
   bookings.length
     ? bookings
         .map(
           (
             b,
           ) => `<article><div class="row"><strong>${fmt(b.date, { weekday: "short", month: "short", day: "numeric" })} · ${b.time}</strong><b class="${b.status}">${b.status}</b></div>
 <strong>${escapeText(service(b.service).name)}</strong><small>Alex Morgan · ${b.zip} · $${b.price} ${b.status === "confirmed" ? "at visit" : "visit fee waived"}</small>
 <small>${escapeText(b.reference)} · ${names[b.source]}</small></article>`,
         )
         .join("")
     : '<p>No demo appointments yet. <a href="/book/cedar-air">Try a booking</a> to see it here.</p>'
 }
 <p class="note">Local examples only. Source labels are simulated. Restarting the preview clears this list.</p>`,
  );
  by("reload").onclick = () => location.reload();
}
async function start() {
  try {
    data = await request("availability");
    if (office) {
      by("toggle").href = "/book/cedar-air";
      by("toggle").textContent = "Booking page";
      document.body.classList.add("office");
      await showOffice();
      return;
    }
    try {
      state = JSON.parse(sessionStorage.getItem(key));
    } catch {
      state = null;
    }
    if (
      !state ||
      !service(state.service) ||
      !Object.hasOwn(names, state.source) ||
      !Number.isInteger(state.step) ||
      state.step < 1 ||
      state.step > 4 ||
      !crypto.randomUUID ||
      typeof state.intent !== "string" ||
      (state.step > 1 && !data.zips.includes(state.zip))
    )
      state = fresh();
    if (["bookings", "cancel"].includes(state.pending))
      return uncertain(state.pending);
    if (state.step === 4) return await recover();
    if (state.step === 3) return showReview();
    if (state.step === 2) return showTimes();
    showServices();
  } catch {
    loadError();
  }
}
start();
