"use strict";

const by = (id) => document.getElementById(id);
const company = location.pathname.split("/").at(-1);
const preview = by("preview");
const acknowledge = by("acknowledged");
const ruleOwner = { A: "calendarOwner", C: "requestContact" };
const zones = by("timeZone");
const trade = by("tradeId");
const template = by("templateId");
const api = "/api/setup/" + company;
let trades;
let state;

// Only show a service from the selected trade. A missing pair cannot
// silently become the first option of either dropdown on a later visit.
function findTemplate(tradeId, templateId) {
  return trades
    .find((item) => item.id === tradeId)
    ?.templates.find((item) => item.id === templateId);
}

function listTemplates(id) {
  const current = trades.find((item) => item.id === trade.value);
  if (!current) throw new Error("catalog");
  const prompt = new Option("Choose a service", "");
  prompt.disabled = true;
  template.replaceChildren(
    prompt,
    ...current.templates.map((item) => new Option(item.name, item.id)),
  );
  template.value = id;
}

async function loadCatalog(signal) {
  const response = await fetch(api + "/catalog", { signal });
  if ([403, 404].includes(response.status)) throw new Error("access");
  if (!response.ok) throw new Error("catalog");
  const { trades: items } = await response.json();
  const text = (s) => typeof s === "string" && s.trim();
  const unique = (list) =>
    Array.isArray(list) &&
    list.length &&
    list.every((item) => text(item.id)) &&
    new Set(list.map((item) => item.id)).size === list.length;
  if (
    !unique(items) ||
    !items.every(
      (item) =>
        text(item.label) &&
        unique(item.templates) &&
        item.templates.every(
          (service) =>
            text(service.name) &&
            text(service.description) &&
            text(service.exclusions) &&
            Number.isInteger(service.durationMinutes) &&
            service.durationMinutes >= 15 &&
            service.durationMinutes <= 480 &&
            service.durationMinutes % 15 === 0 &&
            service.exclusions.length <= 160,
        ),
    )
  )
    throw new Error("catalog");
  trades = items;
}

function changeService() {
  const service = findTemplate(trade.value, template.value);
  by("durationMinutes").value = service?.durationMinutes ?? "";
  by("exclusions").value = service?.exclusions ?? "";
  by("fee").value = "";
  for (const id of ["pay", "review"]) by(id).checked = false;
  for (const id of Object.values(ruleOwner)) by(id).value = "";
}

function readDraft() {
  const rule = by("editor").elements.rule.value || null;
  return {
    businessName: by("businessName").value.trim(),
    color: by("color").value,
    zip: by("zip").value,
    timeZone: zones.value,
    tradeId: trade.value,
    templateId: template.value,
    feeCents: Math.round(by("fee").valueAsNumber * 100),
    durationMinutes: by("durationMinutes").valueAsNumber,
    exclusions: by("exclusions")
      .value.replace(/[\r\n]+/g, " ")
      .trim(),
    rule,
    calendarOwner: rule === "A" ? by("calendarOwner").value || null : null,
    requestContact: rule === "C" ? by("requestContact").value || null : null,
  };
}

function fill(draft) {
  if (!findTemplate(draft.tradeId, draft.templateId))
    throw new Error("catalog");
  trade.replaceChildren(
    ...trades.map((item) => new Option(item.label, item.id)),
  );
  trade.value = draft.tradeId;
  listTemplates(draft.templateId);
  for (const id of [
    "businessName",
    "color",
    "zip",
    "timeZone",
    "durationMinutes",
    "exclusions",
    ...Object.values(ruleOwner),
  ]) {
    by(id).value = draft[id] ?? "";
  }
  by("fee").value = (draft.feeCents / 100).toFixed(2);
  by("pay").checked = draft.rule === "A";
  by("review").checked = draft.rule === "C";
}

// Keep the wordmark readable even when a company picks a very light color.
function foreground(hex) {
  const [r, g, b] = hex.match(/../g).map((pair) => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}

function paint(draft, service) {
  by("hex").textContent = draft.color.toUpperCase();
  preview.hidden = !service;
  by("previewEmpty").hidden = !!service;
  by("showPreview").disabled = !service;
  by("previewTrade").textContent = trade.selectedOptions[0].textContent;
  by("previewService").textContent = service?.name ?? "";
  by("previewDescription").textContent = service?.description ?? "";
  if (!service) return;
  preview.style.setProperty("--brand", draft.color);
  preview.style.setProperty("--on-brand", foreground(draft.color.slice(1)));
  by("previewName").textContent = draft.businessName || "Your business";
  by("previewZip").textContent = by("zip").validity.valid
    ? draft.zip
    : "ZIP pending";
  by("previewZone").textContent = zones.selectedOptions[0].textContent;
  by("previewFee").textContent = by("fee").validity.valid
    ? new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: draft.feeCents % 100 ? 2 : 0,
      }).format(draft.feeCents / 100)
    : "Fee pending";
  by("previewDuration").textContent = by("durationMinutes").validity.valid
    ? draft.durationMinutes + " min"
    : "Time pending";
  by("previewExclusions").textContent =
    draft.exclusions || "Exclusions pending";
  const [title, detail, action] =
    draft.rule === "A"
      ? [
          "Pay at visit",
          "Verify your phone to book a time. Pay at your visit.",
          "See available times",
        ]
      : draft.rule === "C"
        ? [
            "Office review",
            "Verify your phone to request a visit. The office will follow up. No time is reserved.",
            "Request a visit",
          ]
        : [
            "Rule pending",
            "Booking terms haven’t been set yet.",
            "Booking unavailable",
          ];
  by("previewRule").textContent = title;
  by("previewDetail").textContent = detail;
  by("previewAction").textContent = action;
}

