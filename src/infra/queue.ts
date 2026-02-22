import { type JobsOptions, Queue } from "bullmq";
import { z } from "zod";
import { env } from "../config/env";
import { redisConnectionOptions } from "./redis";

export const QUEUE_NAME = env.QUEUE_NAME;
export const JOB_NAME = "process-demo-job";

const basePostJobBodySchema = z
  .object({
    dedupKey: z.string().trim().min(1).max(128),
    payload: z.unknown().optional()
  })
  .superRefine((data, ctx) => {
    if (!Object.prototype.hasOwnProperty.call(data, "payload")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payload"],
        message: "Required"
      });
    }
  });

export const postJobBodySchema = basePostJobBodySchema.transform((data) => ({
  dedupKey: data.dedupKey,
  payload: data.payload
}));

export type PostJobBody = z.infer<typeof postJobBodySchema>;

export type DemoJobData = {
  dedupKey: string;
  payload: unknown;
  enqueuedAt: string;
};

export type DemoJobResult = {
  status: "processed" | "skipped_done" | "skipped_locked";
};

export const defaultJobOptions: JobsOptions = {
  attempts: 5,
  backoff: {
    type: "exponential",
    delay: 1000
  },
  removeOnComplete: {
    age: 3600,
    count: 1000
  },
  removeOnFail: false
};

export function createJobQueue(): Queue<DemoJobData, DemoJobResult> {
  return new Queue<DemoJobData, DemoJobResult>(QUEUE_NAME, {
    connection: redisConnectionOptions,
    defaultJobOptions
  });
}
