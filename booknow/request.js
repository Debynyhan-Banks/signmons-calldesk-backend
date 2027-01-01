"use strict";

const by = (id) => document.getElementById(id);
const save = by("save-rule");
const send = by("send-request");
const refresh = by("refresh");
const brands = { "cedar-air": "Cedar & Air", "maple-air": "Maple & Air" };
let merchant;
if (location.search || location.hash)
  history.replaceState({}, "", location.pathname);

async function api(path, body) {
  const response = await fetch("/api/requests" + path, {
    signal: AbortSignal.timeout(8000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) throw new Error("Preview unavailable");
  return response.json();
}

function record({ reference, zip }) {
  const item = document.createElement("li");
  const service = document.createElement("strong");
  const state = document.createElement("span");
  const id = document.createElement("small");
  service.textContent = "Seasonal tune-up · " + zip;
  state.textContent = "Awaiting review";
  id.textContent = reference;
  item.append(service, state, id);
  return item;
}

function render({ rule, requests }, intent, request) {
  const saved = rule?.service === "tuneup" && rule.rule === "C";
  save.textContent = saved ? "Rule saved" : "Save rule";
  save.disabled = saved;
  send.disabled = !saved;
  send.textContent = request
    ? "Replay same request"
    : intent
      ? "Retry same request"
      : "Send request";
  by("receipt").hidden = !request;
  by("prompt").hidden = !!request;
  by("simulation").hidden = !!request;
  by("reference").textContent = request?.reference ?? "";
  by("count").textContent = requests.length;
  by("requests").replaceChildren(...requests.map(record));
  by("feedback").textContent = request
    ? "Match the reference below. Replaying this request keeps the same record."
    : intent
      ? "No record found for this tab. Retry the same request to check again."
      : saved
        ? "Send a sample request to see it here. No calendar time will be held."
        : "Save the office rule to enable requests.";
}

// Only an explicit click can save or submit. Refresh and reload only read.
async function run(action) {
  save.disabled = send.disabled = refresh.disabled = true;
  by("message").textContent = "";
  by("feedback").textContent = "Checking the office inbox…";
  try {
    let office = await api("");
    // A different local fixture may have restarted on the same port.
    if (
      !Object.hasOwn(brands, office.merchant) ||
      (merchant && merchant !== office.merchant)
    )
      throw new Error("Reload the preview");
    merchant = office.merchant;
    by("merchant").textContent = brands[merchant];
    document.title = "Service requests | " + brands[merchant];
    const key = "booknow.request." + merchant;
    let intent = sessionStorage.getItem(key);
    if (action === "save") {
      await api("/rule", { service: "tuneup", rule: "C" });
    }
    if (action === "send") {
      // Persist before the write. A lost reply must never generate a new intent.
      intent ??= crypto.randomUUID();
      sessionStorage.setItem(key, intent);
      await api("", {
        intent,
        service: "tuneup",
        zip: "44113",
        source: "direct",
      });
    }
    if (action) office = await api("");
    if (office.merchant !== merchant) throw new Error("Reload the preview");
    const request = intent ? (await api("/status", { intent })).request : null;
    if (
      request &&
      (request.status !== "requested" ||
        !office.requests.some((row) => row.reference === request.reference))
    )
      throw new Error("Unverified receipt");
    render(office, intent, request);
    if (action === "save") send.focus();
    if (action === "send") {
      send.focus();
      by("receipt").scrollIntoView({ block: "nearest" });
    }
  } catch {
    by("receipt").hidden = true;
    by("reference").textContent = "";
    by("requests").replaceChildren();
    by("count").textContent = "";
    by("feedback").textContent = "";
    by("message").textContent =
      "We couldn’t verify the latest result. Choose Refresh in this tab to check without sending again.";
    by("message").scrollIntoView({ block: "nearest" });
  } finally {
    refresh.disabled = false;
  }
}

save.onclick = () => run("save");
send.onclick = () => run("send");
refresh.onclick = () => run();
run();
