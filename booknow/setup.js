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
function showStandaloneDemos() {
  by("capacityDemo").textContent = "Try the Cedar & Air capacity demo ↗";
  by("capacityDemo").href = "/capacity-demo/cedar-air";
  by("capacityDemo").hidden = false;
  by("visitDemo").textContent = "Confirm a Cedar & Air test visit ↗";
  by("visitDemo").href = "/visit-demo/cedar-air";
  by("visitDemo").hidden = false;
  by("recoveryDemo").textContent = "Check a pending Cedar & Air visit ↗";
  by("recoveryDemo").href = "/recovery-demo/cedar-air";
  by("recoveryDemo").hidden = false;
  by("cancelDemo").textContent = "Cancel a Cedar & Air test visit ↗";
  by("cancelDemo").href = "/cancel-demo/cedar-air";
  by("cancelDemo").hidden = false;
  by("contactDemo").textContent = "Try a Cedar & Air phone check ↗";
  by("contactDemo").href = "/contact-demo/cedar-air";
  by("contactDemo").hidden = false;
  by("inboxDemo").textContent = "Open the Cedar & Air request inbox ↗";
  by("inboxDemo").href = "/inbox-demo/cedar-air";
  by("inboxDemo").hidden = false;
  by("reminderDemo").textContent = "Test Cedar & Air visit reminders ↗";
  by("reminderDemo").href = "/reminder-demo/cedar-air";
  by("reminderDemo").hidden = false;
}
const serviceList = by("serviceList");
const primary = "primary";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let trades;
let questions;
const estimateDescription =
  "We review the scope and explain the expected cost before you decide on the work.";
let state;
let services = [];
let addingFrom;
let dirty = false;
let activeAddress;

function servicePath(id) {
  if (id === primary) return api;
  if (!uuid.test(id)) throw new Error("access");
  return api + "/services/" + id;
}

function selectAddress(id) {
  activeAddress = id;
  history.replaceState(
    null,
    "",
    location.pathname + (id === primary ? "" : "#service=" + id),
  );
}

function money(cents) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 ? 2 : 0,
  }).format(cents / 100);
}

function displayList() {
  by("checkEligibility").hidden =
    !by("calendarDemo").hidden || !services.some((item) => item.approved);
  by("addService").hidden = !!addingFrom;
  by("cancelService").hidden = !addingFrom;
  serviceList.replaceChildren(
    ...services.map(({ serviceId, draft, revision, approved }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.serviceId = serviceId;
      button.setAttribute(
        "aria-pressed",
        String(serviceId === state.serviceId),
      );
      button.onclick = () => {
        if (serviceId !== state.serviceId)
          leaveDraft(() => request("GET", serviceId));
      };
      const name = document.createElement("strong");
      name.textContent = draft.serviceName;
      const price = document.createElement("b");
      price.textContent = money(draft.feeCents);
      const meta = document.createElement("small");
      const rule =
        { A: "Pay at visit", C: "Office review" }[draft.rule] ?? "Rule pending";
      meta.textContent =
        (draft.visitType === "estimate" ? "Estimate · " : "") +
        draft.durationMinutes +
        " min · " +
        rule;
      const badge = document.createElement("span");
      if (approved?.revision === revision) {
        badge.className = "approved";
        badge.textContent = "Approved";
      } else {
        badge.textContent = revision ? "Draft" : "Sample";
      }
      button.append(name, price, meta, badge);
      return button;
    }),
  );
}

function leaveDraft(action) {
  if (!dirty) return action();
  const dialog = by("discardDialog");
  by("keepEditing").onclick = () => dialog.close();
  by("discardChanges").onclick = () => {
    dialog.close();
    action();
  };
  dialog.showModal();
}

function addService() {
  addingFrom = state.serviceId;
  const { businessName, color, zip, timeZone, tradeId } = state.draft;
  state = {
    company,
    serviceId: crypto.randomUUID(),
    revision: 0,
    approved: null,
    draft: {
      businessName,
      color,
      zip,
      timeZone,
      tradeId,
      templateId: "",
      visitType: "service",
      questionIds: [],
    },
  };
  showPanel(true);
  fill(state.draft);
  changeService();
  displayList();
  render();
  template.focus();
}

