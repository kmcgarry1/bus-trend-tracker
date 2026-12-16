import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createCurrentHandler } from '../api/current.ts'
import { createHistoryHandler } from '../api/history.ts'
import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'

const now = new Date('2026-12-16T17:00:00.000Z')

async function createDatabase() {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())
  return database
}

async function callHandler(handler, { method = 'GET', query = {} } = {}) {
  const state = { statusCode: undefined, headers: {}, body: undefined }
  const response = {
    status(code) {
      state.statusCode = code
      return this
    },
    setHeader(name, value) {
      state.headers[name] = value
    },
    json(body) {
      state.body = body
    },
  }
  await handler({ method, query }, response)
  return state
}

test('current data API returns fresh, Cork-scoped vehicles, routes, stops, and alerts', async () => {
  const database = await createDatabase()
  try {
    await database.query(
      'INSERT INTO static_routes (route_id, short_name, long_name, route_type) VALUES ($1, $2, $3, $4)',
      ['route-1', '206', 'Cork route', '3'],
    )
    await database.query(
      'INSERT INTO static_routes (route_id, short_name, long_name, route_type) VALUES ($1, $2, $3, $4)',
      ['route-2', '215', 'Untracked Cork route', '3'],
    )
    await database.query(
      'INSERT INTO static_stops (stop_id, name, latitude, longitude) VALUES ($1, $2, $3, $4)',
      ['stop-1', 'Cork stop', 51.898, -8.47],
    )
    await database.query(
      'INSERT INTO static_trips (trip_id, route_id) VALUES ($1, $2)',
      ['trip-1', 'route-1'],
    )
    await database.query(
      `INSERT INTO static_stop_times (trip_id, stop_id, stop_sequence)
       VALUES ('trip-1', 'stop-1', 1)`,
    )
    await database.query(
      `INSERT INTO ingestion_runs (run_id, started_at, completed_at, status, feed_health)
       VALUES ('run-1', $1, $1, 'succeeded', '{"vehicles":{"status":"live"}}'::jsonb)`,
      [now.toISOString()],
    )
    await database.query(
      `INSERT INTO vehicle_observations (
        vehicle_key, capture_window_start, vehicle_id, feed_entity_id, trip_id, route_id,
        observed_at, retrieved_at, latitude, longitude, speed_mps, current_stop_id
      ) VALUES ('vehicle:bus-1', $1, 'bus-1', 'entity-1', 'trip-1', 'route-1',
                $1, $1, 51.898, -8.47, 5.2, 'stop-1')`,
      [now.toISOString()],
    )
    await database.query(
      `INSERT INTO vehicle_observations (
        vehicle_key, capture_window_start, vehicle_id, feed_entity_id, trip_id, route_id,
        observed_at, retrieved_at, latitude, longitude, speed_mps
      ) VALUES ('vehicle:untracked', $1, 'bus-2', 'entity-2', 'trip-other', 'route-2',
                $1, $1, 51.898, -8.47, 5.2)`,
      [now.toISOString()],
    )
    await database.query(
      `INSERT INTO service_alerts (
        alert_id, header, active_periods, route_ids, stop_ids, trip_ids, retrieved_at
      ) VALUES ('alert-1', 'Roadworks', '[]'::jsonb, ARRAY['route-1'], ARRAY['stop-1'], '{}', $1)`,
      [now.toISOString()],
    )

    const handler = createCurrentHandler({
      getDatabase: () => database,
      now: () => now,
    })
    const response = await callHandler(handler)

    assert.equal(response.statusCode, 200)
    assert.equal(response.body.freshness, 'fresh')
    assert.equal(response.body.vehicles.length, 1)
    assert.equal(response.body.vehicles[0].vehicleKey, 'vehicle:bus-1')
    assert.equal(response.body.vehicles[0].currentStopName, 'Cork stop')
    assert.equal(response.body.stops.length, 1)
    assert.equal(response.body.routes.length, 1)
    assert.equal(response.body.alerts.length, 1)
    assert.equal(JSON.stringify(response.body).includes('NTA_API_KEY'), false)
  } finally {
    await database.close()
  }
})

test('current API filters any out-of-area rows returned by its database adapter', async () => {
  const database = {
    query: async (queryText) => {
      if (queryText.includes('ingestion_runs')) {
        return {
          rows: [
            {
              started_at: now,
              completed_at: now,
              status: 'succeeded',
              feed_health: {},
            },
          ],
        }
      }
      if (queryText.includes('DISTINCT ON')) {
        return {
          rows: [
            {
              vehicle_key: 'vehicle-outside',
              latitude: 52.1,
              longitude: -8.47,
              observed_at: now,
              retrieved_at: now,
            },
          ],
        }
      }
      if (queryText.includes('FROM service_alerts')) return { rows: [] }
      if (queryText.includes('FROM static_stops')) {
        return { rows: [{ stop_id: 'outside', latitude: 52.1, longitude: -8.47 }] }
      }
      return { rows: [] }
    },
  }
  const handler = createCurrentHandler({ getDatabase: () => database, now: () => now })
  const response = await callHandler(handler)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body.vehicles, [])
  assert.deepEqual(response.body.stops, [])
})

