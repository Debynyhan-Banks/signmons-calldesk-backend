const pages = {
  START: [
    "Check the test calendar",
    "Use the Google account your office reviewed. BookNow asks to see your email and calendar list. It checks your email and reads details for just the selected test calendar.",
  ],
  MATCHED: [
    "Test calendar matched",
    "The signed-in account and calendar details match the office selection. This check does not enable booking.",
  ],
  STALE: [
    "Calendar selection changed",
    "The office selection changed during the check. Review the current selection before relying on a result.",
  ],
  MISMATCH: [
    "Calendar details differ",
    "The calendar did not match the reviewed details. Check the calendar, owner, access level and time zone with your office.",
  ],
  UNAVAILABLE: [
    "Check unavailable",
    "BookNow could not verify the account and calendar. The office selection remains unconfirmed.",
  ],
  INELIGIBLE: [
    "Calendar not ready",
    "Review the office selection and the dedicated test calendar before starting a new check.",
  ],
  CANCELLED: ["Check cancelled", "BookNow did not confirm a calendar."],
} as const;

export function renderCalendarPage(
  stage: keyof typeof pages,
  calendarName?: "Eternity-BookNow Test",
): string {
  const [heading, detail] = pages[stage];
  const start = stage === "START";
  const controls = `<div class="actions">
    <form method="post"><button type="submit">Continue to Google</button></form>
    <form method="post" action="./cancel"><button type="submit">Cancel</button></form>
  </div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${heading} | Signmons BookNow</title>
<style>
* { box-sizing: border-box }
body { margin: 0; padding: clamp(1rem, 9vh, 6rem) .75rem; background: #f5f6ee;
  color: #153930; font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
main { --pad: clamp(1.125rem, 5vw, 2.25rem); max-width: 34rem; margin: auto; background: white;
  border: 1px solid #d5e2d9; border-radius: 1.25rem; box-shadow: 0 14px 36px #1539300f }
header { display: flex; align-items: center; gap: .9rem; padding: 1.25rem var(--pad);
  background: #103d33; color: white; border-radius: 1.2rem 1.2rem 0 0; font: 600 1.4rem Georgia, serif }
svg { flex: none }
.content { padding: var(--pad) }
.office { margin: 1rem 0; padding: .8rem 1rem; background: #f0f6f1; border: 1px solid #d5e2d9; border-radius: .75rem }
.office span { display: block; color: #39594f; font-size: .92rem }
h1 { font-size: clamp(1.6rem, 5vw, 2rem); letter-spacing: -.035em; line-height: 1.14; text-wrap: balance }
p, h1 { margin: 0 }
p + p, h1 + p { margin-top: .9rem }
.scope { border-left: 3px solid #418264; padding-left: .85rem; color: #39594f; font-size: .95rem }
.actions { display: grid; grid-template-columns: 2fr 1fr; gap: .8rem; margin-top: 1.5rem }
button { width: 100%; min-height: 3rem; padding: .65rem; border-radius: .7rem; cursor: pointer;
  font: inherit; font-weight: 650; background: white; border: 1px solid #709587; color: #12533f }
form:first-child button { background: #12634f; color: white; border-color: #12634f }
button:hover { text-decoration: underline; text-underline-offset: .2em }
button:focus-visible { outline: 3px solid #995311; outline-offset: 4px }
@media (max-width: 28rem) { .actions { grid-template-columns: 1fr } body { padding-top: 1rem } }
</style>
</head>
<body>
<main>
  <header>
    <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true" fill="none" stroke-width="3" stroke-linecap="round">
      <rect x="3" y="6" width="34" height="31" rx="6" fill="#fff5dc"/>
      <path fill="#ffb663" d="M3 16v-4a6 6 0 0 1 6-6h22a6 6 0 0 1 6 6v4z"/>
      <path stroke="#a8dfba" d="M12 3v7m16-7v7"/>
      <path stroke="#176650" d="M11 23h2m6 0h2m6 0h2m-18 7h2m6 0h2"/>
    </svg>
    Signmons BookNow
  </header>
  <div class="content">
    <h1>${heading}</h1>
    ${calendarName ? `<div class="office"><strong>${calendarName}</strong><span>Crew 1 · Eastern time</span></div>` : ""}
    <p>${detail}</p>
    <p class="scope"><strong>One-time, read-only check.</strong> BookNow does not read or change events or keep access. Google may remember your permission.</p>
    ${start ? controls : "<p>You can close this tab.</p>"}
  </div>
</main>
</body>
</html>`;
}
