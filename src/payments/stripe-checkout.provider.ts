import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import appConfig from "../config/app.config";
import type {
  CheckoutRequestResult,
  CreateCheckoutRequest,
  PaymentCheckoutProvider,
  PriorCheckout,
  RecoverCheckoutRequest,
  RecoverCheckoutResult,
} from "./interfaces/payment-checkout-provider.interface";

@Injectable()
export class StripeCheckoutProvider implements PaymentCheckoutProvider {
  constructor(
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  async createCheckout(
    request: CreateCheckoutRequest,
  ): Promise<CheckoutRequestResult> {
    const secretKey = this.secretKey();
    const successUrl = this.returnUrl("success");
    const cancelUrl = this.returnUrl("cancel");

    try {
      const response = await fetch(
        "https://api.stripe.com/v1/checkout/sessions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Content-Type": "application/x-www-form-urlencoded",
            "Stripe-Account": request.connectedAccountId,
            "Idempotency-Key": request.idempotencyKey,
          },
          body: this.checkoutBody(request, successUrl, cancelUrl),
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!response.ok) throw new Error("Stripe Checkout request failed.");
      const session = (await response.json()) as Record<string, unknown>;

      if (
        typeof session.id !== "string" ||
        typeof session.url !== "string" ||
        !Number.isSafeInteger(session.expires_at)
      ) {
        throw new Error("Stripe Checkout returned an invalid response.");
      }

      return {
        sessionId: session.id,
        paymentIntentId:
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : null,
        checkoutUrl: session.url,
        expiresAt: new Date(Number(session.expires_at) * 1000),
      };
    } catch {
      throw new ServiceUnavailableException(
        "Secure payment checkout is temporarily unavailable.",
      );
    }
  }

  private async lookup(request: RecoverCheckoutRequest, expandIntent = false) {
    const secretKey = this.secretKey();
    try {
      const response = await fetch(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(request.sessionId)}${expandIntent ? "?expand%5B%5D=payment_intent" : ""}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Stripe-Account": request.connectedAccountId,
          },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!response.ok) throw new Error("Stripe Checkout lookup failed.");
      const session = (await response.json()) as Record<string, unknown>;
      if (
        session.id !== request.sessionId ||
        typeof session.status !== "string" ||
        typeof session.payment_status !== "string" ||
        !Number.isSafeInteger(session.expires_at)
      ) {
        throw new Error("Stripe Checkout returned an invalid response.");
      }
      return session;
    } catch {
      throw new ServiceUnavailableException(
        "Secure payment checkout is temporarily unavailable.",
      );
    }
  }

  async isClosedUnpaid(request: PriorCheckout): Promise<boolean> {
    const session = await this.lookup(request, request.failed);
    const metadata = session.metadata as Record<string, unknown> | undefined;
    if (
      session.livemode !== this.config.stripeWebhookLivemode ||
      session.mode !== "payment" ||
      session.payment_status !== "unpaid" ||
      session.amount_total !== request.amountTotalCents ||
      session.currency !== request.currency ||
      metadata?.tenantId !== request.tenantId ||
      metadata.jobId !== request.jobId ||
      metadata.paymentRequestId !== request.paymentRequestId
    )
      return false;

    const intent = session.payment_intent;
    const expanded =
      intent && typeof intent === "object"
        ? (intent as Record<string, unknown>)
        : null;
    const intentId = typeof intent === "string" ? intent : expanded?.id;
    if (request.paymentIntentId && request.paymentIntentId !== intentId)
      return false;
    if (session.status === "expired") return true;

    // Complete + unpaid can still mean processing. Only a signed failure
    // together with a closed session and failed intent permits replacement.
    return (
      request.failed &&
      session.status === "complete" &&
      typeof intentId === "string" &&
      intentId.startsWith("pi_") &&
      (expanded?.status === "canceled" ||
        expanded?.status === "requires_payment_method")
    );
  }

  async recoverCheckout(
    request: RecoverCheckoutRequest,
  ): Promise<RecoverCheckoutResult | null> {
    const session = await this.lookup(request);
    try {
      const expiresAt = new Date(Number(session.expires_at) * 1000);
      if (
        session.status !== "open" ||
        session.payment_status !== "unpaid" ||
        expiresAt.getTime() <= Date.now()
      ) {
        return null;
      }
      if (typeof session.url !== "string") {
        throw new Error("Stripe Checkout returned an invalid response.");
      }
      const checkoutUrl = new URL(session.url);
      if (
        checkoutUrl.protocol !== "https:" ||
        checkoutUrl.hostname !== "checkout.stripe.com"
      ) {
        throw new Error("Stripe Checkout returned an invalid URL.");
      }
      return {
        checkoutUrl: checkoutUrl.toString(),
        expiresAt,
      };
    } catch {
      throw new ServiceUnavailableException(
        "Secure payment checkout is temporarily unavailable.",
      );
    }
  }

  private secretKey(): string {
    if (!this.config.stripeSecretKey) {
      throw new ServiceUnavailableException(
        "Secure payment checkout is not configured.",
      );
    }
    return this.config.stripeSecretKey;
  }

  private returnUrl(outcome: "success" | "cancel"): string {
    const url = new URL(this.config.customerPaymentReturnUrl);
    url.searchParams.set("payment", outcome);
    return url.toString();
  }

  private checkoutBody(
    request: CreateCheckoutRequest,
    successUrl: string,
    cancelUrl: string,
  ): URLSearchParams {
    return new URLSearchParams({
      mode: "payment",
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: request.paymentRequestId,
      "metadata[tenantId]": request.tenantId,
      "metadata[jobId]": request.jobId,
      "metadata[paymentRequestId]": request.paymentRequestId,
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": request.currency,
      "line_items[0][price_data][unit_amount]": String(
        request.amountTotalCents,
      ),
      "line_items[0][price_data][product_data][name]": request.label,
      "payment_intent_data[metadata][tenantId]": request.tenantId,
      "payment_intent_data[metadata][jobId]": request.jobId,
      "payment_intent_data[metadata][paymentRequestId]":
        request.paymentRequestId,
    });
  }
}
