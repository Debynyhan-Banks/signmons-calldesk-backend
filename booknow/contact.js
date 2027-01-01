"use strict";

// Only the random test intent is retained in this tab. Never store codes or
// infer a booking or text preference from the result of the phone check.
const by = (id) => document.getElementById(id);
const sample = by("sample");
const key = "booknow.contact.cedar-air";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digits = /^[0-9]{6}$/;
const copy = {
  READY: [
    "Verify your phone",
    "Use the sample phone ending in 0142. We’ll show a code here. This check won’t sign you up for reminders.",
  ],
  CODE: [
    "Enter the sample code",
    "Use only the code shown below. No text was sent.",
  ],
  LOCKED: [
    "No attempts left",
    "We couldn’t verify this sample phone after three tries. Nothing is booked. The office can help you verify your number.",
  ],
  ASSISTED: [
    "Get help by phone",
    "In a real booking, call the number on the contractor’s website. Here’s what you could say to Cedar & Air.",
  ],
  VERIFIED: [
    "Phone verified",
    "Your time isn’t reserved yet. Review the fee and choose whether you’d like a reminder.",
  ],
  CONFIRMED: [
    "Test visit confirmed",
    "Your sample visit is on the office calendar.",
  ],
  OCCUPIED: [
    "Time unavailable",
    "Another test visit has taken this time. No booking was made for this tab.",
  ],
};
let intent;
let latest;
let loading = false;

function verify(ok) {
  if (!ok) throw new Error("Check the visit status");
}

function validate(data, body) {
  const { state, visit, remaining, reference, reminders } = data;
  verify(
    Object.keys(data).length === 5 &&
      typeof state === "string" &&
      Object.hasOwn(copy, state) &&
      Object.keys(visit).length === 8 &&
      visit.company === "cedar-air" &&
      visit.businessName === "Cedar & Air" &&
      visit.serviceName === "Heating & cooling diagnostic" &&
      visit.start === "2027-03-09T14:30:00.000Z" &&
      visit.end === "2027-03-09T15:30:00.000Z" &&
      visit.feeCents === 9900 &&
      visit.revision === 2 &&
      visit.timeZone === "America/New_York",
  );
  if (state === "CODE") verify([1, 2, 3].includes(remaining));
  else verify(remaining === (state === "READY" ? 3 : 0));

  if (state === "CONFIRMED") {
    verify(
      typeof reference === "string" &&
        /^BN-[A-F0-9]{8}$/.test(reference) &&
        typeof reminders === "boolean",
    );
  } else verify(reference === null && reminders === null);
  if (body.action === "start") verify(state === "CODE");
  if (body.action === "help") verify(state === "ASSISTED");
  if (body.action === "verify") {
    verify(
      state === "VERIFIED" ||
        (remaining === latest.remaining - 1 &&
          state === (remaining ? "CODE" : "LOCKED")),
    );
  }
  if (body.action === "confirm")
    verify(state === "CONFIRMED" && reminders === body.reminders);
  if (latest) {
    // Reject stale responses that revive attempts or replace a saved choice.
    verify(remaining <= latest.remaining);
    if (latest.state === "CONFIRMED")
      verify(reference === latest.reference && reminders === latest.reminders);
    if (latest.state === "OCCUPIED") verify(state === "OCCUPIED");
    if (latest.state === "LOCKED")
      verify(["LOCKED", "ASSISTED", "OCCUPIED"].includes(state));
    if (latest.state === "ASSISTED")
      verify(["ASSISTED", "OCCUPIED"].includes(state));
  }
}

function codeError(message) {
  by("invalid").textContent = message;
  by("invalid").hidden = !message;
  by("code").setAttribute("aria-invalid", String(Boolean(message)));
}

