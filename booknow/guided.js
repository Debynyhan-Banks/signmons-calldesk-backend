"use strict";

const by = (id) => document.getElementById(id);
const api = "/api/guided-demo/cedar-air";
const sections = ["business", "service", "schedule", "trial"];
const titles = [
  "Your business",
  "Describe the visit",
  "Choose a crew",
  "Review your setup",
];
const limits = {
  businessName: 60,
  serviceName: 80,
  serviceDescription: 240,
  exclusions: 160,
  fee: 16,
};
const examples = {
  serviceName: "Heating & cooling diagnostic",
  serviceDescription:
    "A technician checks one system and explains the findings.",
  exclusions: "Repairs are quoted separately.",
  fee: "99",
};
const standard = "#176650";
const amount = /^\d{1,4}(\.\d{1,2})?$/;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hidden = (id, value) => (by(id).hidden = value);
const write = (id, text) => (by(id).textContent = text);
let setup,
  visit,
  step,
  customColor = false,
  busy = false,
  recheckOffice = false;

function verify(valid) {
  if (!valid) throw new Error("Unverified private test");
}

function match(actual, expected) {
  verify(
    actual &&
      Object.keys(actual).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([key, value]) => Object.hasOwn(actual, key) && actual[key] === value,
      ),
  );
}

function validField(key, value) {
  return (
    typeof value === "string" &&
    value.length <= limits[key] &&
    ![...value].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  );
}

function checkSetup(data) {
  const { revision, step, draft, approved } = data;
  verify(
    Object.keys(data).length === 4 &&
      Number.isSafeInteger(revision) &&
      revision >= 0 &&
      typeof approved === "boolean" &&
      Number.isInteger(step) &&
      step >= 1 &&
      step <= 4 &&
      (!approved || (step === 4 && revision >= 2)),
  );
  verify(
    Object.keys(draft).length === 8 &&
      Object.keys(limits).every((key) => validField(key, draft[key])) &&
      typeof draft.color === "string" &&
      (draft.color === "" || /^#[0-9a-f]{6}$/i.test(draft.color)) &&
      ["", "A"].includes(draft.rule) &&
      ["", "crew-1"].includes(draft.calendarOwner),
  );
  if (step > 1) verify(draft.businessName.trim());
  if (step > 2)
    verify(
      draft.serviceName.trim() &&
        draft.serviceDescription.trim() &&
        draft.exclusions.trim() &&
        amount.test(draft.fee) &&
        draft.rule === "A",
    );
  if (step > 3) verify(draft.calendarOwner === "crew-1");
  if (setup) {
    verify(revision >= setup.revision && (!setup.approved || approved));
    if (revision === setup.revision || setup.approved) {
      verify(
        revision === setup.revision &&
          approved === setup.approved &&
          step === setup.step,
      );
      match(draft, setup.draft);
    }
  }
}

function cents(fee) {
  return Math.round(Number(fee) * 100);
}
function price(fee) {
  if (!amount.test(fee)) return "—";
  return (cents(fee) / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents(fee) % 100 ? 2 : 0,
  });
}

// Compare the household receipt to the approved draft. The trial has one
// fixed visit. The private service approval has its own revision number.
function checkVisit(data) {
  const { state, version, reference, visit: details } = data;
  const d = setup.draft;
  const booked = state === "BOOKED";
  verify(
    ["READY", "VERIFIED", "BOOKED"].includes(state) &&
      typeof version === "string" &&
      uuid.test(version) &&
      (booked
        ? typeof reference === "string" && /^BN-[0-9A-F]{8}$/.test(reference)
        : reference === null),
  );
  match(data, {
    version,
    reference,
    state,
    visit: details,
    rule: "A",
    color: d.color || standard,
    exclusions: d.exclusions.trim(),
    current: true,
    paused: false,
    available: !booked,
    requestId: null,
  });
  match(details, {
    company: "cedar-air",
    businessName: d.businessName.trim(),
    serviceName: d.serviceName.trim(),
    feeCents: cents(d.fee),
    timeZone: "America/New_York",
    revision: 2,
    start: "2027-01-12T14:30:00.000Z",
    end: "2027-01-12T15:30:00.000Z",
  });
  if (visit?.reference)
    verify(reference === visit.reference && version === visit.version);
}

