import { Router } from "express";
import type { Queue } from "bullmq";
import type { Logger } from "pino";
import type { RedisClient } from "../infra/redis";
import { isRedisReady } from "../infra/redis";
import {
  JOB_NAME,
  type DemoJobData,
  type DemoJobResult,
  defaultJobOptions,
  postJobBodySchema
} from "../infra/queue";

type CreateRoutesDeps = {
  queue: Queue<DemoJobData, DemoJobResult>;
  redis: RedisClient;
  logger: Logger;
};

export function createRoutes({ queue, redis, logger }: CreateRoutesDeps): Router {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "api",
      timestamp: new Date().toISOString()
    });
  });

  router.get("/ready", async (_req, res, next) => {
    try {
      const redisReady = await isRedisReady(redis);
      res.status(redisReady ? 200 : 503).json({
        status: redisReady ? "ready" : "not_ready",
        redis: redisReady ? "up" : "down"
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/jobs", async (req, res, next) => {
    try {
      const parsed = postJobBodySchema.safeParse(req.body);

      if (!parsed.success) {
        return res.status(400).json({
          error: "Validation error",
          details: parsed.error.flatten()
        });
      }

      const body = parsed.data;
      const job = await queue.add(JOB_NAME, {
        dedupKey: body.dedupKey,
        payload: body.payload,
        enqueuedAt: new Date().toISOString()
      });

      logger.info(
        {
          jobId: job.id,
          dedupKey: body.dedupKey,
          queue: queue.name
        },
        "Job enqueued"
      );

      return res.status(202).json({
        status: "queued",
        queue: queue.name,
        jobId: job.id,
        dedupKey: body.dedupKey,
        retry: {
          attempts: defaultJobOptions.attempts,
          backoff: defaultJobOptions.backoff
        }
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

