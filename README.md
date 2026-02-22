# node-express-bullmq-worker-template

[![CI](https://github.com/DeadHeadCore/Express-BullMQ-Production-Worker-Template/actions/workflows/ci.yml/badge.svg)](https://github.com/DeadHeadCore/Express-BullMQ-Production-Worker-Template/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

Production-style demo template for an Express API that enqueues background jobs to BullMQ and processes them in a separate worker, with Redis-based idempotency, retries, structured logs, and Docker Compose for local runs. It is intentionally small but organized like a real service so it works well as a portfolio project.

## Features

- Express API with `POST /jobs`, `GET /health`, `GET /ready`
- BullMQ queue + dedicated worker process
- Redis idempotency store (`SET NX + TTL`) using `dedupKey`
- Retry policy: 5 attempts + exponential backoff
- Dead-letter behavior via BullMQ `failed` set (`removeOnFail: false`)
- Structured JSON logs via `pino` / `pino-http`
- Environment validation via `zod`
- Docker Compose setup (`api` + `worker` + `redis`)

## Architecture

`Client -> Express API -> BullMQ Queue (Redis) -> Worker -> Idempotency Store (Redis keys)`

## Run (Docker Compose)

1. Create `.env` from `.env.example`
2. Start the stack:

```bash
docker compose up --build
```

If you prefer the legacy command:

```bash
docker-compose up --build
```

API will be available at `http://localhost:3000`.

## Local Dev

1. Start Redis (Docker or local)
2. Install dependencies:

```bash
npm install
```

3. Run API and worker in separate terminals:

```bash
npm run dev:api
npm run dev:worker
```

## Tests

API-oriented unit tests (integration-like, via HTTP against the Express app with mocked Redis/queue):

```bash
npm test
```

Or explicitly:

```bash
npm run test:unit
```

End-to-end tests with real `redis + api + worker` via Docker Compose:

```bash
npm run test:e2e
```

Notes:

- Requires Docker / Docker Compose installed
- Uses `docker-compose.e2e.yml`
- Binds test ports `3001` (API) and `6380` (Redis)
- Verifies real job completion, idempotency behavior, retry/backoff, and dead-letter (`failed`) flow

## CI (GitHub Actions)

Workflow file: `.github/workflows/ci.yml`

- `Unit Tests` job: install, build, run API unit tests
- `E2E Tests (Docker Compose)` job: runs real `redis + api + worker` e2e tests in Docker

## Repo Hygiene

- `CODEOWNERS`, issue templates, PR template, and Dependabot config included
- GitHub release notes categories configured via `.github/release.yml`
- `CONTRIBUTING.md`, `SECURITY.md`, and MIT `LICENSE` included for portfolio/OSS presentation

## API

### `POST /jobs`

Body:

```json
{
  "dedupKey": "invoice-42",
  "payload": {
    "task": "generate-pdf"
  }
}
```

Response: `202 Accepted` with `jobId` and retry settings.

### `GET /health`

Basic liveness check.

### `GET /ready`

Readiness check (verifies Redis ping).

## Demo Scenarios

Idempotency (send same `dedupKey` twice):

```bash
curl -X POST http://localhost:3000/jobs \
  -H "Content-Type: application/json" \
  -d "{\"dedupKey\":\"demo-idem-1\",\"payload\":{\"msg\":\"hello\"}}"
```

Retry/backoff demo (fails first 2 attempts, then succeeds):

```bash
curl -X POST http://localhost:3000/jobs \
  -H "Content-Type: application/json" \
  -d "{\"dedupKey\":\"demo-retry-1\",\"payload\":{\"failUntilAttempt\":2}}"
```

Dead-letter demo (always fails, stays in BullMQ `failed` set):

```bash
curl -X POST http://localhost:3000/jobs \
  -H "Content-Type: application/json" \
  -d "{\"dedupKey\":\"demo-dead-1\",\"payload\":{\"alwaysFail\":true}}"
```

## Env

See `.env.example`.

Main variables:

- `PORT` - Express API port
- `REDIS_HOST`, `REDIS_PORT`, `REDIS_DB`, `REDIS_PASSWORD`
- `QUEUE_NAME`
- `WORKER_CONCURRENCY`
- `PROCESSING_DELAY_MS` - simulated processing delay for demo
- `IDEMPOTENCY_TTL_SECONDS` - how long processed dedup keys are remembered
- `IDEMPOTENCY_LOCK_TTL_SECONDS` - lock TTL to avoid duplicate concurrent processing
