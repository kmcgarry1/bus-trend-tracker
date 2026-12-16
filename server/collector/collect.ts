import { createHash, randomUUID } from 'node:crypto'
import {
  fetchNtaAlerts,
  fetchNtaTripUpdates,
  fetchNtaVehicles,
  type NtaFeedResult,
  type NtaServiceAlert,
  type NtaStopTimeUpdate,
  type NtaTripUpdate,
  type NtaVehicle,
} from '../nta/feeds.ts'
import { isInsideCorkServiceArea } from '../nta/cork-boundary.ts'
import { trackedRouteShortNames } from '../nta/tracked-routes.ts'

interface CollectorDatabase {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>
}

interface CollectorFeeds {
  fetchVehicles: () => Promise<NtaFeedResult<NtaVehicle>>
  fetchTripUpdates: () => Promise<NtaFeedResult<NtaTripUpdate>>
  fetchAlerts: () => Promise<NtaFeedResult<NtaServiceAlert>>
}

interface CollectOptions {
  database: CollectorDatabase
  feeds?: CollectorFeeds
  now?: () => Date
}

const defaultFeeds: CollectorFeeds = {
  fetchVehicles: fetchNtaVehicles,
  fetchTripUpdates: fetchNtaTripUpdates,
  fetchAlerts: fetchNtaAlerts,
}

const captureWindowMs = 5 * 60 * 1000
const stopArrivalWindowMs = 15 * 60 * 1000

interface StopArrivalCandidate {
  trip: NtaTripUpdate
  update: NtaStopTimeUpdate
  feedOrder: number
}

