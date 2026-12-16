import { createHash, randomUUID } from 'node:crypto'
import {
  fetchNtaAlerts,
  fetchNtaTripUpdates,
  fetchNtaVehicles,
  type NtaFeedResult,
  type NtaServiceAlert,
  type NtaTripUpdate,
  type NtaVehicle,
} from '../nta/feeds.ts'
import { isInsideCorkServiceArea } from '../nta/cork-boundary.ts'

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
    const vehiclesFeed = await feeds.fetchVehicles()
    const tripUpdatesFeed = await feeds.fetchTripUpdates()
    const alertsFeed = await feeds.fetchAlerts()
    const corkVehicles =
      vehiclesFeed.status === 'live'
        ? vehiclesFeed.records.filter((vehicle) =>
            isInsideCorkServiceArea(vehicle.longitude, vehicle.latitude),
          )
        : []

    const candidateStopIds = [
      ...corkVehicles.flatMap((vehicle) => (vehicle.currentStopId ? [vehicle.currentStopId] : [])),
      ...(tripUpdatesFeed.status === 'live'
        ? tripUpdatesFeed.records.flatMap((trip) =>
            trip.stopUpdates.flatMap((update) => (update.stopId ? [update.stopId] : [])),
          )
        : []),
    ]
    const corkStopIds = new Set<string>()
    if (candidateStopIds.length > 0) {
      const result = await database.query(
        'SELECT stop_id FROM static_stops WHERE stop_id = ANY($1::text[])',
        [[...new Set(candidateStopIds)]],
      )
      for (const row of result.rows) {
        if (typeof row.stop_id === 'string') corkStopIds.add(row.stop_id)
      }
    }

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
          vehicle.routeId ?? null,
          vehicle.observedAt ?? vehiclesFeed.retrievedAt,
          vehiclesFeed.retrievedAt,
          vehicle.latitude,
          vehicle.longitude,
          vehicle.bearing ?? null,
          vehicle.speedMps ?? null,
          vehicle.currentStopId && corkStopIds.has(vehicle.currentStopId)
            ? vehicle.currentStopId
            : null,
          vehicle.currentStopSequence ?? null,
        ],
      )
    }

    let storedArrivals = 0
    if (tripUpdatesFeed.status === 'live') {
      for (const trip of tripUpdatesFeed.records) {
        const vehicleKey = trip.vehicleId
          ? `vehicle:${trip.vehicleId}`
          : trip.entityId
            ? `entity:${trip.entityId}`
            : null
        for (const [index, update] of trip.stopUpdates.entries()) {
          if (!update.stopId || !corkStopIds.has(update.stopId)) continue
          const arrivalKey = createHash('sha256')
            .update(
              [
                trip.tripId ?? '',
                vehicleKey ?? '',
                update.stopId,
                update.stopSequence ?? index,
                captureWindowStart,
              ].join('\0'),
            )
            .digest('hex')
          await database.query(
            `INSERT INTO stop_arrivals (
              arrival_key, vehicle_key, trip_id, route_id, stop_id, stop_sequence,
              provider_arrival, observed_at, retrieved_at, delay_seconds
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT (arrival_key) DO NOTHING`,
            [
              arrivalKey,
              vehicleKey,
              trip.tripId ?? null,
              trip.routeId ?? null,
              update.stopId,
              update.stopSequence ?? null,
              update.arrivalAt ?? null,
              trip.observedAt ?? tripUpdatesFeed.retrievedAt,
              tripUpdatesFeed.retrievedAt,
              update.delaySeconds ?? null,
            ],
          )
          storedArrivals += 1
        }
      }
    }

    if (alertsFeed.status === 'live') {
      for (const alert of alertsFeed.records) {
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
            alert.stopIds.filter((stopId) => corkStopIds.has(stopId)),
            alert.tripIds,
            alertsFeed.retrievedAt,
          ],
        )
      }
    }

    const feedHealth = {
      vehicles: feedHealthFor(vehiclesFeed, corkVehicles.length),
      tripUpdates: feedHealthFor(tripUpdatesFeed, storedArrivals),
      alerts: feedHealthFor(alertsFeed, alertsFeed.status === 'live' ? alertsFeed.records.length : 0),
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

function getCaptureWindowStart(retrievedAt: string) {
  const timestamp = Date.parse(retrievedAt)
  if (!Number.isFinite(timestamp)) {
    throw new TypeError('NTA feed returned an invalid retrieval timestamp')
  }
  return new Date(Math.floor(timestamp / captureWindowMs) * captureWindowMs).toISOString()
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
