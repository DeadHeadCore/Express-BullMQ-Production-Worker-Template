import pino from "pino";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app";
import type { RedisClient } from "../src/infra/redis";
import {
  JOB_NAME,
  type DemoJobData,
  type DemoJobResult,
  defaultJobOptions
} from "../src/infra/queue";

type QueueAdd = (name: string, data: DemoJobData) => Promise<{ id: string }>;

type QueueStub = {
  name: string;
  add: ReturnType<typeof vi.fn>;
};

type RedisStub = {
  ping: ReturnType<typeof vi.fn>;
};

function createHarness(options?: {
  redisPingImpl?: () => Promise<string>;
  queueAddImpl?: QueueAdd;
}) {
  let nextJobId = 1;

  const queue: QueueStub = {
    name: "demo-jobs-test",
    add: vi.fn(
      options?.queueAddImpl ??
        (async () => ({
          id: `job-${nextJobId++}`
        }))
    )
  };

  const redis: RedisStub = {
    ping: vi.fn(
      options?.redisPingImpl ??
        (async () => {
          return "PONG";
        })
    )
  };

  const app = createApp({
    queue: queue as unknown as import("bullmq").Queue<DemoJobData, DemoJobResult>,
    redis: redis as unknown as RedisClient,
    logger: pino({ enabled: false })
  });

  return { app, queue, redis };
}

describe("API routes (manual-like HTTP tests)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GET /health returns liveness payload", async () => {
    const { app } = createHarness();

    const response = await request(app).get("/health").expect(200);

    expect(response.body).toMatchObject({
      status: "ok",
      service: "api"
    });
    expect(typeof response.body.timestamp).toBe("string");
    expect(Number.isNaN(Date.parse(response.body.timestamp))).toBe(false);
  });

  it("GET /ready returns 200 when Redis ping is PONG", async () => {
    const { app, redis } = createHarness();

    const response = await request(app).get("/ready").expect(200);

    expect(redis.ping).toHaveBeenCalledTimes(1);
    expect(response.body).toEqual({
      status: "ready",
      redis: "up"
    });
  });

  it("GET /ready returns 503 when Redis responds but is not ready", async () => {
    const { app, redis } = createHarness({
      redisPingImpl: async () => "LOADING"
    });

    const response = await request(app).get("/ready").expect(503);

    expect(redis.ping).toHaveBeenCalledTimes(1);
    expect(response.body).toEqual({
      status: "not_ready",
      redis: "down"
    });
  });

  it("GET /ready returns 500 when Redis ping throws", async () => {
    const { app } = createHarness({
      redisPingImpl: async () => {
        throw new Error("redis unavailable");
      }
    });

    const response = await request(app).get("/ready").expect(500);

    expect(response.body).toEqual({
      error: "Internal Server Error"
    });
  });

  it("POST /jobs queues a job and returns 202 with retry metadata", async () => {
    const { app, queue } = createHarness();

    const payload = {
      dedupKey: "invoice-42",
      payload: {
        task: "generate-pdf",
        customerId: 101
      }
    };

    const response = await request(app)
      .post("/jobs")
      .set("Content-Type", "application/json")
      .send(payload)
      .expect(202);

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      JOB_NAME,
      expect.objectContaining({
        dedupKey: payload.dedupKey,
        payload: payload.payload,
        enqueuedAt: expect.any(String)
      })
    );

    const queuedData = queue.add.mock.calls[0]?.[1];
    expect(queuedData).toBeDefined();
    expect(Number.isNaN(Date.parse(queuedData.enqueuedAt))).toBe(false);

    expect(response.body).toMatchObject({
      status: "queued",
      queue: "demo-jobs-test",
      jobId: "job-1",
      dedupKey: payload.dedupKey,
      retry: {
        attempts: defaultJobOptions.attempts,
        backoff: defaultJobOptions.backoff
      }
    });
  });

  it("POST /jobs rejects invalid body (empty dedupKey)", async () => {
    const { app, queue } = createHarness();

    const response = await request(app)
      .post("/jobs")
      .set("Content-Type", "application/json")
      .send({
        dedupKey: "   ",
        payload: { any: "thing" }
      })
      .expect(400);

    expect(queue.add).not.toHaveBeenCalled();
    expect(response.body.error).toBe("Validation error");
  });

  it("POST /jobs rejects invalid body (missing payload)", async () => {
    const { app, queue } = createHarness();

    const response = await request(app)
      .post("/jobs")
      .set("Content-Type", "application/json")
      .send({
        dedupKey: "demo-1"
      })
      .expect(400);

    expect(queue.add).not.toHaveBeenCalled();
    expect(response.body.error).toBe("Validation error");
  });

  it("POST /jobs rejects malformed JSON with 400", async () => {
    const { app, queue } = createHarness();

    const response = await request(app)
      .post("/jobs")
      .set("Content-Type", "application/json")
      .send("{\"dedupKey\":\"broken\",\"payload\":")
      .expect(400);

    expect(queue.add).not.toHaveBeenCalled();
    expect(response.body).toEqual({
      error: "Invalid JSON body"
    });
  });

  it("POST /jobs accepts repeated dedupKey requests (idempotency is handled by worker)", async () => {
    const { app, queue } = createHarness();

    const body = {
      dedupKey: "same-key",
      payload: { message: "duplicate submit" }
    };

    const first = await request(app).post("/jobs").send(body).expect(202);
    const second = await request(app).post("/jobs").send(body).expect(202);

    expect(first.body.status).toBe("queued");
    expect(second.body.status).toBe("queued");
    expect(queue.add).toHaveBeenCalledTimes(2);
  });

  it("POST /jobs returns 500 when queue enqueue fails", async () => {
    const { app, queue } = createHarness({
      queueAddImpl: async () => {
        throw new Error("queue down");
      }
    });

    const response = await request(app)
      .post("/jobs")
      .send({
        dedupKey: "demo-queue-error",
        payload: { task: "x" }
      })
      .expect(500);

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(response.body).toEqual({
      error: "Internal Server Error"
    });
  });
});
