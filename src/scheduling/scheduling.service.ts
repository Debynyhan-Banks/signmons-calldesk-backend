import { createHmac, timingSafeEqual } from "crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import { GoogleAuth } from "google-auth-library";
import {
  AuditActorType,
  JobStatus,
  PaymentStatus,
  Prisma,
} from "@prisma/client";
import appConfig from "../config/app.config";
import { AppointmentReschedulingService } from "./appointment-rescheduling.service";
import { JobNotificationService } from "../jobs/job-notification.service";
import type { JobRecord } from "../jobs/interfaces/job-repository.interface";
import {
  type ApprovedBookNowVisit,
  type CrewOpenings,
  type CrewSchedule,
  getBookNowOpenings,
} from "./crew-openings";
import { LoggingService } from "../logging/logging.service";
import { PaymentRequestsService } from "../payments/payment-requests.service";
import { evaluatePaymentGate } from "../payments/payment-gate.policy";
import { PrismaService } from "../prisma/prisma.service";
import { AppointmentConfirmationService } from "./appointment-confirmation.service";
import { AppointmentCancellationService } from "./appointment-cancellation.service";
import {
  unfinishedCalendarOperations,
  noUnfinishedCalendarOperations,
  requireCalendarOperationSettled,
} from "./calendar-operation-guard";

export interface AppointmentSlot {
  token: string;
  start: string;
  end: string;
  label: string;
}

export interface InitialConfirmationInput {
  tenantId: string;
  sessionId: string;
  jobId: string;
  slotToken: string;
}

// Server-derived only. A new execution needs its exact finalized journal;
// an existing settled replay must still match the just-observed job version.
export type InitialConfirmationReceiptProof = { calendarEventId: string } & (
  | { operationId: string; expectedUpdatedAt?: never }
  | { expectedUpdatedAt: Date; operationId?: never }
);

interface SignedSlot {
  tenantId: string;
  jobId: string;
  start: string;
  end: string;
  expiresAt: number;
}

interface SignedAppointmentManagement {
  version: 1;
  purpose: "appointment-management";
  tenantId: string;
  jobId: string;
  expiresAt: number;
}

interface BusyPeriod {
  start: string;
  end: string;
}

type AppointmentJob = Prisma.JobGetPayload<{
  include: {
    calendarOperations: typeof unfinishedCalendarOperations;
    customer: true;
    propertyAddress: true;
    serviceCategory: true;
    assignedUser: {
      select: {
        id: true;
        fullName: true;
      };
    };
    payment: {
      select: {
        status: true;
        checkoutExpiresAt: true;
      };
    };
  };
}>;

type CustomerResponseState =
  | "AWAITING_RESPONSE"
  | "CONFIRMED"
  | "RESCHEDULE_REQUESTED";

const CUSTOMER_APPOINTMENT_ACTIONS = [
  "appointment.customer_confirmed",
  "appointment.customer_reschedule_requested",
  "appointment.customer_rescheduled",
] as const;

const SERVICE_WINDOWS = [
  { label: "8–11 AM", start: "08:00", end: "11:00" },
  { label: "11 AM–2 PM", start: "11:00", end: "14:00" },
  { label: "2–5 PM", start: "14:00", end: "17:00" },
] as const;

