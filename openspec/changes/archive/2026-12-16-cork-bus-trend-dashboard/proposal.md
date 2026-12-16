# Proposal

## Why

Cork bus information is currently useful mainly as a live snapshot, while riders need a way to compare reliability across buses, routes, stops, and time. A dashboard focused on the six regular TFI routes 206, 207, 216, 219, 220, and 223 within Cork can show emerging delay patterns without depending on local files that disappear between Vercel function invocations.

## What Changes

- Create a standalone Vue and TypeScript dashboard scoped to Cork and the six tracked route short names 206, 207, 216, 219, 220, and 223, with live TFI bus positions, service status, and route/stop views.
- Ingest NTA GTFS-Realtime vehicle positions, trip updates, and service alerts for those routes on a bounded schedule; keep credentials server-side and use the NTA key variables already present in the supplied environment file.
- Publish a validated Cork-only GTFS subset of the tracked routes, their stops, trips, and schedules into Neon through an atomic, repeatable import.
- Persist deduplicated observations and compact historical summaries only for the tracked routes and their Cork stops in a Vercel-compatible managed database with explicit retention and size limits.
- Add bus- and stop-level history, trend charts, and delay-risk signals that show their supporting evidence and distinguish reported facts from estimates.
- Add a project `AGENTS.md` documenting the app architecture, data/secret boundaries, and validation commands.

## Capabilities

### New Capabilities

- `cork-bus-live-dashboard`: Cork-scoped live TFI buses on the six tracked routes, their stops, service status, and clear feed freshness.
- `bus-history-and-delay-insights`: bounded persistent history for the tracked routes and their stops, trends over time, and evidence-based delay-risk estimates.

### Modified Capabilities

None.

## Impact

The new `bus-trend-tracker` project is currently empty. The adjacent `incidents-map` project provides relevant prior art: Vue/TypeScript, NTA GTFS-Realtime endpoint and authentication handling, static GTFS enrichment, Cork area filtering, and delay-evidence conventions. Its current history store is JSONL on the local filesystem, so it is not suitable for durable Vercel persistence and will not be treated as the new app's database.

Expected impact includes Vue frontend and server-only ingestion/API code, Vercel deployment configuration, a free-tier managed relational database, scheduled ingestion, and local environment setup. Only the needed server-side NTA credentials should be used from `incidents-map\.env.local`; secret values and unrelated values such as the Vercel OIDC token must not be copied into source control or exposed to the browser. The optional public Mapbox token may be used for maps; a no-token map fallback should remain available.