function render({ state, remaining, reference, visit, reminders }) {
  const { timeZone } = visit;
  const date = new Date(visit.start);
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  by("date").textContent = date.toLocaleDateString("en-US", {
    dateStyle: "full",
    timeZone,
  });
  by("time").textContent =
    time.format(date) + " – " + time.format(new Date(visit.end)) + " Eastern";
  by("fee").textContent = "$" + visit.feeCents / 100;
  by("service").textContent = visit.serviceName;
  const [title, message] = copy[state];
  by("status").textContent = title;
  by("message").textContent = message;
  by("start").hidden = state !== "READY";
  by("verification").hidden = state !== "CODE";
  by("attempts").textContent =
    remaining + (remaining === 1 ? " attempt left" : " attempts left");
  codeError(
    state === "CODE" && remaining < 3
      ? "That code didn’t match. Check all six digits."
      : "",
  );
  by("help").hidden = !["READY", "CODE", "LOCKED"].includes(state);
  by("assistance").hidden = state !== "ASSISTED";
  by("review").hidden = state !== "VERIFIED";
  by("receipt").hidden = state !== "CONFIRMED";
  by("reference").textContent = reference ?? "";
  by("choice").textContent = reminders ? "On" : "Off";
  by("booking").textContent =
    state === "CONFIRMED"
      ? "Confirmed"
      : state === "OCCUPIED"
        ? "Unavailable"
        : "No time held";
  sample.dataset.state = state;
  by("summary").hidden = false;
}

async function update(action, fields = {}, focus = true) {
  if (loading) return;
  loading = true;
  sample.setAttribute("aria-busy", "true");
  sample.dataset.state = "LOADING";
  by("code").value = "";
  by("accepted").checked = by("reminders").checked = false;
  by("confirm").disabled = true;
  by("summary").hidden = by("actions").hidden = by("error").hidden = true;
  by("loading").hidden = false;
  try {
    if (!intent) {
      intent = sessionStorage.getItem(key) ?? crypto.randomUUID();
      verify(uuid.test(intent));
      sessionStorage.setItem(key, intent);
    }
    verify(sessionStorage.getItem(key) === intent);
    const body = { action, intent, ...fields };
    const reply = await fetch("/api/contact-demo/cedar-air", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    verify(reply.status === 200);
    const data = await reply.json();
    validate(data, body);
    render(data);
    latest = data;
  } catch {
    sample.dataset.state = "ERROR";
    by("error").hidden = false;
  } finally {
    by("actions").hidden = !["ERROR", "CONFIRMED"].includes(
      sample.dataset.state,
    );
    by("loading").hidden = true;
    sample.setAttribute("aria-busy", "false");
    loading = false;
  }
  if (sample.dataset.state === "ERROR") by("error").focus();
  else if (focus)
    by(sample.dataset.state === "CODE" ? "code" : "status").focus();
}

const active = () => sample.dataset.state;
by("start").onclick = () => {
  if (active() === "READY") update("start");
};
by("help").onclick = () => {
  if (["READY", "CODE", "LOCKED"].includes(active())) update("help");
};
by("verification").onsubmit = (event) => {
  event.preventDefault();
  if (active() !== "CODE") return;
  const code = by("code").value.trim();
  if (!digits.test(code)) {
    codeError("Enter all six digits from the sample text.");
    by("code").focus();
    return;
  }
  update("verify", { code });
};
by("code").oninput = () => codeError("");
by("accepted").onchange = () => {
  by("confirm").disabled = active() !== "VERIFIED" || !by("accepted").checked;
};
by("review").onsubmit = (event) => {
  event.preventDefault();
  if (active() === "VERIFIED" && by("accepted").checked)
    update("confirm", {
      revision: latest.visit.revision,
      accepted: true,
      reminders: by("reminders").checked,
    });
};
by("restart").onclick = () => {
  if (active() !== "ASSISTED") return;
  sessionStorage.removeItem(key);
  intent = latest = null;
  update("status");
};
by("check").onclick = () => update("status");
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update("status");
});
update("status", {}, false);
