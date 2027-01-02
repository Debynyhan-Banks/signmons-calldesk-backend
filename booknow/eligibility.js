// Local read-only preview. All eligibility and offer checks run on the server.
const by = (id) => document.getElementById(id);
const api = "/api" + location.pathname;
const demo = location.pathname.startsWith("/eligibility-demo/");
const introductions = {
  hvac: "Check your ZIP for a heating or cooling visit.",
  "tree-service": "Check your ZIP for an on-site tree assessment.",
  "pest-control": "Check your ZIP for a home pest inspection.",
};
const form = by("flow");
const zip = by("zip");
const service = by("service");
const detailFields = ["addressId", "propertyType", "system", "urgency"];
const steps = [
  "Check your ZIP code",
  "Tell us about the visit",
  "Your service check",
];
const messages = {
  ELIGIBLE: [
    "This visit qualifies",
    "Your home is in the crew’s service area. Check the sample schedule for this visit.",
  ],
  OFFICE_REVIEW: [
    "Office review required",
    "This service is request only. The office would need to confirm a time. No request was sent and no time is reserved.",
  ],
  OUT_OF_AREA: [
    "Outside the service area",
    "This service doesn’t cover that ZIP code. Check the ZIP for the property you need serviced.",
  ],
  ADDRESS_UNVERIFIED: [
    "Address unconfirmed",
    "We couldn’t verify this sample location. Check the ZIP code and property address.",
  ],
  PROPERTY_MISMATCH: [
    "Check the property type",
    "The property type doesn’t match this sample address. Review both details.",
  ],
  PROPERTY_UNSUPPORTED: [
    "Property outside online coverage",
    "This online check supports residential visits only.",
  ],
  URGENT: [
    "Urgent visits need direct help",
    "This online service is for standard appointments. Contact a provider directly for urgent service.",
  ],
  SERVICE_UNSUPPORTED: [
    "Service unavailable online",
    "This service or system does not qualify for online scheduling. No time is reserved.",
  ],
  CREW_UNAVAILABLE: [
    "No matching crew",
    "There’s no qualified crew for this visit in the sample service area.",
  ],
  TERMS_UNAVAILABLE: [
    "Service terms unavailable",
    "The approved terms could not be verified. Reload the page to check the current offer.",
  ],
};
const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
let offers;
let stage = 0;
let place;
let busy = false;

