"use strict";

const by = (id) => document.getElementById(id);
const plans = ["basic", "plus"];
const states = {
  SCHEDULED: "Scheduled",
  STOPPED: "Stopped",
  FAILED: "Failed",
  NO_REPLY: "No reply",
};
const labels = { email: "Email", text: "Text" };
const days = {
  basic: ["2027-01-12", "2027-01-19"],
  plus: ["2027-01-26", "2027-02-02"],
};
const zone = "America/New_York";
const date = (iso, style) =>
  new Date(iso).toLocaleDateString("en-US", { timeZone: zone, ...style });
const time = (iso) =>
  new Date(iso).toLocaleTimeString("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
  });
const dueAt = (day) =>
  new Date(Date.parse(day + "T14:30:00.000Z") - 86400000).toISOString();
let plan = "basic";
let saved;
let busy = false;

function check(ok) {
  if (!ok) throw new Error("Unverified reminder status");
}

// Show only the selected sample. Never turn a stale schedule or an
// inconsistent reply into a successful consent change.
function validate(data, request) {
  const {
    reference,
    version,
    status,
    start,
    end,
    moved,
    email,
    text,
    reminders,
    followUp,
  } = data;
  check(
    Object.keys(data).length === 11 &&
      data.plan === plan &&
      status === "BOOKED" &&
      typeof reference === "string" &&
      /^BN-[0-9A-F]{8}$/.test(reference) &&
      typeof version === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        version,
      ) &&
      [email, text, moved].every((value) => typeof value === "boolean") &&
      (!text || plan === "plus") &&
      Array.isArray(reminders),
  );
  const day = days[plan][Number(moved)];
  check(start === day + "T14:30:00.000Z" && end === day + "T15:30:00.000Z");
  const due = dueAt(day);
  const initial = dueAt(days[plan][0]);
  const seen = new Map();
  for (const row of reminders) {
    check(
      Object.keys(row).length === 3 &&
        ["email", "text"].includes(row.channel) &&
        (plan === "plus" || row.channel === "email") &&
        (row.due === initial || row.due === due) &&
        typeof row.state === "string" &&
        Object.hasOwn(states, row.state) &&
        (row.state !== "SCHEDULED" || (row.due === due && data[row.channel])),
    );
    const key = row.due + row.channel;
    check(!seen.has(key));
    seen.set(key, row.state);
  }
  check(seen.has(initial + "email"));
  for (const channel of Object.keys(labels)) {
    const state = seen.get(due + channel);
    if (data[channel]) check(state && state !== "STOPPED");
  }
  const current = reminders
    .filter((row) => row.due === due)
    .map((row) => row.state);
  check(
    followUp ===
      (current.includes("FAILED")
        ? "FAILED"
        : current.includes("NO_REPLY")
          ? "NO_REPLY"
          : "NONE"),
  );
  if (!request) return;
  check(version !== request.version);
  if (request.action === "reset") {
    check(
      reference !== saved.reference &&
        !moved &&
        email &&
        !text &&
        reminders.length === 1 &&
        current[0] === "SCHEDULED",
    );
    return;
  }
  check(
    reference === saved.reference &&
      moved === (saved.moved || request.action === "move"),
  );
  const choices = request.action === "save" ? request : saved;
  check(email === choices.email && text === choices.text);
  if (request.action === "fail" || request.action === "noReply")
    check(
      seen.get(request.due + request.channel) ===
        (request.action === "fail" ? "FAILED" : "NO_REPLY"),
    );
  for (const row of saved.reminders) {
    const state = seen.get(row.due + row.channel);
    check(state);
    if (row.state === "FAILED" || row.state === "NO_REPLY")
      check(state === row.state);
    if (request.action === "move" && row.state === "SCHEDULED")
      check(state === "STOPPED");
  }
}

function makeRow({ channel, due, state }) {
  const item = by("row").content.firstElementChild.cloneNode(true);
  Object.assign(item.dataset, { channel, due, state });
  item.querySelector("strong").textContent = labels[channel];
  item.querySelector("span").textContent = states[state];
  item.querySelector("p").textContent =
    date(due, { weekday: "short", month: "short", day: "numeric" }) +
    " · " +
    time(due) +
    " Eastern";
  const buttons = item.querySelector(".buttons");
  if (state !== "SCHEDULED") buttons.remove();
  else
    for (const action of ["fail", "noReply"]) {
      const button = buttons.querySelector("." + action);
      button.setAttribute(
        "aria-label",
        button.textContent.trim() + " for " + channel,
      );
      button.onclick = () => update({ action, channel, due });
    }
  return item;
}

