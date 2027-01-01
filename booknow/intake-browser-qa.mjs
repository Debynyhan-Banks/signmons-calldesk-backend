// Exercise the private office and homeowner views with disposable records only.
import assert from "node:assert/strict";
import { runSetupQA } from "./setup-browser-qa.mjs";
import { getQuestions } from "./setup-questions.mjs";
import { CEDAR, MAPLE } from "./setup-store.mjs";

const company = "cedar-air";
const tree = "tree-assessment-v1";
const pest = "pest-inspection-v1";
const treeIds = ["tree-count-v1", "tree-location-v1"];
const pestIds = ["pest-kind-v1", "pest-area-v1"];
const card = (id) => "serviceList button[data-service-id='" + id + "']";
const choose = (office, id) => office.press("ask-" + id, true);

async function switchTo(office, id) {
  await office.press(card(id));
  await office.field(card(id) + '[aria-pressed="true"]').waitFor();
  await office.ready();
}

// The sample selections only belong in the local, unsent preview.
async function sample(office, terms, answers, capture = false) {
  const { field, page, press } = office;
  const mobile = page.viewportSize().width < 600;
  const questions = getQuestions(terms.templateId).filter((q) =>
    terms.questionIds.includes(q.id),
  );
  const labels = questions.map((q) => q.label);
  for (const label of labels)
    assert((await field("approvalSummary").innerText()).includes(label));
  if (mobile) await press("showPreview");
  await field("preview").waitFor();
  assert.equal(await field("previewQuestions select").count(), labels.length);
  assert(await field("answerSummary").isHidden());
  assert(await field("previewAction").isDisabled());
  if (terms.visitType === "estimate") {
    assert.match(
      await field("previewDetail").innerText(),
      /fee covers the estimate visit only.*work is quoted separately/i,
    );
    assert.equal(
      await field("previewPurpose").innerText(),
      "Estimate visit fee",
    );
    assert.equal(
      await field("previewAction").innerText(),
      "Request an estimate visit",
    );
    assert.match(
      await field("previewDetail").innerText(),
      /no work is booked/i,
    );
    assert.doesNotMatch(
      await field("preview").innerText(),
      /See available times|Pay at visit/i,
    );
  } else {
    assert(await field("previewPurpose").isHidden());
    assert.equal(
      await field("previewAction").innerText(),
      "See available times",
    );
    assert.doesNotMatch(await field("preview").innerText(), /estimate visit/i);
  }
  const url = page.url();
  const requests = [];
  const record = (r) => requests.push(r.method() + " " + r.url());
  page.on("request", record);
  for (const [i, q] of questions.entries()) {
    const control = field("sample-" + q.id);
    assert(await control.isVisible());
    assert.equal(await control.inputValue(), "");
    assert.equal(
      await page.getByRole("combobox", { name: q.label, exact: true }).count(),
      1,
    );
    const values = await control
      .locator("option")
      .evaluateAll((nodes) => nodes.map((node) => node.value));
    assert.deepEqual(values, ["", ...q.options]);
    await control.selectOption("Not sure");
    assert.match(await field("answerSummary").innerText(), /Not sure/);
    await control.selectOption(answers[i]);
  }
  assert.deepEqual(await field("sampleAnswers dt").allTextContents(), labels);
  assert.deepEqual(await field("sampleAnswers dd").allTextContents(), answers);
  assert.equal(page.url(), url);
  assert.deepEqual(
    await page.evaluate(async () => [
      globalThis.localStorage.length,
      globalThis.sessionStorage.length,
      await globalThis.indexedDB.databases(),
      await globalThis.caches.keys(),
    ]),
    [0, 0, [], []],
  );
  assert.deepEqual(await page.context().cookies(), []);
  assert.deepEqual(requests, []);
  page.off("request", record);
  await office.preview(terms, capture, "intake");
  assert(await field("save").isDisabled());
}

