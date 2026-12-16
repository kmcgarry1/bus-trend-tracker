# Agent Guide

## Project scope

This is a Vue and TypeScript dashboard for TFI bus activity in Cork. Track only GTFS route short names `206`, `207`, `216`, `219`, `220`, and `223`; apply that allowlist and the configured Cork service area to static data, live collection, APIs, and history. Treat missing data as unavailable, not as evidence that service is on time.

## Architecture

- Keep browser UI in `src/`; keep NTA credentials and database access in server-only modules.
- Keep scheduled collection and static GTFS preparation outside Vercel request handlers.
- Keep database migrations versioned and time-series retention bounded.
- Keep detailed observations for 30 days and daily summaries for one year; capture vehicles every five minutes and sample at most one in-scope stop update per trip (fallback to vehicle/feed entity) per 15-minute window. Preserve the configured database-size warning and budget.
- The read APIs are `GET /api/current`, `GET /api/history` (bus/stop, `24h`, `7d`, `30d`, `1y`), and `GET /api/delay-risk`. Keep their Cork scope, explicit errors, freshness, and sample-coverage behavior.
- Use provider observation time and collection time explicitly; name units in timing and distance fields.
- Delay-risk output must show its evidence and confidence. Do not claim causation from correlation.

## Secrets and external data

- Never put NTA or database credentials in `VITE_*` variables, source files, fixtures, logs, or browser responses.
- Use `.env.local` for local server-side values and GitHub/Vercel secret settings for hosted execution.
- Do not commit feed payloads containing live identifiers or credentials.
- Preserve visible OpenStreetMap/MapLibre map attribution and TFI/NTA data-source attribution; validate subscription limits before enabling scheduled collection.

## Validation

- `npm test` runs the focused Node test suite.
- `npm run build` type-checks and builds the frontend.
- Use fixture responses for tests; live NTA calls are a separate, explicit verification step.
- API/database integration requiring Neon must use a configured `DATABASE_URL`; fixture tests do not verify live provider or database access.
- After changing code or configuration, run the smallest relevant test and build check.
