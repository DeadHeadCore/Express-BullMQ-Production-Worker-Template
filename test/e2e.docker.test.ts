import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DemoJobData, DemoJobResult } from "../src/infra/queue";

type JsonMap = Record<string, unknown>;
type TerminalJobState = "completed" | "failed";

const composeFile = "docker-compose.e2e.yml";
const composeProject =
  process.env.E2E_COMPOSE_PROJECT_NAME ?? `ebw-e2e-${randomUUID().slice(0, 8)}`;
const apiPort = parseEnvInt("E2E_API_PORT", 3001);
const redisPort = parseEnvInt("E2E_REDIS_PORT", 6380);
const queueName = process.env.E2E_QUEUE_NAME ?? `demo-jobs-e2e-${randomUUID().slice(0, 8)}`;
const autoCleanup = process.env.E2E_AUTO_CLEANUP !== "0";

let composeCommand: { cmd: string; baseArgs: string[] } | null = null;
let queue: Queue<DemoJobData, DemoJobResult> | null = null;

const composeEnv: NodeJS.ProcessEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: composeProject,
  E2E_API_PORT: String(apiPort),
  E2E_REDIS_PORT: String(redisPort),
  E2E_QUEUE_NAME: queueName
};

describe.sequential("E2E (Docker Compose: API + Worker + Redis)", () => {
  beforeAll(async () => {
    composeCommand = detectComposeCommand();
    runCompose(["-f", composeFile, "up", "-d", "--build"]);

    await waitForHttpReady(`http://127.0.0.1:${apiPort}/ready`, 120_000);

    queue = new Queue<DemoJobData, DemoJobResult>(queueName, {
      connection: {
        host: "127.0.0.1",
        port: redisPort,
        maxRetriesPerRequest: null
      }
    });

    await queue.waitUntilReady();
  });

  afterAll(async () => {
    const teardownErrors: string[] = [];

    if (queue) {
      try {
        await queue.close();
      } catch (err) {
        teardownErrors.push(`queue.close failed: ${String(err)}`);
      }
      queue = null;
    }

    if (composeCommand && autoCleanup) {
      try {
        runCompose(["-f", composeFile, "down", "--volumes", "--remove-orphans"]);
      } catch (err) {
        teardownErrors.push(`compose down failed: ${String(err)}`);
      }
    }

    if (teardownErrors.length > 0) {
      throw new Error(teardownErrors.join(" | "));
    }
  });

  it("exposes health and readiness endpoints", async () => {
    const health = await httpJson("GET", "/health");
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({
      status: "ok",
      service: "api"
    });

    const ready = await httpJson("GET", "/ready");
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({
      status: "ready",
      redis: "up"
    });
  });

  it("processes a normal job end-to-end", async () => {
    const dedupKey = `e2e-happy-${randomUUID()}`;

    const response = await httpJson("POST", "/jobs", {
      dedupKey,
      payload: {
        task: "portfolio-demo",
        customerId: 77
      }
    });

    expect(response.status).toBe(202);
    expect(response.body.status).toBe("queued");

    const job = await waitForJobTerminalState(String(response.body.jobId), ["completed"], 30_000);

    expect(await job.getState()).toBe("completed");
    expect(job.data.dedupKey).toBe(dedupKey);
    expect(job.returnvalue).toEqual({ status: "processed" });
  });

  it("handles duplicate dedupKey by skipping in worker (idempotency)", async () => {
    const dedupKey = `e2e-idem-${randomUUID()}`;
    const body = {
      dedupKey,
      payload: { kind: "duplicate-check" }
    };

    const first = await httpJson("POST", "/jobs", body);
    const second = await httpJson("POST", "/jobs", body);

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);

    const firstJob = await waitForJobTerminalState(String(first.body.jobId), ["completed"], 30_000);
    const secondJob = await waitForJobTerminalState(String(second.body.jobId), ["completed"], 30_000);

    expect(firstJob.returnvalue).toEqual({ status: "processed" });
    expect(["skipped_done", "skipped_locked"]).toContain(
      (secondJob.returnvalue as DemoJobResult | undefined)?.status
    );
  });

  it("retries with backoff and eventually completes", async () => {
    const dedupKey = `e2e-retry-${randomUUID()}`;

    const response = await httpJson("POST", "/jobs", {
      dedupKey,
      payload: { failUntilAttempt: 2 }
    });

    expect(response.status).toBe(202);

    const job = await waitForJobTerminalState(String(response.body.jobId), ["completed"], 60_000);

    expect(job.returnvalue).toEqual({ status: "processed" });
    expect(job.attemptsMade).toBeGreaterThanOrEqual(2);
  });

  it("sends permanently failing job to BullMQ failed set (dead-letter behavior)", async () => {
    const dedupKey = `e2e-dead-${randomUUID()}`;

    const response = await httpJson("POST", "/jobs", {
      dedupKey,
      payload: { alwaysFail: true }
    });

    expect(response.status).toBe(202);

    const job = await waitForJobTerminalState(String(response.body.jobId), ["failed"], 90_000);

    expect(await job.getState()).toBe("failed");
    expect(job.failedReason).toContain("Forced failure for demo");
    expect(job.attemptsMade).toBe(5);
  });
});

function detectComposeCommand(): { cmd: string; baseArgs: string[] } {
  const v2 = spawnSync("docker", ["compose", "version"], {
    stdio: "ignore",
    shell: false
  });

  if (v2.status === 0) {
    return { cmd: "docker", baseArgs: ["compose"] };
  }

  const v1 = spawnSync("docker-compose", ["version"], {
    stdio: "ignore",
    shell: false
  });

  if (v1.status === 0) {
    return { cmd: "docker-compose", baseArgs: [] };
  }

  throw new Error("Docker Compose not found in PATH.");
}

function runCompose(args: string[]): void {
  if (!composeCommand) {
    throw new Error("Compose command not initialized.");
  }

  execFileSync(composeCommand.cmd, [...composeCommand.baseArgs, ...args], {
    cwd: process.cwd(),
    env: composeEnv,
    stdio: "inherit"
  });
}

async function httpJson(method: "GET" | "POST", path: string, body?: JsonMap) {
  const response = await fetch(`http://127.0.0.1:${apiPort}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000)
  });

  const payload = (await response.json()) as JsonMap;

  return {
    status: response.status,
    body: payload
  };
}

async function waitForHttpReady(url: string, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();
  let lastError: unknown = null;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(3_000)
      });

      if (response.ok) {
        return;
      }

      lastError = new Error(`HTTP ${response.status}`);
    } catch (err) {
      lastError = err;
    }

    await sleep(1000);
  }

  throw new Error(`API readiness timeout after ${timeoutMs}ms. Last error: ${String(lastError)}`);
}

async function waitForJobTerminalState(
  jobId: string,
  states: TerminalJobState[],
  timeoutMs: number
) {
  if (!queue) {
    throw new Error("Queue not initialized.");
  }

  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const job = await queue.getJob(jobId);

    if (job) {
      const state = await job.getState();
      if (states.includes(state as TerminalJobState)) {
        return job;
      }
    }

    await sleep(500);
  }

  throw new Error(
    `Job ${jobId} did not reach terminal state [${states.join(", ")}] within ${timeoutMs}ms`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected positive integer, got "${raw}"`);
  }

  return value;
}
