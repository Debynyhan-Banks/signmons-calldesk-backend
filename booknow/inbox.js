"use strict";

const by = (id) => document.getElementById(id);
const api = "/api/inbox-demo/cedar-air";
const statuses = {
  REQUESTED: "Requested",
  APPROVED: "Approved",
  BOOKED: "Booked",
};
const zone = "America/New_York";
const date = (stamp, style) =>
  new Date(stamp).toLocaleDateString("en-US", { timeZone: zone, ...style });
const time = (stamp) =>
  new Date(stamp).toLocaleTimeString("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  });
const due = (stamp) =>
  date(stamp, { weekday: "short", month: "short", day: "numeric" }) +
  " · " +
  time(stamp) +
  " Eastern";
const when = (offer) =>
  time(offer.start) + " – " + time(offer.end) + " Eastern";
let latest;
let reviewing;
let busy = false;

function check(ok) {
  if (!ok) throw new Error("Unverified inbox");
}

// This preview has two fixed, verified households and one proposed time.
// A response must match the sample and any previously reviewed offer.
function validate(data, body) {
  const { requests, available, serviceName } = data;
  check(
    Object.keys(data).length === 3 &&
      Array.isArray(requests) &&
      requests.length === 2 &&
      serviceName === "Seasonal tune-up",
  );
  const intents = new Set();
  requests.forEach((row, index) => {
    const { id, customer, received, status, reference, offer } = row;
    const previous = latest?.requests[index];
    check(
      Object.keys(row).length === 8 &&
        id === (index ? "RQ-102" : "RQ-101") &&
        customer === (index ? "Sam T." : "Alex R.") &&
        row.contact === "Maya Chen" &&
        received ===
          (index ? "2027-01-19T16:00:00.000Z" : "2027-01-19T15:00:00.000Z") &&
        row.due === "2027-01-20T22:00:00.000Z" &&
        typeof status === "string" &&
        Object.hasOwn(statuses, status),
    );
    if (status === "REQUESTED") check(offer === null && !previous?.offer);
    else {
      check(
        Object.keys(offer).length === 9 &&
          offer.company === "cedar-air" &&
          offer.businessName === "Cedar & Air" &&
          offer.serviceName === serviceName &&
          offer.start === "2027-01-21T14:30:00.000Z" &&
          offer.end === "2027-01-21T15:45:00.000Z" &&
          offer.feeCents === 12900 &&
          offer.timeZone === zone &&
          offer.revision === 2 &&
          typeof offer.intent === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            offer.intent,
          ) &&
          !intents.has(offer.intent) &&
          (!previous?.offer || previous.offer.intent === offer.intent),
      );
      intents.add(offer.intent);
    }
    if (status === "BOOKED")
      check(
        typeof reference === "string" && /^BN-[A-F0-9]{8}$/.test(reference),
      );
    else check(reference === null);
    if (previous?.reference) check(previous.reference === reference);
    if (id === body?.id)
      check(
        body.action === "confirm"
          ? status === "BOOKED" && offer.intent === body.offer.intent
          : status !== "REQUESTED",
      );
  });
  const booked = requests.filter((row) => row.status === "BOOKED").length;
  check(booked <= 1 && available === (booked === 0));
}

function heading(title, message, office) {
  by("role").textContent = office ? "Office demo" : "Customer demo";
  by("title").textContent = title;
  document.title = title + " | Cedar & Air";
  by("intro").textContent = message;
  by("main").dataset.view = office ? "office" : "customer";
}

