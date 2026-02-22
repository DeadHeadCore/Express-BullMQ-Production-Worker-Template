import IORedis, { type RedisOptions } from "ioredis";
import { env } from "../config/env";
import { logger } from "./logger";

export type RedisClient = IORedis;

export const redisConnectionOptions: RedisOptions = {
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  db: env.REDIS_DB,
  password: env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: null
};

export function createRedisClient(connectionName: string): RedisClient {
  const client = new IORedis({
    ...redisConnectionOptions,
    connectionName
  });

  client.on("error", (err) => {
    logger.error({ err, redisConnection: connectionName }, "Redis client error");
  });

  return client;
}

export async function isRedisReady(client: RedisClient): Promise<boolean> {
  return (await client.ping()) === "PONG";
}

