// Verify one private template per company across the desktop and phone editor.
import assert from "node:assert/strict";
import { trades } from "./setup-catalog.mjs";
import { runSetupQA } from "./setup-browser-qa.mjs";
import { CEDAR, MAPLE } from "./setup-store.mjs";

async function selectTrade({ field }, id) {
  await field("tradeId").selectOption(id);
  assert.equal(await field("templateId").inputValue(), "");
  assert(await field("fee").isDisabled());
  assert(await field("save").isDisabled());
  assert(await field("preview").isHidden());
  const trade = trades.find((row) => row.id === id);
  const options = await field("templateId")
    .locator("option")
    .evaluateAll((items) =>
      items
        .filter((item) => item.value)
        .map((item) => [item.value, item.textContent]),
    );
  assert.deepEqual(
    options,
    trade.templates.map((row) => [row.id, row.name]),
  );
}

async function selectTemplate(office, id) {
  const { field, blocked } = office;
  const tradeId = await field("tradeId").inputValue();
  const trade = trades.find((row) => row.id === tradeId);
  const service = trade.templates.find((row) => row.id === id);
  await field("templateId").selectOption(id);
  assert.equal(await field("fee").inputValue(), "");
  assert.equal(await field("pay").isChecked(), false);
  assert.equal(await field("review").isChecked(), false);
  assert.equal(await field("calendarOwner").inputValue(), "");
  assert.equal(await field("requestContact").inputValue(), "");
  assert.equal(await field("acknowledged").isChecked(), false);
  await blocked();
  assert.equal(
    Number(await field("durationMinutes").inputValue()),
    service.durationMinutes,
  );
  assert.equal(await field("exclusions").inputValue(), service.exclusions);
  assert.equal(await field("serviceName").inputValue(), service.name);
  assert.equal(
    await field("serviceDescription").inputValue(),
    service.description,
  );
  for (const [key, value] of Object.entries({
    templateDescription: service.description,
    previewService: service.name,
    previewDescription: service.description,
    previewTrade: trade.label,
    previewFee: "Fee pending",
  }))
    assert.equal((await field(key).textContent()).trim(), value, key);
}

await runSetupQA(async ({ store, start, open }) => {
  const origin = await start(CEDAR);
  const read = () => store.read(CEDAR, "cedar-air");
  const other = store.read(MAPLE, "maple-air");
  const desktop = await open(origin, "cedar-air", 1440, 900);

  // Exercise all matching menus before saving anything. Start from prefilled HVAC.
  for (const trade of [...trades.slice(1), trades[0]]) {
    await selectTrade(desktop, trade.id);
    for (const template of trade.templates)
      await selectTemplate(desktop, template.id);
  }
  assert.deepEqual(desktop.writes, []);
  console.log(
    trades.length +
      " trades and " +
      trades.flatMap((item) => item.templates).length +
      " matching templates verified without saving.",
  );

  await desktop.field("businessName").fill("Clover Pest Care");
  await selectTrade(desktop, "pest-control");
  await selectTemplate(desktop, "pest-inspection-v1");
  await desktop.field("fee").fill("85");
  await desktop.press("pay", true);
  await desktop.field("calendarOwner").selectOption("crew-1");
  await desktop.save();
  const pest = read().draft;
  assert.equal(pest.tradeId, "pest-control");
  assert.equal(pest.templateId, "pest-inspection-v1");
  assert.equal(pest.feeCents, 8500);
  assert.equal(pest.rule, "A");
  const phone = await open(origin, "cedar-air", 390, 844);
  await desktop.approve();
  const first = read().approved;
  assert.deepEqual(first.terms, pest);
  await desktop.preview(pest, true, "trade");
  await phone.preview(pest, true, "trade");

  // Approval in another tab invalidates an older reviewed version.
  await phone.press("acknowledged", true);
  await selectTemplate(phone, "termite-inspection-v1");
  await phone.field("fee").fill("40");
  await phone.press("save");
  await phone.field("error").waitFor();
  assert.deepEqual(phone.failed, [["PUT", "/api/setup/cedar-air", 409]]);
  assert.equal(read().revision, first.revision);
  await phone.reload();
  await phone.preview(pest);
  console.log(
    "Pest inspection matched at 1440px and 390px. A stale template switch was refused.",
  );

  await selectTrade(phone, "tree-service");
  await selectTemplate(phone, "tree-assessment-v1");
  assert.equal(
    await phone.field("businessName").inputValue(),
    pest.businessName,
  );
  await phone.field("businessName").fill("Oak Valley Tree Care");
  await phone.field("color").fill("#254e76");
  await phone.field("fee").fill("65");
  await phone.field("durationMinutes").fill("75");
  await phone.press("review", true);
  await phone.field("requestContact").selectOption("office");
  await phone.save();
  const tree = read().draft;
  assert.equal(tree.tradeId, "tree-service");
  assert.equal(tree.templateId, "tree-assessment-v1");
  assert.equal(tree.durationMinutes, 75);
  assert.equal(tree.feeCents, 6500);
  assert.equal(tree.rule, "C");
  assert.deepEqual(read().approved, first);
  const narrow = await open(origin, "cedar-air", 320, 640);
  await narrow.approve();
  await narrow.preview(tree, true, "trade");
  assert.equal(await narrow.field("templateId").inputValue(), tree.templateId);
  assert.deepEqual(read().approved.terms, tree);
  assert.deepEqual(
    store.readApproval(CEDAR, "cedar-air", first.revision),
    first,
  );
  assert.doesNotMatch(
    await narrow.field("preview").textContent(),
    /Clover|Pest inspection|Heating & cooling/i,
  );
  const maple = await open(await start(MAPLE), "maple-air", 390, 844);
  await maple.preview(other.draft);
  assert.doesNotMatch(
    await maple.page.locator("body").textContent(),
    /Clover|Oak Valley/,
  );
  assert.deepEqual(store.read(MAPLE, "maple-air"), other);
  console.log(
    "320px tree service retained edited terms, previous approval and separate office identity.",
  );

  // A retired or unrecognized template cannot silently become a different service.
  const missingTemplate = trades.map((trade) => ({
    ...trade,
    templates: trade.templates.filter((item) => item.id !== tree.templateId),
  }));
  for (const catalog of [[], missingTemplate]) {
    await narrow.page.route(
      origin + "/api/setup/cedar-air/catalog",
      async (route) => {
        const response = await route.fetch({ maxRedirects: 0 });
        const current = await response.json();
        await route.fulfill({ json: { ...current, trades: catalog } });
      },
      { times: 1 },
    );
    await narrow.page.reload();
    await narrow.field("error").waitFor();
    assert(await narrow.field("save").isDisabled());
    assert(await narrow.field("approve").isDisabled());
    assert(await narrow.field("showPreview").isDisabled());
    assert(await narrow.field("preview").isHidden());
  }
  for (const office of [desktop, narrow, maple])
    assert.deepEqual(office.failed, []);
  assert.deepEqual(narrow.writes, ["POST /api/setup/cedar-air/approve"]);
  assert.deepEqual(desktop.writes, [
    "PUT /api/setup/cedar-air",
    "POST /api/setup/cedar-air/approve",
  ]);
  assert.deepEqual(phone.writes, [
    "PUT /api/setup/cedar-air",
    "PUT /api/setup/cedar-air",
  ]);
  assert.deepEqual(maple.writes, []);
  console.log(
    "Missing catalog entry blocked editing and preview without a fallback.",
  );
});
