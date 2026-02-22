import { Worker } from "bullmq";
import { env } from "./config/env";
import { createProcessor } from "./core/processor";
import { RedisIdempotencyStore } from "./core/idempotency.store";
import { logger } from "./infra/logger";
import { type DemoJobData, type DemoJobResult, QUEUE_NAME } from "./infra/queue";
import { createRedisClient, redisConnectionOptions } from "./infra/redis";

async function bootstrap(): Promise<void> {
  const workerLogger = logger.child({
    service: "worker",
    queue: QUEUE_NAME
  });

  const idempotencyRedis = createRedisClient("worker-idempotency");
  const idempotencyStore = new RedisIdempotencyStore(idempotencyRedis);

  const worker = new Worker<DemoJobData, DemoJobResult>(
    QUEUE_NAME,
    createProcessor({
      logger: workerLogger,
      idempotencyStore
    }),
    {
      connection: redisConnectionOptions,
      concurrency: env.WORKER_CONCURRENCY
    }
  );

  worker.on("ready", () => {
    workerLogger.info({ concurrency: env.WORKER_CONCURRENCY }, "Worker ready");
  });

  worker.on("completed", (job, result) => {
    workerLogger.info(
      {
        jobId: job.id,
        dedupKey: job.data.dedupKey,
        result
      },
      "Worker completed job"
    );
  });

  worker.on("failed", (job, err) => {
    if (!job) {
      workerLogger.error({ err }, "Worker failed but job payload is unavailable");
      return;
    }

    const maxAttempts = job.opts.attempts ?? 1;
    const finalFailure = job.attemptsMade >= maxAttempts;

    if (finalFailure) {
      workerLogger.error(
        {
          err,
          jobId: job.id,
          dedupKey: job.data.dedupKey,
          attemptsMade: job.attemptsMade,
          maxAttempts
        },
        "Job exhausted retries and is now in BullMQ failed set (dead-letter)"
      );
      return;
    }

    workerLogger.warn(
      {
        err,
        jobId: job.id,
        dedupKey: job.data.dedupKey,
        attemptsMade: job.attemptsMade,
        maxAttempts
      },
      "Job failed, BullMQ will retry with exponential backoff"
    );
  });

  worker.on("error", (err) => {
    workerLogger.error({ err }, "Worker runtime error");
  });

  await worker.waitUntilReady();

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    workerLogger.info({ signal }, "Shutting down worker");
    await worker.close();
    await idempotencyRedis.quit();
    workerLogger.info("Worker shutdown complete");
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

void bootstrap().catch((err) => {
  logger.error({ err }, "Worker bootstrap failed");
  process.exit(1);
});

