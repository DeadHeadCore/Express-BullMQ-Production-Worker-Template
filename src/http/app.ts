import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Queue } from "bullmq";
import type { Logger } from "pino";
import { httpLogger } from "../infra/logger";
import type { RedisClient } from "../infra/redis";
import type { DemoJobData, DemoJobResult } from "../infra/queue";
import { createRoutes } from "./routes";

type CreateAppDeps = {
  queue: Queue<DemoJobData, DemoJobResult>;
  redis: RedisClient;
  logger: Logger;
};

export function createApp(deps: CreateAppDeps): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(httpLogger);

  app.use(createRoutes(deps));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not Found" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isJsonBodyParseError(err)) {
      return res.status(400).json({ error: "Invalid JSON body" });
    }

    deps.logger.error({ err }, "Unhandled API error");
    res.status(500).json({ error: "Internal Server Error" });
  });

  return app;
}

function isJsonBodyParseError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }

  const maybeErr = err as { type?: string };
  return maybeErr.type === "entity.parse.failed";
}
