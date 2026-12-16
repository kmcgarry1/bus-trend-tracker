import assert from 'node:assert/strict'
import test from 'node:test'
import gtfsRealtimeBindings from 'gtfs-realtime-bindings'
import { PGlite } from '@electric-sql/pglite'
import { collectCorkSnapshot } from '../server/collector/collect.ts'
import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'
import { createNtaFeedClient } from '../server/nta/feeds.ts'

const { FeedMessage } = gtfsRealtimeBindings.transit_realtime
const retrievedAt = '2026-12-16T17:00:05.000Z'

function liveFeed(records) {
  return { status: 'live', records, retrievedAt }
}

async function createDatabase() {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())
  await database.query(
    'INSERT INTO static_stops (stop_id, name, latitude, longitude) VALUES ($1, $2, $3, $4)',
    ['cork-stop', 'Cork stop', 51.898, -8.47],
  )
  return database
}

test('stores Cork data and health idempotently across collector retries', async () => {
  const database = await createDatabase()
  const feeds = {
    fetchVehicles: async () =>
      liveFeed([
        {
          entityId: 'inside-entity',
          vehicleId: 'bus-1',
          tripId: 'trip-1',
          routeId: 'route-1',
          latitude: 51.898,
          longitude: -8.47,
          speedMps: 5.2,
          currentStopId: 'cork-stop',
          observedAt: retrievedAt,
        },
        {
          entityId: 'outside-entity',
          vehicleId: 'bus-outside',
          latitude: 52.1,
          longitude: -8.47,
        },
      ]),
    fetchTripUpdates: async () =>
      liveFeed([
        {
          entityId: 'trip-update-entity',
          tripId: 'trip-1',
          vehicleId: 'bus-1',
          routeId: 'route-1',
          observedAt: retrievedAt,
          stopUpdates: [
            {
              stopId: 'cork-stop',
              stopSequence: 4,
              arrivalAt: '2026-12-16T17:04:00.000Z',
              delaySeconds: 120,
            },
            { stopId: 'outside-stop', stopSequence: 5, delaySeconds: 180 },
          ],
        },
      ]),
    fetchAlerts: async () =>
      liveFeed([
        {
          id: 'alert-1',
          cause: 'ROAD_WORK',
          effect: 'SIGNIFICANT_DELAYS',
          header: 'Roadworks',
          activePeriods: [],
          routeIds: ['route-1'],
          stopIds: ['cork-stop', 'outside-stop'],
          tripIds: [],
        },
      ]),
  }

  try {
    const first = await collectCorkSnapshot({
      database,
      feeds,
      now: () => new Date(retrievedAt),
    })
    const retry = await collectCorkSnapshot({
      database,
      feeds,
      now: () => new Date(retrievedAt),
    })

    assert.equal(first.status, 'succeeded')
    assert.equal(first.vehicleCount, 1)
    assert.equal(first.stopArrivalCount, 1)
    assert.equal(retry.status, 'succeeded')

    const observations = await database.query(
      'SELECT vehicle_key, capture_window_start, retrieved_at, current_stop_id FROM vehicle_observations',
    )
    assert.equal(observations.rows.length, 1)
    assert.equal(observations.rows[0].vehicle_key, 'vehicle:bus-1')
    assert.equal(observations.rows[0].capture_window_start.toISOString(), '2026-12-16T17:00:00.000Z')
    assert.equal(observations.rows[0].retrieved_at.toISOString(), retrievedAt)
    assert.equal(observations.rows[0].current_stop_id, 'cork-stop')

    const arrivals = await database.query(
      'SELECT stop_id, delay_seconds FROM stop_arrivals',
    )
    assert.deepEqual(arrivals.rows, [{ stop_id: 'cork-stop', delay_seconds: 120 }])

    const alerts = await database.query('SELECT stop_ids FROM service_alerts')
    assert.deepEqual(alerts.rows, [{ stop_ids: ['cork-stop'] }])

    const runs = await database.query(
      `SELECT status, feed_health->'vehicles'->>'storedRecordCount' AS stored_count
       FROM ingestion_runs ORDER BY started_at`,
    )
    assert.equal(runs.rows.length, 2)
    assert.deepEqual(runs.rows.map((run) => run.status), ['succeeded', 'succeeded'])
    assert.equal(runs.rows[0].stored_count, '1')
  } finally {
    await database.close()
  }
})

test('collector sends its three feed requests through the shared request interval', async () => {
  let nowMs = 0
  const requestStarts = []
  const client = createNtaFeedClient({
    env: { NTA_API_KEY: 'test-key-not-a-real-credential' },
    now: () => new Date(nowMs),
    minRequestIntervalMs: 61_000,
    sleep: async (milliseconds) => {
      nowMs += milliseconds
    },
    fetchImpl: async () => {
      requestStarts.push(nowMs)
      const bytes = FeedMessage.encode({
        header: { gtfsRealtimeVersion: '2.0', timestamp: 1_797_446_400 },
        entity: [],
      }).finish()
      return new Response(bytes, { headers: { 'content-type': 'application/x-protobuf' } })
    },
  })

  const database = {
    query: async () => ({ rows: [] }),
  }
  const result = await collectCorkSnapshot({
    database,
    feeds: client,
    now: () => new Date('2026-12-16T17:00:00.000Z'),
  })

  assert.equal(result.status, 'succeeded')
  assert.deepEqual(requestStarts, [0, 61_000, 122_000])
})
