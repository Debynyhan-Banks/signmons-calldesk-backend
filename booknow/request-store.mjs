// Local synthetic requests only. There is deliberately no appointment or slot.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function reject(code = "INVALID_REQUEST") {
  throw Object.assign(new Error(code), { code });
}

function validate(input, fields) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== fields.length ||
    !fields.every(
      (key) => Object.hasOwn(input, key) && typeof input[key] === "string",
    ) ||
    input.service !== "tuneup"
  )
    reject();
}

export function openRequestStore(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS service_rules (
        merchant TEXT NOT NULL CHECK (merchant IN ('cedar-air', 'maple-air')),
        service TEXT NOT NULL CHECK (service = 'tuneup'),
        rule TEXT NOT NULL CHECK (rule = 'C'),
        PRIMARY KEY (merchant, service)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS service_requests (
        id INTEGER PRIMARY KEY,
        merchant TEXT NOT NULL,
        service TEXT NOT NULL,
        intent TEXT NOT NULL,
        reference TEXT NOT NULL UNIQUE,
        zip TEXT NOT NULL CHECK (zip = '44113'),
        source TEXT NOT NULL CHECK (source IN ('google', 'website', 'direct')),
        UNIQUE (merchant, intent),
        FOREIGN KEY (merchant, service) REFERENCES service_rules (merchant, service)
      ) STRICT;
    `);
    return prepareStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepareStore(db) {
  const save = db.prepare(`INSERT INTO service_rules (merchant, service, rule)
    VALUES (?, ?, ?) ON CONFLICT (merchant, service) DO NOTHING`);
  const rule = db.prepare(`SELECT service, rule FROM service_rules
    WHERE merchant = ? AND service = 'tuneup'`);
  const insert = db.prepare(`INSERT INTO service_requests
    (merchant, service, intent, reference, zip, source) VALUES (?, ?, ?, ?, ?, ?)`);
  const records = `SELECT reference, service, zip, source, 'requested' AS status
    FROM service_requests WHERE merchant = ?`;
  const lookup = db.prepare(records + " AND intent = ?");
  const office = db.prepare(records + " ORDER BY id DESC");

  // The server binds the company. Request fields never choose the store scope.
  function forMerchant(merchant) {
    if (!["cedar-air", "maple-air"].includes(merchant)) reject();

    function getRule() {
      const row = rule.get(merchant);
      return row ? { ...row } : null;
    }

    function saveRule(input) {
      validate(input, ["service", "rule"]);
      if (input.rule !== "C") reject();
      save.run(merchant, input.service, input.rule);
      return getRule();
    }

    function find(intent) {
      if (typeof intent !== "string" || !uuid.test(intent)) reject();
      const row = lookup.get(merchant, intent);
      return row ? { ...row } : null;
    }

    function submit(input) {
      validate(input, ["intent", "service", "zip", "source"]);
      const { intent, service, zip, source } = input;
      if (
        !uuid.test(intent) ||
        zip !== "44113" ||
        !["google", "website", "direct"].includes(source)
      )
        reject();

      // Serialize the first write across connections. A retry reads the original
      // receipt, never a replacement or a changed attribution.
      db.exec("BEGIN IMMEDIATE");
      try {
        if (!getRule()) reject("RULE_REQUIRED");
        const prior = find(intent);
        if (prior) {
          if (
            prior.service !== service ||
            prior.zip !== zip ||
            prior.source !== source
          )
            reject("INTENT_CONFLICT");
        } else {
          const reference =
            "RQ-" + randomBytes(16).toString("hex").toUpperCase();
          insert.run(merchant, service, intent, reference, zip, source);
        }
        const receipt = prior ?? find(intent);
        db.exec("COMMIT");
        return receipt;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }

    function list() {
      return office.all(merchant).map((row) => ({ ...row }));
    }

    return { saveRule, getRule, submit, find, list };
  }

  return { forMerchant, close: () => db.close() };
}
