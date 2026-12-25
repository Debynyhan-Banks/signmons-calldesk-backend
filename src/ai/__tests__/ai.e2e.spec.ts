import { INestApplication, ValidationPipe } from "@nestjs/common";
import { createHash } from "node:crypto";
import "dotenv/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type OpenAI from "openai";
import type { PrismaService } from "../../prisma/prisma.service";
import { AI_PROVIDER } from "../ai.constants";
import type { IAiProvider } from "../interfaces/ai-provider.interface";
import { requestContextMiddleware } from "../../common/context/request-context";

class FakeAiProvider implements IAiProvider {
  createCompletion(): Promise<OpenAI.ChatCompletion> {
    return Promise.resolve({
      id: "fake_response",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "fake-model",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          logprobs: null,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "tool-call-1",
                type: "function",
                function: {
                  name: "create_job",
                  arguments: JSON.stringify({
                    customerName: "Alice Example",
                    phone: "555-111-2222",
                    address: "123 Main St",
                    issueCategory: "HEATING",
                    propertyType: "COMMERCIAL",
                    serviceIntent: "REPAIR",
                    urgency: "EMERGENCY",
                    description: "No heat",
                    preferredTime: "ASAP",
                  }),
                },
              },
            ],
            refusal: null,
          },
        },
      ],
      usage: {
        completion_tokens: 0,
        prompt_tokens: 0,
        total_tokens: 0,
      },
    });
  }
}

const canRunE2E =
  process.env.RUN_E2E === "true" && Boolean(process.env.TEST_DATABASE_URL);
const describeOrSkip = canRunE2E ? describe : describe.skip;
const devAuthSecret = process.env.DEV_AUTH_SECRET ?? "dev-auth-secret";
const webchatTenantId = "8cf1e75e-14e7-4d4f-afd1-b4416a832ba1";
const webchatSecret = "e2e-webchat-secret-at-least-24-characters";

const devHeaders = (tenantId: string) => ({
  "Content-Type": "application/json",
  "x-dev-auth": devAuthSecret,
  "x-dev-user-id": "dev-admin",
  "x-dev-role": "admin",
  "x-dev-tenant-id": tenantId,
});

