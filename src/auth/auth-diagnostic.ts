import { Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { types } from "node:util";
import type { Request } from "express";

export interface AuthDiagnosticScope {
  readonly version: 1;
  readonly operationId: string;
  readonly jobId: string;
  readonly revision: string;
  readonly notBefore: string;
  readonly expiresAt: string;
}
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const utcSecond = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
function timestamp(value: unknown): number {
  if (typeof value !== "string" || !utcSecond.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) &&
    new Date(time).toISOString() === value.replace("Z", ".000Z")
    ? time
    : NaN;
}

export function parseAuthDiagnosticScope(
  raw: string | undefined,
): AuthDiagnosticScope | undefined {
  if (raw === undefined || raw === "") return undefined;
  // Bound parsing and never include the supplied configuration in an error.
  try {
    if (raw.length > 1024) throw new Error();
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    const scope = value as Record<string, unknown>;
    if (
      Object.keys(scope).sort().join(",") !==
        "expiresAt,jobId,notBefore,operationId,revision,version" ||
      scope.version !== 1 ||
      typeof scope.operationId !== "string" ||
      !uuid.test(scope.operationId) ||
      typeof scope.jobId !== "string" ||
      !uuid.test(scope.jobId) ||
      typeof scope.revision !== "string" ||
      scope.revision.length > 63 ||
      !/^signmons-calldesk-staging-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(
        scope.revision,
      )
    )
      throw new Error();
    const start = timestamp(scope.notBefore),
      end = timestamp(scope.expiresAt);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      end - start > 75 * 60000
    )
      throw new Error();
    return Object.freeze(scope) as unknown as AuthDiagnosticScope;
  } catch {
    throw new Error("Invalid SIGNMONS_AUTH_DIAGNOSTIC_SCOPE.");
  }
}

const stages = [
  "ENTRY",
  "SDK_ACCESS",
  "SDK_VERIFY",
  "ISSUER_AUDIENCE",
  "CLAIMS",
  "AUTH_CONTEXT",
] as const;
const categories = [
  "ACCEPTED",
  "DEV_HEADERS_REJECTED",
  "MISSING_BEARER",
  "TOKEN_INVALID",
  "TOKEN_EXPIRED",
  "TOKEN_REVOKED",
  "USER_DISABLED",
  "SDK_PERMISSION_DENIED",
  "SDK_CREDENTIAL_INVALID",
  "SDK_NETWORK_ERROR",
  "SDK_NETWORK_TIMEOUT",
  "ISSUER_MISMATCH",
  "AUDIENCE_MISMATCH",
  "MISSING_TENANT_IDENTITY",
  "MISSING_ROLE",
  "UNKNOWN",
] as const;
export type AuthDiagnosticStage = (typeof stages)[number];
export type AuthDiagnosticCategory = (typeof categories)[number];

function ownData(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || types.isProxy(value))
    return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !("value" in descriptor))
    throw new Error("Unsafe error descriptor.");
  return descriptor?.value as unknown;
}
export function classifyAuthSdkError(error: unknown): AuthDiagnosticCategory {
  try {
    const direct = ownData(error, "code");
    const code =
      direct === undefined
        ? ownData(ownData(error, "errorInfo"), "code")
        : direct;
    switch (code) {
      case "auth/invalid-id-token":
      case "auth/argument-error":
        return "TOKEN_INVALID";
      case "auth/id-token-expired":
        return "TOKEN_EXPIRED";
      case "auth/id-token-revoked":
        return "TOKEN_REVOKED";
      case "auth/user-disabled":
        return "USER_DISABLED";
      case "auth/insufficient-permission":
        return "SDK_PERMISSION_DENIED";
      case "auth/invalid-credential":
      case "app/invalid-credential":
        return "SDK_CREDENTIAL_INVALID";
      case "app/network-error":
        return "SDK_NETWORK_ERROR";
      case "app/network-timeout":
        return "SDK_NETWORK_TIMEOUT";
      default:
        return "UNKNOWN";
    }
  } catch {
    return "UNKNOWN";
  }
}

interface DiagnosticDependencies {
  now: () => number;
  attemptId: () => string;
  emit: (record: string) => void;
  environment: () => {
    service: string | undefined;
    revision: string | undefined;
  };
}
export interface AuthDiagnostic {
  at: (stage: AuthDiagnosticStage) => void;
  outcome: (category: AuthDiagnosticCategory) => void;
  sdkFailure: (error: unknown) => void;
  finish: () => void;
}

// Each closure belongs to one guard invocation. No shared request or outcome state.
export function beginAuthDiagnostic(
  scope: AuthDiagnosticScope | undefined,
  devMode: boolean,
  request: Request,
  overrides: Partial<DiagnosticDependencies> = {},
): AuthDiagnostic | undefined {
  try {
    if (!scope || devMode) return undefined;
    const deps: DiagnosticDependencies = {
      now: () => Date.now(),
      attemptId: () => randomUUID(),
      emit: (record) => new Logger("P08AuthDiagnostic").log(record),
      environment: () => ({
        service: process.env.K_SERVICE,
        revision: process.env.K_REVISION,
      }),
      ...overrides,
    };
    const eligible = (time: number) => {
      const env = deps.environment();
      if (
        !Number.isFinite(time) ||
        time < timestamp(scope.notBefore) ||
        time >= timestamp(scope.expiresAt) ||
        env.service !== "signmons-calldesk-staging" ||
        env.revision !== scope.revision ||
        request.method !== "GET" ||
        request.url !== `/jobs/dispatch-board/${scope.jobId}` ||
        request.headers["x-request-id"] !== scope.operationId
      )
        return false;
      // Node can merge duplicate headers; inspect the raw list to reject duplicates.
      if (
        !Array.isArray(request.rawHeaders) ||
        request.rawHeaders.length % 2 !== 0
      )
        return false;
      let count = 0;
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        if (request.rawHeaders[i].toLowerCase() === "x-request-id") {
          if (request.rawHeaders[i + 1] !== scope.operationId) return false;
          count++;
        }
      }
      return count === 1;
    };
    const start = deps.now();
    if (!eligible(start)) return undefined;
    const attemptId = deps.attemptId();
    if (typeof attemptId !== "string" || !uuid.test(attemptId))
      return undefined;
    let stage: AuthDiagnosticStage = "ENTRY",
      category: AuthDiagnosticCategory = "UNKNOWN",
      finished = false;
    const emit = (event: "BEGIN" | "END", elapsedMs: number) => {
      const record =
        "P08_AUTH_DIAGNOSTIC " +
        JSON.stringify({
          version: 1,
          event,
          operationId: scope.operationId,
          attemptId,
          stage: event === "BEGIN" ? "ENTRY" : stage,
          category: event === "BEGIN" ? "PENDING" : category,
          elapsedMs,
        });
      if (Buffer.byteLength(record, "utf8") <= 512) deps.emit(record);
    };
    emit("BEGIN", 0);
    return {
      at(value) {
        if (stages.includes(value)) stage = value;
      },
      outcome(value) {
        category = categories.includes(value) ? value : "UNKNOWN";
      },
      sdkFailure(error) {
        category = classifyAuthSdkError(error);
      },
      finish() {
        if (finished) return;
        finished = true;
        try {
          const time = deps.now();
          if (eligible(time))
            emit(
              "END",
              Math.min(300000, Math.max(0, Math.floor(time - start))),
            );
        } catch {
          /* Diagnostics must never change authentication or cleanup. */
        }
      },
    };
  } catch {
    return undefined;
  }
}