test('history API rejects unsupported ranges before querying and excludes out-of-area records', async () => {
  let queries = 0
  const database = {
    query: async (queryText) => {
      queries += 1
      assert.match(queryText, /latitude BETWEEN/)
      return {
        rows: [
          {
            timestamp: now,
            granularity: '5-minute',
            sample_count: 1,
            route_id: 'route-1',
            speed_mps: 5,
            average_delay_seconds: 60,
            p90_delay_seconds: 60,
            latitude: 51.898,
            longitude: -8.47,
          },
          {
            timestamp: now,
            granularity: '5-minute',
            sample_count: 1,
            route_id: 'outside-route',
            speed_mps: 0,
            average_delay_seconds: 900,
            p90_delay_seconds: 900,
            latitude: 52.1,
            longitude: -8.47,
          },
        ],
      }
    },
  }
  const handler = createHistoryHandler({ getDatabase: () => database, now: () => now })
  const invalid = await callHandler(handler, {
    query: { kind: 'bus', id: 'vehicle:bus-1', range: '__proto__' },
  })

  assert.equal(invalid.statusCode, 400)
  assert.equal(queries, 0)

  const valid = await callHandler(handler, {
    query: { kind: 'bus', id: 'vehicle:bus-1', range: '7d' },
  })
  assert.equal(valid.statusCode, 200)
  assert.equal(valid.body.coverage.sampleCount, 1)
  assert.equal(valid.body.points.length, 1)
  assert.equal(valid.body.points[0].routeId, 'route-1')
  assert.equal(valid.body.freshness, 'fresh')
})

test('stop history requires a known in-area stop and reports empty coverage', async () => {
  const database = {
    query: async (queryText) => {
      if (queryText.includes('FROM static_stops')) {
        return { rows: [{ stop_id: 'stop-1', latitude: 51.898, longitude: -8.47 }] }
      }
      return { rows: [] }
    },
  }
  const handler = createHistoryHandler({ getDatabase: () => database, now: () => now })

  const response = await callHandler(handler, {
    query: { kind: 'stop', id: 'stop-1', range: '30d' },
  })
  assert.equal(response.statusCode, 200)
  assert.equal(response.body.coverage.sampleCount, 0)
  assert.equal(response.body.freshness, 'unavailable')
})

test('history excludes untracked route observations and stops', async () => {
  const database = await createDatabase()
  try {
    await database.query(
      `INSERT INTO static_routes (route_id, short_name, route_type) VALUES
       ('tracked-route', '206', '3'),
       ('untracked-route', '215', '3')`,
    )
    await database.query(
      `INSERT INTO static_stops (stop_id, name, latitude, longitude) VALUES
       ('tracked-stop', 'Tracked stop', 51.898, -8.47),
       ('untracked-stop', 'Untracked stop', 51.897, -8.48)`,
    )
    await database.query(
      `INSERT INTO static_trips (trip_id, route_id) VALUES
       ('tracked-trip', 'tracked-route'),
       ('untracked-trip', 'untracked-route')`,
    )
    await database.query(
      `INSERT INTO static_stop_times (trip_id, stop_id, stop_sequence) VALUES
       ('tracked-trip', 'tracked-stop', 1),
       ('untracked-trip', 'untracked-stop', 1)`,
    )
    await database.query(
      `INSERT INTO vehicle_observations (
        vehicle_key, capture_window_start, feed_entity_id, trip_id, route_id,
        observed_at, retrieved_at, latitude, longitude, speed_mps
      ) VALUES
       ('vehicle:bus-1', $1, 'tracked-entity', 'tracked-trip', 'tracked-route',
        $1, $1, 51.898, -8.47, 5),
       ('vehicle:bus-1', $2, 'untracked-entity', 'untracked-trip', 'untracked-route',
        $2, $2, 51.898, -8.47, 1)`,
      [now.toISOString(), new Date(now.getTime() - 60_000).toISOString()],
    )
    const handler = createHistoryHandler({
      getDatabase: () => database,
      now: () => now,
    })

    const busResponse = await callHandler(handler, {
      query: { kind: 'bus', id: 'vehicle:bus-1', range: '24h' },
    })
    assert.equal(busResponse.statusCode, 200)
    assert.deepEqual(busResponse.body.points.map((point) => point.routeId), ['tracked-route'])

    const stopResponse = await callHandler(handler, {
      query: { kind: 'stop', id: 'untracked-stop', range: '24h' },
    })
    assert.equal(stopResponse.statusCode, 404)
  } finally {
    await database.close()
  }
})