@Injectable()
export class SchedulingService {
  private readonly auth = new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/calendar"],
  });

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: JobNotificationService,
    private readonly loggingService: LoggingService,
    private readonly paymentRequests: PaymentRequestsService,
    private readonly rescheduling: AppointmentReschedulingService,
    private readonly confirmation: AppointmentConfirmationService,
    private readonly cancellation: AppointmentCancellationService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  isInstantBookingEligible(job: JobRecord): boolean {
    return (
      this.config.schedulingEnabled &&
      job.propertyType === "RESIDENTIAL" &&
      ["DIAGNOSTIC", "REPAIR"].includes(job.serviceIntent) &&
      job.urgency === "STANDARD" &&
      Boolean(job.address && job.address !== "Unknown address") &&
      ["HEATING", "COOLING"].includes(job.issueCategory)
    );
  }

  // An approved BookNow service supplies its own crew day and duration.
  // This read issues no CallDesk slot token and does not query a provider.
  getBookNowOpenings(
    schedule: CrewSchedule,
    visit: ApprovedBookNowVisit,
  ): CrewOpenings {
    if (!this.config.schedulingEnabled)
      return { date: schedule.date, timeZone: schedule.timeZone, openings: [] };
    return getBookNowOpenings(schedule, visit);
  }

  async getAvailableSlots(job: JobRecord): Promise<AppointmentSlot[]> {
    if (!this.isInstantBookingEligible(job)) return [];

    const now = new Date();
    const candidates = this.buildCandidates(now);
    if (!candidates.length) return [];
    const rangeStart = candidates[0].start;
    const rangeEnd = candidates[candidates.length - 1].end;
    const [calendarBusy, reservedJobs] = await Promise.all([
      this.fetchBusy(rangeStart, rangeEnd),
      this.prisma.job.findMany({
        where: {
          tenantId: job.tenantId,
          status: JobStatus.ACCEPTED,
          serviceWindowStart: { lt: rangeEnd },
          serviceWindowEnd: { gt: rangeStart },
        },
        select: { serviceWindowStart: true, serviceWindowEnd: true },
      }),
    ]);
    const busy = [
      ...calendarBusy,
      ...reservedJobs.flatMap((reserved) =>
        reserved.serviceWindowStart && reserved.serviceWindowEnd
          ? [
              {
                start: reserved.serviceWindowStart.toISOString(),
                end: reserved.serviceWindowEnd.toISOString(),
              },
            ]
          : [],
      ),
    ];

    return candidates
      .filter(({ start, end }) => !this.overlapsBusy(start, end, busy))
      .slice(0, 8)
      .map(({ start, end, label }) => ({
        start: start.toISOString(),
        end: end.toISOString(),
        label,
        token: this.signSlot({
          tenantId: job.tenantId,
          jobId: job.id,
          start: start.toISOString(),
          end: end.toISOString(),
          expiresAt: Date.now() + 30 * 60 * 1000,
        }),
      }));
  }

  /** Internal admission shared by legacy booking and inactive journal composition.
   * Contains private canonical records; never expose this result from a route.
   * Admission is a snapshot, not a reservation or reusable authorization token.
   */
  async prepareInitialConfirmation(input: InitialConfirmationInput) {
    if (!this.config.schedulingEnabled) {
      throw new ServiceUnavailableException(
        "Instant appointment booking is temporarily unavailable.",
      );
    }
    const slot = this.verifySlot(input.slotToken);
    if (slot.tenantId !== input.tenantId || slot.jobId !== input.jobId) {
      throw new BadRequestException("This appointment choice is invalid.");
    }

    const job = await this.prisma.job.findFirst({
      where: {
        id: input.jobId,
        tenantId: input.tenantId,
        intakeSessionId: input.sessionId,
      },
      include: {
        calendarOperations: unfinishedCalendarOperations,
        customer: true,
        propertyAddress: true,
        serviceCategory: true,
        payment: { select: { id: true, status: true, updatedAt: true } },
      },
    });
    if (!job) throw new BadRequestException("Service request not found.");
    requireCalendarOperationSettled(job);
    if (
      job.deletedAt ||
      job.status === JobStatus.CANCELLED ||
      job.status === JobStatus.COMPLETED
    ) {
      throw new ConflictException(
        "This request is no longer available for appointment confirmation.",
      );
    }
    const record = this.mapJob(job);
    if (!this.isInstantBookingEligible(record)) {
      throw new BadRequestException(
        "This service request requires confirmation from Eternity.",
      );
    }

    const start = new Date(slot.start);
    const end = new Date(slot.end);
    if (
      !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) ||
      start >= end
    ) {
      throw new BadRequestException("This appointment choice is invalid.");
    }
    if (
      job.status === JobStatus.ACCEPTED &&
      job.serviceWindowStart?.getTime() === start.getTime() &&
      job.serviceWindowEnd?.getTime() === end.getTime()
    ) {
      if (!job.calendarEventId) {
        throw new ConflictException(
          "This reservation is awaiting finalization. Please contact the office before booking again.",
        );
      }
      return {
        kind: "replay" as const,
        response: this.confirmedResponse(this.mapJob(job)),
      };
    }

    // Replays above create no reservation. New bookings must satisfy the same
    // persisted payment policy used for dispatch, never a browser return value.
    const paymentGate = evaluatePaymentGate(job.policySnapshot, job.payment);
    if (paymentGate.state === "LOCKED") {
      throw new ConflictException(
        "Required payment must be completed or an authorized exception approved before booking. Please contact the office.",
      );
    }

    const busy = await this.fetchBusy(start, end);
    if (this.overlapsBusy(start, end, busy)) {
      throw new ConflictException(
        "That appointment was just taken. Please choose another time.",
      );
    }

    return {
      kind: "ready" as const,
      job,
      record,
      start,
      end,
      paymentGate,
      label: this.formatWindow(start, end),
    };
  }

  async confirmAppointment(input: InitialConfirmationInput) {
    const prepared = await this.prepareInitialConfirmation(input);
    if (prepared.kind === "replay") return prepared.response;
    const { job, record, start, end, paymentGate, label } = prepared;

    try {
      const reservation = await this.prisma.job.updateMany({
        where: {
          id: job.id,
          tenantId: job.tenantId,
          status: job.status,
          updatedAt: job.updatedAt,
          calendarOperations: noUnfinishedCalendarOperations,
          deletedAt: null,
          calendarEventId: null,
          serviceWindowStart: null,
          serviceWindowEnd: null,
          // A refund/replacement during availability lookup invalidates the
          // observed payment evidence. This is a snapshot CAS, not a provider lock.
          payment:
            paymentGate.reasonCode === "PAYMENT_SUCCEEDED"
              ? {
                  is: {
                    id: job.payment!.id,
                    tenantId: job.tenantId,
                    status: PaymentStatus.SUCCEEDED,
                    updatedAt: job.payment!.updatedAt,
                  },
                }
              : undefined,
        },
        data: {
          status: JobStatus.ACCEPTED,
          serviceWindowStart: start,
          serviceWindowEnd: end,
          preferredTimeText: label,
        },
      });
      if (reservation.count !== 1) {
        throw new ConflictException(
          "This request already has an appointment selection.",
        );
      }
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "That appointment was just taken. Please choose another time.",
        );
      }
      throw error;
    }

    let calendarEventId: string;
    try {
      calendarEventId = await this.insertCalendarEvent(record, start, end);
    } catch {
      // A timeout, rejected response or malformed acknowledgment cannot prove
      // that Calendar did not insert. Keep the local reservation, including any
      // newer concurrent state; never compensate or authorize another insert.
      // Legacy attempts have no durable event ID and require office review.
      try {
        this.loggingService.error(
          `appointment_calendar_insert_review_required tenant=${job.tenantId} job=${job.id}`,
          undefined,
          SchedulingService.name,
        );
      } catch {
        /* Logging must not replace the safe, non-retry booking response. */
      }
      throw new ServiceUnavailableException(
        "The calendar reservation needs confirmation by the office. Please contact the office before booking again.",
      );
    }

    // Once the calendar acknowledges insertion, do not release this reservation
    // on a failed/ambiguous database commit. Calendar reconciliation is required.
    let confirmedRecord: JobRecord;
    try {
      const confirmed = await this.confirmation.finalize({
        tenantId: job.tenantId,
        jobId: job.id,
        start,
        end,
        calendarEventId,
      });
      confirmedRecord = this.mapJob(confirmed);
    } catch {
      try {
        this.loggingService.error(
          `appointment_finalization_review_required tenant=${job.tenantId} job=${job.id}`,
          undefined,
          SchedulingService.name,
        );
      } catch {
        /* Preserve the reservation even when logging is unavailable. */
      }
      throw new ServiceUnavailableException(
        "The calendar reservation needs confirmation by the office. Please contact the office before booking again.",
      );
    }
    try {
      this.notifications.enqueueAppointmentConfirmed(confirmedRecord);
    } catch {
      try {
        this.loggingService.error(
          `appointment_operations_notification_failed tenant=${job.tenantId} job=${job.id}`,
          undefined,
          SchedulingService.name,
        );
      } catch {
        /* Notification logging must not undo a finalized booking. */
      }
    }
    return this.confirmedResponse(confirmedRecord);
  }

  async manageAppointment(input: {
    managementToken: string;
    action:
      | "view"
      | "confirm"
      | "request_reschedule"
      | "continue_payment"
      | "availability"
      | "reschedule"
      | "cancel";
    slotToken?: string;
    note?: string;
    expectedTenantId?: string;
  }) {
    const authority = this.verifyManagementToken(
      input.managementToken,
      input.expectedTenantId,
    );
    const job = await this.loadAppointment(authority.tenantId, authority.jobId);
    requireCalendarOperationSettled(job);
    // Legacy CREATE can persist its reservation before Calendar insertion or
    // finalization fails, without a journal row. A signed link is authority to
    // access the job, not evidence that this provisional window was confirmed.
    if (
      job.status === JobStatus.ACCEPTED &&
      !job.calendarEventId?.trim() &&
      (job.serviceWindowStart || job.serviceWindowEnd)
    ) {
      throw new ConflictException(
        "The calendar reservation needs confirmation by the office. Appointment details and actions are on hold; please contact the office before making plans or changes.",
      );
    }
    const record = this.mapJob(job);

    if (input.action === "view") {
      return this.managementResponse(job, record);
    }

    if (input.action === "confirm") {
      return this.confirmAppointmentWindow(job, record);
    }

    if (input.action === "request_reschedule") {
      return this.requestAppointmentReschedule(job, record, input.note);
    }

    if (input.action === "continue_payment") {
      return this.paymentRequests.recover(job.tenantId, job.id);
    }

    if (input.action === "cancel") {
      return this.cancelAppointment(job);
    }

    if (
      job.status !== JobStatus.ACCEPTED ||
      !job.calendarEventId ||
      !job.serviceWindowStart ||
      !job.serviceWindowEnd
    ) {
      throw new ConflictException(
        "This appointment can no longer be changed online. Please call Eternity.",
      );
    }

    if (input.action === "availability") {
      const slots = await this.getAvailableSlots(record);
      return {
        status: "appointment_availability" as const,
        appointment: this.appointmentSummary(record),
        slots,
      };
    }

    if (!input.slotToken) {
      throw new BadRequestException("Choose a new appointment time.");
    }
    return this.rescheduleAppointment(job, record, input.slotToken);
  }

  /** Read-only receipt boundary for the inactive journaled booking path.
   * Revalidate request authority and current local settlement before minting a
   * management token. Never call availability, reserve, execute or recover here.
   */
  async readInitialConfirmationReceipt(
    input: InitialConfirmationInput,
    proof: InitialConfirmationReceiptProof,
  ) {
    const slot = this.verifySlot(input.slotToken);
    const start = new Date(slot.start),
      end = new Date(slot.end);
    if (
      slot.tenantId !== input.tenantId ||
      slot.jobId !== input.jobId ||
      !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) ||
      start >= end
    )
      throw new BadRequestException("This appointment choice is invalid.");
    if (
      !proof.calendarEventId?.trim() ||
      (proof.operationId !== undefined
        ? !proof.operationId.trim()
        : !(proof.expectedUpdatedAt instanceof Date) ||
          !Number.isFinite(proof.expectedUpdatedAt.getTime()))
    )
      throw new ConflictException(
        "Appointment confirmation needs office review.",
      );
    const job = await this.prisma.job.findFirst({
      where: {
        id: input.jobId,
        tenantId: input.tenantId,
        intakeSessionId: input.sessionId,
        deletedAt: null,
        status: JobStatus.ACCEPTED,
        calendarEventId: proof.calendarEventId,
        serviceWindowStart: start,
        serviceWindowEnd: end,
        updatedAt: proof.expectedUpdatedAt,
        AND: [
          { calendarOperations: noUnfinishedCalendarOperations },
          ...(proof.operationId !== undefined
            ? [
                {
                  calendarOperations: {
                    some: {
                      id: proof.operationId,
                      tenantId: input.tenantId,
                      action: "CREATE" as const,
                      status: "FINALIZED" as const,
                      finishedAt: { not: null },
                      calendarEventId: proof.calendarEventId,
                      desiredWindowStart: start,
                      desiredWindowEnd: end,
                    },
                  },
                },
              ]
            : []),
        ],
      },
      include: { customer: true, propertyAddress: true, serviceCategory: true },
    });
    if (!job)
      throw new ConflictException(
        "Appointment confirmation needs office review.",
      );
    return this.confirmedResponse(this.mapJob(job));
  }

  private confirmedResponse(job: JobRecord) {
    return {
      status: "appointment_confirmed" as const,
      job,
      appointment: this.appointmentSummary(job),
      managementToken: this.signManagementToken(job),
    };
  }

  private async managementResponse(job: AppointmentJob, record: JobRecord) {
    const customerActivity = await this.customerActivity(job.tenantId, job.id);
    return {
      status: "appointment_details" as const,
      state: job.status === JobStatus.CANCELLED ? "cancelled" : "confirmed",
      bookingState: this.bookingState(job, customerActivity.state),
      reference: this.reference(record.id),
      customerName: job.customer.fullName,
      serviceCategory: job.serviceCategory.name,
      appointment: this.appointmentSummary(record),
      technician: {
        state: job.assignedUserId
          ? (job.technicianStatus ?? "ASSIGNED")
          : "UNASSIGNED",
        label: this.technicianLabel(
          job.assignedUserId
            ? (job.technicianStatus ?? "ASSIGNED")
            : "UNASSIGNED",
        ),
      },
      payment: this.paymentSummary(
        job.payment?.status,
        job.payment?.checkoutExpiresAt,
      ),
      customerResponse: customerActivity,
      availableActions: this.customerActions(job, customerActivity.state),
    };
  }

  private async confirmAppointmentWindow(
    job: AppointmentJob,
    record: JobRecord,
  ) {
    this.requireActiveAppointment(job);
    const activity = await this.customerActivity(job.tenantId, job.id);
    const changed = activity.state !== "CONFIRMED";
    if (changed) {
      await this.recordCustomerAction(job, "appointment.customer_confirmed", {
        appointmentLabel: this.appointmentSummary(record).label,
      });
    }
    return {
      ...(await this.managementResponse(job, record)),
      status: "appointment_customer_confirmed" as const,
      changed,
    };
  }

  private async requestAppointmentReschedule(
    job: AppointmentJob,
    record: JobRecord,
    note?: string,
  ) {
    this.requireActiveAppointment(job);
    const normalizedNote = note?.replace(/\s+/g, " ").trim() || null;
    const activity = await this.customerActivity(job.tenantId, job.id);
    const latest = activity.events[0];
    const changed = !(
      activity.state === "RESCHEDULE_REQUESTED" &&
      latest?.note === normalizedNote
    );
    if (changed) {
      await this.recordCustomerAction(
        job,
        "appointment.customer_reschedule_requested",
        {
          note: normalizedNote,
          currentAppointmentLabel: this.appointmentSummary(record).label,
        },
      );
    }
    return {
      ...(await this.managementResponse(job, record)),
      status: "appointment_reschedule_requested" as const,
      changed,
    };
  }

  private appointmentSummary(job: JobRecord) {
    return {
      start: job.serviceWindowStart?.toISOString(),
      end: job.serviceWindowEnd?.toISOString(),
      label:
        job.serviceWindowStart && job.serviceWindowEnd
          ? this.formatWindow(job.serviceWindowStart, job.serviceWindowEnd)
          : (job.preferredTimeText ?? "Cancelled"),
    };
  }

  private requireActiveAppointment(job: AppointmentJob): void {
    if (
      job.status !== JobStatus.ACCEPTED ||
      !job.calendarEventId ||
      !job.serviceWindowStart ||
      !job.serviceWindowEnd
    ) {
      throw new ConflictException(
        "This appointment can no longer be confirmed or changed online. Please contact the service company.",
      );
    }
  }

  private bookingState(
    job: AppointmentJob,
    customerState: CustomerResponseState,
  ) {
    if (job.status === JobStatus.CANCELLED) return "CANCELLED" as const;
    if (job.status === JobStatus.COMPLETED) return "COMPLETED" as const;
    if (customerState === "RESCHEDULE_REQUESTED") {
      return "RESCHEDULE_REQUESTED" as const;
    }
    if (customerState === "CONFIRMED") return "CONFIRMED" as const;
    if (job.serviceWindowStart && job.serviceWindowEnd) {
      return "PENDING_CUSTOMER_CONFIRMATION" as const;
    }
    return "REQUEST_RECEIVED" as const;
  }

  private customerActions(
    job: AppointmentJob,
    customerState: CustomerResponseState,
  ): Array<"confirm" | "request_reschedule"> {
    if (
      job.status !== JobStatus.ACCEPTED ||
      !job.calendarEventId ||
      !job.serviceWindowStart ||
      !job.serviceWindowEnd
    ) {
      return [];
    }
    return customerState === "CONFIRMED"
      ? ["request_reschedule"]
      : ["confirm", "request_reschedule"];
  }

  private technicianLabel(status: string): string {
    const labels: Record<string, string> = {
      UNASSIGNED: "A technician has not been assigned yet",
      ASSIGNED: "A technician has been assigned",
      ACCEPTED: "Your technician accepted the job",
      EN_ROUTE: "Your technician is on the way",
      IN_PROGRESS: "Work is in progress",
      COMPLETED: "Work is complete",
    };
    return labels[status] ?? "Technician status is being updated";
  }

  private paymentSummary(
    status?: PaymentStatus,
    checkoutExpiresAt?: Date | null,
  ) {
    const states: Record<PaymentStatus, string> = {
      PENDING: "Payment is pending",
      SUCCEEDED: "Payment received",
      FAILED: "Payment needs attention",
      REFUNDED: "Payment refunded",
      CANCELED: "Payment was cancelled",
    };
    return status
      ? {
          state: status,
          label: states[status],
          canContinue:
            status === PaymentStatus.PENDING &&
            Boolean(
              checkoutExpiresAt && checkoutExpiresAt.getTime() > Date.now(),
            ),
        }
      : {
          state: "NOT_STARTED" as const,
          label: "Payment has not been requested",
          canContinue: false,
        };
  }

  private async customerActivity(tenantId: string, jobId: string) {
    const audits = await this.prisma.auditLog.findMany({
      where: {
        tenantId,
        entityType: "Job",
        entityId: jobId,
        action: { in: [...CUSTOMER_APPOINTMENT_ACTIONS] },
      },
      select: {
        id: true,
        action: true,
        metadata: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    const events = audits.map((audit) => {
      const metadata = this.jsonRecord(audit.metadata);
      return {
        id: audit.id,
        action: audit.action,
        label: this.customerActionLabel(audit.action),
        note: typeof metadata?.note === "string" ? metadata.note : null,
        createdAt: audit.createdAt.toISOString(),
      };
    });
    return {
      state: this.customerResponseState(events[0]?.action),
      label: this.customerResponseLabel(events[0]?.action),
      updatedAt: events[0]?.createdAt ?? null,
      events,
    };
  }

  private customerResponseState(action?: string): CustomerResponseState {
    if (action === "appointment.customer_confirmed") return "CONFIRMED";
    if (action === "appointment.customer_reschedule_requested") {
      return "RESCHEDULE_REQUESTED";
    }
    if (action === "appointment.customer_rescheduled") return "CONFIRMED";
    return "AWAITING_RESPONSE";
  }

  private customerResponseLabel(action?: string): string {
    if (action === "appointment.customer_confirmed") {
      return "Customer confirmed the appointment window";
    }
    if (action === "appointment.customer_reschedule_requested") {
      return "Customer requested a different appointment time";
    }
    if (action === "appointment.customer_rescheduled") {
      return "Customer selected a new confirmed appointment window";
    }
    return "Waiting for customer confirmation";
  }

  private customerActionLabel(action: string): string {
    if (action === "appointment.customer_confirmed") {
      return "Appointment window confirmed";
    }
    if (action === "appointment.customer_reschedule_requested") {
      return "Reschedule requested";
    }
    if (action === "appointment.customer_rescheduled") {
      return "Appointment rescheduled";
    }
    return "Customer booking update";
  }

  private async recordCustomerAction(
    job: AppointmentJob,
    action: (typeof CUSTOMER_APPOINTMENT_ACTIONS)[number],
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.job.updateMany({
        where: {
          id: job.id,
          tenantId: job.tenantId,
          deletedAt: null,
          updatedAt: job.updatedAt,
          calendarOperations: noUnfinishedCalendarOperations,
        },
        data: {
          updatedAt: new Date(
            Math.max(Date.now(), job.updatedAt.getTime() + 1),
          ),
        },
      });
      if (claimed.count !== 1)
        throw new ConflictException(
          "Appointment changed. Refresh before responding.",
        );
      await tx.auditLog.create({
        data: {
          tenantId: job.tenantId,
          action,
          actorType: AuditActorType.CUSTOMER,
          actorId: `customer:${job.customerId}`,
          entityType: "Job",
          entityId: job.id,
          metadata,
        },
      });
    });
  }

  private jsonRecord(value: Prisma.JsonValue | undefined) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  }

  private async rescheduleAppointment(
    job: AppointmentJob,
    record: JobRecord,
    slotToken: string,
  ) {
    const slot = this.verifySlot(slotToken);
    if (slot.tenantId !== job.tenantId || slot.jobId !== job.id) {
      throw new BadRequestException("This appointment choice is invalid.");
    }
    const start = new Date(slot.start);
    const end = new Date(slot.end);
    if (
      !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) ||
      start >= end
    ) {
      throw new BadRequestException("This appointment choice is invalid.");
    }
    if (
      job.serviceWindowStart?.getTime() === start.getTime() &&
      job.serviceWindowEnd?.getTime() === end.getTime()
    ) {
      await this.rescheduling.assertFinalized(job);
      return {
        status: "appointment_rescheduled" as const,
        reference: this.reference(job.id),
        appointment: this.appointmentSummary(record),
      };
    }
    const busy = await this.fetchBusy(start, end);
    if (this.overlapsBusy(start, end, busy)) {
      throw new ConflictException(
        "That appointment was just taken. Please choose another time.",
      );
    }

    const originalStart = job.serviceWindowStart!;
    const originalEnd = job.serviceWindowEnd!;
    const calendarEventId = job.calendarEventId;
    if (!calendarEventId) {
      throw new ConflictException(
        "This appointment can no longer be changed online. Please call Eternity.",
      );
    }
    let claim;
    const appointmentLabel = this.formatWindow(start, end);
    try {
      claim = await this.rescheduling.claim(job, start, end, appointmentLabel);
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException(
          "That appointment was just taken. Please choose another time.",
        );
      this.rescheduling.logDeferred(job.id);
      throw new ServiceUnavailableException(
        "This reschedule could not be confirmed. Please contact the office before trying again.",
      );
    }
    try {
      await this.updateCalendarEvent(calendarEventId, start, end);
    } catch {
      // Retain pre-acknowledgment compensation only for this exact local claim.
      // An unknown Calendar outcome still requires office reconciliation.
      try {
        await this.rescheduling.restore(claim, job);
      } catch {
        this.rescheduling.logDeferred(job.id);
      }
      throw new ServiceUnavailableException(
        "This reschedule could not be confirmed. Please contact the office before trying again.",
      );
    }
    try {
      await this.rescheduling.finalize(
        claim,
        this.formatWindow(originalStart, originalEnd),
        appointmentLabel,
      );
    } catch {
      this.rescheduling.logDeferred(job.id);
      throw new ServiceUnavailableException(
        "This reschedule needs confirmation by the office. Please contact the office before trying again.",
      );
    }
    const updatedRecord: JobRecord = {
      ...record,
      serviceWindowStart: start,
      serviceWindowEnd: end,
      preferredTimeText: appointmentLabel,
      updatedAt: new Date(),
    };
    try {
      this.notifications.enqueueAppointmentRescheduled(updatedRecord);
    } catch {
      this.rescheduling.logDeferred(job.id);
    }
    return {
      status: "appointment_rescheduled" as const,
      reference: this.reference(job.id),
      appointment: this.appointmentSummary(updatedRecord),
    };
  }

  private async cancelAppointment(job: AppointmentJob) {
    if (job.status === JobStatus.CANCELLED) {
      await this.cancellation.assertFinalized(job);
      return {
        status: "appointment_cancelled" as const,
        reference: this.reference(job.id),
      };
    }
    if (
      job.status !== JobStatus.ACCEPTED ||
      !job.calendarEventId ||
      !job.serviceWindowStart ||
      !job.serviceWindowEnd
    ) {
      throw new ConflictException(
        "This appointment can no longer be cancelled online. Please call Eternity.",
      );
    }

    const eventId = job.calendarEventId;
    const originalStart = job.serviceWindowStart;
    const originalEnd = job.serviceWindowEnd;
    const originalTimeText =
      job.preferredTimeText ?? this.formatWindow(originalStart, originalEnd);
    const claim = await this.cancellation.claim(job, originalTimeText);

    try {
      await this.deleteCalendarEvent(eventId);
    } catch {
      // Preserve the existing pre-acknowledgment compensation, version-bound.
      // A failed/unknown calendar result is not evidence the event still exists.
      try {
        await this.cancellation.restore(claim, job);
      } catch {
        this.cancellation.logDeferred(job.id);
      }
      throw new ServiceUnavailableException(
        "Cancellation could not be confirmed. Please contact the office before trying again.",
      );
    }
    try {
      await this.cancellation.finalize(claim);
    } catch {
      this.cancellation.logDeferred(job.id);
      throw new ServiceUnavailableException(
        "Cancellation needs confirmation by the office. Please contact the office before trying again.",
      );
    }
    try {
      this.notifications.enqueueAppointmentCancelled({
        ...this.mapJob(job),
        status: "CANCELLED",
        calendarEventId: undefined,
        serviceWindowStart: undefined,
        serviceWindowEnd: undefined,
        preferredTimeText: originalTimeText,
        updatedAt: new Date(),
      });
    } catch {
      this.cancellation.logDeferred(job.id);
    }
    return {
      status: "appointment_cancelled" as const,
      reference: this.reference(job.id),
    };
  }

  private buildCandidates(now: Date) {
    const minimum = new Date(
      now.getTime() + this.config.schedulingMinNoticeMinutes * 60_000,
    );
    const firstDate = this.dateKeyInZone(now);
    const slots: Array<{ start: Date; end: Date; label: string }> = [];
    for (
      let offset = 0;
      offset < this.config.schedulingLookaheadDays;
      offset++
    ) {
      const dateKey = this.addDays(firstDate, offset);
      const weekday = new Date(`${dateKey}T12:00:00Z`).getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
      for (const window of SERVICE_WINDOWS) {
        const start = this.zonedTime(dateKey, window.start);
        const end = this.zonedTime(dateKey, window.end);
        if (start < minimum) continue;
        slots.push({
          start,
          end,
          label: `${new Intl.DateTimeFormat("en-US", {
            timeZone: this.config.schedulingTimeZone,
            weekday: "short",
            month: "short",
            day: "numeric",
          }).format(start)}, ${window.label}`,
        });
      }
    }
    return slots;
  }

  private async fetchBusy(start: Date, end: Date): Promise<BusyPeriod[]> {
    const headers = await this.authorizationHeaders();
    const response = await fetch(
      "https://www.googleapis.com/calendar/v3/freeBusy",
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          timeMin: start.toISOString(),
          timeMax: end.toISOString(),
          timeZone: this.config.schedulingTimeZone,
          items: [{ id: this.config.googleCalendarId }],
        }),
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) {
      throw new ServiceUnavailableException(
        "Appointment availability is temporarily unavailable.",
      );
    }
    const payload = (await response.json()) as {
      calendars?: Record<string, { busy?: BusyPeriod[]; errors?: unknown[] }>;
    };
    const calendar = payload.calendars?.[this.config.googleCalendarId];
    if (!calendar || calendar.errors?.length) {
      throw new ServiceUnavailableException(
        "Appointment availability is temporarily unavailable.",
      );
    }
    return calendar.busy ?? [];
  }

  private async insertCalendarEvent(
    job: JobRecord,
    start: Date,
    end: Date,
  ): Promise<string> {
    const headers = await this.authorizationHeaders();
    const calendarId = encodeURIComponent(this.config.googleCalendarId);
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`,
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          summary: `Residential diagnostic — ${job.customerName}`,
          description: [
            `Signmons reference: ${this.reference(job.id)}`,
            `Phone: ${job.phone}`,
            `Service: ${job.issueCategory}`,
            `Issue: ${job.description ?? "Not provided"}`,
          ].join("\n"),
          location: job.address,
          start: {
            dateTime: start.toISOString(),
            timeZone: this.config.schedulingTimeZone,
          },
          end: {
            dateTime: end.toISOString(),
            timeZone: this.config.schedulingTimeZone,
          },
          extendedProperties: {
            private: { signmonsJobId: job.id, signmonsTenantId: job.tenantId },
          },
        }),
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) {
      throw new Error(`Google Calendar returned HTTP ${response.status}.`);
    }
    const payload = (await response.json()) as { id?: string };
    if (!payload.id) throw new Error("Google Calendar event ID is missing.");
    return payload.id;
  }

  private async updateCalendarEvent(
    eventId: string,
    start: Date,
    end: Date,
  ): Promise<void> {
    const headers = await this.authorizationHeaders();
    const calendarId = encodeURIComponent(this.config.googleCalendarId);
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`,
      {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          start: {
            dateTime: start.toISOString(),
            timeZone: this.config.schedulingTimeZone,
          },
          end: {
            dateTime: end.toISOString(),
            timeZone: this.config.schedulingTimeZone,
          },
        }),
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) {
      throw new Error(`Google Calendar returned HTTP ${response.status}.`);
    }
  }

  private async deleteCalendarEvent(eventId: string): Promise<void> {
    const headers = await this.authorizationHeaders();
    const calendarId = encodeURIComponent(this.config.googleCalendarId);
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`,
      {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok && response.status !== 404) {
      throw new Error(`Google Calendar returned HTTP ${response.status}.`);
    }
  }

  private async loadAppointment(
    tenantId: string,
    jobId: string,
  ): Promise<AppointmentJob> {
    const job = await this.prisma.job.findFirst({
      where: { id: jobId, tenantId, deletedAt: null },
      include: {
        calendarOperations: unfinishedCalendarOperations,
        customer: true,
        propertyAddress: true,
        serviceCategory: true,
        assignedUser: {
          select: {
            id: true,
            fullName: true,
          },
        },
        payment: {
          select: {
            status: true,
            checkoutExpiresAt: true,
          },
        },
      },
    });
    // A formerly valid bearer link cannot authorize access to a deleted job.
    // Keep the same response as a missing record; do not expose deletion state.
    if (!job || job.deletedAt)
      throw new BadRequestException("Appointment not found.");
    return job;
  }

  private async authorizationHeaders(): Promise<Record<string, string>> {
    const client = await this.auth.getClient();
    const headers = await client.getRequestHeaders();
    return Object.fromEntries(headers.entries());
  }

  private overlapsBusy(start: Date, end: Date, busy: BusyPeriod[]): boolean {
    return busy.some((period) => {
      const busyStart = new Date(period.start);
      const busyEnd = new Date(period.end);
      return start < busyEnd && end > busyStart;
    });
  }

  private signSlot(payload: SignedSlot): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = createHmac(
      "sha256",
      this.config.conversationDataEncryptionKey,
    )
      .update(encoded)
      .digest("base64url");
    return `${encoded}.${signature}`;
  }

  private signManagementToken(job: JobRecord): string {
    return this.signPayload({
      version: 1,
      purpose: "appointment-management",
      tenantId: job.tenantId,
      jobId: job.id,
      expiresAt: Date.now() + 90 * 24 * 60 * 60 * 1000,
    });
  }

  private verifyManagementToken(
    token: string,
    expectedTenantId?: string,
  ): SignedAppointmentManagement {
    const payload = this.verifySignedPayload(token);
    if (
      payload.version !== 1 ||
      payload.purpose !== "appointment-management" ||
      typeof payload.tenantId !== "string" ||
      typeof payload.jobId !== "string" ||
      typeof payload.expiresAt !== "number" ||
      (expectedTenantId !== undefined &&
        payload.tenantId !== expectedTenantId) ||
      payload.expiresAt < Date.now()
    ) {
      throw new BadRequestException(
        "This appointment link is invalid or has expired.",
      );
    }
    return payload as unknown as SignedAppointmentManagement;
  }

  private signPayload(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = createHmac(
      "sha256",
      this.config.conversationDataEncryptionKey,
    )
      .update(encoded)
      .digest("base64url");
    return `${encoded}.${signature}`;
  }

  private verifySignedPayload(token: string): Record<string, unknown> {
    const [encoded, suppliedSignature] = token.split(".");
    if (!encoded || !suppliedSignature) {
      throw new BadRequestException(
        "This appointment link is invalid or has expired.",
      );
    }
    const expectedSignature = createHmac(
      "sha256",
      this.config.conversationDataEncryptionKey,
    )
      .update(encoded)
      .digest("base64url");
    const supplied = Buffer.from(suppliedSignature);
    const expected = Buffer.from(expectedSignature);
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      throw new BadRequestException(
        "This appointment link is invalid or has expired.",
      );
    }
    try {
      const payload = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as unknown;
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Invalid payload");
      }
      return payload as Record<string, unknown>;
    } catch {
      throw new BadRequestException(
        "This appointment link is invalid or has expired.",
      );
    }
  }

  private verifySlot(token: string): SignedSlot {
    const [encoded, suppliedSignature] = token.split(".");
    if (!encoded || !suppliedSignature) {
      throw new BadRequestException("This appointment choice is invalid.");
    }
    const expectedSignature = createHmac(
      "sha256",
      this.config.conversationDataEncryptionKey,
    )
      .update(encoded)
      .digest("base64url");
    const supplied = Buffer.from(suppliedSignature);
    const expected = Buffer.from(expectedSignature);
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      throw new BadRequestException("This appointment choice is invalid.");
    }
    try {
      const payload = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as SignedSlot;
      if (payload.expiresAt < Date.now()) {
        throw new BadRequestException("This appointment choice has expired.");
      }
      return payload;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException("This appointment choice is invalid.");
    }
  }

  private dateKeyInZone(date: Date): string {
    const parts = this.partsInZone(date);
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  private addDays(dateKey: string, days: number): string {
    const [year, month, day] = dateKey.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return date.toISOString().slice(0, 10);
  }

  private zonedTime(dateKey: string, time: string): Date {
    const [year, month, day] = dateKey.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    const desired = Date.UTC(year, month - 1, day, hour, minute);
    let guess = desired;
    for (let iteration = 0; iteration < 3; iteration++) {
      const parts = this.partsInZone(new Date(guess));
      const observed = Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(parts.hour),
        Number(parts.minute),
      );
      guess += desired - observed;
    }
    return new Date(guess);
  }

  private partsInZone(date: Date): Record<string, string> {
    return Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: this.config.schedulingTimeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(date)
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, part.value]),
    );
  }

  private formatWindow(start: Date, end: Date): string {
    const date = new Intl.DateTimeFormat("en-US", {
      timeZone: this.config.schedulingTimeZone,
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(start);
    const times = new Intl.DateTimeFormat("en-US", {
      timeZone: this.config.schedulingTimeZone,
      hour: "numeric",
      minute: "2-digit",
    });
    return `${date}, ${times.format(start)}–${times.format(end)}`;
  }

  private mapJob(
    job: Prisma.JobGetPayload<{
      include: {
        customer: true;
        propertyAddress: true;
        serviceCategory: true;
      };
    }>,
  ): JobRecord {
    const snapshot =
      job.policySnapshot &&
      typeof job.policySnapshot === "object" &&
      !Array.isArray(job.policySnapshot)
        ? (job.policySnapshot as Record<string, unknown>)
        : {};
    return {
      id: job.id,
      tenantId: job.tenantId,
      customerName: job.customer.fullName,
      phone: job.customer.phone,
      address: job.propertyAddress.formattedAddress,
      issueCategory: job.serviceCategory.name,
      urgency: job.urgency,
      description: job.description ?? undefined,
      preferredTime: job.preferredWindowLabel ?? undefined,
      preferredTimeText: job.preferredTimeText ?? undefined,
      propertyType:
        snapshot.propertyType === "RESIDENTIAL" ||
        snapshot.propertyType === "COMMERCIAL"
          ? snapshot.propertyType
          : "MANAGED",
      serviceIntent:
        snapshot.serviceIntent === "DIAGNOSTIC" ||
        snapshot.serviceIntent === "REPAIR" ||
        snapshot.serviceIntent === "INSTALLATION" ||
        snapshot.serviceIntent === "MAINTENANCE"
          ? snapshot.serviceIntent
          : "OTHER",
      serviceWindowStart: job.serviceWindowStart ?? undefined,
      serviceWindowEnd: job.serviceWindowEnd ?? undefined,
      calendarEventId: job.calendarEventId ?? undefined,
      status: job.status,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  private reference(jobId: string): string {
    return jobId.replace(/-/g, "").slice(0, 8).toUpperCase();
  }
}