export async function collectCorkSnapshot({
  database,
  feeds = defaultFeeds,
  now = () => new Date(),
}: CollectOptions) {
  const runId = randomUUID()
  const startedAt = now().toISOString()
  await database.query(
    'INSERT INTO ingestion_runs (run_id, started_at, status) VALUES ($1, $2, $3)',
    [runId, startedAt, 'running'],
  )

  try {
    const [routeResult, stopResult] = await Promise.all([
      database.query(
        'SELECT route_id FROM static_routes WHERE short_name = ANY($1::text[])',
        [trackedRouteShortNames],
      ),
      database.query('SELECT stop_id FROM static_stops'),
    ])
    const trackedRouteIds = new Set(
      routeResult.rows.flatMap((row) =>
        typeof row.route_id === 'string' ? [row.route_id] : [],
      ),
    )
    if (trackedRouteIds.size === 0) {
      throw new Error('Tracked Cork routes are unavailable; import static GTFS before collecting')
    }
    const trackedStopIds = new Set(
      stopResult.rows.flatMap((row) =>
        typeof row.stop_id === 'string' ? [row.stop_id] : [],
      ),
    )

    const vehiclesFeed = await feeds.fetchVehicles()
    const tripUpdatesFeed = await feeds.fetchTripUpdates()
    const alertsFeed = await feeds.fetchAlerts()
    const inAreaVehicles =
      vehiclesFeed.status === 'live'
        ? vehiclesFeed.records.filter((vehicle) =>
            isInsideCorkServiceArea(vehicle.longitude, vehicle.latitude),
          )
        : []
    const tripUpdateRecords =
      tripUpdatesFeed.status === 'live' ? tripUpdatesFeed.records : []
    const alertRecords = alertsFeed.status === 'live' ? alertsFeed.records : []
    const candidateTripIds = [
      ...inAreaVehicles.flatMap((vehicle) => (vehicle.tripId ? [vehicle.tripId] : [])),
      ...tripUpdateRecords.flatMap((trip) => (trip.tripId ? [trip.tripId] : [])),
      ...alertRecords.flatMap((alert) => alert.tripIds),
    ]
    const trackedTripRoutes = new Map<string, string>()
    const uniqueTripIds = [...new Set(candidateTripIds)]
    if (uniqueTripIds.length > 0) {
      const result = await database.query(
        `SELECT trip_id, route_id FROM static_trips
         WHERE trip_id = ANY($1::text[]) AND route_id = ANY($2::text[])`,
        [uniqueTripIds, [...trackedRouteIds]],
      )
      for (const row of result.rows) {
        if (typeof row.trip_id === 'string' && typeof row.route_id === 'string') {
          trackedTripRoutes.set(row.trip_id, row.route_id)
        }
      }
    }
    const isTrackedRecord = (record: { routeId?: string; tripId?: string }) =>
      record.routeId
        ? trackedRouteIds.has(record.routeId)
        : Boolean(record.tripId && trackedTripRoutes.has(record.tripId))
    const routeIdFor = (record: { routeId?: string; tripId?: string }) =>
      record.routeId && trackedRouteIds.has(record.routeId)
        ? record.routeId
        : record.tripId
          ? trackedTripRoutes.get(record.tripId) ?? null
          : null
    const corkVehicles = inAreaVehicles.filter(isTrackedRecord)
    const trackedTripUpdates = tripUpdateRecords.filter(isTrackedRecord)
    const corkAlerts = alertRecords.flatMap((alert) => {
      const routeIds = alert.routeIds.filter((routeId) => trackedRouteIds.has(routeId))
      const stopIds = alert.stopIds.filter((stopId) => trackedStopIds.has(stopId))
      const tripIds = alert.tripIds.filter((tripId) => trackedTripRoutes.has(tripId))
      return routeIds.length + stopIds.length + tripIds.length > 0
        ? [{ ...alert, routeIds, stopIds, tripIds }]
        : []
    })

    const captureWindowStart = getCaptureWindowStart(
      vehiclesFeed.status === 'live' ? vehiclesFeed.retrievedAt : startedAt,
    )
    for (const vehicle of corkVehicles) {
      const vehicleKey = vehicle.vehicleId
        ? `vehicle:${vehicle.vehicleId}`
        : `entity:${vehicle.entityId}`
      await database.query(
        `INSERT INTO vehicle_observations (
          vehicle_key, capture_window_start, vehicle_id, feed_entity_id, trip_id, route_id,
          observed_at, retrieved_at, latitude, longitude, bearing, speed_mps,
          current_stop_id, current_stop_sequence
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
        )
        ON CONFLICT (vehicle_key, capture_window_start) DO NOTHING`,
        [
          vehicleKey,
          captureWindowStart,
          vehicle.vehicleId ?? null,
          vehicle.entityId,
          vehicle.tripId ?? null,
          routeIdFor(vehicle),
          vehicle.observedAt ?? vehiclesFeed.retrievedAt,
          vehiclesFeed.retrievedAt,
          vehicle.latitude,
          vehicle.longitude,
          vehicle.bearing ?? null,
          vehicle.speedMps ?? null,
          vehicle.currentStopId && trackedStopIds.has(vehicle.currentStopId)
            ? vehicle.currentStopId
            : null,
          vehicle.currentStopSequence ?? null,
        ],
      )
    }

    let storedArrivals = 0
    if (tripUpdatesFeed.status === 'live') {
      const stopArrivalWindowStart = getCaptureWindowStart(
        tripUpdatesFeed.retrievedAt,
        stopArrivalWindowMs,
      )
      const candidates = new Map<string, StopArrivalCandidate>()
      let feedOrder = 0

      for (const trip of trackedTripUpdates) {
        const identity = trip.tripId
          ? `trip:${trip.tripId}`
          : trip.vehicleId
            ? `vehicle:${trip.vehicleId}`
            : `entity:${trip.entityId}`
        for (const update of trip.stopUpdates) {
          const currentFeedOrder = feedOrder++
          if (!update.stopId || !trackedStopIds.has(update.stopId)) continue

          const candidateKey = JSON.stringify([identity, stopArrivalWindowStart])
          const candidate = { trip, update, feedOrder: currentFeedOrder }
          const existing = candidates.get(candidateKey)
          if (!existing || isEarlierStopUpdate(candidate, existing)) {
            candidates.set(candidateKey, candidate)
          }
        }
      }

      for (const [candidateKey, candidate] of candidates) {
        const { trip, update } = candidate
        const vehicleKey = trip.vehicleId
          ? `vehicle:${trip.vehicleId}`
          : `entity:${trip.entityId}`
        const arrivalKey = createHash('sha256').update(candidateKey).digest('hex')
        const result = await database.query(
          `INSERT INTO stop_arrivals (
            arrival_key, vehicle_key, trip_id, route_id, stop_id, stop_sequence,
            provider_arrival, observed_at, retrieved_at, delay_seconds
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (arrival_key) DO NOTHING
          RETURNING arrival_key`,
          [
            arrivalKey,
            vehicleKey,
            trip.tripId ?? null,
            routeIdFor(trip),
            update.stopId,
            update.stopSequence ?? null,
            update.arrivalAt ?? null,
            trip.observedAt ?? tripUpdatesFeed.retrievedAt,
            tripUpdatesFeed.retrievedAt,
            update.delaySeconds ?? null,
          ],
        )
        storedArrivals += result.rows.length
      }
    }

    if (alertsFeed.status === 'live') {
      for (const alert of corkAlerts) {
        await database.query(
          `INSERT INTO service_alerts (
            alert_id, cause, effect, header, description, url,
            active_periods, route_ids, stop_ids, trip_ids, retrieved_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
          ON CONFLICT (alert_id) DO UPDATE SET
            cause = EXCLUDED.cause,
            effect = EXCLUDED.effect,
            header = EXCLUDED.header,
            description = EXCLUDED.description,
            url = EXCLUDED.url,
            active_periods = EXCLUDED.active_periods,
            route_ids = EXCLUDED.route_ids,
            stop_ids = EXCLUDED.stop_ids,
            trip_ids = EXCLUDED.trip_ids,
            retrieved_at = EXCLUDED.retrieved_at`,
          [
            alert.id,
            alert.cause ?? null,
            alert.effect ?? null,
            alert.header ?? null,
            alert.description ?? null,
            alert.url ?? null,
            JSON.stringify(alert.activePeriods),
            alert.routeIds,
            alert.stopIds,
            alert.tripIds,
            alertsFeed.retrievedAt,
          ],
        )
      }
    }

    const feedHealth = {
      vehicles: feedHealthFor(vehiclesFeed, corkVehicles.length),
      tripUpdates: feedHealthFor(tripUpdatesFeed, storedArrivals),
      alerts: feedHealthFor(alertsFeed, corkAlerts.length),
    }
    const liveFeedCount = [vehiclesFeed, tripUpdatesFeed, alertsFeed].filter(
      (feed) => feed.status === 'live',
    ).length
    const status = liveFeedCount === 3 ? 'succeeded' : liveFeedCount === 0 ? 'failed' : 'partial'

    await database.query(
      `UPDATE ingestion_runs
       SET completed_at = $2, status = $3, feed_health = $4::jsonb, error_message = $5
       WHERE run_id = $1`,
      [
        runId,
        now().toISOString(),
        status,
        JSON.stringify(feedHealth),
        status === 'succeeded' ? null : 'One or more NTA feeds were unavailable',
      ],
    )

    return {
      runId,
      status,
      vehicleCount: corkVehicles.length,
      stopArrivalCount: storedArrivals,
      alertCount: alertsFeed.status === 'live' ? alertsFeed.records.length : 0,
      feedHealth,
    }
  } catch (error) {
    await database.query(
      `UPDATE ingestion_runs
       SET completed_at = $2, status = 'failed', error_message = $3
       WHERE run_id = $1`,
      [runId, now().toISOString(), 'Collector failed; see runner logs'],
    )
    throw error
  }
}

