// Synthetic BookNow preview. Only the separate request demo persists any data.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { pathToFileURL } from "node:url";

const services = [
  {
    id: "diagnostic",
    name: "Heating & cooling diagnostic",
    price: 99,
    duration: 60,
  },
  { id: "tuneup", name: "Seasonal tune-up", price: 129, duration: 60 },
  { id: "air", name: "Air quality check", price: 89, duration: 60 },
];
const zips = [
  "44102",
  "44107",
  "44111",
  "44113",
  "44114",
  "44116",
  "44118",
  "44120",
  "44126",
  "44135",
];
const hours = [9, 10, 11, 13, 14, 15];
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const api = "/api/cedar-air";
const assets = new Map([
  ["/book/cedar-air", ["index.html", "text/html"]],
  ["/office/cedar-air", ["index.html", "text/html"]],
  ["/booknow.css", ["booknow.css", "text/css"]],
  ["/booknow.js", ["booknow.js", "text/javascript"]],
]);

function serviceDays(now, occupied) {
  // Advance civil dates, not 24-hour intervals across Eastern clock changes.
  const parts = Object.fromEntries(
    eastern.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  const cursor = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const days = [];
  while (days.length < 7) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (cursor.getUTCDay() === 0) continue;
    const date = cursor.toISOString().slice(0, 10);
    // Fictional existing appointments stay attached to the date across midnight.
    const blocked = cursor.getUTCDate() % hours.length;
    const slots = hours.map((hour, index) => {
      const id = date + "-" + String(hour).padStart(2, "0");
      const time = (hour % 12) + ":00 " + (hour < 12 ? "AM" : "PM");
      return { id, time, available: index !== blocked && !occupied.has(id) };
    });
    days.push({ date, slots });
  }
  return days;
}

async function readInput(req, fields) {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      req.headers["content-type"] ?? "",
    ) ||
    req.headers["content-encoding"]
  )
    return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 1024) return null;
    chunks.push(chunk);
  }
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    const body = JSON.parse(raw);
    // This flat vocabulary contains no colons. Reject duplicate fields too.
    if (
      Object.keys(body).length !== fields.length ||
      raw.split(":").length !== fields.length + 1 ||
      !fields.every((key) => typeof body[key] === "string") ||
      (fields.includes("intent") &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          body.intent,
        ))
    )
      return null;
    return body;
  } catch {
    return null;
  }
}

const requestAssets = new Map([
  ["/requests", ["request.html", "text/html"]],
  ["/request.css", ["request.css", "text/css"]],
  ["/request.js", ["request.js", "text/javascript"]],
  ["/booknow.css", ["booknow.css", "text/css"]],
]);
const requestApi = "/api/requests";
const requestInputs = new Map([
  [requestApi, ["intent", "service", "zip", "source"]],
  [requestApi + "/rule", ["service", "rule"]],
  [requestApi + "/status", ["intent"]],
]);

