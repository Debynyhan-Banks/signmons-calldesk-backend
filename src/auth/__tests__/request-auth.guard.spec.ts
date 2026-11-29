const crypto = jest.requireActual<typeof import("node:crypto")>("node:crypto");
import {
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import { RequestAuthGuard } from "../request-auth.guard";
import type { FirebaseAdminService } from "../firebase-admin.service";

describe("RequestAuthGuard", () => {
  const makeContext = (headers: Record<string, string | undefined>) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          header: (name: string) => headers[name.toLowerCase()],
        }),
      }),
    }) as unknown as ExecutionContext;

  it("rejects dev headers when dev auth is disabled", async () => {
    const config = {
      devAuthEnabled: false,
      environment: "development",
    } as never;
    const firebaseAdmin = {} as FirebaseAdminService;
    const guard = new RequestAuthGuard(config, firebaseAdmin);

    await expect(
      guard.canActivate(
        makeContext({
          "x-dev-auth": "dev-auth-secret",
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("blocks dev auth when running in production", async () => {
    const config = {
      devAuthEnabled: true,
      environment: "production",
    } as never;
    const firebaseAdmin = {} as FirebaseAdminService;
    const guard = new RequestAuthGuard(config, firebaseAdmin);

    await expect(
      guard.canActivate(
        makeContext({
          "x-dev-auth": "dev-auth-secret",
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("requires role claim in JWT mode", async () => {
    const config = {
      devAuthEnabled: false,
      environment: "development",
      identityIssuer: "https://securetoken.google.com/signmons",
      identityAudience: "signmons",
    } as never;
    const firebaseAdmin = {
      getAuth: () => ({
        verifyIdToken: () =>
          Promise.resolve({
            iss: "https://securetoken.google.com/signmons",
            aud: "signmons",
            tenantId: "tenant-123",
            sub: "user-123",
          } as unknown),
      }),
    } as FirebaseAdminService;
    const guard = new RequestAuthGuard(config, firebaseAdmin);

    await expect(
      guard.canActivate(
        makeContext({
          authorization: "Bearer test-token",
        }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

// Installed FirebaseAuthError, loaded from the installed package directory; no SDK client.
const { FirebaseAuthError } = jest.requireActual<{
  FirebaseAuthError: new (info: { code: string; message: string }) => Error;
}>(require.resolve("firebase-admin").replace(/index\.js$/, "utils/error.js"));
const scope = {
  version: 1 as const,
  operationId: "10000000-0000-4000-8000-000000000001",
  jobId: "20000000-0000-4000-8000-000000000001",
  revision: "signmons-calldesk-staging-sa1",
  notBefore: "2026-11-29T12:00:00Z",
  expiresAt: "2026-11-29T13:15:00Z",
};

describe("SA1 real guard diagnostics", () => {
  const originalEnv = { ...process.env };
  const claims = {
    sub: "PRIVATE_USER",
    tenantId: "PRIVATE_TENANT",
    role: "admin",
    iss: "issuer",
    aud: "audience",
  };
  let logs: string[];
  beforeEach(() => {
    logs = [];
    process.env.K_SERVICE = "signmons-calldesk-staging";
    process.env.K_REVISION = scope.revision;
    jest.spyOn(Date, "now").mockReturnValue(Date.parse(scope.notBefore) + 1000);
    jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation((message: unknown) => {
        logs.push(String(message));
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });
  function harness(
    verify: () => Promise<unknown> = () => Promise.resolve(claims),
    operationId = scope.operationId,
  ) {
    const verifyIdToken = jest.fn(verify);
    const guard = new RequestAuthGuard(
      {
        devAuthEnabled: false,
        authDiagnosticScope: { ...scope, operationId },
        identityIssuer: "issuer",
        identityAudience: "audience",
      } as never,
      { getAuth: () => ({ verifyIdToken }) } as unknown as FirebaseAdminService,
    );
    const headers: Record<string, string> = {
      authorization: "Bearer PRIVATE_TOKEN",
      "x-request-id": operationId,
    };
    const req = {
      method: "GET",
      url: `/jobs/dispatch-board/${scope.jobId}`,
      headers,
      rawHeaders: ["x-request-id", operationId],
      header: (key: string) => headers[key],
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return { guard, context, req, verifyIdToken };
  }
  function end() {
    return JSON.parse(
      logs.at(-1)!.slice("P08_AUTH_DIAGNOSTIC ".length),
    ) as Record<string, unknown>;
  }
  it.each([
    ["invalid-id-token", "TOKEN_INVALID"],
    ["argument-error", "TOKEN_INVALID"],
    ["id-token-expired", "TOKEN_EXPIRED"],
    ["id-token-revoked", "TOKEN_REVOKED"],
    ["user-disabled", "USER_DISABLED"],
    ["insufficient-permission", "SDK_PERMISSION_DENIED"],
    ["invalid-credential", "SDK_CREDENTIAL_INVALID"],
  ])(
    "classifies the installed SDK error %s with unchanged public refusal",
    async (code, category) => {
      const error = new FirebaseAuthError({
        code,
        message: "PRIVATE_SDK_MESSAGE",
      });
      expect(Object.getOwnPropertyDescriptor(error, "code")).toBeUndefined();
      const h = harness(
        jest.fn<Promise<unknown>, []>().mockRejectedValue(error),
      );
      await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
        status: 401,
        message: "Invalid bearer token.",
      });
      expect(h.verifyIdToken).toHaveBeenCalledWith("PRIVATE_TOKEN", true);
      expect(end()).toMatchObject({
        event: "END",
        category,
        stage: "SDK_VERIFY",
      });
      expect(logs).toHaveLength(2);
      expect(logs.join("")).not.toMatch(
        /PRIVATE_|tenantId|jobId|authorization/,
      );
    },
  );
  it.each([
    ["app/invalid-credential", "SDK_CREDENTIAL_INVALID"],
    ["app/network-error", "SDK_NETWORK_ERROR"],
    ["app/network-timeout", "SDK_NETWORK_TIMEOUT"],
    ["unknown", "UNKNOWN"],
  ])("classifies safe own code %s", async (code, category) => {
    const h = harness(
      jest
        .fn<Promise<unknown>, []>()
        .mockRejectedValue({ code, message: "PRIVATE" }),
    );
    await expect(h.guard.canActivate(h.context)).rejects.toThrow(
      "Invalid bearer token.",
    );
    expect(end().category).toBe(category);
  });
  it.each([
    [{ iss: "foreign" }, "ISSUER_MISMATCH", "Invalid bearer token."],
    [{ aud: "foreign" }, "AUDIENCE_MISMATCH", "Invalid bearer token."],
    [
      { tenantId: undefined },
      "MISSING_TENANT_IDENTITY",
      "Missing tenant identity.",
    ],
    [{ sub: undefined }, "MISSING_TENANT_IDENTITY", "Missing tenant identity."],
    [{ role: undefined }, "MISSING_ROLE", "Missing role claim."],
  ])("preserves claims refusal %#", async (override, category, message) => {
    const h = harness(() => Promise.resolve({ ...claims, ...override }));
    await expect(h.guard.canActivate(h.context)).rejects.toThrow(message);
    expect(end().category).toBe(category);
  });
  it("preserves missing bearer and forbidden dev header order", async () => {
    const h = harness();
    delete h.req.headers.authorization;
    await expect(h.guard.canActivate(h.context)).rejects.toThrow(
      "Missing bearer token.",
    );
    expect(end().category).toBe("MISSING_BEARER");
    h.req.headers["x-dev-role"] = "admin";
    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      status: 403,
      message: "Dev auth headers are not allowed.",
    });
    expect(end().category).toBe("DEV_HEADERS_REJECTED");
    expect(h.verifyIdToken).not.toHaveBeenCalled();
  });
  it.each(["logger", "clock", "uuid"])(
    "preserves success and denial when %s throws",
    async (fault) => {
      const fail = () => {
        throw Error("PRIVATE");
      };
      if (fault === "logger")
        jest.spyOn(Logger.prototype, "log").mockImplementation(fail);
      if (fault === "clock") jest.spyOn(Date, "now").mockImplementation(fail);
      if (fault === "uuid")
        jest.spyOn(crypto, "randomUUID").mockImplementation(fail);
      const success = harness(),
        denied = harness(
          jest.fn<Promise<unknown>, []>().mockRejectedValue("PRIVATE"),
        );
      await expect(success.guard.canActivate(success.context)).resolves.toBe(
        true,
      );
      await expect(denied.guard.canActivate(denied.context)).rejects.toThrow(
        "Invalid bearer token.",
      );
    },
  );
  it.each([false, true])(
    "contains END logger failure, refused=%s",
    async (refused) => {
      jest
        .spyOn(Logger.prototype, "log")
        .mockImplementation((value: unknown) => {
          if (String(value).includes('"event":"END"')) throw Error("PRIVATE");
        });
      const h = harness(
        refused
          ? jest.fn<Promise<unknown>, []>().mockRejectedValue("PRIVATE")
          : undefined,
      );
      if (refused)
        await expect(h.guard.canActivate(h.context)).rejects.toThrow(
          "Invalid bearer token.",
        );
      else await expect(h.guard.canActivate(h.context)).resolves.toBe(true);
    },
  );
  it("captures default Logger output through actual Nest serialization", async () => {
    jest.spyOn(Logger.prototype, "log").mockRestore();
    const output: string[] = [];
    jest
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        output.push(String(chunk));
        return true;
      });
    const h = harness(() =>
      Promise.reject(
        new FirebaseAuthError({
          code: "user-disabled",
          message: "PRIVATE_CANARY",
        }),
      ),
    );
    await expect(h.guard.canActivate(h.context)).rejects.toThrow(
      "Invalid bearer token.",
    );
    expect(output.join("")).toContain("P08AuthDiagnostic");
    expect(output.join("")).toContain('"category":"USER_DISABLED"');
    expect(output.join("")).not.toMatch(/PRIVATE_|tenantId|jobId/);
  });

  it.each([false, true])(
    "isolates interleaved requests with repeated marker=%s and delayed revocation",
    async (repeated) => {
      let rejectFirst!: (error: unknown) => void;
      const first = harness(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      );
      const second = harness(
        undefined,
        repeated ? scope.operationId : "10000000-0000-4000-8000-000000000002",
      );
      const pending = first.guard.canActivate(first.context);
      await expect(second.guard.canActivate(second.context)).resolves.toBe(
        true,
      );
      rejectFirst(
        new FirebaseAuthError({
          code: "id-token-revoked",
          message: "PRIVATE_RACE",
        }),
      );
      await expect(pending).rejects.toThrow("Invalid bearer token.");
      const records = logs.map(
        (line) =>
          JSON.parse(line.slice("P08_AUTH_DIAGNOSTIC ".length)) as Record<
            string,
            unknown
          >,
      );
      expect(records).toHaveLength(4);
      expect(records[0].attemptId).not.toBe(records[1].attemptId);
      expect(records[2]).toMatchObject({
        attemptId: records[1].attemptId,
        category: "ACCEPTED",
        stage: "AUTH_CONTEXT",
      });
      expect(records[3]).toMatchObject({
        attemptId: records[0].attemptId,
        category: "TOKEN_REVOKED",
        stage: "SDK_VERIFY",
      });
    },
  );
  it("suppresses END when scope expires during delayed disabled-user verification", async () => {
    const h = harness(() => {
      jest.spyOn(Date, "now").mockReturnValue(Date.parse(scope.expiresAt));
      return Promise.reject(
        new FirebaseAuthError({
          code: "user-disabled",
          message: "PRIVATE_RACE",
        }),
      );
    });
    await expect(h.guard.canActivate(h.context)).rejects.toThrow(
      "Invalid bearer token.",
    );
    expect(logs).toHaveLength(1);
    expect(end().event).toBe("BEGIN");
  });
  it("preserves SDK access refusal and malformed thrown values", async () => {
    const getter = jest.fn(() => {
      throw Error("PRIVATE");
    });
    for (const error of [
      null,
      1,
      "PRIVATE",
      Object.defineProperty({}, "code", { get: getter }),
      new Proxy({}, { getOwnPropertyDescriptor: getter }),
    ]) {
      const h = harness(
        jest.fn<Promise<unknown>, []>().mockRejectedValue(error),
      );
      await expect(h.guard.canActivate(h.context)).rejects.toThrow(
        "Invalid bearer token.",
      );
      expect(end().category).toBe("UNKNOWN");
    }
    const h = harness();
    const guard = new RequestAuthGuard(
      { authDiagnosticScope: scope } as never,
      {
        getAuth() {
          throw Object.assign(new Error("PRIVATE"), {
            code: "app/invalid-credential",
          });
        },
      } as unknown as FirebaseAdminService,
    );
    await expect(guard.canActivate(h.context)).rejects.toThrow(
      "Invalid bearer token.",
    );
    expect(end()).toMatchObject({
      stage: "SDK_ACCESS",
      category: "SDK_CREDENTIAL_INVALID",
    });
    expect(getter).not.toHaveBeenCalled();
  });
});