async function read(suffix = "", data) {
  const response = await fetch(api + suffix, {
    method: data ? "POST" : "GET",
    headers: data ? { "Content-Type": "application/json" } : {},
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(response.status === 409 ? "stale" : "unavailable");
  const result = await response.json();
  if (suffix === "/openings")
    result.reviewable = response.headers.get("BookNow-Opening-Review") === "1";
  return result;
}

function active() {
  return offers.find((offer) => offer.serviceId === service.value);
}

function clearFeedback() {
  by("openingSummary").hidden = true;
  by("openingDate").replaceChildren();
  by("openingDate").removeAttribute("datetime");
  by("openings").replaceChildren();
  by("reviewOpening").hidden = true;
  by("checkOpenings").classList.add("primary");
  by("checkOpenings").textContent = "Check openings";
  by("outcome").removeAttribute("aria-describedby");
  by("reason").hidden = false;
  by("result").hidden = true;
  by("availability").hidden = true;
  delete by("result").dataset.decision;
  by("error").hidden = true;
  by("error").textContent = "";
  for (const input of form.querySelectorAll("[aria-invalid]")) {
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-errormessage");
  }
}

function showServiceChoice() {
  by("choice").hidden = stage !== 0 || (demo && offers.length === 1);
  // Repeat long custom names that may be clipped by a native select on a phone.
  by("serviceName").hidden =
    !by("choice").hidden && (demo || active().serviceName.length <= 25);
}

function renderOffer() {
  const current = active();
  const estimate = current.visitType === "estimate";
  by("brand").textContent = current.businessName;
  by("serviceName").textContent = current.serviceName;
  showServiceChoice();
  by("price").textContent = currency
    .format(current.feeCents / 100)
    .replace(/\.00$/, "");
  by("time").textContent = current.durationMinutes + " min";
  by("description").textContent = current.serviceDescription;
  by("exclusions").textContent = current.exclusions;
  by("rule").textContent = estimate
    ? "Estimate visit only · Office review. Work is quoted separately."
    : current.rule === "C"
      ? "Office review · Request only"
      : "Pay at visit";
  by("equipment").hidden = current.tradeId !== "hvac";
  by("system").disabled = by("equipment").hidden;
  // Only the fixed demo palettes extend to the page and its actions.
  const [r, g, b] = current.color
    .slice(1)
    .match(/../g)
    .map((item) => {
      const value = parseInt(item, 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  const style = document.documentElement.style;
  style.setProperty("--brand", current.color);
  style.setProperty(
    "--on-brand",
    0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff",
  );
  clearFeedback();
}

function show(step) {
  stage = step;
  clearFeedback();
  by("title").textContent = steps[step];
  form.querySelectorAll("ol li").forEach((item, index) => {
    if (index === step) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  });
  for (const id of ["location", "checkZip"]) by(id).hidden = step !== 0;
  by("chosen").hidden = step === 0;
  showServiceChoice();
  by("recap").hidden = step !== 2;
  if (step === 2) {
    by("recap").textContent = detailFields
      .map(by)
      .filter((input) => !input.disabled)
      .map((input) => input.selectedOptions[0].textContent.split(" · ")[0])
      .join(", ");
  }
  by("details").hidden = by("check").hidden = step !== 1;
  by("edit").hidden = step !== 2;
  by("terms").classList.toggle("compact", step !== 0);
  if (step !== 2) by("title").focus();
}

function renderDecision(code, schedule) {
  if (
    typeof code !== "string" ||
    !Object.hasOwn(messages, code) ||
    (code === "ELIGIBLE" &&
      (active().rule !== "A" || active().visitType !== "service")) ||
    (code === "OFFICE_REVIEW" && active().rule !== "C")
  )
    throw new Error("unavailable");
  const [headline, reason] = messages[code];
  by("result").dataset.decision = code;
  by("result").hidden = false;
  by("outcome").textContent = headline;
  by("reason").textContent = reason;
  by("availability").hidden = code !== "ELIGIBLE";
  by("edit").classList.toggle("primary", code !== "ELIGIBLE");
  if (code === "ELIGIBLE" && schedule) renderOpenings(schedule);
  by("outcome").focus();
}

// Only the crew in Eastern time currently qualifies. Format the service day
// there, even when the browser is running in another time zone.
function renderOpenings({ date, timeZone, openings, reviewable }) {
  const noon = new Date(date + "T12:00:00.000Z");
  if (
    timeZone !== "America/New_York" ||
    typeof date !== "string" ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    noon.toISOString().slice(0, 10) !== date ||
    !Array.isArray(openings)
  )
    throw new Error("unavailable");
  const day = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone });
  const label = day.format(noon);
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
  function time(value) {
    const instant = new Date(value);
    if (
      instant.toISOString() !== value ||
      instant.getTime() % 60000 !== 0 ||
      day.format(instant) !== label
    )
      throw new Error("unavailable");
    const element = document.createElement("time");
    element.dateTime = value;
    element.textContent = clock.format(instant);
    return element;
  }

  // Validate the entire reply before displaying any time, including the
  // last one. The visit ends before the crew's internal travel allowance.
  const duration = active().durationMinutes * 60000;
  const rows = openings.map(({ start, end }, index) => {
    if (
      (index && start <= openings[index - 1].start) ||
      Date.parse(end) - Date.parse(start) !== duration
    )
      throw new Error("unavailable");
    const row = document.createElement("li");
    row.append(time(start), " – ", time(end));
    return row;
  });
  by("openingDate").dateTime = date;
  by("openingDate").textContent = label;
  by("openings").replaceChildren(...rows);
  by("openingSummary").hidden = false;
  // Only this exact sample is shared with the review page. A new server
  // read and explicit agreement are required there. Never pass offer data.
  if (reviewable && canReview(openings)) {
    by("reviewOpening").hidden = false;
    by("checkOpenings").classList.remove("primary");
  }
  by("checkOpenings").textContent = "Check again";
  by("reason").hidden = true;
  by("outcome").textContent =
    rows.length === 1
      ? "1 sample opening"
      : (rows.length || "No") + " sample openings";
  by("outcome").setAttribute(
    "aria-describedby",
    "openingSummary reservationNote",
  );
}

function canReview(openings) {
  const offer = active();
  const details = visit();
  return (
    location.pathname === "/eligibility-demo/cedar-air" &&
    offer.serviceId === "primary" &&
    offer.revision === 2 &&
    offer.feeCents === 9900 &&
    offer.tradeId === "hvac" &&
    offer.templateId === "diagnostic-v1" &&
    details.zip === "44113" &&
    details.addressId === "cedar-home" &&
    details.propertyType === "RESIDENTIAL" &&
    details.urgency === "STANDARD" &&
    details.system === "HEATING" &&
    openings.length === 1 &&
    openings[0].start === "2027-01-05T14:30:00.000Z" &&
    openings[0].end === "2027-01-05T15:30:00.000Z"
  );
}

function invalid(input, text) {
  by("error").textContent = text;
  by("error").hidden = false;
  input.setAttribute("aria-invalid", "true");
  input.setAttribute("aria-errormessage", "error");
  input.focus();
}

function lock(value) {
  busy = value;
  for (const id of ["fields", "checkZip", "check", "checkOpenings", "edit"])
    by(id).disabled = value;
  by("waiting").hidden = !value;
}

function fail(error) {
  clearFeedback();
  const alert = by(form.hidden ? "loadError" : "error");
  alert.textContent =
    error.message === "stale"
      ? "Service details changed. Reload services and review the current terms before checking again."
      : stage === 2
        ? "We couldn’t verify openings. No time is reserved. Reload services to try again."
        : "We couldn’t check this service. Reload services to try again.";
  alert.hidden = false;
  // A stale or incomplete response must never leave a previous result active.
  by("fields").disabled = true;
  for (const id of ["checkZip", "check", "edit", "waiting"])
    by(id).hidden = true;
  by("reload").hidden = false;
  by("reload").focus();
}

function showAddresses(data) {
  if (["OUT_OF_AREA", "ADDRESS_UNVERIFIED"].includes(data.decision)) {
    renderDecision(data.decision);
    return;
  }
  const { addresses } = data;
  if (
    data.decision !== "ADDRESS_REQUIRED" ||
    !Array.isArray(addresses) ||
    !addresses.length ||
    addresses.some(
      ({ id, label }) =>
        typeof id !== "string" || !id || typeof label !== "string" || !label,
    ) ||
    new Set(addresses.map(({ id }) => id)).size !== addresses.length
  )
    throw new Error("unavailable");
  by("addressId").replaceChildren(
    new Option("Choose a sample address", ""),
    ...addresses.map(({ id, label }) => new Option(label, id)),
  );
  for (const id of detailFields) by(id).value = "";
  by("destination").textContent = "ZIP " + place.zip;
  show(1);
}

function visit() {
  return {
    ...place,
    addressId: by("addressId").value,
    propertyType: by("propertyType").value,
    urgency: by("urgency").value,
    system: by("system").value || "OTHER",
  };
}

form.onsubmit = async (event) => {
  event.preventDefault();
  if (busy || stage === 2 || !by("reload").hidden) return;
  clearFeedback();
  if (stage === 0) {
    if (!/^[0-9]{5}$/.test(zip.value.trim())) {
      invalid(zip, "Enter a five-digit sample ZIP code.");
      return;
    }
    const { serviceId, revision } = active();
    place = { serviceId, revision, zip: zip.value.trim() };
  } else {
    const missing = detailFields
      .map(by)
      .find((input) => !input.disabled && !input.value);
    if (missing) {
      invalid(missing, missing.options[0].textContent + ".");
      return;
    }
  }
  try {
    lock(true);
    const response =
      stage === 0 ? await read("/zip", place) : await read("/check", visit());
    lock(false);
    if (stage === 0) showAddresses(response);
    else {
      show(2);
      renderDecision(response.decision);
    }
  } catch (error) {
    fail(error);
  }
};

by("checkOpenings").onclick = async () => {
  if (busy || stage !== 2 || by("result").dataset.decision !== "ELIGIBLE")
    return;
  clearFeedback();
  try {
    lock(true);
    const response = await read("/openings", visit());
    lock(false);
    renderDecision(response.decision, response);
  } catch (error) {
    fail(error);
  }
};

service.onchange = renderOffer;
form.oninput = clearFeedback;
by("sampleZip").onclick = () => {
  clearFeedback();
  zip.value = "44113";
  zip.focus();
};
by("change").onclick = () => {
  place = undefined;
  show(0);
  zip.focus();
};
by("edit").onclick = () => show(1);
by("reload").onclick = () => location.reload();
window.addEventListener("pageshow", (event) => {
  if (event.persisted && !by("openingSummary").hidden) {
    clearFeedback();
    renderDecision("ELIGIBLE");
  }
});

async function load() {
  try {
    const data = await read();
    offers = data.offers;
    if (!Array.isArray(offers)) throw new Error("unavailable");
    if (!offers.length) {
      if (demo) throw new Error("unavailable");
      by("setup").href = "/setup/" + location.pathname.split("/").at(-1);
      by("empty").hidden = false;
      return;
    }
    if (
      offers.some(
        (offer) =>
          ![
            "serviceId",
            "businessName",
            "serviceName",
            "serviceDescription",
            "exclusions",
            "tradeId",
            "templateId",
          ].every(
            (key) => typeof offer[key] === "string" && offer[key].trim(),
          ) ||
          !/^#[0-9a-f]{6}$/i.test(offer.color) ||
          !Number.isSafeInteger(offer.revision) ||
          offer.revision < 1 ||
          !Number.isSafeInteger(offer.feeCents) ||
          offer.feeCents < 0 ||
          !Number.isSafeInteger(offer.durationMinutes) ||
          offer.durationMinutes < 1 ||
          !["service", "estimate"].includes(offer.visitType) ||
          !["A", "C"].includes(offer.rule) ||
          (offer.visitType === "estimate" && offer.rule !== "C"),
      ) ||
      new Set(offers.map((offer) => offer.serviceId)).size !== offers.length
    )
      throw new Error("unavailable");
    service.replaceChildren(
      ...offers.map((offer) => new Option(offer.serviceName, offer.serviceId)),
    );
    if (demo) {
      const { businessName, tradeId } = offers[0];
      document.title = businessName + " | Check service eligibility";
      document.documentElement.dataset.demo = tradeId;
      by("mark").setAttribute("href", "#mark-" + tradeId);
      by("badge").textContent = "Demo company";
      by("intro").textContent = introductions[tradeId];
      by("sampleZip").hidden = false;
      if (offers.length === 1) by("change").textContent = "Change ZIP";
    }
    renderOffer();
    form.hidden = false;
  } catch (error) {
    fail(error);
  } finally {
    by("loading").hidden = true;
  }
}
load();