by("addService").onclick = () => leaveDraft(addService);
by("cancelService").onclick = () =>
  leaveDraft(() => request("GET", addingFrom));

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
  const {
    trades: items,
    questions: prompts,
    journey,
    calendar,
  } = await response.json();
  if (calendar === true) {
    by("calendarDemo").href = "/calendar-demo/" + company;
    by("calendarDemo").hidden = false;
  } else {
    by("checkEligibility").href = "/eligibility/" + company;
    if (company === "cedar-air") showStandaloneDemos();
  }
  if (company === "cedar-air") {
    by("dayDemo").textContent = "Open the Cedar & Air office day ↗";
    by("dayDemo").href = "/day-demo/cedar-air/office";
    by("dayDemo").hidden = false;
  }
  if (journey === true && company === "cedar-air") {
    by("journeyDemo").textContent =
      "Follow a test visit from start to finish ↗";
    by("journeyDemo").href = "/journey-demo/cedar-air/a/homeowner";
    by("journeyDemo").hidden = false;
  }
  const text = (s) => typeof s === "string" && s.trim();
  const unique = (list) =>
    Array.isArray(list) &&
    list.length &&
    list.every((item) => text(item.id)) &&
    new Set(list.map((item) => item.id)).size === list.length;
  const validQuestions = (list) =>
    unique(list) &&
    list.length === 2 &&
    list.every(
      ({ label, options }) =>
        text(label) &&
        Array.isArray(options) &&
        options.length > 1 &&
        options.every(text) &&
        options.includes("Not sure") &&
        new Set(options).size === options.length,
    );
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
            service.exclusions.length <= 160 &&
            validQuestions(prompts?.[service.id]),
        ),
    )
  )
    throw new Error("catalog");
  trades = items;
  questions = prompts;
}

function fillIntake(visitType, questionIds) {
  const choices = questions[template.value] ?? [];
  if (!Array.isArray(questionIds)) throw new Error("catalog");
  const selected = choices.filter((item) => questionIds.includes(item.id));
  if (
    !["service", "estimate"].includes(visitType) ||
    selected.length !== questionIds.length ||
    selected.some((item, index) => item.id !== questionIds[index])
  )
    throw new Error("catalog");
  by("serviceVisit").checked = visitType === "service";
  by("estimateVisit").checked = visitType === "estimate";
  by("questionChoices").replaceChildren(
    ...choices.map(({ id, label }) => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = "ask-" + id;
      input.value = id;
      input.checked = questionIds.includes(id);
      const choice = document.createElement("label");
      choice.className = "option";
      choice.htmlFor = input.id;
      choice.append(input, label);
      return choice;
    }),
  );
}

function changePurpose(estimate) {
  const service = findTemplate(trade.value, template.value);
  const description = by("serviceDescription");
  by("fee").value = "";
  if (estimate) {
    by("review").checked = true;
    if (description.value.trim() === service.description)
      description.value = estimateDescription;
  } else if (description.value.trim() === estimateDescription) {
    description.value = service.description;
  }
}

