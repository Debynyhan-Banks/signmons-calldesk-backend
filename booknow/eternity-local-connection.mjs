// Trusted local caller preparation only. This module never opens the callback
// listener or begins consent. The caller owns the independently reviewed target.
import { isEmail } from "class-validator";
import { readBookNowTestWebClient } from "./eternity-credentials.mjs";
import { ETERNITY_TEST_SELECTION } from "./eternity-office.mjs";

const selectionKeys = [...Object.keys(ETERNITY_TEST_SELECTION), "version"];
const targetKeys = [
  ...selectionKeys,
  "purpose",
  "googleCalendarId",
  "dataOwner",
];

function unavailable() {
  return new Error("Calendar check unavailable");
}

// Accept only the exact data fields; getters, symbols and custom prototypes
// are not part of the private handoff contract.
function exactRecord(value, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw unavailable();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || !keys.every((key) => own.includes(key)))
    throw unavailable();

  return Object.fromEntries(
    keys.map((key) => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field || !Object.hasOwn(field, "value")) throw unavailable();
      return [key, field.value];
    }),
  );
}

function reviewedTarget(input) {
  const target = exactRecord(input, targetKeys);
  if (
    !Object.entries(ETERNITY_TEST_SELECTION).every(
      ([key, value]) => target[key] === value,
    ) ||
    typeof target.version !== "string" ||
    /\s/.test(target.version) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      target.version,
    ) ||
    target.purpose !== "dedicated-test" ||
    typeof target.googleCalendarId !== "string" ||
    target.googleCalendarId.length > 1024 ||
    /\s/.test(target.googleCalendarId) ||
    // Keep the same secondary-ID format as google-calendar-list-reader.ts.
    !/^[a-z0-9][a-z0-9_-]*@group\.calendar\.google\.com$/.test(
      target.googleCalendarId,
    ) ||
    typeof target.dataOwner !== "string" ||
    /\s/.test(target.dataOwner) ||
    !isEmail(target.dataOwner, { allow_utf8_local_part: false })
  )
    throw unavailable();
  return Object.freeze(target);
}

function requireCurrentSelection(office, read, target) {
  if (office.selectionForCheck !== read) throw unavailable();
  const current = exactRecord(
    read.call(office, ETERNITY_TEST_SELECTION.company),
    selectionKeys,
  );
  if (
    office.selectionForCheck !== read ||
    !selectionKeys.every((key) => current[key] === target[key])
  )
    throw unavailable();
}

export function prepareEternityLocalConnection(settings) {
  try {
    const {
      office,
      target: input,
      credentialFile,
    } = exactRecord(settings, ["office", "target", "credentialFile"]);
    if (!office || typeof office.selectionForCheck !== "function")
      throw unavailable();
    const read = office.selectionForCheck;
    const target = reviewedTarget(input);
    requireCurrentSelection(office, read, target);
    const client = Object.freeze(
      exactRecord(readBookNowTestWebClient(credentialFile), [
        "clientId",
        "clientSecret",
      ]),
    );
    requireCurrentSelection(office, read, target);

    // Neither the credential path nor raw provider configuration can escape
    // as a field of the settings passed to startEternityCalendarCheck.
    return Object.freeze({ office, target, client });
  } catch {
    // Do not expose invalid values, paths or underlying storage errors.
    throw unavailable();
  }
}