function approvalHelp(draft, dirty, approved) {
  if (!draft.templateId) return "Choose a service template first.";
  if (!by("fee").validity.valid)
    return "Enter a visit fee in dollars and cents.";
  if (!draft.rule) return "Choose a booking rule to enable review.";
  if (!draft[ruleOwner[draft.rule]])
    return draft.rule === "A"
      ? "Choose the crew that owns the calendar."
      : "Choose who will follow up on requests.";
  if (dirty) return "Save your changes before approving.";
  if (approved) return "This version is approved and stays private.";
  return "";
}

function render() {
  const draft = readDraft();
  const service = findTemplate(draft.tradeId, draft.templateId);
  by("serviceTerms").disabled = by("booking").disabled = !service;
  by("templateDescription").textContent =
    service?.description ??
    "Choose a service to set your price and booking rule.";
  for (const id of Object.values(ruleOwner)) {
    const hidden = ruleOwner[draft.rule] !== id;
    by(id).parentElement.hidden = hidden;
    if (hidden) by(id).value = "";
  }
  for (const id of ["businessName", "exclusions"]) {
    by(id).setCustomValidity(draft[id] ? "" : "Enter more than spaces.");
  }
  paint(draft, service);
  const dirty =
    !by("editor").checkValidity() ||
    Object.keys(draft).some((key) => state.draft[key] !== draft[key]);
  const approved = state.approved?.revision === state.revision;
  const version =
    state.revision === 0
      ? "Sample draft"
      : approved
        ? "Version approved"
        : "Draft saved";
  by("status").textContent =
    (dirty ? "Unsaved changes" : version) +
    (state.revision ? " · v" + state.revision : "");
  by("save").disabled = !service || (state.revision !== 0 && !dirty);
  acknowledge.checked = false;
  const help = approvalHelp(draft, dirty, approved);
  by("help").textContent =
    (state.approved && (dirty || !approved)
      ? "Version " + state.approved.revision + " stays approved. "
      : "") + (help || "Approval saves a private copy of these terms.");
  acknowledge.disabled = !!help;
  by("approve").disabled = true;
}

function lock() {
  by("fields").disabled = true;
  by("save").disabled = true;
  acknowledge.disabled = true;
  by("approve").disabled = true;
}

async function request(method) {
  lock();
  by("error").textContent = "";
  by("reload").hidden = true;
  const approving = method === "POST";
  const writing = method !== "GET";
  if (writing) by("status").textContent = approving ? "Approving…" : "Saving…";
  try {
    const signal = AbortSignal.timeout(8000);
    const [response] = await Promise.all([
      fetch(api + (approving ? "/approve" : ""), {
        method,
        signal,
        ...(writing && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: state.revision,
            ...(approving
              ? {
                  acknowledged: acknowledge.checked,
                  tradeId: state.draft.tradeId,
                  templateId: state.draft.templateId,
                }
              : { draft: readDraft() }),
          }),
        }),
      }),
      writing ? undefined : loadCatalog(signal),
    ]);
    if (!response.ok) {
      if (response.status === 409) throw new Error("stale");
      if ([400, 422].includes(response.status) && writing) {
        by("fields").disabled = false;
        render();
        by("error").textContent =
          "Check the service fields and booking terms before trying again.";
        return;
      }
      if ([403, 404].includes(response.status)) throw new Error("access");
      throw new Error("unavailable");
    }
    const next = await response.json();
    if (next.company !== company) throw new Error("access");
    state = next;
    fill(state.draft);
    by("fields").disabled = false;
    render();
  } catch (error) {
    lock();
    by("status").textContent = "";
    preview.hidden = true;
    by("previewEmpty").hidden = true;
    by("showPreview").disabled = true;
    by("help").textContent = "";
    showPanel(true);
    if (error.message === "access" || error.message === "catalog") {
      by("editor").reset();
      trade.replaceChildren();
      template.replaceChildren();
      by("templateDescription").textContent = "";
    }
    if (error.message === "access") {
      by("error").textContent = "This company’s setup is unavailable.";
    } else {
      by("error").textContent =
        error.message === "stale"
          ? "This draft is out of date. Reload to discard these edits and review the latest version."
          : error.message === "catalog"
            ? "We couldn’t match this draft to a service template. Reload before editing."
            : "We couldn’t verify this draft. Reload to check the saved version before editing again.";
      by("reload").hidden = false;
    }
    by("error").scrollIntoView({ block: "nearest" });
  }
}

by("fields").oninput = (event) => {
  if (event.target === trade) listTemplates("");
  if (event.target === trade || event.target === template) changeService();
  by("error").textContent = "";
  render();
};
by("editor").onsubmit = (event) => {
  event.preventDefault();
  if (!by("save").disabled) request("PUT");
};
acknowledge.onchange = () => {
  by("approve").disabled = !acknowledge.checked || acknowledge.disabled;
};
by("approve").onclick = () => request("POST");
by("reload").onclick = () => location.reload();

let editScroll = 0;
function showPanel(editing) {
  if (document.body.dataset.panel === (editing ? "editor" : "preview")) return;
  if (!editing) editScroll = window.scrollY;
  document.body.dataset.panel = editing ? "editor" : "preview";
  by("edit").setAttribute("aria-pressed", String(editing));
  by("showPreview").setAttribute("aria-pressed", String(!editing));
  window.scrollTo(0, editing ? editScroll : 0);
}
by("edit").onclick = () => showPanel(true);
by("showPreview").onclick = () => showPanel(false);

request("GET");