function card(row, { available, serviceName }) {
  const { id, customer, status, offer, reference } = row;
  const item = by("request").content.firstElementChild.cloneNode(true);
  const find = (selector) => item.querySelector(selector);
  item.id = id;
  item.dataset.state = status;
  find("h2").id = id + "-name";
  find("h2").textContent = customer;
  item.setAttribute("aria-labelledby", find("h2").id);
  find(".status").textContent = statuses[status];
  find(".service").textContent = serviceName + " · " + id;
  find(".received").textContent = "Received " + due(row.received);
  find(".contact").textContent = row.contact;
  find(".deadline").textContent = due(row.due);
  const booked = status === "BOOKED";
  const waiting = status === "REQUESTED";
  const decision = find(".decision");
  const action = find("button");
  if (booked) {
    find(".decision strong").textContent = "Test visit · " + reference;
    find(".decision p").textContent =
      date(offer.start, { dateStyle: "medium" }) + " · " + when(offer);
    action.hidden = true;
  } else {
    if (available) {
      find(".decision strong").textContent = "No time held";
      find(".decision p").textContent = waiting
        ? "Review this verified request."
        : "Waiting for customer agreement.";
    } else {
      decision.classList.add("unavailable");
      find(".decision strong").textContent = "Time unavailable";
      find(".decision p").textContent =
        "Arrange another time with the customer.";
    }
    action.textContent = waiting ? "Approve request" : "Review offer";
    action.hidden = !waiting && !available;
    action.onclick = () => {
      if (waiting) update({ action: "approve", id });
      else customerView(row);
    };
  }
  decision.setAttribute(
    "aria-label",
    [
      customer,
      statuses[status],
      find(".decision strong").textContent,
      find(".decision p").textContent,
    ].join(" "),
  );
  decision.setAttribute("role", "group");
  return item;
}

function inbox() {
  const { requests, available } = latest;
  heading("Request inbox", "Approval doesn’t reserve a time.", true);
  by("requests").replaceChildren(...requests.map((row) => card(row, latest)));
  by("count").textContent =
    "2 requests · " + (available ? "0 booked" : "1 booked");
  by("summary").hidden = by("back").hidden = true;
  by("requests").hidden = by("refresh").hidden = false;
}

function customerView(row) {
  const { id, customer, offer, reference } = row;
  const booked = row.status === "BOOKED";
  reviewing = booked ? null : row;
  heading(
    booked ? "Test visit confirmed" : "Review your offer",
    customer + " · " + id,
    false,
  );
  by("requests").hidden = by("refresh").hidden = true;
  by("summary").hidden = by("back").hidden = false;
  by("count").textContent = "";
  by("service").textContent = offer.serviceName;
  by("date").textContent = date(offer.start, { dateStyle: "full" });
  by("time").textContent = when(offer);
  const fee = "$" + offer.feeCents / 100;
  by("fee").textContent = fee;
  by("next").textContent = booked ? "Your booking" : "No time held";
  by("review").hidden = booked;
  by("agree").checked = false;
  by("confirm").disabled = true;
  by("agreement").textContent =
    "I agree to this time and the " +
    fee +
    " fee due at the visit. Replacement parts and repairs cost extra.";
  by("receipt").hidden = !booked;
  by("reference").textContent = reference ?? "";
  by("back").onclick = () => update(null, id);
  if (!busy) by("title").focus();
}

async function send(body) {
  return fetch(api, {
    method: body ? "POST" : "GET",
    ...(body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
}

async function update(body, focusId = body?.id, focus = true) {
  if (busy) return;
  busy = true;
  reviewing = null;
  by("main").setAttribute("aria-busy", "true");
  by("agree").checked = false;
  by("confirm").disabled = true;
  by("requests").hidden =
    by("summary").hidden =
    by("actions").hidden =
    by("error").hidden =
      true;
  by("loading").hidden = false;
  let target = by("title");
  try {
    let reply = await send(body);
    const conflict =
      reply.status === 409 &&
      body?.action === "confirm" &&
      (await reply.json()).code === "OCCUPIED";
    // If another customer took the time, refresh both rows without replaying the write.
    if (conflict) reply = await send();
    check(reply.status === 200);
    const data = await reply.json();
    validate(data, conflict ? null : body);
    const row = data.requests.find((entry) => entry.id === focusId);
    if (conflict) check(!data.available && row.status === "APPROVED");
    latest = data;
    if (body?.action === "confirm" && !conflict) customerView(row);
    else {
      inbox();
      if (row) target = by(row.id).querySelector(".decision");
    }
  } catch {
    heading("Request inbox", "Check the latest status.", true);
    by("back").hidden = true;
    by("count").textContent = "";
    by("refresh").hidden = by("error").hidden = false;
    target = by("error");
  } finally {
    by("loading").hidden = true;
    by("actions").hidden = false;
    by("main").setAttribute("aria-busy", "false");
    busy = false;
  }
  if (focus || target === by("error")) target.focus();
}

by("agree").onchange = () => {
  by("confirm").disabled = !reviewing || !by("agree").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (reviewing && by("agree").checked)
    update({
      action: "confirm",
      id: reviewing.id,
      offer: reviewing.offer,
      agreed: true,
    });
};
by("refresh").onclick = () => update();
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update();
});
update(null, null, false);
