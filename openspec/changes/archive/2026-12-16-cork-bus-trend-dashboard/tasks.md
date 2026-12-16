# Tasks

## 1. Project foundation and safe configuration

- [x] 1.1 Scaffold the Vue 3, TypeScript, and Vite application with build and test scripts; verify `npm run build` succeeds.
- [x] 1.2 Add the project `AGENTS.md`, `.gitignore`, `.env.example`, and README setup instructions; verify the guide matches the actual commands and a targeted check confirms local environment files are ignored.
- [x] 1.3 Configure only the required NTA server variables from `incidents-map\.env.local` in the new ignored `.env.local` without printing their values; verify configured-variable status is reported without exposing values.

## 2. TFI data and Cork reference data

- [x] 2.1 Implement server-only NTA vehicle, trip-update, and alert clients with shared rate limiting and explicit feed health; verify fixture tests cover valid responses, missing credentials, timeouts, and rate limiting.
- [x] 2.2 Build a validated Cork-only static GTFS subset for stops, routes, and schedules; verify fixtures exclude out-of-area stops and a failed refresh leaves the previous valid subset intact.
- [x] 2.3 Document feed sources, freshness states, and Cork filtering in `docs/data-sources.md`; verify the documented endpoints and environment-variable names match the implementation.
- [x] 2.4 Add a CLI to fetch the latest official GTFS archive and atomically publish the validated Cork subset to Neon; verify Cork bounds, referential integrity, source/version metadata, and rollback on invalid refresh.
- [x] 2.5 Apply the route short-name allowlist 206, 207, 216, 219, 220, and 223 consistently to static GTFS, realtime collection, APIs, history, and route/stop selection; verify untracked routes are excluded while all matching GTFS route IDs remain supported.
- [x] 2.6 Bound stop-arrival persistence to one earliest in-scope stop update per trip per 15-minute window while retaining five-minute vehicle observations; verify missing-ID fallback, repeat-window idempotency, and tracked-route filtering.

## 3. Persistent collection and retention

- [x] 3.1 Add Neon Postgres connection handling, versioned schema migrations, and idempotent time-series keys; verify migration and duplicate-write tests pass without live NTA calls.
- [x] 3.2 Implement the five-minute collector and non-overlapping GitHub Actions schedule, writing collection health and timestamped Cork observations; verify mocked runs honor the shared request interval and retries do not duplicate records.
- [x] 3.3 Add daily stop/route summaries, 30-day detailed-data pruning, and database-size monitoring; verify boundary-date, repeat-run, and size-warning tests.
- [x] 3.4 Document the Neon, Vercel, and GitHub Actions environment/secrets setup and manual recovery procedure; verify every documented variable is server-side and no secret value is present in tracked files.

## 4. History APIs and delay evidence

- [x] 4.1 Add bounded read APIs for current Cork data and bus/stop history with freshness and sample coverage; verify API tests reject invalid ranges and never return out-of-area records.
- [x] 4.2 Implement explainable route/stop/time-of-day delay-risk estimates using schedule deviation, movement history, and service alerts; verify tests cover supported evidence, conflicting signals, and insufficient history without asserting unproven causes.
- [x] 4.3 Document history API parameters and the meaning/limits of delay-risk evidence; verify the examples match the API and heuristic tests.

## 5. Dashboard experience

- [x] 5.1 Build the Cork live overview with MapLibre, route/stop exploration, and clear fresh/stale/unavailable states; verify component or browser smoke tests use controlled feed responses.
- [x] 5.2 Add bus- and stop-level history charts for the supported time ranges with sample coverage and evidence labels; verify tests cover populated, sparse, and empty histories.
- [x] 5.3 Update the README and `AGENTS.md` with the final API, data-retention, attribution, and validation behavior; verify all documented commands run successfully.

## 6. End-to-end verification

- [x] 6.1 Run the full test suite and production build, then verify the Vercel API routes, Cork filtering, stale-data handling, and browser bundle contain no server credentials.
- [x] 6.2 Measure a representative five-minute feed for the six tracked routes under the 15-minute stop-arrival sampling policy and verify the complete 30-day detailed-data and one-year summary projection, including indexes, stays within the effective 400,000,000-byte budget before enabling any schedule.
