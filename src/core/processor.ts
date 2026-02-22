import type { Job } from "bullmq";
import type { Logger } from "pino";
import { env } from "../config/env";
import type { DemoJobData, DemoJobResult } from "../infra/queue";
import { RedisIdempotencyStore } from "./idempotency.store";

type ProcessorDeps = {
  logger: Logger;
  idempotencyStore: RedisIdempotencyStore;
};

type FailureControlPayload = {
  alwaysFail?: boolean;
  failUntilAttempt?: number;
};

export function createProcessor({
  logger,
  idempotencyStore
}: ProcessorDeps): (job: Job<DemoJobData>) => Promise<DemoJobResult> {
  return async (job) => {
    const { dedupKey, payload } = job.data;
    const attempt = job.attemptsMade + 1;
    const jobLogger = logger.child({
      jobId: job.id,
      bullmqJobName: job.name,
      dedupKey,
      attempt
    });

    const state = await idempotencyStore.begin(dedupKey);

    if (state === "done") {
      jobLogger.info("Duplicate job skipped because dedupKey is already completed");
      return { status: "skipped_done" };
    }

    if (state === "locked") {
      jobLogger.info("Duplicate job skipped because another worker is processing the same dedupKey");
      return { status: "skipped_locked" };
    }

    try {
      jobLogger.info({ payload }, "Processing job");

      maybeFailForDemo(job);

      if (env.PROCESSING_DELAY_MS > 0) {
        await sleep(env.PROCESSING_DELAY_MS);
      }

      await idempotencyStore.markDone(dedupKey);

      jobLogger.info("Job processed successfully and marked done in idempotency store");
      return { status: "processed" };
    } catch (err) {
      await idempotencyStore.releaseLock(dedupKey);
      jobLogger.error({ err }, "Job processing failed");
      throw err;
    }
  };
}

function maybeFailForDemo(job: Job<DemoJobData>): void {
  const controls = extractFailureControls(job.data.payload);

  if (!controls) {
    return;
  }

  if (controls.alwaysFail === true) {
    throw new Error("Forced failure for demo: payload.alwaysFail=true");
  }

  if (
    typeof controls.failUntilAttempt === "number" &&
    Number.isInteger(controls.failUntilAttempt) &&
    controls.failUntilAttempt > 0 &&
    job.attemptsMade < controls.failUntilAttempt
  ) {
    throw new Error(
      `Forced failure for demo: retry until attemptsMade >= ${controls.failUntilAttempt} (current=${job.attemptsMade})`
    );
  }
}

function extractFailureControls(payload: unknown): FailureControlPayload | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }

  return payload as FailureControlPayload;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