function getCaptureWindowStart(
  retrievedAt: string,
  windowDurationMs = captureWindowMs,
) {
  const timestamp = Date.parse(retrievedAt)
  if (!Number.isFinite(timestamp)) {
    throw new TypeError('NTA feed returned an invalid retrieval timestamp')
  }
  return new Date(
    Math.floor(timestamp / windowDurationMs) * windowDurationMs,
  ).toISOString()
}

function isEarlierStopUpdate(
  candidate: StopArrivalCandidate,
  current: StopArrivalCandidate,
) {
  const candidateSequence = candidate.update.stopSequence
  const currentSequence = current.update.stopSequence
  if (candidateSequence === undefined) {
    return (
      currentSequence === undefined && candidate.feedOrder < current.feedOrder
    )
  }
  if (currentSequence === undefined) return true
  return candidateSequence < currentSequence
}

function feedHealthFor<T>(feed: NtaFeedResult<T>, storedRecordCount: number) {
  if (feed.status === 'unavailable') {
    return {
      status: feed.status,
      retrievedAt: feed.retrievedAt,
      error: feed.error,
      storedRecordCount,
    }
  }
  return {
    status: feed.status,
    retrievedAt: feed.retrievedAt,
    feedTimestamp: feed.feedTimestamp,
    storedRecordCount,
  }
}
