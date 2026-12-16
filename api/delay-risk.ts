import { getFeedFreshness } from '../src/lib/freshness.ts'
import { type ApiDatabase, type ApiRequest, type ApiResponse } from '../server/api/http.ts'
import { getDatabasePool } from '../server/db/pool.ts'
import { assessDelayRisk } from '../server/insights/delay-risk.ts'
import { corkServiceBounds } from '../server/nta/cork-boundary.ts'
import { trackedRouteShortNames } from '../server/nta/tracked-routes.ts'

interface DelayRiskHandlerDependencies {
  getDatabase?: () => ApiDatabase
  now?: () => Date
}

export function createDelayRiskHandler({
  getDatabase = getDatabasePool,
  now = () => new Date(),
}: DelayRiskHandlerDependencies = {}) {
  return async function delayRiskHandler(request: ApiRequest, response: ApiResponse) {
    response.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=120')
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET')
      return response.status(405).json({ error: 'Method not allowed' })
    }

    const routeId = singleParameter(request.query.routeId)?.trim() || undefined
    const stopId = singleParameter(request.query.stopId)?.trim() || undefined
    const dayOfWeekValue = singleParameter(request.query.dayOfWeek)
    const hourValue = singleParameter(request.query.hour)
    if (
      (!routeId && !stopId) ||
      (routeId !== undefined && routeId.length > 200) ||
      (stopId !== undefined && stopId.length > 200)
    ) {
      return response
        .status(400)
        .json({ error: 'Provide a Cork routeId or stopId no longer than 200 characters' })
    }
    if ((dayOfWeekValue === undefined) !== (hourValue === undefined)) {
      return response.status(400).json({ error: 'dayOfWeek and hour must be provided together' })
    }

    const requestedDay = dayOfWeekValue === undefined ? undefined : Number(dayOfWeekValue)
    const requestedHour = hourValue === undefined ? undefined : Number(hourValue)
    if (
      (requestedDay !== undefined &&
        (!Number.isInteger(requestedDay) || requestedDay < 0 || requestedDay > 6)) ||
      (requestedHour !== undefined &&
        (!Number.isInteger(requestedHour) || requestedHour < 0 || requestedHour > 23))
    ) {
      return response.status(400).json({ error: 'dayOfWeek must be 0-6 and hour must be 0-23' })
    }

    try {
      const database = getDatabase()
      const currentTime = now()
      if (!Number.isFinite(currentTime.getTime())) throw new TypeError('Invalid request clock')
      const timeOfDay =
        requestedDay === undefined || requestedHour === undefined
          ? getDublinTimeOfDay(currentTime)
          : { dayOfWeek: requestedDay, hour: requestedHour }
      const routeValidation =
        routeId === undefined
          ? { rows: [] }
          : await database.query(
              `SELECT route_id FROM static_routes
               WHERE route_id = $1 AND short_name = ANY($2::text[]) LIMIT 1`,
              [routeId, trackedRouteShortNames],
            )
      const stopValidation =
        stopId === undefined
          ? { rows: [] }
          : await database.query(
              `SELECT stop_id FROM static_stops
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
                stopId,
                corkServiceBounds.south,
                corkServiceBounds.north,
                corkServiceBounds.west,
                corkServiceBounds.east,
                trackedRouteShortNames,
              ],
            )
      if (routeId && routeValidation.rows.length === 0) {
        return response.status(404).json({ error: 'Cork route not found' })
      }
      if (stopId && stopValidation.rows.length === 0) {
        return response.status(404).json({ error: 'Cork stop not found' })
      }

      const currentSince = new Date(currentTime.getTime() - 15 * 60 * 1000).toISOString()
      const historySince = new Date(currentTime.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()
      const routeParameter = routeId ?? null
      const stopParameter = stopId ?? null
      const [currentSpeedResult, currentDelayResult, baselineSpeedResult, baselineDelayResult, alertResult, runResult] =
        await Promise.all([
          database.query(
            `SELECT speed_mps FROM vehicle_observations
             WHERE ($1::text IS NULL OR route_id = $1)
               AND ($2::text IS NULL OR current_stop_id = $2)
               AND retrieved_at >= $3 AND retrieved_at <= $4
               AND latitude BETWEEN $5 AND $6 AND longitude BETWEEN $7 AND $8
               AND route_id IN (
                 SELECT route_id FROM static_routes WHERE short_name = ANY($9::text[])
               )
               AND speed_mps IS NOT NULL
             ORDER BY retrieved_at DESC LIMIT 100`,
            [
              routeParameter,
              stopParameter,
              currentSince,
              currentTime.toISOString(),
              corkServiceBounds.south,
              corkServiceBounds.north,
              corkServiceBounds.west,
              corkServiceBounds.east,
              trackedRouteShortNames,
            ],
          ),
          database.query(
            `SELECT delay_seconds FROM stop_arrivals
             WHERE ($1::text IS NULL OR route_id = $1)
               AND ($2::text IS NULL OR stop_id = $2)
               AND retrieved_at >= $3 AND retrieved_at <= $4
               AND route_id IN (
                 SELECT route_id FROM static_routes WHERE short_name = ANY($5::text[])
               )
               AND delay_seconds IS NOT NULL
             ORDER BY retrieved_at DESC LIMIT 100`,
            [
              routeParameter,
              stopParameter,
              currentSince,
              currentTime.toISOString(),
              trackedRouteShortNames,
            ],
          ),
          database.query(
            `SELECT COUNT(speed_mps)::integer AS sample_count, AVG(speed_mps) AS average_speed_mps
             FROM vehicle_observations
             WHERE ($1::text IS NULL OR route_id = $1)
               AND ($2::text IS NULL OR current_stop_id = $2)
               AND observed_at >= $3 AND observed_at < $4
               AND EXTRACT(DOW FROM observed_at AT TIME ZONE 'Europe/Dublin') = $5
               AND EXTRACT(HOUR FROM observed_at AT TIME ZONE 'Europe/Dublin') = $6
               AND latitude BETWEEN $7 AND $8 AND longitude BETWEEN $9 AND $10
               AND route_id IN (
                 SELECT route_id FROM static_routes WHERE short_name = ANY($11::text[])
               )
               AND speed_mps IS NOT NULL`,
            [
              routeParameter,
              stopParameter,
              historySince,
              currentSince,
              timeOfDay.dayOfWeek,
              timeOfDay.hour,
              corkServiceBounds.south,
              corkServiceBounds.north,
              corkServiceBounds.west,
              corkServiceBounds.east,
              trackedRouteShortNames,
            ],
          ),
          database.query(
            `SELECT COUNT(delay_seconds)::integer AS sample_count,
                    AVG(delay_seconds) AS average_delay_seconds
             FROM stop_arrivals
             WHERE ($1::text IS NULL OR route_id = $1)
               AND ($2::text IS NULL OR stop_id = $2)
               AND observed_at >= $3 AND observed_at < $4
               AND EXTRACT(DOW FROM observed_at AT TIME ZONE 'Europe/Dublin') = $5
               AND EXTRACT(HOUR FROM observed_at AT TIME ZONE 'Europe/Dublin') = $6
               AND route_id IN (
                 SELECT route_id FROM static_routes WHERE short_name = ANY($7::text[])
               )
               AND delay_seconds IS NOT NULL`,
            [
              routeParameter,
              stopParameter,
              historySince,
              currentSince,
              timeOfDay.dayOfWeek,
              timeOfDay.hour,
              trackedRouteShortNames,
            ],
          ),
          database.query(
            `SELECT header, description, cause, effect, active_periods
             FROM service_alerts
             WHERE retrieved_at >= $3 AND retrieved_at <= $4
               AND (($1::text IS NOT NULL AND route_ids @> ARRAY[$1::text])
                 OR ($2::text IS NOT NULL AND stop_ids @> ARRAY[$2::text]))
               AND (
                 route_ids && ARRAY(
                   SELECT route_id FROM static_routes WHERE short_name = ANY($5::text[])
                 )
                 OR stop_ids && ARRAY(
                   SELECT stop_id FROM static_stops
                   WHERE stop_id IN (
                     SELECT times.stop_id
                     FROM static_stop_times AS times
                     JOIN static_trips AS trips ON trips.trip_id = times.trip_id
                     JOIN static_routes AS routes ON routes.route_id = trips.route_id
                     WHERE routes.short_name = ANY($5::text[])
                   )
                 )
                 OR trip_ids && ARRAY(
                   SELECT trip_id FROM static_trips
                   WHERE route_id IN (
                     SELECT route_id FROM static_routes WHERE short_name = ANY($5::text[])
                   )
                 )
               )
             ORDER BY retrieved_at DESC LIMIT 20`,
            [
              routeParameter,
              stopParameter,
              currentSince,
              currentTime.toISOString(),
              trackedRouteShortNames,
            ],
          ),
          database.query(
            `SELECT completed_at, status FROM ingestion_runs
             ORDER BY started_at DESC LIMIT 1`,
          ),
        ])

      const activeAlerts = alertResult.rows
        .filter((alert) => isAlertActive(alert.active_periods, currentTime.getTime()))
        .map((alert) => ({
          header: optionalString(alert.header),
          description: optionalString(alert.description),
          cause: optionalString(alert.cause),
          effect: optionalString(alert.effect),
        }))
      const baselineSpeed = baselineSpeedResult.rows[0] ?? {}
      const baselineDelay = baselineDelayResult.rows[0] ?? {}
      const assessment = assessDelayRisk({
        baselineSpeedSampleCount: Number(baselineSpeed.sample_count) || 0,
        baselineAverageSpeedMps: nullableNumber(baselineSpeed.average_speed_mps),
        baselineDelaySampleCount: Number(baselineDelay.sample_count) || 0,
        baselineAverageDelaySeconds: nullableNumber(baselineDelay.average_delay_seconds),
        currentSpeedsMps: currentSpeedResult.rows.map((row) => Number(row.speed_mps)),
        currentDelaySeconds: currentDelayResult.rows.map((row) => Number(row.delay_seconds)),
        activeAlerts,
      })
      const latestRun = runResult.rows[0]
      const feedFreshness =
        !latestRun || latestRun.status === 'failed'
          ? 'unavailable'
          : latestRun.status === 'partial'
            ? 'stale'
            : getFeedFreshness(
                latestRun.completed_at instanceof Date
                  ? latestRun.completed_at.toISOString()
                  : typeof latestRun.completed_at === 'string'
                    ? latestRun.completed_at
                    : undefined,
                currentTime.getTime(),
              )

      return response.status(200).json({
        scope: { routeId: routeId ?? null, stopId: stopId ?? null },
        timeOfDay: { ...timeOfDay, timeZone: 'Europe/Dublin' },
        generatedAt: currentTime.toISOString(),
        feedFreshness,
        ...assessment,
      })
    } catch (error) {
      console.error(
        'Delay-risk API failed:',
        error instanceof Error ? error.message : 'Unknown error',
      )
      return response.status(503).json({ error: 'Delay-risk information is unavailable' })
    }
  }
}

function singleParameter(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : undefined
}

function getDublinTimeOfDay(value: Date) {
  const parts = new Intl.DateTimeFormat('en-IE', {
    timeZone: 'Europe/Dublin',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value)
  const weekday = parts.find((part) => part.type === 'weekday')?.value
  const hour = Number(parts.find((part) => part.type === 'hour')?.value)
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const dayOfWeek = weekday === undefined ? undefined : weekdays.indexOf(weekday)
  if (dayOfWeek === undefined || dayOfWeek < 0 || !Number.isInteger(hour)) {
    throw new Error('Could not determine Cork local time window')
  }
  return { dayOfWeek, hour }
}

function isAlertActive(value: unknown, nowMs: number) {
  if (!Array.isArray(value) || value.length === 0) return true
  const nowSeconds = nowMs / 1000
  return value.some((period) => {
    if (typeof period !== 'object' || period === null) return false
    const record = period as Record<string, unknown>
    const start = Number(record.start)
    const end = Number(record.end)
    return (
      (!Number.isFinite(start) || start <= nowSeconds) &&
      (!Number.isFinite(end) || end >= nowSeconds)
    )
  })
}

function optionalString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function nullableNumber(value: unknown) {
  if (value === null || value === undefined) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export default createDelayRiskHandler()
