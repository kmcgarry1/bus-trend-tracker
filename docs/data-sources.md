# TFI/NTA data sources

The app uses the National Transport Authority's GTFS-Realtime feeds for vehicle positions, trip updates, and service alerts. The browser never calls these feeds directly; server-side code adds the subscription key and returns normalized records plus retrieval/feed timestamps.

## Realtime endpoints

| Feed | Default endpoint | Optional server-side override |
| --- | --- | --- |
| Vehicle positions | `https://api.nationaltransport.ie/gtfsr/v2/Vehicles` | `NTA_VEHICLE_POSITIONS_URL` |
| Trip updates | `https://api.nationaltransport.ie/gtfsr/v2/TripUpdates` | `NTA_TRIP_UPDATES_URL` |
| Service alerts | `https://api.nationaltransport.ie/gtfsr/v2/ServiceAlerts` | `NTA_SERVICE_ALERTS_URL` |
| Static GTFS ZIP | `https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip` | `NTA_GTFS_STATIC_URL` |

Realtime authentication accepts `NTA_API_KEY`, falling back to `NTA_GTFSR_API_KEY`. The key is sent only in server-side request headers (`Ocp-Apim-Subscription-Key` and `x-api-key`). Keep both variables out of `VITE_*` settings, browser responses, logs, and version control.

## Cork scope

The configured Cork City service area is a bounding box: west `-8.62`, south `51.82`, east `-8.33`, north `51.98` (longitude/latitude). The app tracks only GTFS `route_short_name` values `206`, `207`, `216`, `219`, `220`, and `223`. The static importer excludes stops outside this box and routes outside this allowlist. Realtime feeds may be national; the collector and read APIs apply both filters before persistence or responses. This is a practical city-area filter, not an administrative boundary.

Static GTFS preparation runs outside Vercel request handlers. The importer streams the ZIP entries, retains every matching `route_id` variant for the six route short names, and includes only their Cork stops, trips, and stop times. It validates all references before the candidate subset can be published.

Run `npm run db:import-static` to fetch the latest archive from the configured static GTFS URL (the official TFI URL by default) and publish the validated subset to Neon. Routes, stops, trips, stop times, and source/version metadata are replaced in one transaction; failed validation or a database error preserves the previous dataset.

## Freshness and failure states

- `live`: the upstream request succeeded and the payload decoded; the result includes its retrieval time and, when provided, the feed timestamp.
- `unavailable`: credentials are missing, the request failed/timed out, the provider returned a non-success status, or the payload could not be decoded. The error is explicit; an unavailable feed is not represented as a successful empty live feed.
- Display freshness is calculated from observation time: up to ten minutes old is fresh, older data is stale, and a missing/invalid timestamp is unavailable. Data more than one minute in the future is stale.
- A minimum 61-second shared interval applies between requests made with the same NTA key. Confirm the subscription's actual limits before enabling the scheduled collector.

## Stop-arrival history sampling

The collector still fetches realtime feeds every five minutes and stores vehicle observations in five-minute windows. To bound stop-history storage, it persists at most one in-scope stop update per trip in each 15-minute window: the update with the lowest reported stop sequence, or the first in feed order when sequence is absent. When a trip ID is missing, the vehicle ID or feed entity ID supplies the deduplication identity. Repeated captures in the same window do not add another stop-arrival row, so stop-history coverage is intentionally sparser than vehicle-position coverage.

NTA feed coverage and retention terms must be verified with the production subscription. TFI/NTA data should remain attributed in the dashboard.
