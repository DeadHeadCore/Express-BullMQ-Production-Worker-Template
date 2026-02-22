# Contributing

Thanks for contributing.

## Local Setup

1. Install dependencies:

```bash
npm install
```

2. Start Redis (local or Docker).
3. Run API and worker in separate terminals:

```bash
npm run dev:api
npm run dev:worker
```

## Checks Before PR

Run:

```bash
npm run build
npm run test:unit
```

If Docker is available, also run:

```bash
npm run test:e2e
```

## Commit Style (Recommended)

- Keep commits focused
- Include short imperative subject line (e.g. `Add e2e docker tests`)
- Mention behavior changes in the PR description