function preferences() {
  const dirty =
    by("email").checked !== saved.email || by("text").checked !== saved.text;
  by("save").disabled = !dirty;
  by("discard").hidden = by("unsaved").hidden = !dirty;
  by("result").hidden = true;
  for (const button of document.querySelectorAll(
    "#samples button, .terms button, nav button",
  ))
    button.disabled = dirty;
}

function render() {
  const { reference, start, end, moved, email, text, reminders, followUp } =
    saved;
  by("reference").textContent = reference;
  by("date").textContent = date(start, { dateStyle: "full" });
  by("time").textContent = time(start) + " – " + time(end) + " Eastern";
  by("email").checked = email;
  by("text").checked = text;
  by("text").disabled = by("sms").hidden = plan === "basic";
  by("permission").textContent =
    "This example starts with permission for email only." +
    (plan === "plus"
      ? " Text reminders are optional for this visit. Phone verification alone never enables texts."
      : "");
  by("reminders").replaceChildren(...reminders.map(makeRow));
  by("none").hidden = reminders.some((row) => row.state === "SCHEDULED");
  by("move").hidden = moved;
  by("moveHint").textContent = moved
    ? "Sample visit moved one week later. Only the new date can have scheduled reminders."
    : "See what happens when this sample visit moves one week later.";
  by("followUp").hidden = followUp === "NONE";
  const due = dueAt(days[plan][Number(moved)]);
  const outcomes = reminders.filter(
    (row) => row.due === due && ["FAILED", "NO_REPLY"].includes(row.state),
  );
  by("followUp").querySelector("p").textContent =
    outcomes
      .map(
        (row) =>
          labels[row.channel] +
          " · " +
          (row.state === "FAILED" ? "Delivery failed." : "No reply."),
      )
      .join(" ") + " Follow up directly. The visit stays booked.";
  by("noResend").hidden = followUp === "NONE";
  by("summary").hidden = by("reset").hidden = false;
  preferences();
}

const messages = {
  save: "Preferences saved. Your visit stays booked.",
  move: "Sample visit moved. Old reminders have stopped.",
  reset: "New sample visit ready.",
  fail: "Delivery failed. Office follow-up needed. The visit stays booked.",
  noReply: "No reply. Office follow-up needed. The visit stays booked.",
  refresh: "Showing saved preferences.",
};

async function update(change = null, refresh = false) {
  if (busy || (change && !saved)) return;
  busy = true;
  const request = change ? { ...change, version: saved.version } : null;
  by("main").setAttribute("aria-busy", "true");
  by("summary").hidden =
    by("actions").hidden =
    by("result").hidden =
    by("error").hidden =
      true;
  by("loading").hidden = false;
  for (const option of plans) {
    by(option).disabled = true;
    by(option).setAttribute("aria-pressed", String(option === plan));
  }
  let target;
  let stale = false;
  try {
    const reply = await fetch("/api/reminder-demo/cedar-air/" + plan, {
      method: request ? "POST" : "GET",
      ...(request && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      }),
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    stale = reply.status === 409;
    check(reply.status === 200);
    const data = await reply.json();
    validate(data, request);
    saved = data;
    render();
    if (change || refresh) {
      target = by("result");
      target.textContent = messages[change?.action ?? "refresh"];
      target.hidden = false;
    }
  } catch {
    saved = null;
    target = by("error");
    target.textContent = stale
      ? "This example has changed. Select Refresh to review the latest information."
      : "We couldn’t verify these reminders. Select Refresh to check what was saved.";
    target.hidden = false;
    by("summary").hidden = by("reset").hidden = true;
    by("refresh").disabled = false;
    for (const option of plans) by(option).disabled = plan === option;
  } finally {
    by("loading").hidden = true;
    by("actions").hidden = false;
    by("main").setAttribute("aria-busy", "false");
    busy = false;
  }
  target?.focus();
}

for (const option of plans)
  by(option).onclick = () => {
    if (plan === option || busy) return;
    plan = option;
    update().then(() => {
      if (saved) by(option).focus();
    });
  };
by("preferences").onchange = preferences;
by("preferences").onsubmit = (event) => {
  event.preventDefault();
  if (!by("save").disabled)
    update({
      action: "save",
      email: by("email").checked,
      text: by("text").checked,
    });
};
by("discard").onclick = () => {
  render();
  by("email").focus();
};
by("move").onclick = () => update({ action: "move" });
by("reset").onclick = () => update({ action: "reset" });
by("refresh").onclick = () => update(null, true);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) update();
});
update();
