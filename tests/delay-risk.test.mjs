import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createDelayRiskHandler } from '../api/delay-risk.ts'
import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'
import { assessDelayRisk } from '../server/insights/delay-risk.ts'

const now = new Date('2026-12-16T17:00:00.000Z')

function callHandler(handler, query) {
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
  return handler({ method: 'GET', query }, response).then(() => state)
}

test('combines schedule, movement, and alert signals without asserting cause', () => {
  const result = assessDelayRisk({
    baselineSpeedSampleCount: 40,
    baselineAverageSpeedMps: 8,
    baselineDelaySampleCount: 20,
    baselineAverageDelaySeconds: 30,
    currentSpeedsMps: [2, 3, 2, 4, 3],
    currentDelaySeconds: [300, 360, 240],
    activeAlerts: [{ header: 'Roadworks' }],
  })

  assert.equal(result.risk, 'high')
  assert.equal(result.confidence, 'high')
  assert.deepEqual(
    result.evidence.map((item) => item.kind),
    ['schedule-deviation', 'movement', 'service-alert'],
  )
  assert.match(result.evidence[2].summary, /Reported service alert/)
  assert.match(result.explanation, /not proof/)
  assert.equal(result.sampleCoverage.currentDelaySamples, 3)
})

test('exposes conflicting signals and reduces confidence', () => {
  const result = assessDelayRisk({
    baselineSpeedSampleCount: 20,
    baselineAverageSpeedMps: 5,
    baselineDelaySampleCount: 15,
    baselineAverageDelaySeconds: 180,
    currentSpeedsMps: [8, 8, 7],
    currentDelaySeconds: [0, 30, 30],
    activeAlerts: [{ description: 'Service disruption reported' }],
  })

  assert.equal(result.risk, 'moderate')
  assert.equal(result.conflictingSignals, true)
  assert.equal(result.confidence, 'low')
  assert.ok(result.evidence.some((item) => item.direction === 'supporting'))
  assert.ok(result.evidence.some((item) => item.direction === 'counter'))
})

test('returns unknown for sparse historical baselines or no current evidence', () => {
  const sparse = assessDelayRisk({
    baselineSpeedSampleCount: 4,
    baselineAverageSpeedMps: 6,
    baselineDelaySampleCount: 2,
    baselineAverageDelaySeconds: 0,
    currentSpeedsMps: [1],
    currentDelaySeconds: [300],
    activeAlerts: [],
  })
  assert.equal(sparse.risk, 'unknown')
  assert.equal(sparse.confidence, 'low')
  assert.match(sparse.explanation, /Insufficient comparable history/)

  const quiet = assessDelayRisk({
    baselineSpeedSampleCount: 20,
    baselineAverageSpeedMps: 6,
    baselineDelaySampleCount: 0,
    currentSpeedsMps: [],
    currentDelaySeconds: [],
    activeAlerts: [],
  })
  assert.equal(quiet.risk, 'unknown')
  assert.match(quiet.explanation, /No recent/)
})

test('delay-risk API validates Cork scope and returns a Dublin time-of-day estimate', async () => {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())

  try {
    await database.query(
      'INSERT INTO static_routes (route_id, short_name, route_type) VALUES ($1, $2, $3)',
      ['route-1', '206', '3'],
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
      `INSERT INTO ingestion_runs (run_id, started_at, completed_at, status)
       VALUES ('run-1', $1, $1, 'succeeded')`,
      [now.toISOString()],
    )

    for (let index = 0; index < 10; index += 1) {
      const observedAt = new Date(Date.parse('2026-12-09T17:00:00.000Z') + index * 1000)
      await database.query(
        `INSERT INTO vehicle_observations (
          vehicle_key, capture_window_start, feed_entity_id, trip_id, route_id,
          observed_at, retrieved_at, latitude, longitude, speed_mps, current_stop_id
        ) VALUES ($1, $2, $3, 'trip-1', 'route-1', $2, $2, 51.898, -8.47, 8, 'stop-1')`,
        [`vehicle:baseline-${index}`, observedAt.toISOString(), `entity-${index}`],
      )
      await database.query(
        `INSERT INTO stop_arrivals (
          arrival_key, trip_id, route_id, stop_id, stop_sequence,
          observed_at, retrieved_at, delay_seconds
        ) VALUES ($1, 'trip-1', 'route-1', 'stop-1', $2, $3, $3, 30)`,
        [`baseline-arrival-${index}`, index, observedAt.toISOString()],
      )
    }

    for (let index = 0; index < 3; index += 1) {
      const observedAt = new Date(now.getTime() - (10 - index * 4) * 60_000)
      await database.query(
        `INSERT INTO vehicle_observations (
          vehicle_key, capture_window_start, feed_entity_id, trip_id, route_id,
          observed_at, retrieved_at, latitude, longitude, speed_mps, current_stop_id
        ) VALUES ($1, $2, $3, 'trip-1', 'route-1', $2, $2, 51.898, -8.47, 2, 'stop-1')`,
        [`vehicle:current-${index}`, observedAt.toISOString(), `current-entity-${index}`],
      )
    }
    await database.query(
      `INSERT INTO stop_arrivals (
        arrival_key, trip_id, route_id, stop_id, stop_sequence,
        observed_at, retrieved_at, delay_seconds
      ) VALUES ('current-arrival', 'trip-1', 'route-1', 'stop-1', 1, $1, $1, 300)`,
      [new Date(now.getTime() - 5 * 60_000).toISOString()],
    )
    await database.query(
      `INSERT INTO service_alerts (
        alert_id, header, active_periods, route_ids, stop_ids, retrieved_at
      ) VALUES ('alert-1', 'Roadworks', '[]'::jsonb, ARRAY['route-1'], ARRAY['stop-1'], $1)`,
      [new Date(now.getTime() - 5 * 60_000).toISOString()],
    )

    const handler = createDelayRiskHandler({
      getDatabase: () => database,
      now: () => now,
    })
    const response = await callHandler(handler, { routeId: 'route-1', stopId: 'stop-1' })

    assert.equal(response.statusCode, 200)
    assert.equal(response.body.risk, 'high')
    assert.equal(response.body.timeOfDay.dayOfWeek, 3)
    assert.equal(response.body.timeOfDay.hour, 17)
    assert.equal(response.body.feedFreshness, 'fresh')
    assert.match(response.body.explanation, /not proof/)
  } finally {
    await database.close()
  }
})

test('delay-risk API rejects routes outside the tracked route allowlist', async () => {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())
  try {
    await database.query(
      'INSERT INTO static_routes (route_id, short_name, route_type) VALUES ($1, $2, $3)',
      ['untracked-route', '215', '3'],
    )
    const handler = createDelayRiskHandler({
      getDatabase: () => database,
      now: () => now,
    })
    const response = await callHandler(handler, { routeId: 'untracked-route' })
    assert.equal(response.statusCode, 404)
  } finally {
    await database.close()
  }
})
