import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'
import {
  inspectDatabaseSize,
  maintainDatabase,
  resolveDatabaseStorageBudget,
} from '../server/db/maintenance.ts'

const now = new Date('2026-12-16T17:00:00.000Z')

async function createDatabase() {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())
  return database
}

test('summarizes complete Cork service days idempotently before pruning the 30-day detail boundary', async () => {
  const database = await createDatabase()
  const vehicleRecords = [
    ['old', '2026-11-15T12:00:00.000Z', 2],
    ['before-boundary', '2026-11-16T16:59:59.000Z', 3],
    ['at-boundary', '2026-11-16T17:00:00.000Z', 6],
    ['previous-day', '2026-12-15T12:00:00.000Z', 9],
    ['current-day', '2026-12-16T17:00:00.000Z', 12],
  ]

  try {
    for (const [vehicleKey, observedAt, speed] of vehicleRecords) {
      await database.query(
        `INSERT INTO vehicle_observations (
          vehicle_key, capture_window_start, feed_entity_id, observed_at, retrieved_at,
          latitude, longitude, speed_mps, schedule_deviation_seconds
        ) VALUES ($1, $2, $3, $2, $2, 51.898, -8.47, $4, 60)`,
        [vehicleKey, observedAt, `entity-${vehicleKey}`, speed],
      )
    }

    for (const [index, delaySeconds] of [60, 120, 180].entries()) {
      await database.query(
        `INSERT INTO stop_arrivals (
          arrival_key, trip_id, route_id, stop_id, stop_sequence,
          observed_at, retrieved_at, delay_seconds
        ) VALUES ($1, $2, 'route-1', 'stop-1', $3, $4, $4, $5)`,
        [
          `arrival-${index}`,
          `trip-${index}`,
          index,
          vehicleRecords[index + 1][1],
          delaySeconds,
        ],
      )
    }
    await database.query(
      `INSERT INTO stop_arrivals (
        arrival_key, trip_id, route_id, stop_id, observed_at, retrieved_at, delay_seconds
      ) VALUES ('arrival-today', 'trip-today', 'route-1', 'stop-1', $1, $1, 900)`,
      ['2026-12-16T17:00:00.000Z'],
    )

    const first = await maintainDatabase({
      database,
      now: () => now,
      storageBudgetBytes: 1_000_000_000,
    })
    assert.equal(first.detailCutoff, '2026-11-16T17:00:00.000Z')

    const stopSummary = await database.query(
      `SELECT sample_count, delayed_count, average_delay_seconds, p90_delay_seconds
       FROM daily_stop_summaries WHERE service_date = '2026-11-16'`,
    )
    assert.deepEqual(stopSummary.rows, [
      {
        sample_count: 2,
        delayed_count: 2,
        average_delay_seconds: 90,
        p90_delay_seconds: 120,
      },
    ])

    const busSummary = await database.query(
      `SELECT sample_count, average_speed_mps, average_delay_seconds, p90_delay_seconds
       FROM daily_bus_summaries WHERE service_date = '2026-11-16' ORDER BY vehicle_key`,
    )
    assert.deepEqual(busSummary.rows, [
      {
        sample_count: 1,
        average_speed_mps: 6,
        average_delay_seconds: 60,
        p90_delay_seconds: 60,
      },
      {
        sample_count: 1,
        average_speed_mps: 3,
        average_delay_seconds: 60,
        p90_delay_seconds: 60,
      },
    ])

    const retainedVehicles = await database.query(
      'SELECT vehicle_key FROM vehicle_observations ORDER BY vehicle_key',
    )
    assert.deepEqual(
      retainedVehicles.rows.map((row) => row.vehicle_key),
      ['at-boundary', 'current-day', 'previous-day'],
    )
    const summariesBeforeRepeat = await database.query(
      'SELECT sample_count FROM daily_stop_summaries WHERE service_date = $1 AND stop_id = $2',
      ['2026-11-16', 'stop-1'],
    )

    await maintainDatabase({
      database,
      now: () => now,
      storageBudgetBytes: 1_000_000_000,
    })

    const summariesAfterRepeat = await database.query(
      'SELECT sample_count FROM daily_stop_summaries WHERE service_date = $1 AND stop_id = $2',
      ['2026-11-16', 'stop-1'],
    )
    assert.deepEqual(summariesAfterRepeat.rows, summariesBeforeRepeat.rows)
    const currentDaySummary = await database.query(
      `SELECT COUNT(*)::integer AS count FROM daily_bus_summaries
       WHERE service_date = '2026-12-16'`,
    )
    assert.equal(currentDaySummary.rows[0].count, 0)
  } finally {
    await database.close()
  }
})

test('warns before the configured database storage budget is reached', async () => {
  const database = {
    query: async () => ({ rows: [{ size_bytes: '800' }] }),
  }
  const warning = await inspectDatabaseSize(database, 1_000)
  assert.equal(warning.warning, true)
  assert.equal(warning.usageRatio, 0.8)

  const belowThreshold = await inspectDatabaseSize(
    { query: async () => ({ rows: [{ size_bytes: '799' }] }) },
    1_000,
  )
  assert.equal(belowThreshold.warning, false)
  assert.equal(resolveDatabaseStorageBudget('12345'), 12_345)
  assert.throws(() => resolveDatabaseStorageBudget('0'), /positive integer/)
})
