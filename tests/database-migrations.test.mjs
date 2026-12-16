import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { applyMigrations } from '../server/db/migrations.ts'

const initialMigration = {
  version: '001_initial',
  contents: await readFile(new URL('../db/migrations/001_initial.sql', import.meta.url), 'utf8'),
}

test('applies versioned schema migrations once and deduplicates capture windows', async () => {
  const database = new PGlite()

  try {
    assert.deepEqual(await applyMigrations(database, [initialMigration]), ['001_initial'])
    assert.deepEqual(await applyMigrations(database, [initialMigration]), [])

    const insertObservation = `
      INSERT INTO vehicle_observations (
        vehicle_key, capture_window_start, feed_entity_id, retrieved_at, latitude, longitude
      ) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (vehicle_key, capture_window_start) DO NOTHING
    `
    const record = [
      'bus-1',
      '2026-12-16T17:00:00.000Z',
      'feed-entity-1',
      '2026-12-16T17:00:05.000Z',
      51.898,
      -8.47,
    ]

    await database.query(insertObservation, record)
    await database.query(insertObservation, [
      ...record.slice(0, 3),
      '2026-12-16T17:00:30.000Z',
      51.899,
      -8.46,
    ])

    const result = await database.query(
      'SELECT count(*)::integer AS count FROM vehicle_observations WHERE vehicle_key = $1',
      ['bus-1'],
    )
    assert.equal(result.rows[0].count, 1)
  } finally {
    await database.close()
  }
})

test('rejects invalid and duplicate migration versions', async () => {
  const database = new PGlite()

  try {
    await assert.rejects(applyMigrations(database, [{ version: 'bad-name', contents: '' }]))
    await assert.rejects(
      applyMigrations(database, [
        { version: '002_next', contents: 'SELECT 1;' },
        { version: '002_next', contents: 'SELECT 2;' },
      ]),
      /Duplicate migration version/,
    )
  } finally {
    await database.close()
  }
})
