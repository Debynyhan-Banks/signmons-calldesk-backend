import { ConsoleLogger } from "@nestjs/common";
import type { Request } from "express";
import {
  beginAuthDiagnostic,
  classifyAuthSdkError,
  parseAuthDiagnosticScope,
} from "../auth-diagnostic";
const scope = {
  version: 1 as const,
  operationId: "10000000-0000-4000-8000-000000000001",
  jobId: "20000000-0000-4000-8000-000000000001",
  revision: "signmons-calldesk-staging-sa1",
  notBefore: "2026-11-29T12:00:00Z",
  expiresAt: "2026-11-29T13:15:00Z",
};

const now = Date.parse(scope.notBefore) + 1000;
function request(): Request {
  return {
    method: "GET",
    url: `/jobs/dispatch-board/${scope.jobId}`,
    headers: { "x-request-id": scope.operationId },
    rawHeaders: ["X-Request-ID", scope.operationId],
  } as Request;
}
function harness() {
  const records: string[] = [];
  return {
    records,
    deps: {
      now: () => now,
      attemptId: () => "30000000-0000-4000-8000-000000000001",
      emit: (record: string) => {
        records.push(record);
      },
      environment: () => ({
        service: "signmons-calldesk-staging",
        revision: scope.revision,
      }),
    },
  };
}
describe("SA1 diagnostic scope and privacy", () => {
  afterEach(() => jest.restoreAllMocks());
  it("defaults off and accepts expired and future bounded scopes", () => {
    expect(parseAuthDiagnosticScope(undefined)).toBeUndefined();
    expect(parseAuthDiagnosticScope("")).toBeUndefined();
    expect(parseAuthDiagnosticScope(JSON.stringify(scope))).toEqual(scope);
    for (const time of [now - 2000, Date.parse(scope.expiresAt)]) {
      const h = harness();
      expect(
        beginAuthDiagnostic(scope, false, request(), {
          ...h.deps,
          now: () => time,
        }),
      ).toBeUndefined();
      expect(h.records).toEqual([]);
    }
  });
  it.each([
    null,
    [],
    1,
    {},
    { ...scope, version: "1" },
    { ...scope, extra: true },
    { ...scope, operationId: "AAAAAAAA-0000-4000-8000-000000000001" },
    { ...scope, jobId: "bad" },
    { ...scope, revision: "other service" },
    { ...scope, revision: "signmons-calldesk-staging-" },
    { ...scope, revision: "signmons-calldesk-staging-" + "a".repeat(64) },
    { ...scope, notBefore: "2026-02-30T12:00:00Z" },
    { ...scope, notBefore: "2026-11-29T12:00:00.000Z" },
    { ...scope, expiresAt: "2026-11-29T13:15:01Z" },
    { ...scope, expiresAt: scope.notBefore },
    { ...scope, expiresAt: "2026-11-29T11:00:00Z" },
    { ...scope, notBefore: "2026-11-29T12:00:00+00:00" },
  ])("refuses malformed configuration without echoing it: %#", (value) => {
    expect(() => parseAuthDiagnosticScope(JSON.stringify(value))).toThrow(
      "Invalid SIGNMONS_AUTH_DIAGNOSTIC_SCOPE.",
    );
  });
  it.each([" ", "{PRIVATE_CANARY", "x".repeat(1025)])(
    "refuses invalid JSON and bounds parsing %#",
    (value) => {
      expect(() => parseAuthDiagnosticScope(value)).toThrow(
        "Invalid SIGNMONS_AUTH_DIAGNOSTIC_SCOPE.",
      );
    },
  );
  it.each([
    (req: Request) => {
      req.method = "POST";
    },
    (req: Request) => {
      req.url += "?private=canary";
    },
    (req: Request) => {
      req.url += "/";
    },
    (req: Request) => {
      req.url = "/jobs/dispatch-board/foreign";
    },
    (req: Request) => {
      delete req.headers["x-request-id"];
    },
    (req: Request) => {
      req.headers["x-request-id"] = [scope.operationId];
    },
    (req: Request) => {
      req.headers["x-request-id"] = "foreign";
    },
    (req: Request) => {
      req.rawHeaders.push("x-request-id", scope.operationId);
    },
    (req: Request) => {
      req.rawHeaders = [];
    },
    (req: Request) => {
      req.rawHeaders[1] = "foreign";
    },
  ])("rejects ineligible route and header %#", (change) => {
    const h = harness(),
      req = request();
    change(req);
    expect(beginAuthDiagnostic(scope, false, req, h.deps)).toBeUndefined();
    expect(h.records).toEqual([]);
  });
  it("rejects off, dev mode, wrong service and wrong revision", () => {
    const h = harness();
    expect(
      beginAuthDiagnostic(undefined, false, request(), h.deps),
    ).toBeUndefined();
    expect(beginAuthDiagnostic(scope, true, request(), h.deps)).toBeUndefined();
    for (const environment of [
      () => ({ service: "production", revision: scope.revision }),
      () => ({ service: "signmons-calldesk-staging", revision: "foreign" }),
    ]) {
      expect(
        beginAuthDiagnostic(scope, false, request(), {
          ...h.deps,
          environment,
        }),
      ).toBeUndefined();
    }
    expect(h.records).toEqual([]);
  });
  it("emits exactly two fixed bounded records, clamps elapsed and ignores repeated finish", () => {
    const h = harness();
    let time = now;
    const d = beginAuthDiagnostic(scope, false, request(), {
      ...h.deps,
      now: () => time,
    })!;
    d.at("SDK_VERIFY");
    d.sdkFailure({ code: "auth/id-token-revoked", message: "PRIVATE_CANARY" });
    time += 500000;
    d.finish();
    d.finish();
    expect(h.records).toHaveLength(2);
    const values = h.records.map(
      (record) =>
        JSON.parse(record.slice("P08_AUTH_DIAGNOSTIC ".length)) as Record<
          string,
          unknown
        >,
    );
    expect(values[0]).toEqual({
      version: 1,
      event: "BEGIN",
      operationId: scope.operationId,
      attemptId: h.deps.attemptId(),
      stage: "ENTRY",
      category: "PENDING",
      elapsedMs: 0,
    });
    expect(values[1]).toEqual({
      ...values[0],
      event: "END",
      stage: "SDK_VERIFY",
      category: "TOKEN_REVOKED",
      elapsedMs: 300000,
    });
    for (const record of h.records) {
      expect(Buffer.byteLength(record)).toBeLessThanOrEqual(512);
      expect(record).not.toContain("PRIVATE_CANARY");
    }
  });
  it("clamps rollback and suppresses END after expiry", () => {
    for (const end of [now - 500, Date.parse(scope.expiresAt)]) {
      const h = harness();
      let time = now;
      const d = beginAuthDiagnostic(scope, false, request(), {
        ...h.deps,
        now: () => time,
      })!;
      time = end;
      d.finish();
      expect(h.records).toHaveLength(end < now ? 2 : 1);
      if (end < now) expect(h.records[1]).toContain('"elapsedMs":0');
    }
  });
  it("contains throwing logger, UUID, clock and environment dependencies", () => {
    const fail = () => {
      throw new Error("PRIVATE_CANARY");
    };
    for (const override of [
      { emit: fail },
      { now: fail },
      { attemptId: fail },
      { environment: fail },
      { attemptId: () => "PRIVATE_CANARY" },
    ]) {
      expect(() =>
        beginAuthDiagnostic(scope, false, request(), {
          ...harness().deps,
          ...override,
        }),
      ).not.toThrow();
    }
    for (const part of ["emit", "now", "environment"] as const) {
      const h = harness();
      const d = beginAuthDiagnostic(scope, false, request(), h.deps)!;
      // Dependencies are captured by value; use a conditional closure to fail at END.
      let ending = false;
      const deps = {
        ...h.deps,
        [part]: () => {
          if (ending) fail();
          return part === "now"
            ? now
            : part === "environment"
              ? h.deps.environment()
              : undefined;
        },
      };
      const late = beginAuthDiagnostic(
        scope,
        false,
        request(),
        deps as typeof h.deps,
      )!;
      ending = true;
      expect(() => late.finish()).not.toThrow();
      d.finish();
    }
  });
  it("uses actual Nest serialization with fixed context and no private payload", () => {
    const h = harness();
    const output: string[] = [];
    const spy = jest
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        output.push(String(chunk));
        return true;
      });
    const logger = new ConsoleLogger("P08AuthDiagnostic", { colors: false });
    const d = beginAuthDiagnostic(scope, false, request(), {
      ...h.deps,
      emit: (record) => logger.log(record),
    })!;
    d.sdkFailure({
      code: "auth/user-disabled",
      message: "PRIVATE_CANARY",
      token: "PRIVATE_TOKEN",
    });
    d.finish();
    spy.mockRestore();
    expect(output.join("")).toContain("[P08AuthDiagnostic]");
    expect(output.join("")).toContain('"category":"USER_DISABLED"');
    expect(output.join("")).not.toMatch(/PRIVATE_CANARY|PRIVATE_TOKEN/);
  });
  it("never evaluates error accessors, proxies, message, stack or cause", () => {
    const getter = jest.fn(() => {
      throw new Error("PRIVATE_CANARY");
    });
    const errors: unknown[] = [
      null,
      undefined,
      "auth/user-disabled",
      1,
      Object.create({ code: "auth/user-disabled" }),
      Object.defineProperty({}, "code", { get: getter }),
      Object.defineProperty(
        { errorInfo: { code: "auth/user-disabled" } },
        "code",
        { get: getter },
      ),
      Object.defineProperty({}, "errorInfo", { get: getter }),
      { errorInfo: Object.defineProperty({}, "code", { get: getter }) },
      new Proxy({}, { getOwnPropertyDescriptor: getter }),
      { code: "PRIVATE_CANARY" },
    ];
    for (const error of errors)
      expect(classifyAuthSdkError(error)).toBe("UNKNOWN");
    const known = Object.defineProperties(
      { errorInfo: { code: "auth/user-disabled" } },
      {
        message: { get: getter },
        stack: { get: getter },
        cause: { get: getter },
      },
    );
    expect(classifyAuthSdkError(known)).toBe("USER_DISABLED");
    expect(getter).not.toHaveBeenCalled();
  });
});
