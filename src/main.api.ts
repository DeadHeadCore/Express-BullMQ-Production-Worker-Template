import type { Server } from "node:http";
import { env } from "./config/env";
import { createApp } from "./http/app";
import { logger } from "./infra/logger";
import { createJobQueue } from "./infra/queue";
import { createRedisClient } from "./infra/redis";

async function bootstrap(): Promise<void> {
  const apiLogger = logger.child({ service: "api" });
  const redis = createRedisClient("api-http");
  const queue = createJobQueue();

  await Promise.all([redis.ping(), queue.waitUntilReady()]);

  const app = createApp({
    queue,
    redis,
    logger: apiLogger
  });

  const server = app.listen(env.PORT, () => {
    apiLogger.info(
      {
        port: env.PORT,
        queue: queue.name
      },
      "API server started"
    );
  });

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    apiLogger.info({ signal }, "Shutting down API");

    await closeServer(server);
    await queue.close();
    await redis.quit();

    apiLogger.info("API shutdown complete");
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

void bootstrap().catch((err) => {
  logger.error({ err }, "API bootstrap failed");
  process.exit(1);
});