describeOrSkip("AI create-job flow (e2e)", () => {
  let app: INestApplication;
  let prismaService: PrismaService;
  let prisma: {
    communicationContent: {
      deleteMany: (args?: unknown) => Promise<unknown>;
      findMany: (args?: unknown) => Promise<Array<{ payload: unknown }>>;
    };
    communicationEvent: { deleteMany: (args?: unknown) => Promise<unknown> };
    conversation: {
      deleteMany: (args?: unknown) => Promise<unknown>;
      findFirst: (
        args?: unknown,
      ) => Promise<{ currentFSMState?: string } | null>;
    };
    conversationJobLink: {
      deleteMany: (args?: unknown) => Promise<unknown>;
      findMany: (args?: unknown) => Promise<Array<{ jobId: string }>>;
    };
    job: {
      deleteMany: (args?: unknown) => Promise<unknown>;
      findMany: (args?: unknown) => Promise<Array<{ id: string }>>;
    };
    propertyAddress: { deleteMany: (args?: unknown) => Promise<unknown> };
    customer: { deleteMany: (args?: unknown) => Promise<unknown> };
    serviceCategory: { deleteMany: (args?: unknown) => Promise<unknown> };
    tenantOrganization: {
      create: (args: unknown) => Promise<unknown>;
      deleteMany: (args?: unknown) => Promise<unknown>;
    };
  };

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    if (process.env.TEST_DATABASE_URL) {
      process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    }
    process.env.ADMIN_API_TOKEN =
      process.env.ADMIN_API_TOKEN ?? "test-admin-token";
    process.env.DEV_AUTH_ENABLED = "true";
    process.env.DEV_AUTH_SECRET =
      process.env.DEV_AUTH_SECRET ?? "dev-auth-secret";
    process.env.WEBCHAT_INTEGRATIONS_JSON = JSON.stringify([
      {
        name: "eternity",
        tenantId: webchatTenantId,
        keyHash: createHash("sha256").update(webchatSecret).digest("hex"),
      },
    ]);

    const { AppModule } =
      jest.requireActual<typeof import("../../app.module")>("../../app.module");
    const { PrismaService: PrismaServiceToken } = jest.requireActual<
      typeof import("../../prisma/prisma.service")
    >("../../prisma/prisma.service");

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AI_PROVIDER)
      .useValue(new FakeAiProvider())
      .compile();

    app = moduleRef.createNestApplication();
    app.use(requestContextMiddleware);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        validateCustomDecorators: true,
        stopAtFirstError: true,
      }),
    );
    await app.init();

    prismaService = app.get(PrismaServiceToken);
    prisma = prismaService as unknown as typeof prisma;
    const [databaseContext] = await prismaService.$queryRawUnsafe<
      Array<{ schema: string }>
    >("select current_schema() as schema");
    expect(databaseContext.schema).toBe(
      new URL(process.env.TEST_DATABASE_URL ?? "").searchParams.get("schema"),
    );
  });

  afterEach(async () => {
    await prisma.communicationContent.deleteMany({});
    await prisma.communicationEvent.deleteMany({});
    await prisma.conversationJobLink.deleteMany({});
    await prisma.conversation.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.propertyAddress.deleteMany({});
    await prisma.customer.deleteMany({});
    await prisma.serviceCategory.deleteMany({});
    await prisma.tenantOrganization.deleteMany({});
  });

  afterAll(async () => {
    await prismaService.$disconnect();
    await app.close();
  });

  async function submitRequest(
    tenantId: string,
    sessionId: string,
    message: string,
  ) {
    const server: Parameters<typeof request>[0] = app.getHttpServer();
    const send = (text: string) =>
      request(server)
        .post("/ai/triage")
        .set(devHeaders(tenantId))
        .send({ sessionId, message: text })
        .expect(201);
    const question = await send(message);
    expect(question.body).toMatchObject({
      status: "reply",
      reply: expect.stringMatching(/email.*skip/i),
    });
    expect(await prisma.job.findMany({ where: { tenantId } })).toHaveLength(0);
    const saved = await send("Skip");
    expect(saved.body).toMatchObject({
      status: "job_created",
      message: expect.stringMatching(/service request received/i),
    });
    expect((saved.body as { message: string }).message).not.toMatch(
      /paid|payment verified|booked|dispatched/i,
    );
    return saved;
  }

  it("creates a tenant and a job via HTTP APIs", async () => {
    const adminToken = process.env.ADMIN_API_TOKEN ?? "test-admin-token";
    const server: Parameters<typeof request>[0] = app.getHttpServer();
    const tenantResponse = await request(server)
      .post("/tenants")
      .set("x-admin-token", adminToken)
      .send({
        name: "demo_hvac",
        displayName: "Demo HVAC Contractor",
        instructions: "Gather info and book emergencies immediately.",
      })
      .expect(201);

    const tenantPayload = tenantResponse.body as { tenantId: string };
    const tenantId = tenantPayload.tenantId;
    expect(tenantId).toBeDefined();

    const triageResponse = await submitRequest(
      tenantId,
      "session-abc",
      "Caller reports no heat and wants immediate help.",
    );

    const triageBody = triageResponse.body as {
      status: string;
      job: { id: string; tenantId: string; customerName: string };
    };

    expect(triageBody.status).toBe("job_created");
    expect(triageBody.job).toMatchObject({
      tenantId,
      customerName: "Alice Example",
      issueCategory: "HEATING",
    });

    const jobs = await prisma.job.findMany({ where: { tenantId } });
    expect(jobs).toHaveLength(1);

    const logs = await prisma.communicationContent.findMany({
      where: { tenantId },
    });
    const hasJobLog = logs.some((log) => {
      if (!log.payload || typeof log.payload !== "object") {
        return false;
      }
      return (log.payload as Record<string, unknown>).jobId === jobs[0].id;
    });
    expect(hasJobLog).toBe(true);

    const conversation = await prisma.conversation.findFirst({
      where: {
        tenantId,
        collectedData: {
          path: ["sessionId"],
          equals: "session-abc",
        },
      },
    });
    expect(conversation).toBeTruthy();
    expect(conversation?.currentFSMState).toBe("TRIAGE");

    const links = await prisma.conversationJobLink.findMany({
      where: {
        tenantId,
        conversationId: conversation?.id,
        jobId: jobs[0].id,
      },
    });
    expect(links).toHaveLength(1);
  });

  it("isolates tenants across AI triage logs and jobs", async () => {
    const adminToken = process.env.ADMIN_API_TOKEN ?? "test-admin-token";
    const server: Parameters<typeof request>[0] = app.getHttpServer();

    const tenantAResponse = await request(server)
      .post("/tenants")
      .set("x-admin-token", adminToken)
      .send({
        name: "tenant_a",
        displayName: "Tenant A",
        instructions: "Handle calls for tenant A.",
      })
      .expect(201);

    const tenantBResponse = await request(server)
      .post("/tenants")
      .set("x-admin-token", adminToken)
      .send({
        name: "tenant_b",
        displayName: "Tenant B",
        instructions: "Handle calls for tenant B.",
      })
      .expect(201);

    const tenantAId = (tenantAResponse.body as { tenantId: string }).tenantId;
    const tenantBId = (tenantBResponse.body as { tenantId: string }).tenantId;

    await submitRequest(
      tenantAId,
      "session-a",
      "Tenant A needs help with heating.",
    );
    await submitRequest(
      tenantBId,
      "session-b",
      "Tenant B needs help with cooling.",
    );

    const tenantAJobs = await prisma.job.findMany({
      where: { tenantId: tenantAId },
    });
    const tenantBJobs = await prisma.job.findMany({
      where: { tenantId: tenantBId },
    });

    expect(tenantAJobs).toHaveLength(1);
    expect(tenantBJobs).toHaveLength(1);
    expect(tenantAJobs[0].tenantId).toBe(tenantAId);
    expect(tenantBJobs[0].tenantId).toBe(tenantBId);

    const tenantALogs = await prisma.communicationContent.findMany({
      where: { tenantId: tenantAId },
    });
    const tenantBLogs = await prisma.communicationContent.findMany({
      where: { tenantId: tenantBId },
    });

    const tenantAJobId = tenantAJobs[0]?.id;
    const tenantBJobId = tenantBJobs[0]?.id;

    const hasForeignJobId = (
      logs: Array<{ payload: unknown }>,
      forbiddenJobId: string,
    ) =>
      logs.some((log) => {
        if (!log.payload || typeof log.payload !== "object") {
          return false;
        }
        const jobId = (log.payload as Record<string, unknown>).jobId;
        return typeof jobId === "string" && jobId === forbiddenJobId;
      });

    expect(tenantALogs.length).toBeGreaterThan(0);
    expect(tenantBLogs.length).toBeGreaterThan(0);
    expect(hasForeignJobId(tenantALogs, tenantBJobId)).toBe(false);
    expect(hasForeignJobId(tenantBLogs, tenantAJobId)).toBe(false);

    const tenantAConversation = await prisma.conversation.findFirst({
      where: {
        tenantId: tenantAId,
        collectedData: {
          path: ["sessionId"],
          equals: "session-a",
        },
      },
    });
    const tenantBConversation = await prisma.conversation.findFirst({
      where: {
        tenantId: tenantBId,
        collectedData: {
          path: ["sessionId"],
          equals: "session-b",
        },
      },
    });
    expect(tenantAConversation).toBeTruthy();
    expect(tenantBConversation).toBeTruthy();

    const tenantALinks = await prisma.conversationJobLink.findMany({
      where: {
        tenantId: tenantAId,
        conversationId: tenantAConversation?.id,
      },
    });
    const tenantBLinks = await prisma.conversationJobLink.findMany({
      where: {
        tenantId: tenantBId,
        conversationId: tenantBConversation?.id,
      },
    });
    expect(tenantALinks).toHaveLength(1);
    expect(tenantBLinks).toHaveLength(1);
  });

  it("authenticates webchat by server credential and intercepts life-safety messages", async () => {
    const server: Parameters<typeof request>[0] = app.getHttpServer();
    await prisma.tenantOrganization.create({
      data: {
        id: webchatTenantId,
        name: "eternity_hvacr",
        timezone: "America/New_York",
        settings: {
          displayName: "Eternity Mechanical Services",
          instructions: "Collect contact details for human follow-up.",
        },
      },
    });

    await request(server)
      .post("/api/integrations/webchat/triage")
      .set("Authorization", `Bearer ${webchatSecret}`)
      .send({
        sessionId: "website-session-1",
        message: "I smell gas beside the furnace.",
      })
      .expect(201)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          status: "safety_escalation",
          requiresHumanHandoff: true,
          emergencyServicesRecommended: true,
        });
      });

    await request(server)
      .post("/api/integrations/webchat/triage")
      .set("Authorization", "Bearer invalid-secret-that-is-long-enough")
      .send({ sessionId: "website-session-2", message: "No cooling today." })
      .expect(401);

    await request(server)
      .post("/api/integrations/webchat/triage")
      .set("Authorization", `Bearer ${webchatSecret}`)
      .send({
        tenantId: "84cad48e-63cc-4d8e-96f2-06ed0b437324",
        sessionId: "website-session-3",
        message: "No cooling today.",
      })
      .expect(400);
  });
});
