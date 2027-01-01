// Independent keyboard and touch replay. This only uses disposable test offices.
import assert from "node:assert/strict";
import { runSetupQA } from "./setup-browser-qa.mjs";
import { CEDAR, MAPLE } from "./setup-store.mjs";

const company = "cedar-air";
const api = "/api/setup/" + company;
const template = "tree-assessment-v1";
const single = "Single tree assessment";
const yard = "Whole yard assessment";
const card = (id) => "serviceList button[data-service-id='" + id + "']";

async function selected(office, id) {
  await office.field(card(id) + '[aria-pressed="true"]').waitFor();
  await office.ready();
}

async function add(office) {
  await office.press("addService");
  await office.field("cancelService").waitFor();
  assert.equal(await office.field("templateId").inputValue(), "");
  await office.blocked();
}

await runSetupQA(async ({ store, start, open }) => {
  const origin = await start(CEDAR);
  const read = (id) => store.read(CEDAR, company, id);
  const list = () => store.list(CEDAR, company);
  const other = store.list(MAPLE, "maple-air");
  const desk = await open(origin, company, 1440, 900);
  const field = desk.field;
  await selected(desk, "primary");
  await field("businessName").fill("Oak Valley Tree Care");
  await field("tradeId").selectOption("tree-service");
  await field("templateId").selectOption(template);
  await field("serviceName").fill(single);
  const description =
    "We check one tree from the ground and explain what to do next.";
  await field("serviceDescription").fill(description);
  await field("fee").fill("65");
  await desk.press("pay", true);
  await field("calendarOwner").selectOption("crew-1");
  await desk.save();
  await desk.approve();
  const first = read();
  assert.equal(first.draft.serviceName, single);
  assert.equal(first.draft.serviceDescription, description);
  assert.equal(first.draft.feeCents, 6500);
  assert.equal(first.draft.rule, "A");
  assert.deepEqual(first.approved.terms, first.draft);

  // Two differently priced services from one template belong to one office.
  await add(desk);
  for (const key of ["businessName", "color", "zip", "timeZone", "tradeId"])
    assert.equal(await field(key).inputValue(), first.draft[key]);
  await field("templateId").selectOption(template);
  assert.equal(await field("fee").inputValue(), "");
  assert(!(await field("pay").isChecked()));
  assert.equal(await field("calendarOwner").inputValue(), "");
  await field("serviceName").fill(single.toUpperCase());
  const walk =
    "We walk the yard with you and prioritize the trees that need attention.";
  await field("serviceDescription").fill(walk);
  await field("fee").fill("125");
  await field("durationMinutes").fill("75");
  await desk.press("review", true);
  await field("requestContact").selectOption("office");
  await desk.press("save");
  await field("error")
    .filter({ hasText: /name.*already in use/i })
    .waitFor();
  assert.deepEqual(list(), [first]);
  assert.equal(await field("serviceDescription").inputValue(), walk);
  await field("serviceName").fill(yard);
  await desk.save();
  const [, saved] = list();
  const id = saved.serviceId;
  const path = api + "/services/" + id;
  await selected(desk, id);
  assert.equal(saved.revision, 1);
  assert.equal(saved.draft.serviceName, yard);
  assert.equal(saved.draft.serviceDescription, walk);
  assert.equal(saved.draft.templateId, first.draft.templateId);
  assert.equal(saved.draft.rule, "C");
  assert.equal(saved.draft.requestContact, "office");
  assert.equal(saved.draft.feeCents, 12500);
  assert.equal(saved.draft.durationMinutes, 75);
  assert.equal(saved.approved, null);
  await field("serviceName").fill("  ");
  await desk.blocked();
  assert(!(await field("serviceName").evaluate((el) => el.checkValidity())));
  await field("serviceName").fill(yard);
  await desk.approve();
  const second = read(id);
  assert.deepEqual(list(), [first, second]);
  assert.deepEqual(second.approved.terms, saved.draft);
  console.log(
    "Two named services share a template with independent prices and rules. A duplicate name kept the edited draft.",
  );

  // Cancelling a switch must preserve edits. Discarding them must not save.
  await field("fee").fill("12");
  await desk.press(card("primary"));
  await field("discardDialog").waitFor();
  await desk.press("keepEditing");
  assert.equal(await field("fee").inputValue(), "12");
  await desk.press(card("primary"));
  await desk.press("discardChanges");
  await selected(desk, "primary");
  await desk.preview(first.draft);
  assert.deepEqual(list(), [first, second]);

  const phone = await open(origin, company, 390, 844);
  await phone.preview(first.draft);
  await phone.press(card(id));
  await selected(phone, id);
  await phone.page.reload();
  await selected(phone, id);
  await phone.preview(second.draft);
  await phone.field("fee").fill("39");

  // A link opened in this tab must select the matching form and guard edits.
  const primaryURL = desk.page.url();
  const secondURL = primaryURL + "#service=" + id;
  await desk.page.goto(secondURL);
  await selected(desk, id);
  await field("fee").fill("139.50");
  await desk.page.goto(primaryURL + "#service=primary");
  await field("discardDialog").waitFor();
  await desk.press("keepEditing");
  assert.equal(desk.page.url(), secondURL);
  assert.equal(await field("fee").inputValue(), "139.50");
  await desk.save();
  assert.deepEqual(read(id).approved, second.approved);
  await desk.approve();
  const updated = read(id);
  assert.deepEqual(updated.draft, { ...second.draft, feeCents: 13950 });
  assert.deepEqual(updated.approved.terms, updated.draft);
  assert.deepEqual(
    store.readApproval(CEDAR, company, second.revision, id),
    second.approved,
  );
  assert.deepEqual(
    store.readApproval(CEDAR, company, first.revision),
    first.approved,
  );
  await desk.preview(updated.draft, true, "services");
  const summary = await field(card(id)).innerText();
  for (const value of [yard, "$139.50", "Office review"])
    assert(summary.includes(value), value);
  const primary = await field(card("primary")).innerText();
  for (const value of [single, "$65", "Pay at visit"])
    assert(primary.includes(value), value);
  assert.doesNotMatch(
    await field("preview").innerText(),
    /Single tree assessment|\$65/,
  );

  await phone.press("save");
  await phone
    .field("error")
    .filter({ hasText: /out of date/i })
    .waitFor();
  assert(await phone.field("save").isDisabled());
  await phone.reload(id);
  await selected(phone, id);
  await phone.preview(updated.draft);
  await phone.press(card("primary"));
  await selected(phone, "primary");
  await phone.preview(first.draft, true, "services");
  const narrow = await open(origin, company, 320, 640);
  await narrow.press(card(id));
  await selected(narrow, id);
  await narrow.preview(updated.draft, true, "services");
  assert.deepEqual(list(), [first, updated]);
  assert.deepEqual(desk.failed, [["PUT", path, 409]]);
  assert.deepEqual(phone.failed, [["PUT", path, 409]]);
  assert.deepEqual(desk.writes, [
    "PUT " + api,
    "POST " + api + "/approve",
    "PUT " + path,
    "PUT " + path,
    "POST " + path + "/approve",
    "PUT " + path,
    "POST " + path + "/approve",
  ]);
  assert.deepEqual(phone.writes, ["PUT " + path]);
  assert.deepEqual(narrow.writes, []);
  assert.deepEqual(narrow.failed, []);
  console.log(
    "1440, 390 and 320px previews matched. Reload recovered the selected offer. A stale tab could not replace it.",
  );

  const mapleOrigin = await start(MAPLE);
  const maple = await open(mapleOrigin, "maple-air", 390, 844);
  assert.deepEqual(store.list(MAPLE, "maple-air"), other);
  assert.doesNotMatch(
    await maple.page.locator("body").textContent(),
    /Oak Valley|Whole yard|Single tree/i,
  );
  await add(maple);
  await maple.field("templateId").selectOption("hvac-tuneup-v1");
  await maple.press("cancelService");
  await maple.press("discardChanges");
  await selected(maple, "primary");
  assert.deepEqual(maple.writes, []);
  assert.deepEqual(maple.failed, []);
  assert.deepEqual(store.list(MAPLE, "maple-air"), other);
  console.log(
    "The second company's list stayed separate. Cancelling a new service made no write.",
  );
  // A lost create response must resolve the new ID without creating a second copy.
  await add(maple);
  await maple.field("templateId").selectOption("hvac-tuneup-v1");
  await maple.field("fee").fill("0");
  let created;
  await maple.page.route(
    mapleOrigin + "/api/setup/maple-air/services/*",
    async (route) => {
      assert.equal(route.request().method(), "PUT");
      const response = await route.fetch({ maxRedirects: 0 });
      assert.equal(response.status(), 200);
      created = await response.json();
      return route.abort();
    },
    { times: 1 },
  );
  await maple.press("save");
  await maple.field("error").waitFor();
  assert(await maple.field("save").isDisabled());
  assert.equal(created.revision, 1);
  assert.equal(created.draft.feeCents, 0);
  await maple.reload(created.serviceId);
  await selected(maple, created.serviceId);
  await maple.preview(created.draft);
  const createdPath = "/api/setup/maple-air/services/" + created.serviceId;
  assert.deepEqual(maple.writes, ["PUT " + createdPath]);
  assert.deepEqual(maple.failed, [["PUT", createdPath, "aborted"]]);
  assert.deepEqual(store.list(MAPLE, "maple-air"), [...other, created]);
  assert.deepEqual(list(), [first, updated]);
  console.log(
    "Lost create reply recovered by ID with one write. A zero fee survived reload.",
  );
});