function checkOffice(data) {
  const { records, source, matched, ...home } = data;
  checkVisit(home);
  verify(
    visit.state === "BOOKED" &&
      matched === true &&
      source === "Website (sample)" &&
      Object.keys(records).length === 3,
  );
  const { jobId } = records.job;
  const { eventId } = records.event;
  verify(
    typeof jobId === "string" &&
      uuid.test(jobId) &&
      typeof eventId === "string" &&
      uuid.test(eventId) &&
      jobId !== eventId,
  );
  const booking = {
    ...visit.visit,
    reference: visit.reference,
    state: "BOOKED",
  };
  match(records.booking, booking);
  match(records.job, { ...booking, jobId });
  match(records.event, { ...booking, jobId, eventId });
  const list = by("records");
  list.replaceChildren();
  for (const label of ["Booking", "Job", "Calendar event"]) {
    const item = document.createElement("div");
    const term = document.createElement("dt");
    const value = document.createElement("dd");
    term.textContent = label;
    value.textContent = visit.reference;
    item.append(term, value);
    list.append(item);
  }
}

function readDraft() {
  return {
    ...Object.fromEntries(Object.keys(limits).map((id) => [id, by(id).value])),
    color: customColor ? by("color").value : "",
    rule: by("payAtVisit").checked ? "A" : "",
    calendarOwner: by("crew").checked ? "crew-1" : "",
  };
}

function fill(draft) {
  for (const id of Object.keys(limits)) by(id).value = draft[id];
  customColor = Boolean(draft.color);
  by("color").value = draft.color || standard;
  by("payAtVisit").checked = draft.rule === "A";
  by("crew").checked = draft.calendarOwner === "crew-1";
}

function paint() {
  const d = readDraft();
  const color = d.color || standard;
  const [r, g, b] = color
    .slice(1)
    .match(/../g)
    .map((hex) => {
      const n = parseInt(hex, 16) / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    });
  by("homeowner").style.setProperty("--brand", color);
  by("homeowner").style.setProperty(
    "--foreground",
    0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "black" : "white",
  );
  write("hex", color.toUpperCase());
  hidden("businessExample", Boolean(d.businessName.trim()));
  write("wordmark", d.businessName.trim() || "Your business");
  write("previewName", d.serviceName.trim() || "Your service");
  write(
    "previewDescription",
    d.serviceDescription.trim() || "Your description will appear here.",
  );
  write("previewRule", d.rule === "A" ? "Pay at visit" : "Visit fee");
  write("previewFee", price(d.fee));
  write("previewExtra", d.exclusions.trim());
  write(
    "previewTime",
    visit?.state === "BOOKED"
      ? "Test visit confirmed\nJanuary 12, 2027 · 9:30–10:30 a.m. Eastern"
      : d.calendarOwner
        ? "Tuesday, January 12, 2027\n9:30–10:30 a.m. Eastern"
        : "Select a crew in Schedule to see a sample time.",
  );
}

function preview(show) {
  document.body.classList.toggle("preview", show);
  by("preview").setAttribute("aria-pressed", String(show));
  by("edit").setAttribute("aria-pressed", String(!show));
}

function showTrial(matched) {
  const d = setup.draft;
  const stage = matched
    ? "officeMatch"
    : !visit
      ? "approval"
      : { READY: "verification", VERIFIED: "agreement", BOOKED: "receipt" }[
          visit.state
        ];
  const messages = {
    approval: [
      "Review your setup",
      "Check these details before locking the test version.",
    ],
    verification: [
      "Try the homeowner view",
      "Use the sample code below. No text will be sent.",
    ],
    agreement: [
      "Confirm as the homeowner",
      "Review the same time and fee a homeowner would see.",
    ],
    receipt: [
      "Test visit confirmed",
      "Compare this reference with the office records. No technician will be sent.",
    ],
    officeMatch: [
      "Office records match",
      "The test visit is ready for review. Nothing has been published.",
    ],
  };
  for (const key of Object.keys(messages)) hidden(key, key !== stage);
  write("heading", messages[stage][0]);
  write("instruction", messages[stage][1]);
  write("summaryName", d.businessName.trim());
  write("summaryService", d.serviceName.trim() + " · 60 minutes");
  write("summaryDescription", d.serviceDescription.trim());
  write("summaryExtra", d.exclusions.trim());
  write("summaryFee", price(d.fee) + " · Pay at visit");
  write(
    "agreementText",
    "I agree to this time and the " + price(d.fee) + " fee due at the visit.",
  );
  write("reference", visit?.reference ?? "");
}

