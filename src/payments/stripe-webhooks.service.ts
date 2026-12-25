import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import {
  AuditActorType,
  PaymentStatus,
  Prisma,
  RefundStatus,
  StripeEventStatus,
} from "@prisma/client";
import appConfig from "../config/app.config";
import { PrismaService } from "../prisma/prisma.service";
import { checkoutReference, RETIRED_CHECKOUT } from "./checkout-attempt";

const SIGNATURE_TOLERANCE_SECONDS = 300;
const HANDLED_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "payment_intent.payment_failed",
  "charge.refunded",
]);

type StripeObject = Record<string, unknown>;
type StripeEvent = {
  id: string;
  type: string;
  account: string;
  livemode: boolean;
  created: number;
  data: { object: StripeObject };
};

type Transition = {
  status?: PaymentStatus;
  refundStatus?: RefundStatus;
  refundAmountCents?: number;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
};

@Injectable()
export class StripeWebhooksService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  async receive(rawBody: Buffer | undefined, signature: string | undefined) {
    const event = this.verify(rawBody, signature);
    if (!HANDLED_EVENTS.has(event.type)) {
      return { received: true, handled: false };
    }
    if (event.livemode !== this.config.stripeWebhookLivemode) {
      throw new UnprocessableEntityException(
        "Stripe webhook mode does not match the configured environment.",
      );
    }

    const tenant = await this.prisma.tenantOrganization.findFirst({
      where: { stripeConnectAccountId: event.account },
      select: { id: true },
    });
    if (!tenant) {
      throw new NotFoundException("Webhook account is not recognized.");
    }

    const payment = await this.findPayment(tenant.id, event.account, event);
    if (!payment) {
      return this.receiveRetired(tenant.id, event);
    }