export function createServer({
  now = () => new Date(),
  requestStore,
  merchant = "cedar-air",
} = {}) {
  // Fixture identity is fixed for the server lifetime, never read from a request.
  const office = requestStore?.forMerchant(merchant);
  if (!office && merchant !== "cedar-air") throw new Error("Unknown preview");
  const previewId = randomBytes(5).toString("hex").toUpperCase();
  const intents = new Map();
  const occupied = new Set();
  const days = () => serviceDays(now(), occupied);

  return httpServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const json = (data, status = 200) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(data));
    };
    const fail = (error, status = 400) => {
      req.resume();
      json({ error }, status);
    };
    try {
      const host = req.headers.host;
      const { localPort, localAddress } = req.socket;
      if (
        localAddress !== "127.0.0.1" ||
        !["127.0.0.1:" + localPort, "localhost:" + localPort].includes(host) ||
        (req.headers.origin !== undefined &&
          req.headers.origin !== "http://" + host) ||
        ![undefined, "same-origin", "none"].includes(
          req.headers["sec-fetch-site"],
        )
      ) {
        return fail("FORBIDDEN", 403);
      }
      const path = req.url.split("?")[0];
      if (office && path.startsWith(requestApi)) {
        if (req.url !== path || !requestInputs.has(path))
          return fail("NOT_FOUND", 404);
        if (req.method === "GET" && path === requestApi) {
          return json({
            merchant,
            rule: office.getRule(),
            requests: office.list(),
          });
        }
        if (req.method !== "POST") return fail("METHOD_NOT_ALLOWED", 405);
        const input = await readInput(req, requestInputs.get(path));
        if (!input) return fail("INVALID_REQUEST");
        try {
          if (path === requestApi + "/rule")
            return json({ rule: office.saveRule(input) });
          if (path === requestApi + "/status")
            return json({ request: office.find(input.intent) });
          return json({ request: office.submit(input) });
        } catch (error) {
          if (error.code === "INVALID_REQUEST") return fail(error.code);
          if (["INTENT_CONFLICT", "RULE_REQUIRED"].includes(error.code))
            return fail(error.code, 409);
          return fail("PREVIEW_UNAVAILABLE", 503);
        }
      }
      // The two demos never share routes or state. Request mode cannot book.
      const files = office ? requestAssets : assets;
      if (req.method === "GET") {
        if (path === "/") {
          res.writeHead(302, {
            Location: office ? "/requests" : "/book/cedar-air",
          });
          return res.end();
        }
        if (files.has(path)) {
          const [file, type] = files.get(path);
          const bytes = await readFile(new URL(file, import.meta.url));
          res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
          return res.end(bytes);
        }
        if (office) return fail("NOT_FOUND", 404);
        if (path === api + "/availability")
          return json({ services, zips, days: days() });
        if (path === api + "/office") {
          const bookings = Array.from(
            intents.values(),
            (record) => record.booking,
          ).reverse();
          return json({ bookings });
        }
        return fail("NOT_FOUND", 404);
      }
      if (office) return fail("NOT_FOUND", 404);
      if (req.method !== "POST") return fail("METHOD_NOT_ALLOWED", 405);
      const cancel = path === api + "/cancel";
      const lookup = path === api + "/status";
      if (!lookup && !cancel && path !== api + "/bookings")
        return fail("NOT_FOUND", 404);
      const body = await readInput(
        req,
        lookup
          ? ["intent"]
          : cancel
            ? ["intent", "reference"]
            : ["intent", "service", "zip", "slot", "source"],
      );
      if (!body) return fail("INVALID_REQUEST");
      const prior = intents.get(body.intent);
      if (lookup) return json({ booking: prior?.booking ?? null });
      if (cancel) {
        if (!prior || prior.booking.reference !== body.reference)
          return fail("BOOKING_NOT_FOUND");
        if (prior.booking.status === "confirmed") {
          prior.booking.status = "cancelled";
          occupied.delete(prior.slot);
        }
        return json({ booking: prior.booking });
      }

      const service = services.find((item) => item.id === body.service);
      if (!service || !["google", "website", "direct"].includes(body.source))
        return fail("INVALID_REQUEST");
      if (!zips.includes(body.zip)) return fail("OUT_OF_AREA");
      // No await between checking availability and claiming the slot.
      if (prior) {
        if (
          prior.slot !== body.slot ||
          prior.booking.service !== body.service ||
          prior.booking.zip !== body.zip
        ) {
          return fail("INTENT_CONFLICT", 409);
        }
        return json({ booking: prior.booking });
      }
      const day = days().find((item) =>
        item.slots.some((slot) => slot.id === body.slot),
      );
      if (!day) return fail("INVALID_SLOT");
      const slot = day.slots.find((item) => item.id === body.slot);
      if (!slot.available) return fail("SLOT_TAKEN", 409);
      const booking = {
        reference:
          "BN-" + previewId + "-" + String(intents.size + 1).padStart(6, "0"),
        service: service.id,
        zip: body.zip,
        date: day.date,
        time: slot.time,
        price: service.price,
        source: body.source,
        status: "confirmed",
      };
      occupied.add(slot.id);
      intents.set(body.intent, { slot: slot.id, booking });
      return json({ booking });
    } catch {
      if (!res.headersSent) fail("PREVIEW_UNAVAILABLE", 500);
      else res.end();
    }
  });
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  createServer().listen(4187, "127.0.0.1", () => {
    console.log(
      "Local BookNow preview at http://127.0.0.1:4187/book/cedar-air",
    );
  });
}