function display(target, matched = false) {
  step = target;
  preview(false);
  hidden("workspace", false);
  hidden("exit", true);
  hidden("saveExit", setup.approved);
  hidden("back", step === 1 || setup.approved);
  hidden("next", step === 4);
  write("step", matched ? "4 of 4 steps complete" : "Step " + step + " of 4");
  write("heading", titles[step - 1]);
  for (const [i, item] of [...by("steps").children].entries()) {
    if (i + 1 === step) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
    item.classList.toggle("done", i + 1 < step || matched);
    item.firstElementChild.textContent =
      i + 1 < step || matched ? "✓" : String(i + 1);
    hidden(sections[i], i + 1 !== step);
  }
  for (const id of ["accepted", "acknowledge"]) by(id).checked = false;
  by("approve").disabled = by("confirm").disabled = true;
  by("code").value = "";
  clearProblem();
  if (step === 4) showTrial(matched);
  paint();
  write(
    "saveState",
    setup.approved
      ? "Private test only · No messages or charges"
      : dirty()
        ? "Unsaved changes · Save to keep this draft."
        : setup.revision
          ? "Draft saved on this device"
          : "You can save and finish later.",
  );
  focusStep("heading");
}

function focusStep(id) {
  const target = by(id);
  target.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (target.getBoundingClientRect().bottom + 12 > window.innerHeight)
    target.scrollIntoView({ block: "center" });
}

function clearProblem() {
  by("fields").querySelector(".problem")?.remove();
  const invalid = by("fields").querySelector("[aria-invalid]");
  invalid?.removeAttribute("aria-invalid");
  invalid?.removeAttribute("aria-describedby");
}

function problem(id, message) {
  clearProblem();
  const input = by(id);
  const error = document.createElement("span");
  error.className = "problem";
  error.id = "problem";
  error.textContent = message;
  (input.closest(".option") || input).after(error);
  input.setAttribute("aria-invalid", "true");
  input.setAttribute("aria-describedby", "problem");
  input.focus({ preventScroll: true });
  input.labels[0].scrollIntoView({ block: "start" });
  return false;
}

function complete(d) {
  if (!d.businessName.trim())
    return problem("businessName", "Enter a sample business name.");
  if (step === 1) return true;
  if (!d.serviceName.trim())
    return problem("serviceName", "Name the service homeowners can book.");
  if (!d.serviceDescription.trim())
    return problem("serviceDescription", "Describe what the visit includes.");
  if (!d.exclusions.trim())
    return problem("exclusions", "Tell homeowners what costs extra.");
  if (!amount.test(d.fee))
    return problem("fee", "Enter a fee from 0 to 9999.99, for example 99.50.");
  if (!d.rule)
    return problem("payAtVisit", "Choose pay at visit for this test.");
  if (step === 2) return true;
  if (!d.calendarOwner)
    return problem("crew", "Select the sample crew to continue.");
  return true;
}

