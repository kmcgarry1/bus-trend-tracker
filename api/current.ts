import { getFeedFreshness } from '../src/lib/freshness.ts'
import { getDatabasePool } from '../server/db/pool.ts'
import { corkServiceBounds, isInsideCorkServiceArea } from '../server/nta/cork-boundary.ts'
import { isTrackedRouteShortName, trackedRouteShortNames } from '../server/nta/tracked-routes.ts'
import {
  type ApiDatabase,
  type ApiRequest,
  type ApiResponse,
  timestampString,
} from '../server/api/http.ts'

interface CurrentHandlerDependencies {
  getDatabase?: () => ApiDatabase
  now?: () => Date
}

export function createCurrentHandler({
  getDatabase = getDatabasePool,
  now = () => new Date(),
}: CurrentHandlerDependencies = {}) {
  return async function currentHandler(request: ApiRequest, response: ApiResponse) {
    response.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=30')
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET')
      return response.status(405).json({ error: 'Method not allowed' })
    }

    try {
      const database = getDatabase()
      const currentTime = now()
      if (!Number.isFinite(currentTime.getTime())) throw new TypeError('Invalid request clock')
      const olderThan = new Date(currentTime.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()

      const [runResult, vehicleResult, stopResult, routeResult, alertResult] = await Promise.all([
        database.query(
          `SELECT started_at, completed_at, status, feed_health
           FROM ingestion_runs ORDER BY started_at DESC LIMIT 1`,
        ),
        database.query(
          `SELECT latest.vehicle_key, latest.vehicle_id, latest.trip_id, latest.route_id,
                  latest.observed_at, latest.retrieved_at, latest.latitude, latest.longitude,
                  latest.bearing, latest.speed_mps, latest.current_stop_id,
                  latest.current_stop_sequence, stops.name AS current_stop_name
           FROM (
             SELECT DISTINCT ON (vehicle_key) *
             FROM vehicle_observations
             WHERE retrieved_at >= $1
               AND latitude BETWEEN $2 AND $3
               AND longitude BETWEEN $4 AND $5
               AND route_id IN (
                 SELECT route_id FROM static_routes WHERE short_name = ANY($6::text[])
               )
             ORDER BY vehicle_key, retrieved_at DESC
           ) AS latest
           LEFT JOIN static_stops AS stops ON stops.stop_id = latest.current_stop_id
           ORDER BY latest.retrieved_at DESC
           LIMIT 500`,
          [
            olderThan,
            corkServiceBounds.south,
            corkServiceBounds.north,
            corkServiceBounds.west,
            corkServiceBounds.east,
            trackedRouteShortNames,
          ],
        ),
        database.query(
          `SELECT stop_id, name, latitude, longitude FROM static_stops
           WHERE latitude BETWEEN $1 AND $2 AND longitude BETWEEN $3 AND $4
             AND EXISTS (
               SELECT 1
               FROM static_stop_times AS times
               JOIN static_trips AS trips ON trips.trip_id = times.trip_id
               JOIN static_routes AS routes ON routes.route_id = trips.route_id
               WHERE times.stop_id = static_stops.stop_id
                 AND routes.short_name = ANY($5::text[])
             )
           ORDER BY name, stop_id LIMIT 1000`,
          [
            corkServiceBounds.south,
            corkServiceBounds.north,
            corkServiceBounds.west,
            corkServiceBounds.east,
            trackedRouteShortNames,
          ],
        ),
        database.query(
          `SELECT route_id, short_name, long_name, route_type
           FROM static_routes
           WHERE short_name = ANY($1::text[])
           ORDER BY short_name, route_id LIMIT 200`,
          [trackedRouteShortNames],
        ),
        database.query(
          `SELECT alert_id, cause, effect, header, description, url, active_periods,
                  ARRAY(
                    SELECT selected.route_id FROM unnest(route_ids) AS selected(route_id)
                    WHERE selected.route_id IN (
                      SELECT route_id FROM static_routes WHERE short_name = ANY($2::text[])
                    )
                  ) AS route_ids,
                  ARRAY(
                    SELECT selected.stop_id FROM unnest(stop_ids) AS selected(stop_id)
                    WHERE selected.stop_id IN (SELECT stop_id FROM static_stops)
                  ) AS stop_ids,
                  ARRAY(
                    SELECT selected.trip_id FROM unnest(trip_ids) AS selected(trip_id)
                    WHERE selected.trip_id IN (
                      SELECT trip_id FROM static_trips
                      WHERE route_id IN (
                        SELECT route_id FROM static_routes WHERE short_name = ANY($2::text[])
                      )
                    )
                  ) AS trip_ids,
                  retrieved_at
           FROM service_alerts
           WHERE retrieved_at >= $1
             AND (
               stop_ids && ARRAY(
                 SELECT stop_id FROM static_stops
                 WHERE stop_id IN (
                   SELECT times.stop_id
                   FROM static_stop_times AS times
                   JOIN static_trips AS trips ON trips.trip_id = times.trip_id
                   JOIN static_routes AS routes ON routes.route_id = trips.route_id
                   WHERE routes.short_name = ANY($2::text[])
                 )
               )
               OR route_ids && ARRAY(
                 SELECT route_id FROM static_routes WHERE short_name = ANY($2::text[])
               )
               OR trip_ids && ARRAY(
                 SELECT trip_id FROM static_trips
                 WHERE route_id IN (
                   SELECT route_id FROM static_routes WHERE short_name = ANY($2::text[])
                 )
               )
             )
           ORDER BY retrieved_at DESC LIMIT 100`,
          [olderThan, trackedRouteShortNames],
        ),
      ])

      const run = runResult.rows[0]
      const completedAt = timestampString(run?.completed_at)
      const overallFreshness =
        !run || run.status === 'failed'
          ? 'unavailable'
          : run.status === 'partial'
            ? 'stale'
            : getFeedFreshness(completedAt, currentTime.getTime())

      const routes = routeResult.rows
        .filter((route) => isTrackedRouteShortName(stringValue(route.short_name)))
        .map((route) => ({
          routeId: route.route_id,
          shortName: route.short_name,
          longName: route.long_name,
          routeType: route.route_type,
        }))
      const trackedRouteIds = new Set(
        routes.flatMap((route) => (typeof route.routeId === 'string' ? [route.routeId] : [])),
      )
      const trackedStopIds = new Set(
        stopResult.rows.flatMap((stop) =>
          typeof stop.stop_id === 'string' ? [stop.stop_id] : [],
        ),
      )
      const vehicles = vehicleResult.rows
        .filter(
          (vehicle) =>
            trackedRouteIds.has(String(vehicle.route_id)) &&
            isInsideCorkServiceArea(Number(vehicle.longitude), Number(vehicle.latitude)),
        )
        .map((vehicle) => ({
          vehicleKey: vehicle.vehicle_key,
          vehicleId: vehicle.vehicle_id,
          tripId: vehicle.trip_id,
          routeId: vehicle.route_id,
          observedAt: timestampString(vehicle.observed_at) ?? null,
          retrievedAt: timestampString(vehicle.retrieved_at) ?? null,
          latitude: Number(vehicle.latitude),
          longitude: Number(vehicle.longitude),
          bearing: vehicle.bearing,
          speedMps: vehicle.speed_mps,
          currentStopId:
            typeof vehicle.current_stop_id === 'string' &&
            trackedStopIds.has(vehicle.current_stop_id)
              ? vehicle.current_stop_id
              : null,
          currentStopName: vehicle.current_stop_name,
          currentStopSequence: vehicle.current_stop_sequence,
          freshness: getFeedFreshness(
            timestampString(vehicle.observed_at),
            currentTime.getTime(),
          ),
        }))

      const stops = stopResult.rows
        .filter((stop) =>
          isInsideCorkServiceArea(Number(stop.longitude), Number(stop.latitude)),
        )
        .map((stop) => ({
          stopId: stop.stop_id,
          name: stop.name,
          latitude: Number(stop.latitude),
          longitude: Number(stop.longitude),
        }))

      const alerts = alertResult.rows
        .filter((alert) => isAlertActive(alert.active_periods, currentTime.getTime()))
        .map((alert) => ({
          id: alert.alert_id,
          cause: alert.cause,
          effect: alert.effect,
          header: alert.header,
          description: alert.description,
          url: alert.url,
          routeIds: filterStringArray(alert.route_ids, trackedRouteIds),
          stopIds: filterStringArray(alert.stop_ids, trackedStopIds),
          tripIds: stringArray(alert.trip_ids),
          retrievedAt: timestampString(alert.retrieved_at) ?? null,
        }))

      return response.status(200).json({
        generatedAt: currentTime.toISOString(),
        freshness: overallFreshness,
        lastCollection: {
          startedAt: timestampString(run?.started_at) ?? null,
          completedAt: completedAt ?? null,
          status: run?.status ?? 'unavailable',
          feeds: run?.feed_health ?? {},
        },
        bounds: corkServiceBounds,
        vehicles,
        stops,
        routes,
        alerts,
      })
    } catch (error) {
      console.error(
        'Current data API failed:',
        error instanceof Error ? error.message : 'Unknown error',
      )
      return response.status(503).json({ error: 'Current Cork transit data is unavailable' })
    }
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function filterStringArray(value: unknown, allowed: ReadonlySet<string>) {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && allowed.has(item))
}

function stringArray(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function isAlertActive(value: unknown, nowMs: number) {
  if (!Array.isArray(value) || value.length === 0) return true
  const nowSeconds = nowMs / 1000
  return value.some((period) => {
    if (typeof period !== 'object' || period === null) return false
    const start = Number((period as Record<string, unknown>).start)
    const end = Number((period as Record<string, unknown>).end)
    return (
      (!Number.isFinite(start) || start <= nowSeconds) &&
      (!Number.isFinite(end) || end >= nowSeconds)
    )
  })
}

export default createCurrentHandler()
