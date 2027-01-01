"use strict";

const by = (id) => document.getElementById(id);
const company = location.pathname.split("/").at(-1);
const preview = by("preview");
const acknowledge = by("acknowledged");
const ruleOwner = { A: "calendarOwner", C: "requestContact" };
const zones = by("timeZone");
let state;

function readDraft() {
  const rule = by("editor").elements.rule.value || null;
  return {
    businessName: by("businessName").value.trim(),
    color: by("color").value,
    zip: by("zip").value,
    timeZone: zones.value,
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
  by("editor").elements.rule.value = draft.rule ?? "";
}

// Keep the wordmark readable even when a company picks a very light color.
function foreground(hex) {
  const [r, g, b] = hex.match(/../g).map((pair) => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}

function paint(draft) {
  by("hex").textContent = draft.color.toUpperCase();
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
          "Verify your phone to book a time. Pay when the technician visits.",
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
  preview.hidden = false;
}

function render() {
  const draft = readDraft();
  for (const id of Object.values(ruleOwner)) {
    const hidden = ruleOwner[draft.rule] !== id;
    by(id).parentElement.hidden = hidden;
    if (hidden) by(id).value = "";
  }
  for (const id of ["businessName", "exclusions"]) {
    by(id).setCustomValidity(draft[id] ? "" : "Enter more than spaces.");
  }
  paint(draft);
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
  by("save").disabled = state.revision !== 0 && !dirty;
  acknowledge.checked = false;
  const help = !draft.rule
    ? "Choose a booking rule to enable review."
    : !draft[ruleOwner[draft.rule]]
      ? draft.rule === "A"
        ? "Choose the crew that owns the calendar."
        : "Choose who will follow up on requests."
      : dirty
        ? "Save your changes before approving."
        : approved
          ? "This version is approved and stays private."
          : "";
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
    const response = await fetch(
      "/api/setup/" + company + (approving ? "/approve" : ""),
      {
        method,
        signal: AbortSignal.timeout(8000),
        ...(writing && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: state.revision,
            ...(approving
              ? { acknowledged: acknowledge.checked }
              : { draft: readDraft() }),
          }),
        }),
      },
    );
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
    by("showPreview").disabled = false;
    render();
  } catch (error) {
    lock();
    by("status").textContent = "";
    preview.hidden = true;
    by("showPreview").disabled = true;
    by("help").textContent = "";
    showPanel(true);
    if (error.message === "access") {
      by("editor").reset();
      by("error").textContent = "This company’s setup is unavailable.";
    } else {
      by("error").textContent =
        error.message === "stale"
          ? "This draft is out of date. Reload to discard these edits and review the latest version."
          : "We couldn’t verify this draft. Reload to check the saved version before editing again.";
      by("reload").hidden = false;
    }
    by("error").scrollIntoView({ block: "nearest" });
  }
}

by("fields").oninput = () => {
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
