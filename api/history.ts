import { getFeedFreshness } from '../src/lib/freshness.ts'
import { getDatabasePool } from '../server/db/pool.ts'
import { corkServiceBounds, isInsideCorkServiceArea } from '../server/nta/cork-boundary.ts'
import { trackedRouteShortNames } from '../server/nta/tracked-routes.ts'
import {
  requestParameter,
  type ApiDatabase,
  type ApiRequest,
  type ApiResponse,
  timestampString,
} from '../server/api/http.ts'

const supportedRanges = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '1y': 365 * 24 * 60 * 60 * 1000,
} as const

const maxPoints = 1000

interface HistoryHandlerDependencies {
  getDatabase?: () => ApiDatabase
  now?: () => Date
}

function isSupportedRange(value: string): value is keyof typeof supportedRanges {
  return Object.hasOwn(supportedRanges, value)
}

export function createHistoryHandler({
  getDatabase = getDatabasePool,
  now = () => new Date(),
}: HistoryHandlerDependencies = {}) {
  return async function historyHandler(request: ApiRequest, response: ApiResponse) {
    response.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60')
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET')
      return response.status(405).json({ error: 'Method not allowed' })
    }

    const kind = requestParameter(request.query.kind)
    const id = requestParameter(request.query.id)?.trim()
    const range = requestParameter(request.query.range) ?? '7d'
    if (kind !== 'bus' && kind !== 'stop') {
      return response.status(400).json({ error: 'kind must be "bus" or "stop"' })
    }
    if (!id || id.length > 200) {
      return response.status(400).json({ error: 'id must contain between 1 and 200 characters' })
    }
    if (!isSupportedRange(range)) {
      return response.status(400).json({ error: 'range must be one of 24h, 7d, 30d, or 1y' })
    }

    try {
      const database = getDatabase()
      const currentTime = now()
      if (!Number.isFinite(currentTime.getTime())) throw new TypeError('Invalid request clock')
      const from = new Date(currentTime.getTime() - supportedRanges[range]).toISOString()
      const detailCutoff = new Date(
        currentTime.getTime() - supportedRanges['30d'],
      ).toISOString()
      let result: { rows: Array<Record<string, unknown>> }

      if (kind === 'bus') {
        const detail = await database.query(
          `SELECT observed_at AS timestamp, '5-minute'::text AS granularity,
                  1::integer AS sample_count, route_id, speed_mps,
                  schedule_deviation_seconds AS average_delay_seconds,
                  schedule_deviation_seconds AS p90_delay_seconds, latitude, longitude
           FROM vehicle_observations
           WHERE vehicle_key = $1 AND observed_at >= $2 AND observed_at <= $3
             AND latitude BETWEEN $4 AND $5 AND longitude BETWEEN $6 AND $7
             AND route_id IN (
               SELECT route_id FROM static_routes WHERE short_name = ANY($8::text[])
             )
           ORDER BY observed_at DESC LIMIT ${maxPoints + 1}`,
          [
            id,
            range === '1y' && detailCutoff > from ? detailCutoff : from,
            currentTime.toISOString(),
            corkServiceBounds.south,
            corkServiceBounds.north,
            corkServiceBounds.west,
            corkServiceBounds.east,
            trackedRouteShortNames,
          ],
        )
        const summaries =
          range === '1y'
            ? await database.query(
                `SELECT
                   (service_date::timestamp AT TIME ZONE 'Europe/Dublin') AS timestamp,
                   'daily'::text AS granularity, sample_count, route_id,
                   average_speed_mps AS speed_mps,
                   average_delay_seconds, p90_delay_seconds,
                   NULL::double precision AS latitude, NULL::double precision AS longitude
                 FROM daily_bus_summaries
                 WHERE vehicle_key = $1
                   AND route_id IN (
                     SELECT route_id FROM static_routes WHERE short_name = ANY($4::text[])
                   )
                   AND service_date >= ($2::timestamptz AT TIME ZONE 'Europe/Dublin')::date
                   AND service_date < ($3::timestamptz AT TIME ZONE 'Europe/Dublin')::date
                 ORDER BY service_date DESC LIMIT ${maxPoints + 1}`,
                [id, from, detailCutoff, trackedRouteShortNames],
              )
            : { rows: [] }
        result = { rows: [...detail.rows, ...summaries.rows] }
      } else {
        const stopResult = await database.query(
          `SELECT stop_id, latitude, longitude FROM static_stops
           WHERE stop_id = $1
             AND latitude BETWEEN $2 AND $3 AND longitude BETWEEN $4 AND $5
             AND EXISTS (
               SELECT 1
               FROM static_stop_times AS times
               JOIN static_trips AS trips ON trips.trip_id = times.trip_id
               JOIN static_routes AS routes ON routes.route_id = trips.route_id
               WHERE times.stop_id = static_stops.stop_id
                 AND routes.short_name = ANY($6::text[])
             )
           LIMIT 1`,
          [
            id,
            corkServiceBounds.south,
            corkServiceBounds.north,
            corkServiceBounds.west,
            corkServiceBounds.east,
            trackedRouteShortNames,
          ],
        )
        const stop = stopResult.rows.find((row) =>
          isInsideCorkServiceArea(Number(row.longitude), Number(row.latitude)),
        )
        if (!stop) return response.status(404).json({ error: 'Cork stop not found' })

        const detail = await database.query(
          `SELECT observed_at AS timestamp, '5-minute'::text AS granularity,
                  1::integer AS sample_count, route_id, delay_seconds AS average_delay_seconds,
                  delay_seconds AS p90_delay_seconds, NULL::double precision AS speed_mps
           FROM stop_arrivals
           WHERE stop_id = $1 AND observed_at >= $2 AND observed_at <= $3
             AND route_id IN (
               SELECT route_id FROM static_routes WHERE short_name = ANY($4::text[])
             )
           ORDER BY observed_at DESC LIMIT ${maxPoints + 1}`,
          [
            id,
            range === '1y' && detailCutoff > from ? detailCutoff : from,
            currentTime.toISOString(),
            trackedRouteShortNames,
          ],
        )
        const summaries =
          range === '1y'
            ? await database.query(
                `SELECT
                   (service_date::timestamp AT TIME ZONE 'Europe/Dublin') AS timestamp,
                   'daily'::text AS granularity, sample_count, route_id,
                   average_delay_seconds, p90_delay_seconds,
                   NULL::double precision AS speed_mps
                 FROM daily_stop_summaries
                 WHERE stop_id = $1
                   AND route_id IN (
                     SELECT route_id FROM static_routes WHERE short_name = ANY($4::text[])
                   )
                   AND service_date >= ($2::timestamptz AT TIME ZONE 'Europe/Dublin')::date
                   AND service_date < ($3::timestamptz AT TIME ZONE 'Europe/Dublin')::date
                 ORDER BY service_date DESC LIMIT ${maxPoints + 1}`,
                [id, from, detailCutoff, trackedRouteShortNames],
              )
            : { rows: [] }
        result = { rows: [...detail.rows, ...summaries.rows] }
      }

      const points = result.rows
        .filter((point) => {
          if (point.latitude === null || point.latitude === undefined) return true
          return isInsideCorkServiceArea(Number(point.longitude), Number(point.latitude))
        })
        .sort((left, right) => {
          const leftTime = Date.parse(timestampString(left.timestamp) ?? '')
          const rightTime = Date.parse(timestampString(right.timestamp) ?? '')
          return leftTime - rightTime
        })
      const truncated = points.length > maxPoints
      const boundedPoints = (truncated ? points.slice(-maxPoints) : points).map((point) => ({
        timestamp: timestampString(point.timestamp) ?? null,
        granularity: point.granularity,
        routeId: point.route_id,
        sampleCount: Number(point.sample_count) || 0,
        speedMps: point.speed_mps,
        averageDelaySeconds: point.average_delay_seconds,
        p90DelaySeconds: point.p90_delay_seconds,
      }))
      const sampleCount = boundedPoints.reduce((total, point) => total + point.sampleCount, 0)
      const latestTimestamp = boundedPoints.at(-1)?.timestamp

      return response.status(200).json({
        entity: { kind, id },
        range,
        from,
        to: currentTime.toISOString(),
        freshness: getFeedFreshness(latestTimestamp, currentTime.getTime()),
        coverage: {
          pointCount: boundedPoints.length,
          sampleCount,
          truncated,
        },
        points: boundedPoints,
      })
    } catch (error) {
      console.error(
        'History API failed:',
        error instanceof Error ? error.message : 'Unknown error',
      )
      return response.status(503).json({ error: 'Transit history is unavailable' })
    }
  }
}

export default createHistoryHandler()
