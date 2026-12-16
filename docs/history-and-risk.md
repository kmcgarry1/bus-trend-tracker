# History and delay-risk APIs

These read-only Vercel functions query the Cork-scoped database for routes 206, 207, 216, 219, 220, and 223 and their served stops. All timestamps are ISO 8601. Requests outside the supported range, unknown or untracked stops/routes, or unavailable database access return an explicit `4xx` or `503` response rather than an empty success.

## Current snapshot

`GET /api/current` returns up to 500 latest vehicles, up to 1,000 Cork stops, up to 200 routes, and up to 100 active matching alerts. Each vehicle includes provider observation time, collection time, and `fresh`, `stale`, or `unavailable` freshness. The response also includes the latest collection status/feed-health record and the configured Cork bounding box.

## Bus and stop history

Use the stable `vehicleKey` from `/api/current` for a bus, or a Cork `stopId` from the static stop list:

```text
GET /api/history?kind=bus&id=vehicle%3A123&range=7d
GET /api/history?kind=stop&id=123456&range=30d
```

Parameters:

| Parameter | Values | Default |
| --- | --- | --- |
| `kind` | `bus` or `stop` | required |
| `id` | Bus `vehicleKey` or Cork `stopId` (1–200 characters) | required |
| `range` | `24h`, `7d`, `30d`, or `1y` | `7d` |

The response contains the selected entity and range, `from`/`to`, freshness, and points with `timestamp`, `granularity`, `routeId`, and `sampleCount`. Bus points may include speed and schedule-deviation aggregates; stop points include observed delay aggregates. `coverage.sampleCount` is the number of source records represented by returned points, and `coverage.truncated` indicates that the 1,000-point response cap was reached. Long-range requests use daily summaries for older service days and detailed observations for recent history; summary dates use the `Europe/Dublin` service date.

Vehicle observations are captured in five-minute windows. Stop-arrival detail is sampled at most once per trip (or fallback vehicle/feed entity) per 15-minute window, so stop history is intentionally sparser; use `coverage.sampleCount` and the selected range when comparing trends.

## Delay-risk estimate

```text
GET /api/delay-risk?routeId=route-1&stopId=123456
GET /api/delay-risk?routeId=route-1&dayOfWeek=3&hour=17
```

At least one Cork `routeId` or `stopId` is required. `dayOfWeek` and `hour` must be supplied together; day is `0` (Sunday) through `6` (Saturday), and hour is `0` through `23`, in `Europe/Dublin`. If omitted, the current Cork-local weekday and hour are used.

The estimate compares recent observations (up to 15 minutes) with up to 30 days of observations for the same Cork-local weekday and hour. Schedule deviation, current movement against comparable average speed, and active matching TFI alerts are listed separately in `evidence`. A speed at least 25% below baseline or a material reported delay can support elevated risk; stronger differences add more weight. A matching alert is reported as an association and is never asserted as the cause of an individual delay.

`risk` is `low`, `moderate`, `high`, or `unknown`. A baseline with fewer than 10 comparable samples, or no recent evidence, yields `unknown`. `confidence` and `sampleCoverage` disclose the supporting sample counts; contradictory signals are exposed by `conflictingSignals` and lower confidence. These are descriptive heuristics, not arrival-time predictions or proof of causation. Sparse coverage should not be read as evidence that buses are on time.
