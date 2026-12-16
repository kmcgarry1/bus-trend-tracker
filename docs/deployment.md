# Deployment and recovery

## Database setup

1. Create a Neon Postgres project and select its pooled connection string for `DATABASE_URL`.
2. Set `DATABASE_URL` in Vercel as a server-side environment variable for each deployment environment. Do not add a `VITE_` prefix.
3. Configure `DATABASE_STORAGE_BUDGET_BYTES` as a GitHub Actions repository variable. It is a byte limit for the size warning, not a provider quota; the default is 400,000,000 bytes and maintenance warns at 80%. Set it below the storage allowance of the selected Neon plan and review the plan's current limits before collecting data.
4. Apply schema migrations with `npm run db:migrate`. Collection and maintenance also apply pending migrations before running.

## GitHub Actions secrets

In the repository's **Settings → Secrets and variables → Actions**, add:

| Secret | Used by |
| --- | --- |
| `DATABASE_URL` | Collector and daily maintenance |
| `NTA_API_KEY` or `NTA_GTFSR_API_KEY` | Collector; at least one key is required |

The collector uses the built-in NTA endpoints unless local endpoint overrides are configured. Never put credentials in repository variables, frontend `VITE_*` settings, workflow source, fixtures, or logs. The Vercel frontend currently needs `DATABASE_URL`; NTA credentials are used by the GitHub Actions collector and are not needed in browser code.

The collector workflow runs every five minutes and can also be started with **Actions → Collect Cork bus data → Run workflow**. The daily maintenance workflow runs at 01:15 UTC and has its own **Run workflow** option. Both workflows share a non-cancelling concurrency group to avoid overlapping database jobs.

## Local operations

Use Node.js 22.12 or newer. Copy `.env.example` to `.env.local`, configure `DATABASE_URL` and an NTA key, then run:

```powershell
npm run db:migrate
npm run collect
npm run db:maintain
```

`.env.local` is ignored by Git. It must not be copied into deployment artifacts or checked into the repository.

## Manual recovery

1. Inspect the failed workflow's step output and the latest `ingestion_runs` record. Feed failures are stored in `feed_health`; old observations are not replaced with empty results.
2. Confirm database connectivity, the configured NTA secret, and current NTA subscription limits. Correct the secret or database setting in the hosting provider rather than editing source files.
3. Rerun **Collect Cork bus data** with `workflow_dispatch`. Repeating a five-minute capture is safe: vehicle and stop-arrival writes use idempotent keys.
4. If daily maintenance failed, manually run **Maintain Cork bus history**. It creates missing completed-day summaries before pruning details older than 30 days; summaries are kept for one year.
5. Review the next scheduled run and the database-size warning before changing the interval or storage budget. Do not claim a recovered feed is current until its recorded observation/retrieval timestamps confirm freshness.
