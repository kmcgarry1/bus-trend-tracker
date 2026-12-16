# Design

## Context

See `proposal.md` for motivation and the spec deltas for user-visible behavior. The target project is empty. The adjacent `incidents-map` app demonstrates TFI GTFS-Realtime authentication, static GTFS enrichment, Cork filtering, and delay-evidence handling, but its JSONL history is local-file storage and is not durable across Vercel function instances. Its GTFS reference archive is national-sized, so static preparation must not run inside a user-facing serverless request.

The supplied environment file contains NTA credential variables. Their values must remain server-side and out of source control. The existing NTA integration uses a shared token across realtime endpoints; apply a global rate limit and verify the actual production subscription before enabling collection.

## Goals / Non-Goals

**Goals:**

- Capture Cork bus data independently of dashboard traffic and make it queryable from Vercel.
- Keep detailed observations for 30 days and compact daily summaries for one year, with database-size monitoring and pruning.
- Provide understandable trend and delay-risk indicators with visible evidence and data-coverage limits.

**Non-Goals:**

- Tracking buses outside Cork or promising exact future arrival times.
- Claiming that an observed slowdown or an alert proves the cause of an individual delay.
- Keeping unlimited raw GPS history or relying on a paid always-on worker.

## Decisions

1. **Use Vue 3, TypeScript, and Vite for the standalone UI.** Keep browser code separate from server-only feed/database code. Use MapLibre with an OpenStreetMap basemap so the map does not require the supplied Mapbox token; preserve attribution and keep the dashboard usable when map tiles are unavailable.

2. **Use a scheduled GitHub Actions collector, not browser-triggered collection or Vercel Cron.** Run it every five minutes with concurrency disabled so a slow run cannot overlap the next one. Fetch realtime endpoints serially through one shared limiter, initially allowing at least 61 seconds between requests made with the same NTA token. This respects the neighboring project's conservative quota guidance and avoids depending on Vercel Hobby cron frequency. Display provider observation time and collection time because scheduled runs can be delayed.

3. **Keep the collector independent of the Vercel request path.** A Node script downloads vehicle positions, trip updates, and service alerts, filters and normalizes Cork records, then writes them to PostgreSQL. The workflow uses GitHub Actions secrets for the NTA key and database URL; local development reads only the needed NTA variables from the supplied `.env.local`. Do not copy unrelated credentials, expose keys in Vite variables, or commit local environment files. A separate daily job refreshes a Cork-only static GTFS subset and publishes it only after validation.

4. **Use Neon Postgres with a small relational schema.** Access it from Vercel API functions and the collector through the serverless Postgres driver. Keep migrations in the repository. Store static Cork stops/routes/trips, deduplicated vehicle observations, stop-arrival/deviation observations, relevant alerts, ingestion health, and daily aggregates. Index time-series queries by vehicle or stop and timestamp. Use idempotent keys so retried collection runs do not duplicate observations.

5. **Bound data at collection and retention time.** Keep at most one useful observation per vehicle per five-minute capture window, retain detailed observations and stop-arrival events for 30 days, and keep compact daily summaries for one year. Summaries support long-range stop/route comparisons; bus-level detail is available over the raw window. Run pruning after summary writes, track database usage, and surface a warning before the configured free-tier budget is reached. Confirm the provider's current quota and adjust sampling before deployment if the measured Cork feed would exceed it.

6. **Use an explainable baseline before machine learning.** Compare current schedule deviation and observed segment movement with historical route/stop performance for similar day-of-week and time-of-day periods; include relevant TFI service alerts when present. Return a risk category, confidence/sample coverage, and contributing evidence. Label slow movement as an observed signal and any inferred effect as an estimate; do not state a cause unless it is explicitly reported by an authoritative alert.

7. **Filter by a single Cork service-area definition.** Apply the configured boundary to ingested vehicles and the static stop subset on the server, and use the same boundary for map queries and historical summaries. Keep the boundary data/version identifiable so a later correction does not silently mix incompatible areas.

## Risks / Trade-offs

- [NTA credentials, feed availability, or subscription quotas may differ from the neighboring project's setup] -> Validate the configured endpoints and production terms before scheduling; serialize requests, back off on rate limits, record ingestion health, and keep old data marked stale rather than replacing it with fixtures.
- [GitHub scheduled workflows can be delayed or disabled, and private repositories may have usage limits] -> Show actual data age, make the collector manually runnable for recovery, and document the schedule/secret setup.
- [The Cork feed volume may exceed Neon's current free storage allowance] -> Measure a representative capture, enforce the 30-day retention, compact daily summaries, monitor database size, and reduce sampling or retention before exceeding the quota. Do not promise that a provider's free tier is permanent.
- [Realtime feeds may not contain enough stop-level updates for every trip] -> Measure coverage, distinguish missing data from on-time service, and show sample counts/insufficient-history states.
- [Schedule or geography data may be incomplete or change] -> Refresh the Cork static subset atomically, retain the previous valid subset on failure, and version its source and boundary.
- [Historical association can be mistaken for causation] -> Show the supporting signals and confidence, reserve causal language for explicit service alerts, and test the interface with sparse and conflicting evidence.

## Migration Plan

1. Build the standalone app, API, database migrations, and mocked feed tests without touching the neighboring project.
2. Configure a Neon database and load the validated Cork static GTFS subset; verify the projected storage against the selected free tier.
3. Configure local server-only environment values, Vercel database settings, and GitHub Actions secrets; run one manual collection before enabling the five-minute schedule.
4. Deploy the Vercel app, verify freshness/history and retention behavior, then enable scheduled collection.
5. To roll back, disable the scheduled workflow and redeploy the prior Vercel build. Keep existing database records readable and show them as stale; do not drop tables as part of application rollback.

## Open Questions

No product or architecture choices remain open. Before deployment, verify the NTA subscription's endpoint/quota/retention terms, the current Neon free-tier limit, and the final Cork service-area boundary against the selected static feed.