    // Preserve early payload validation; only the locked reread decides state.
    this.transition(event, payment);
    return this.prisma.$transaction(async (transaction) => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT id FROM "Payment" WHERE id=${payment.id}::uuid AND "tenantId"=${tenant.id}::uuid FOR UPDATE`,
      );
      const currentTenant = await transaction.tenantOrganization.findFirst({
        where: { id: tenant.id, stripeConnectAccountId: event.account },
        select: { id: true },
      });
      if (
        locked.length !== 1 ||
        locked[0].id !== payment.id ||
        currentTenant?.id !== tenant.id
      ) {
        throw new NotFoundException("Webhook payment is no longer current.");
      }
      const currentPayment = await this.findPayment(
        tenant.id,
        event.account,
        event,
        transaction,
      );
      if (!currentPayment) {
        return this.receiveRetired(tenant.id, event, transaction);
      }
      if (
        currentPayment.id !== payment.id ||
        currentPayment.jobId !== payment.jobId
      ) {
        throw new NotFoundException("Webhook payment is no longer current.");
      }
      const transition = this.transition(event, currentPayment);
      const inserted = await this.recordEvent(
        transaction,
        tenant.id,
        event,
        currentPayment.id,
      );
      if (inserted.count === 0) {
        return { received: true, handled: true, duplicate: true };
      }

      const update = this.paymentUpdate(transition);
      if (Object.keys(update).length > 0) {
        await transaction.payment.update({
          where: {
            id_tenantId: { id: currentPayment.id, tenantId: tenant.id },
          },
          data: update,
        });
        await transaction.auditLog.create({
          data: {
            tenantId: tenant.id,
            action: "payment.webhook_transitioned",
            actorType: AuditActorType.WEBHOOK,
            actorId: "stripe",
            entityType: "Payment",
            entityId: currentPayment.id,
            traceId: randomUUID(),
            metadata: {
              jobId: currentPayment.jobId,
              eventType: event.type,
              previousStatus: currentPayment.status,
              status: transition.status ?? currentPayment.status,
              refundStatus:
                transition.refundStatus ?? currentPayment.refundStatus,
            },
          },
        });
      }
      await this.markProcessed(transaction, tenant.id, event.id);
      return { received: true, handled: true, duplicate: false };
    });
  }

  /** A retired attempt can explain late delivery, never settle a new attempt. */
  private async receiveRetired(
    tenantId: string,
    event: StripeEvent,
    client?: Prisma.TransactionClient,
  ) {
    const object = event.data.object;
    const refund = event.type === "charge.refunded";
    const checkout = event.type.startsWith("checkout.session.");
    const id = this.prefixed(
      object.id,
      checkout ? "cs_" : refund ? "ch_" : "pi_",
    );
    if (!id) throw new NotFoundException("Webhook payment is not recognized.");
    const prior = await (client ?? this.prisma).auditLog.findFirst({
      where: {
        tenantId,
        entityType: "Payment",
        action: RETIRED_CHECKOUT,
        metadata: {
          path: [checkout ? "sessionRef" : refund ? "chargeRef" : "intentRef"],
          equals: checkoutReference(event.account, id),
        },
      },
      select: { entityId: true, metadata: true },
    });
    const retired = this.record(prior?.metadata);
    const intent = this.prefixed(object.payment_intent, "pi_");
    if (
      !prior ||
      !retired ||
      typeof retired.jobId !== "string" ||
      !this.metadataMatches(object, tenantId, prior.entityId, retired.jobId) ||
      (refund && (!intent || !retired.intentRef)) ||
      (intent &&
        retired.intentRef &&
        retired.intentRef !== checkoutReference(event.account, intent))
    ) {
      throw new NotFoundException("Webhook payment is not recognized.");
    }
    if (
      refund ||
      event.type === "checkout.session.async_payment_succeeded" ||
      (event.type === "checkout.session.completed" &&
        object.payment_status === "paid")
    ) {
      // An unexpected settlement for a provider-confirmed unpaid session
      // requires reconciliation. Do not silently acknowledge or credit it.
      if (
        retired.status !== PaymentStatus.REFUNDED ||
        retired.amountTotalCents !==
          (refund ? object.amount : object.amount_total) ||
        retired.currency !== object.currency
      ) {
        throw new UnprocessableEntityException(
          "Retired checkout requires reconciliation.",
        );
      }
    }
    const acknowledge = async (tx: Prisma.TransactionClient) => {
      const inserted = await this.recordEvent(
        tx,
        tenantId,
        event,
        prior.entityId,
        true,
      );
      if (inserted.count) await this.markProcessed(tx, tenantId, event.id);
      return { received: true, handled: true, duplicate: inserted.count === 0 };
    };
    return client ? acknowledge(client) : this.prisma.$transaction(acknowledge);
  }

  private recordEvent(
    tx: Prisma.TransactionClient,
    tenantId: string,
    event: StripeEvent,
    paymentId: string,
    retired = false,
  ) {
    return tx.stripeEvent.createMany({
      data: {
        tenantId,
        stripeEventId: event.id,
        type: event.type,
        payload: {
          type: event.type,
          paymentId,
          created: event.created,
          ...(retired ? { retired: true } : {}),
        },
        processingStatus: StripeEventStatus.PENDING,
      },
      skipDuplicates: true,
    });
  }

  private markProcessed(
    tx: Prisma.TransactionClient,
    tenantId: string,
    stripeEventId: string,
  ) {
    return tx.stripeEvent.update({
      where: { tenantId_stripeEventId: { tenantId, stripeEventId } },
      data: {
        processingStatus: StripeEventStatus.PROCESSED,
        processedAt: new Date(),
        errorMessage: null,
      },
    });
  }

  private verify(rawBody: Buffer | undefined, header: string | undefined) {
    const secret = this.config.stripeWebhookSecret;
    if (!secret) {
      throw new ServiceUnavailableException(
        "Stripe webhook processing is not configured.",
      );
    }
    if (!rawBody || !header) {
      throw new BadRequestException("Stripe webhook signature is missing.");
    }
    const parts = header.split(",").map((part) => part.trim().split("=", 2));
    const timestampText = parts.find(([key]) => key === "t")?.[1];
    const signatures = parts
      .filter(([key, value]) => key === "v1" && Boolean(value))
      .map(([, value]) => value);
    const timestamp = Number(timestampText);
    if (
      !Number.isSafeInteger(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestamp) >
        SIGNATURE_TOLERANCE_SECONDS ||
      signatures.length === 0
    ) {
      throw new UnauthorizedException("Stripe webhook signature is invalid.");
    }
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest();
    const valid = signatures.some((candidate) => {
      if (!/^[0-9a-f]{64}$/i.test(candidate)) return false;
      const actual = Buffer.from(candidate, "hex");
      return (
        actual.length === expected.length && timingSafeEqual(actual, expected)
      );
    });
    if (!valid) {
      throw new UnauthorizedException("Stripe webhook signature is invalid.");
    }

    let value: unknown;
    try {
      value = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new BadRequestException("Stripe webhook payload is invalid.");
    }
    if (!this.isEvent(value)) {
      throw new BadRequestException("Stripe webhook payload is invalid.");
    }
    return value;
  }

  private async findPayment(
    tenantId: string,
    connectedAccountId: string,
    event: StripeEvent,
    client: Prisma.TransactionClient = this.prisma,
  ) {
    const object = event.data.object;
    let resource: Prisma.PaymentWhereInput | null = null;
    if (event.type.startsWith("checkout.session.")) {
      const sessionId = this.prefixed(object.id, "cs_");
      if (!sessionId) return null;
      resource = { stripeCheckoutSessionId: sessionId };
    } else if (event.type === "payment_intent.payment_failed") {
      const paymentIntentId = this.prefixed(object.id, "pi_");
      if (!paymentIntentId) return null;
      resource = { stripePaymentIntentId: paymentIntentId };
    } else if (event.type === "charge.refunded") {
      const chargeId = this.prefixed(object.id, "ch_");
      const paymentIntentId = this.prefixed(object.payment_intent, "pi_");
      if (!chargeId || !paymentIntentId) return null;
      resource = {
        OR: [
          { stripeChargeId: chargeId },
          { stripeChargeId: null, stripePaymentIntentId: paymentIntentId },
        ],
      };
    }
    if (!resource) return null;

    const payment = await client.payment.findFirst({
      where: {
        tenantId,
        destinationAccountId: connectedAccountId,
        ...resource,
      },
    });
    if (!payment) return null;

    if (
      event.type === "charge.refunded" &&
      (payment.stripePaymentIntentId !== object.payment_intent ||
        (payment.stripeChargeId !== null &&
          payment.stripeChargeId !== object.id))
    )
      return null;

    return this.metadataMatches(object, tenantId, payment.id, payment.jobId)
      ? payment
      : null;
  }

  private metadataMatches(
    object: StripeObject,
    tenantId: string,
    paymentId: string,
    jobId: string,
  ) {
    const metadata = this.record(object.metadata);
    for (const [key, expected] of [
      ["paymentRequestId", paymentId],
      ["jobId", jobId],
      ["tenantId", tenantId],
    ] as const) {
      if (metadata && key in metadata && metadata[key] !== expected)
        return false;
    }
    return true;
  }

  private transition(
    event: StripeEvent,
    payment: {
      status: PaymentStatus;
      refundStatus: RefundStatus;
      refundAmountCents: number | null;
      stripePaymentIntentId: string | null;
      amountTotalCents: number;
      currency: string;
    },
  ): Transition {
    const object = event.data.object;
    if (
      event.type === "checkout.session.completed" &&
      object.payment_status !== "paid"
    ) {
      return {};
    }
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      if (
        event.type === "checkout.session.async_payment_succeeded" &&
        object.payment_status !== undefined &&
        object.payment_status !== "paid"
      ) {
        throw new UnprocessableEntityException(
          "Asynchronous checkout status conflicts with payment success.",
        );
      }
      this.assertExpectedMoney(object, payment);
      if (payment.status === PaymentStatus.REFUNDED) return {};
      const intent = this.prefixed(object.payment_intent, "pi_");
      if (
        intent &&
        payment.stripePaymentIntentId &&
        payment.stripePaymentIntentId !== intent
      )
        throw new UnprocessableEntityException(
          "Stripe payment intent does not match the checkout.",
        );
      return {
        status: PaymentStatus.SUCCEEDED,
        stripePaymentIntentId: intent ?? undefined,
      };
    }
    if (
      (event.type === "checkout.session.async_payment_failed" ||
        event.type === "payment_intent.payment_failed") &&
      payment.status === PaymentStatus.PENDING
    ) {
      return { status: PaymentStatus.FAILED };
    }
    if (
      event.type === "checkout.session.expired" &&
      payment.status === PaymentStatus.PENDING
    ) {
      return { status: PaymentStatus.CANCELED };
    }
    if (event.type === "charge.refunded") {
      this.assertExpectedMoney(
        { amount_total: object.amount, currency: object.currency },
        payment,
      );
      const refunded = this.nonnegativeInteger(object.amount_refunded);
      const amount = this.nonnegativeInteger(object.amount);
      if (refunded === null || amount === null || refunded > amount) {
        throw new UnprocessableEntityException(
          "Stripe refund amount is invalid.",
        );
      }
      // Stripe snapshots are cumulative and can arrive out of order.
      if (
        payment.status === PaymentStatus.REFUNDED ||
        payment.refundStatus === RefundStatus.FULL ||
        refunded <= (payment.refundAmountCents ?? 0)
      )
        return {};
      return {
        status: refunded === amount ? PaymentStatus.REFUNDED : payment.status,
        refundStatus:
          refunded === amount ? RefundStatus.FULL : RefundStatus.PARTIAL,
        refundAmountCents: refunded,
        stripeChargeId: this.prefixed(object.id, "ch_") ?? undefined,
      };
    }
    return {};
  }

  private assertExpectedMoney(
    object: StripeObject,
    payment: { amountTotalCents: number; currency: string },
  ) {
    if (
      object.amount_total !== payment.amountTotalCents ||
      object.currency !== payment.currency
    ) {
      throw new UnprocessableEntityException(
        "Stripe payment amount does not match the payment request.",
      );
    }
  }

  private paymentUpdate(transition: Transition): Prisma.PaymentUpdateInput {
    return {
      ...(transition.status ? { status: transition.status } : {}),
      ...(transition.refundStatus
        ? { refundStatus: transition.refundStatus }
        : {}),
      ...(transition.refundAmountCents !== undefined
        ? { refundAmountCents: transition.refundAmountCents }
        : {}),
      ...(transition.stripePaymentIntentId
        ? { stripePaymentIntentId: transition.stripePaymentIntentId }
        : {}),
      ...(transition.stripeChargeId
        ? { stripeChargeId: transition.stripeChargeId }
        : {}),
    };
  }

  private isEvent(value: unknown): value is StripeEvent {
    const event = this.record(value);
    const data = this.record(event?.data);
    return Boolean(
      event &&
        typeof event.id === "string" &&
        event.id.startsWith("evt_") &&
        typeof event.type === "string" &&
        typeof event.account === "string" &&
        event.account.startsWith("acct_") &&
        typeof event.livemode === "boolean" &&
        Number.isSafeInteger(event.created) &&
        data &&
        this.record(data.object),
    );
  }

  private record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private prefixed(value: unknown, prefix: string): string | null {
    return typeof value === "string" && value.startsWith(prefix) ? value : null;
  }

  private nonnegativeInteger(value: unknown): number | null {
    return Number.isSafeInteger(value) && Number(value) >= 0
      ? Number(value)
      : null;
  }
}
