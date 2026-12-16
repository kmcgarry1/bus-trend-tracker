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

function liveFeed(records, at = retrievedAt) {
  return { status: 'live', records, retrievedAt: at }
}

async function createDatabase() {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())
  await database.query(
    'INSERT INTO static_stops (stop_id, name, latitude, longitude) VALUES ($1, $2, $3, $4)',
    ['cork-stop', 'Cork stop', 51.898, -8.47],
  )
  await database.query(
    'INSERT INTO static_routes (route_id, short_name, route_type) VALUES ($1, $2, $3)',
    ['route-1', '206', '3'],
  )
  await database.query(
    'INSERT INTO static_routes (route_id, short_name, route_type) VALUES ($1, $2, $3)',
    ['route-2', '215', '3'],
  )
  await database.query(
    'INSERT INTO static_trips (trip_id, route_id) VALUES ($1, $2), ($3, $4)',
    ['trip-1', 'route-1', 'trip-2', 'route-2'],
  )
  return database
}

test('stores only tracked-route Cork data idempotently across collector retries', async () => {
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
        {
          entityId: 'untracked-route-entity',
          vehicleId: 'bus-untracked',
          tripId: 'trip-2',
          routeId: 'route-2',
          latitude: 51.898,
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
        {
          entityId: 'untracked-trip-update',
          tripId: 'trip-2',
          vehicleId: 'bus-untracked',
          routeId: 'route-2',
          stopUpdates: [{ stopId: 'cork-stop', stopSequence: 6, delaySeconds: 300 }],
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
          routeIds: ['route-1', 'route-2'],
          stopIds: ['cork-stop', 'outside-stop'],
          tripIds: ['trip-2'],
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
    assert.equal(retry.stopArrivalCount, 0)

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

    const alerts = await database.query(
      'SELECT route_ids, stop_ids, trip_ids FROM service_alerts',
    )
    assert.deepEqual(alerts.rows, [
      { route_ids: ['route-1'], stop_ids: ['cork-stop'], trip_ids: [] },
    ])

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

test('samples one earliest stop update per identity every 15 minutes', async () => {
  const database = await createDatabase()
  await database.query(
    'INSERT INTO static_stops (stop_id, name, latitude, longitude) VALUES ($1, $2, $3, $4)',
    ['cork-stop-earlier', 'Earlier Cork stop', 51.899, -8.47],
  )

  function feedsAt(at, tripSequence, vehicleSequence) {
    return {
      fetchVehicles: async () =>
        liveFeed(
          [
            {
              entityId: 'vehicle-entity',
              vehicleId: 'bus-1',
              tripId: 'trip-1',
              routeId: 'route-1',
              latitude: 51.898,
              longitude: -8.47,
            },
          ],
          at,
        ),
      fetchTripUpdates: async () =>
        liveFeed(
          [
            {
              entityId: 'trip-entity',
              tripId: 'trip-1',
              vehicleId: 'bus-1',
              routeId: 'route-1',
              stopUpdates: [
                { stopId: 'cork-stop', stopSequence: tripSequence + 2 },
                {
                  stopId: 'cork-stop-earlier',
                  stopSequence: tripSequence,
                },
              ],
            },
            {
              entityId: 'vehicle-fallback-entity',
              vehicleId: 'bus-without-trip',
              routeId: 'route-1',
              stopUpdates: [
                { stopId: 'cork-stop', stopSequence: vehicleSequence },
              ],
            },
            {
              entityId: 'entity-fallback',
              routeId: 'route-1',
              stopUpdates: [
                { stopId: 'cork-stop' },
                { stopId: 'cork-stop-earlier' },
              ],
            },
          ],
          at,
        ),
      fetchAlerts: async () => liveFeed([], at),
    }
  }

  try {
    const firstAt = '2026-12-16T17:00:05.000Z'
    const secondAt = '2026-12-16T17:05:05.000Z'
    const nextWindowAt = '2026-12-16T17:15:05.000Z'
    const first = await collectCorkSnapshot({
      database,
      feeds: feedsAt(firstAt, 4, 7),
      now: () => new Date(firstAt),
    })
    const sameWindow = await collectCorkSnapshot({
      database,
      feeds: feedsAt(secondAt, 3, 8),
      now: () => new Date(secondAt),
    })
    const nextWindow = await collectCorkSnapshot({
      database,
      feeds: feedsAt(nextWindowAt, 2, 11),
      now: () => new Date(nextWindowAt),
    })

    assert.equal(first.stopArrivalCount, 3)
    assert.equal(sameWindow.stopArrivalCount, 0)
    assert.equal(nextWindow.stopArrivalCount, 3)

    const arrivals = await database.query(
      `SELECT vehicle_key, trip_id, stop_id, stop_sequence, retrieved_at
       FROM stop_arrivals ORDER BY retrieved_at, stop_sequence`,
    )
    assert.equal(arrivals.rows.length, 6)
    assert.deepEqual(
      arrivals.rows
        .filter((row) => row.trip_id === 'trip-1')
        .map((row) => [row.stop_id, row.stop_sequence]),
      [
        ['cork-stop-earlier', 4],
        ['cork-stop-earlier', 2],
      ],
    )
    assert.equal(
      arrivals.rows.filter((row) => row.vehicle_key === 'vehicle:bus-without-trip')
        .length,
      2,
    )
    assert.equal(
      arrivals.rows.filter((row) => row.vehicle_key === 'entity:entity-fallback')
        .length,
      2,
    )
    assert.deepEqual(
      arrivals.rows
        .filter((row) => row.vehicle_key === 'entity:entity-fallback')
        .map((row) => row.stop_id),
      ['cork-stop', 'cork-stop'],
    )

    const vehicles = await database.query(
      'SELECT capture_window_start FROM vehicle_observations ORDER BY capture_window_start',
    )
    assert.equal(vehicles.rows.length, 3)
    assert.deepEqual(
      vehicles.rows.map((row) => row.capture_window_start.toISOString()),
      [
        '2026-12-16T17:00:00.000Z',
        '2026-12-16T17:05:00.000Z',
        '2026-12-16T17:15:00.000Z',
      ],
    )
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
    query: async (queryText) => ({
      rows: queryText.includes('FROM static_routes') ? [{ route_id: 'route-1' }] : [],
    }),
  }
  const result = await collectCorkSnapshot({
    database,
    feeds: client,
    now: () => new Date('2026-12-16T17:00:00.000Z'),
  })

  assert.equal(result.status, 'succeeded')
  assert.deepEqual(requestStarts, [0, 61_000, 122_000])
})