async function request(path = "", body) {
  const response = await fetch(api + path, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    ...(body && {
      method: path ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.code);
  return data;
}

// Only one action at a time. A failed write can have succeeded. Refresh
// reads the saved result without repeating approval or confirmation.
async function run(message, action) {
  if (busy) return;
  busy = true;
  hidden("error", true);
  const controls = [
    "fields",
    "saveExit",
    "resume",
    "refresh",
    "edit",
    "preview",
  ];
  for (const id of controls) by(id).disabled = true;
  by("main").setAttribute("aria-busy", "true");
  write("pending", message);
  try {
    await action();
  } catch (error) {
    hidden("workspace", true);
    hidden("exit", true);
    hidden("error", false);
    write(
      "warning",
      recheckOffice
        ? "We couldn’t verify an office match. Refresh to check the saved records again."
        : ["STALE_REVISION", "ALREADY_APPROVED"].includes(error.message)
          ? "This setup changed elsewhere. Refresh to replace your edits with the latest saved version."
          : "We couldn’t verify the saved result. Refresh to check what was saved before trying again.",
    );
    focusStep("error");
  } finally {
    write("pending", "");
    for (const id of controls) by(id).disabled = false;
    by("main").removeAttribute("aria-busy");
    busy = false;
  }
}

async function office() {
  recheckOffice = true;
  checkOffice(await request("/office"));
  recheckOffice = false;
  display(4, true);
}

async function resume() {
  const current = await request();
  checkSetup(current);
  const pending =
    setup && !setup.approved && setup.revision === current.revision && dirty();
  setup = current;
  if (!pending) fill(current.draft);
  if (current.approved) {
    const saved = await request("/homeowner");
    checkVisit(saved);
    visit = saved;
    if (recheckOffice) return office();
  }
  display(pending ? step : current.step);
}

function dirty() {
  const draft = readDraft();
  return Object.keys(draft).some((key) => draft[key] !== setup.draft[key]);
}

function save(exit) {
  const draft = readDraft();
  const invalid = Object.keys(limits).find(
    (key) => !validField(key, draft[key]),
  );
  if (invalid) {
    display(invalid === "businessName" ? 1 : 2);
    return problem(
      invalid,
      "Enter one line without tabs or control characters.",
    );
  }
  if (!exit && !complete(draft)) return;
  run("Saving your draft…", async () => {
    const saved = await request("", {
      expectedRevision: setup.revision,
      draft,
    });
    checkSetup(saved);
    match(saved.draft, draft);
    verify(saved.revision === setup.revision + 1 && !saved.approved);
    setup = saved;
    if (exit) {
      hidden("workspace", true);
      hidden("exit", false);
      write(
        "resumeHint",
        "Return here to continue with step " +
          saved.step +
          " of 4, " +
          titles[saved.step - 1].toLowerCase() +
          ". Your demo stays private.",
      );
      focusStep("exitTitle");
    } else {
      verify(saved.step > step);
      display(step + 1);
    }
  });
}

async function approve() {
  const approved = await request("/approve", {
    expectedRevision: setup.revision,
    acknowledged: true,
  });
  checkSetup(approved);
  match(approved.draft, setup.draft);
  verify(approved.approved && approved.revision === setup.revision + 1);
  setup = approved;
  const data = await request("/homeowner");
  checkVisit(data);
  visit = data;
  display(4);
}

async function advance(body, nextState) {
  const data = await request("/homeowner", { version: visit.version, ...body });
  checkVisit(data);
  verify(data.state === nextState && data.version !== visit.version);
  visit = data;
  display(4);
}

by("setup").onsubmit = (event) => {
  event.preventDefault();
  if (busy || by("workspace").hidden) return;
  if (step < 4) return save(false);
  if (!setup.approved) {
    if (by("acknowledge").checked) run("Approving the private test…", approve);
  } else if (visit.state === "READY") {
    const code = by("code").value;
    if (code !== "246810")
      return problem("code", "Type the six digits shown above, 246810.");
    run("Checking the code…", () =>
      advance({ action: "verify", code }, "VERIFIED"),
    );
  } else if (visit.state === "VERIFIED") {
    if (by("accepted").checked)
      run("Confirming the test visit…", () =>
        advance(
          { action: "confirm", accepted: true, revision: visit.visit.revision },
          "BOOKED",
        ),
      );
  } else if (!by("receipt").hidden) run("Checking office records…", office);
};
by("setup").onkeydown = (event) => {
  if (
    event.key === "Enter" &&
    !event.isComposing &&
    event.target.type === "text"
  ) {
    event.preventDefault();
    by("setup").requestSubmit();
  }
};
function changed() {
  clearProblem();
  paint();
  write(
    "saveState",
    dirty()
      ? "Unsaved changes · Save to keep this draft."
      : "No unsaved changes",
  );
}
by("fields").oninput = (event) => {
  if (event.target.id === "color") customColor = true;
  if (step < 4) changed();
  else clearProblem();
};
by("acknowledge").onchange = (event) => {
  by("approve").disabled = !event.target.checked;
};
by("accepted").onchange = (event) => {
  by("confirm").disabled = !event.target.checked;
};
by("businessExample").onclick = () => {
  if (!by("businessName").value.trim())
    by("businessName").value = "Cedar & Air";
  by("businessName").focus();
  changed();
};
by("serviceExample").onclick = () => {
  for (const [id, value] of Object.entries(examples))
    if (!by(id).value.trim()) by(id).value = value;
  changed();
};
function togglePreview(show) {
  preview(show);
  const title = by(show ? "previewTitle" : "heading");
  const { top, bottom } = title.getBoundingClientRect();
  if (
    top < by("edit").getBoundingClientRect().bottom ||
    bottom > window.innerHeight
  )
    title.scrollIntoView({ block: "center" });
}
by("edit").onclick = () => togglePreview(false);
by("preview").onclick = () => togglePreview(true);
by("back").onclick = () => display(step - 1);
by("saveExit").onclick = () => save(true);
function loadSetup() {
  run(
    recheckOffice ? "Checking office records…" : "Checking saved setup…",
    resume,
  );
}
by("resume").onclick = by("refresh").onclick = loadSetup;
loadSetup();