function changeService() {
  const service = findTemplate(trade.value, template.value);
  by("serviceName").value = service?.name ?? "";
  by("serviceDescription").value = service?.description ?? "";
  by("durationMinutes").value = service?.durationMinutes ?? "";
  by("exclusions").value = service?.exclusions ?? "";
  by("fee").value = "";
  fillIntake("service", []);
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
    visitType: by("editor").elements.visitType.value,
    questionIds: Array.from(
      by("questionChoices").querySelectorAll(":checked"),
      (input) => input.value,
    ),
    serviceName: by("serviceName").value.trim(),
    serviceDescription: by("serviceDescription")
      .value.replace(/[\r\n]+/g, " ")
      .trim(),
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
  if (!addingFrom && !findTemplate(draft.tradeId, draft.templateId))
    throw new Error("catalog");
  by("templateDetails").open = false;
  by("error").textContent = "";
  by("nameHelp").hidden = true;
  trade.replaceChildren(
    ...trades.map((item) => new Option(item.label, item.id)),
  );
  trade.value = draft.tradeId;
  listTemplates(draft.templateId);
  fillIntake(draft.visitType, draft.questionIds);
  for (const id of [
    "businessName",
    "color",
    "zip",
    "timeZone",
    "serviceName",
    "serviceDescription",
    "durationMinutes",
    "exclusions",
    ...Object.values(ruleOwner),
  ]) {
    by(id).value = draft[id] ?? "";
  }
  by("fee").value = addingFrom ? "" : (draft.feeCents / 100).toFixed(2);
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

// These disposable controls are outside the office form. Rebuilding the preview
// after an edit clears the sample answers, even for two offers of one template.
function paintIntake(draft, service) {
  const prompts = (questions[draft.templateId] ?? []).filter((item) =>
    draft.questionIds.includes(item.id),
  );
  const estimate = draft.visitType === "estimate";
  by("estimateHelp").hidden = !estimate;
  by("feeLabel").textContent = estimate
    ? "Estimate visit fee ($)"
    : "Visit fee ($)";
  by("previewPurpose").hidden = !estimate;
  by("pay").disabled = estimate;
  by("payHelp").textContent = estimate
    ? "Service visits only"
    : "Choose a time online";
  by("intake").hidden = !service;

  by("approvalSummary").hidden = !service;
  const purpose = document.createElement("strong");
  purpose.textContent =
    (estimate ? "Estimate visit" : "Service visit") +
    " · " +
    by("previewFee").textContent;
  const list = document.createElement("ul");
  if (!prompts.length) list.hidden = true;
  for (const { label } of prompts) {
    const item = document.createElement("li");
    item.textContent = label;
    list.append(item);
  }
  by("approvalSummary").replaceChildren(
    purpose,
    prompts.length ? "Homeowner questions" : "No homeowner questions",
    list,
  );

  by("previewQuestions").hidden = !prompts.length;
  by("answerFields").replaceChildren(
    ...prompts.map(({ id, label, options }) => {
      const field = document.createElement("label");
      const select = document.createElement("select");
      select.id = "sample-" + id;
      select.autocomplete = "off";
      field.htmlFor = select.id;
      select.append(
        new Option("Choose an answer", ""),
        ...options.map((option) => new Option(option, option)),
      );
      field.append(label, select);
      return field;
    }),
  );
  by("answerFields").onchange = () => {
    const answers = by("sampleAnswers");
    answers.replaceChildren();
    for (const { id, label } of prompts) {
      const value = by("sample-" + id).value;
      if (!value) continue;
      const question = document.createElement("dt");
      const answer = document.createElement("dd");
      question.textContent = label;
      answer.textContent = value;
      answers.append(question, answer);
    }
    by("answerSummary").hidden = !answers.childElementCount;
  };
  by("answerFields").onchange();
}

function paint(draft, service) {
  by("hex").textContent = draft.color.toUpperCase();
  preview.hidden = !service;
  by("previewEmpty").hidden = !!service;
  by("showPreview").disabled = !service;
  by("previewTrade").textContent = trade.selectedOptions[0].textContent;
  by("previewService").textContent =
    draft.serviceName || "Service name pending";
  by("previewDescription").textContent =
    draft.serviceDescription || "Description pending";
  by("previewFee").textContent = by("fee").validity.valid
    ? money(draft.feeCents)
    : "Fee pending";
  paintIntake(draft, service);
  if (!service) return;
  preview.style.setProperty("--brand", draft.color);
  preview.style.setProperty("--on-brand", foreground(draft.color.slice(1)));
  by("previewName").textContent = draft.businessName || "Your business";
  by("previewZip").textContent = by("zip").validity.valid
    ? draft.zip
    : "ZIP pending";
  by("previewZone").textContent = zones.selectedOptions[0].textContent;
  by("previewDuration").textContent = by("durationMinutes").validity.valid
    ? draft.durationMinutes + " min"
    : "Time pending";
  by("previewExclusions").textContent =
    draft.exclusions || "Exclusions pending";
  const [title, detail, action] =
    draft.visitType === "estimate"
      ? [
          "Office review",
          (draft.feeCents === 0 && by("fee").validity.valid
            ? "The estimate visit is free."
            : "The fee covers the estimate visit only.") +
            " Work is quoted separately. Verify your phone to request a visit. The office confirms a time. No time is reserved and no work is booked.",
          "Request an estimate visit",
        ]
      : draft.rule === "A"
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
  by("templateDetails").hidden = !service;
  by("templateDescription").textContent =
    service?.description ??
    "Choose a service to set your price and booking rule.";
  for (const id of Object.values(ruleOwner)) {
    const hidden = ruleOwner[draft.rule] !== id;
    by(id).parentElement.hidden = hidden;
    if (hidden) by(id).value = "";
  }
  for (const id of [
    "businessName",
    "serviceName",
    "serviceDescription",
    "exclusions",
  ]) {
    by(id).setCustomValidity(draft[id] ? "" : "Enter more than spaces.");
  }
  paint(draft, service);
  dirty =
    !by("editor").checkValidity() ||
    Object.keys(draft).some((key) =>
      key === "questionIds"
        ? JSON.stringify(state.draft.questionIds) !==
          JSON.stringify(draft.questionIds)
        : state.draft[key] !== draft[key],
    );
  const approved = state.approved?.revision === state.revision;
  const version =
    state.revision === 0
      ? "Sample draft"
      : approved
        ? "Version approved"
        : "Draft saved";
  by("status").textContent =
    (addingFrom
      ? "New service · Unsaved"
      : dirty
        ? "Unsaved changes"
        : version) + (state.revision ? " · v" + state.revision : "");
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

function busy(value) {
  serviceList.disabled = value;
  by("addService").disabled = value;
  by("cancelService").disabled = value;
  by("fields").disabled = value;
}

function lock() {
  busy(true);
  by("answerSummary").hidden = true;
  by("sampleAnswers").replaceChildren();
  by("answerFields").replaceChildren();
  by("previewQuestions").hidden = true;
  by("save").disabled = true;
  acknowledge.disabled = true;
  by("approve").disabled = true;
}

async function loadServices(signal) {
  const response = await fetch(api + "/services", { signal });
  if ([403, 404].includes(response.status)) throw new Error("access");
  if (!response.ok) throw new Error("unavailable");
  const { services: list } = await response.json();
  if (
    !Array.isArray(list) ||
    !list.length ||
    new Set(list.map((item) => item.serviceId)).size !== list.length ||
    list.some(
      (item) =>
        item.company !== company ||
        !Number.isSafeInteger(item.revision) ||
        (item.serviceId !== primary && !uuid.test(item.serviceId)),
    )
  )
    throw new Error("access");
  return list;
}

async function request(method, serviceId = state.serviceId) {
  lock();
  by("error").textContent = "";
  by("nameHelp").hidden = true;
  by("reload").hidden = true;
  const approving = method === "POST";
  const writing = method !== "GET";
  if (writing) by("status").textContent = approving ? "Approving…" : "Saving…";
  try {
    const path = servicePath(serviceId);
    // Record the exact target before writing so a lost create reply can
    // be checked with a single read instead of submitting a second service.
    selectAddress(serviceId);
    const signal = AbortSignal.timeout(8000);
    const [response, list] = await Promise.all([
      fetch(path + (approving ? "/approve" : ""), {
        method,
        signal,
        ...(writing && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            serviceId,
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
      writing ? undefined : loadServices(signal),
      trades ? undefined : loadCatalog(signal),
    ]);
    if (!response.ok) {
      const conflict = response.status === 409;
      const duplicate =
        conflict && (await response.json()).code === "DUPLICATE_NAME";
      if (conflict && !duplicate) throw new Error("stale");
      if ((duplicate || [400, 422].includes(response.status)) && writing) {
        if (addingFrom) selectAddress(addingFrom);
        busy(false);
        render();
        if (duplicate) {
          by("error").textContent =
            "That name is already in use. Choose a different service name.";
          by("nameHelp").textContent =
            "A draft or approved service already uses this name.";
          by("nameHelp").hidden = false;
          by("serviceName").focus();
          by("serviceName").select();
          return;
        }
        by("error").textContent =
          "Check the service fields and booking terms before trying again.";
        return;
      }
      if ([403, 404].includes(response.status)) throw new Error("access");
      throw new Error("unavailable");
    }
    const next = await response.json();
    if (
      next.company !== company ||
      next.serviceId !== serviceId ||
      !Number.isSafeInteger(next.revision)
    )
      throw new Error("access");
    if (list) services = list;
    const index = services.findIndex((item) => item.serviceId === serviceId);
    // Both reads return complete records. An edit can land between them.
    // Use the newer snapshot for both the card and the editor.
    if (index === -1) {
      if (!writing || !addingFrom) throw new Error("access");
      services.push(next);
      state = next;
    } else {
      if (next.revision >= services[index].revision) services[index] = next;
      state = services[index];
    }
    addingFrom = null;
    fill(state.draft);
    displayList();
    busy(false);
    render();
    if (!writing) {
      showPanel(true);
      by("serviceList")
        .querySelector('[aria-pressed="true"]')
        .focus({ preventScroll: true });
    }
  } catch (error) {
    lock();
    by("status").textContent = "";
    preview.hidden = true;
    by("previewEmpty").hidden = true;
    by("showPreview").disabled = true;
    by("help").textContent = "";
    by("approvalSummary").replaceChildren();
    by("approvalSummary").hidden = true;
    showPanel(true);
    if (error.message === "access" || error.message === "catalog") {
      by("editor").reset();
      serviceList.replaceChildren();
      trade.replaceChildren();
      template.replaceChildren();
      by("questionChoices").replaceChildren();
      by("intake").hidden = true;
      by("templateDescription").textContent = "";
    }
    if (error.message === "access") {
      by("error").textContent = "This service is unavailable for this company.";
      if (serviceId !== primary) {
        by("returnToOffice").href = location.pathname;
        by("returnToOffice").hidden = false;
      }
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
  if (event.target.name === "visitType")
    changePurpose(by("estimateVisit").checked);
  by("error").textContent = "";
  by("nameHelp").hidden = true;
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

const addressId = () =>
  location.hash ? location.hash.slice(1).replace(/^service=/, "") : primary;
window.onhashchange = () => {
  // Same-tab links go through the same unsaved-change guard as the cards.
  const requested = addressId();
  if (!state || serviceList.disabled || by("discardDialog").open) {
    if (activeAddress) selectAddress(activeAddress);
    return;
  }
  const current = addingFrom ?? state.serviceId;
  selectAddress(current);
  if (requested !== current || addingFrom)
    leaveDraft(() => request("GET", requested));
};
request("GET", addressId());
