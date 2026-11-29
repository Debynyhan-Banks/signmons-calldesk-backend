import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import type { ConfigType } from "@nestjs/config";
import type { DecodedIdToken } from "firebase-admin/auth";
import appConfig from "../config/app.config";
import { setAuthContext } from "../common/context/request-context";
import { FirebaseAdminService } from "./firebase-admin.service";

import { beginAuthDiagnostic, type AuthDiagnostic } from "./auth-diagnostic";

@Injectable()
export class RequestAuthGuard implements CanActivate {
  constructor(
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
    private readonly firebaseAdmin: FirebaseAdminService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();

    if (this.config.devAuthEnabled) {
      if (this.config.environment === "production") {
        throw new ForbiddenException("Dev auth is disabled in production.");
      }
      return this.handleDevAuth(request);
    }

    const diagnostic = beginAuthDiagnostic(
      this.config.authDiagnosticScope,
      this.config.devAuthEnabled,
      request,
    );
    try {
      if (this.hasDevHeaders(request)) {
        diagnostic?.outcome("DEV_HEADERS_REJECTED");
        throw new ForbiddenException("Dev auth headers are not allowed.");
      }
      return await this.handleJwtAuth(request, diagnostic);
    } finally {
      diagnostic?.finish();
    }
  }

  private handleDevAuth(request: Request): boolean {
    const providedSecret = request.header("x-dev-auth") ?? "";
    if (!providedSecret || providedSecret !== this.config.devAuthSecret) {
      throw new UnauthorizedException("Dev auth token mismatch.");
    }

    const tenantId = request.header("x-dev-tenant-id") ?? undefined;
    const userId = request.header("x-dev-user-id") ?? "dev-user";
    const role = request.header("x-dev-role") ?? "admin";

    setAuthContext({ userId, tenantId, role });
    return true;
  }

  private hasDevHeaders(request: Request): boolean {
    return (
      request.header("x-dev-auth") !== undefined ||
      request.header("x-dev-role") !== undefined ||
      request.header("x-dev-user-id") !== undefined ||
      request.header("x-dev-tenant-id") !== undefined
    );
  }

  private async handleJwtAuth(
    request: Request,
    diagnostic?: AuthDiagnostic,
  ): Promise<boolean> {
    const authHeader = request.header("authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) {
      diagnostic?.outcome("MISSING_BEARER");
      throw new UnauthorizedException("Missing bearer token.");
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const claims = await this.verifyFirebaseToken(token, diagnostic);
    diagnostic?.at("CLAIMS");

    const tenantId =
      getStringClaim(claims, "tenantId") ?? getStringClaim(claims, "tenant_id");
    const userId =
      getStringClaim(claims, "sub") ??
      getStringClaim(claims, "user_id") ??
      getStringClaim(claims, "uid");
    const role = getStringClaim(claims, "role");
    if (!tenantId || !userId) {
      diagnostic?.outcome("MISSING_TENANT_IDENTITY");
      throw new UnauthorizedException("Missing tenant identity.");
    }
    if (!role) {
      diagnostic?.outcome("MISSING_ROLE");
      throw new UnauthorizedException("Missing role claim.");
    }

    diagnostic?.at("AUTH_CONTEXT");
    setAuthContext({ userId, tenantId, role });
    diagnostic?.outcome("ACCEPTED");
    return true;
  }

  private async verifyFirebaseToken(
    token: string,
    diagnostic?: AuthDiagnostic,
  ): Promise<DecodedIdToken> {
    let claims: DecodedIdToken;
    try {
      diagnostic?.at("SDK_ACCESS");
      const auth = this.firebaseAdmin.getAuth();
      diagnostic?.at("SDK_VERIFY");
      claims = await auth.verifyIdToken(token, true);
    } catch (error) {
      diagnostic?.sdkFailure(error);
      throw new UnauthorizedException("Invalid bearer token.");
    }
    try {
      diagnostic?.at("ISSUER_AUDIENCE");
      verifyIssuerAndAudience(
        claims,
        this.config.identityIssuer,
        this.config.identityAudience,
        diagnostic,
      );
      return claims;
    } catch {
      throw new UnauthorizedException("Invalid bearer token.");
    }
  }
}

function getStringClaim(
  claims: DecodedIdToken,
  name: string,
): string | undefined {
  const value = (claims as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function verifyIssuerAndAudience(
  claims: DecodedIdToken,
  issuer?: string,
  audience?: string,
  diagnostic?: AuthDiagnostic,
): void {
  if (issuer && claims.iss !== issuer) {
    diagnostic?.outcome("ISSUER_MISMATCH");
    throw new UnauthorizedException("Invalid token issuer.");
  }
  if (audience && claims.aud !== audience) {
    diagnostic?.outcome("AUDIENCE_MISMATCH");
    throw new UnauthorizedException("Invalid token audience.");
  }
}
