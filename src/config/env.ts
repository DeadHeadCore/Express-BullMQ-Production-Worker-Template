import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().min(1).default("info"),

  REDIS_HOST: z.string().min(1).default("localhost"),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_DB: z.coerce.number().int().min(0).default(0),
  REDIS_PASSWORD: z.string().optional(),

  QUEUE_NAME: z.string().min(1).default("demo-jobs"),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(4),
  PROCESSING_DELAY_MS: z.coerce.number().int().nonnegative().default(750),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24),
  IDEMPOTENCY_LOCK_TTL_SECONDS: z.coerce.number().int().positive().default(300)
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = parsed.data;