await runSetupQA(async ({ store, start, open }) => {
  const origin = await start(CEDAR);
  const list = () => store.list(CEDAR, company);
  const other = store.list(MAPLE, "maple-air");
  const desk = await open(origin, company, 1440, 900);
  const { field, press } = desk;
  await field("businessName").fill("Oak Valley Outdoor Care");
  await field("tradeId").selectOption("tree-service");
  await field("templateId").selectOption(tree);
  assert(await field("previewQuestions").isHidden());
  await field("fee").fill("249");
  await press("pay", true);
  await field("calendarOwner").selectOption("crew-1");
  await press("estimateVisit", true);
  assert.equal(await field("fee").inputValue(), "");
  assert.equal(await field("previewFee").innerText(), "Fee pending");
  assert(await field("review").isChecked());
  assert(await field("pay").isDisabled());
  assert.equal(await field("calendarOwner").inputValue(), "");
  await field("fee").fill("0");
  assert.equal(await field("previewFee").innerText(), "$0");
  assert.match(
    await field("previewDetail").innerText(),
    /estimate visit is free/i,
  );
  assert.equal(await field("previewPurpose").innerText(), "Estimate visit fee");
  await press("serviceVisit", true);
  assert.equal(await field("fee").inputValue(), "");
  assert(await field("previewPurpose").isHidden());
  assert(await field("pay").isEnabled());
  await press("estimateVisit", true);
  await field("fee").fill("65");
  await field("requestContact").selectOption("office");
  await choose(desk, treeIds[1]);
  await choose(desk, treeIds[0]);
  // A save with illustrative answers on screen sends only the new configuration.
  await field("sample-" + treeIds[1]).selectOption("Several areas");
  const sent = desk.page.waitForRequest((r) => r.method() === "PUT");
  await desk.save();
  const payload = (await sent).postDataJSON();
  assert.deepEqual(payload, {
    serviceId: "primary",
    expectedRevision: 0,
    draft: list()[0].draft,
  });
  assert.doesNotMatch(JSON.stringify(payload), /Several areas/);
  assert(await field("answerSummary").isHidden());
  await press("acknowledged", true);
  assert(await field("approve").isEnabled());
  await choose(desk, treeIds[1]);
  await desk.blocked();
  assert(!(await field("acknowledged").isChecked()));
  await choose(desk, treeIds[1]);
  await desk.approve();
  const [first] = list();
  const estimate = first.draft;
  assert.equal(estimate.visitType, "estimate");
  assert.equal(estimate.rule, "C");
  assert.equal(estimate.calendarOwner, null);
  assert.equal(estimate.requestContact, "office");
  assert.equal(estimate.feeCents, 6500);
  assert.deepEqual(estimate.questionIds, treeIds);
  assert.deepEqual(first.approved.terms, estimate);
  const treeAnswers = ["2–3 trees", "Backyard"];
  await sample(desk, estimate, treeAnswers);
  await choose(desk, treeIds[1]);
  assert.equal(await field("sample-" + treeIds[1]).count(), 0);
  assert.doesNotMatch(await field("answerSummary").innerText(), /Backyard/);
  await choose(desk, treeIds[1]);
  assert.equal(await field("sample-" + treeIds[1]).inputValue(), "");
  assert(await field("save").isDisabled());
  await press("addService");
  await field("tradeId").selectOption("pest-control");
  await field("templateId").selectOption(pest);
  assert(await field("serviceVisit").isChecked());
  assert(await field("pay").isEnabled());
  assert(await field("answerSummary").isHidden());
  assert(await field("previewQuestions").isHidden());
  await field("fee").fill("85");
  await press("pay", true);
  await field("calendarOwner").selectOption("crew-1");
  await choose(desk, pestIds[0]);
  await desk.save();
  await desk.approve();
  const [, second] = list();
  const { serviceId: id, draft: inspection } = second;
  assert.equal(inspection.visitType, "service");
  assert.equal(inspection.rule, "A");
  assert.deepEqual(inspection.questionIds, [pestIds[0]]);
  assert.deepEqual(second.approved.terms, inspection);
  await sample(desk, inspection, ["Ants"]);
  await switchTo(desk, "primary");
  await sample(desk, estimate, treeAnswers, true);
  console.log(
    "Estimate and service visits kept separate fees, rules and intake. Sample changes stayed in the preview.",
  );

  const phone = await open(origin, company, 390, 844);
  await sample(phone, estimate, treeAnswers, true);
  await phone.page.reload();
  await phone.ready();
  await sample(phone, estimate, treeAnswers);
  await switchTo(phone, id);
  await sample(phone, inspection, ["Rodents"]);
  const narrow = await open(origin, company, 320, 680);
  await switchTo(narrow, id);
  await choose(narrow, pestIds[1]);
  await narrow.save();
  assert.deepEqual(list()[1].approved, second.approved);
  await narrow.approve();
  const [, updated] = list();
  assert.deepEqual(updated.approved.terms, {
    ...inspection,
    questionIds: pestIds,
  });
  assert.deepEqual(
    store.readApproval(CEDAR, company, second.revision, id),
    second.approved,
  );
  await sample(narrow, updated.draft, ["Ants", "Indoors"], true);
  await switchTo(narrow, "primary");
  await sample(narrow, estimate, treeAnswers);
  console.log(
    "1440, 390 and 320px matched. Reload cleared answers. New intake retained the previous approval.",
  );

  // A stale tab must not replace a newer selection, even on this same service.
  await choose(phone, pestIds[0]);
  await phone.press("save");
  await phone
    .field("error")
    .filter({ hasText: /out of date/i })
    .waitFor();
  await phone.reload(id);
  await sample(phone, updated.draft, ["Ants", "Outdoors"]);
  assert.deepEqual(phone.failed, [
    ["PUT", "/api/setup/" + company + "/services/" + id, 409],
  ]);
  assert.deepEqual(list(), [first, updated]);
  assert.deepEqual(store.list(MAPLE, "maple-air"), other);
  assert.deepEqual(desk.failed, []);
  assert.deepEqual(narrow.failed, []);
  const base = "/api/setup/" + company;
  const path = base + "/services/" + id;
  const update = (route) => ["PUT " + route, "POST " + route + "/approve"];
  assert.deepEqual(desk.writes, [...update(base), ...update(path)]);
  assert.deepEqual(phone.writes, ["PUT " + path]);
  assert.deepEqual(narrow.writes, update(path));

  // The service cannot be reviewed without the questions that its owner approved.
  await desk.page.route(
    origin + "/api/setup/" + company + "/catalog",
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const catalog = await response.json();
      delete catalog.questions[tree];
      await route.fulfill({ json: catalog });
    },
    { times: 1 },
  );
  await desk.page.reload();
  await field("error").waitFor();
  assert(await field("save").isDisabled());
  assert(await field("approve").isDisabled());
  assert(await field("preview").isHidden());
  console.log(
    "Stale edits and an incomplete question catalog were blocked. The other office was unchanged.",
  );
});
