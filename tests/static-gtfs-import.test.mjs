import assert from 'node:assert/strict'
import test from 'node:test'
import AdmZip from 'adm-zip'
import { PGlite } from '@electric-sql/pglite'
import { applyMigrations } from '../server/db/migrations.ts'
import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { publishCorkStaticSubset } from '../server/db/static-gtfs.ts'
import { createCorkStaticSubset } from '../server/nta/cork-static.ts'

function staticArchive() {
  const zip = new AdmZip()
  zip.addFile(
    'stops.txt',
    Buffer.from(
      [
        'stop_id,stop_name,stop_lat,stop_lon',
        'cork-1,Patrick Street,51.898,-8.47',
        'cork-2,Grand Parade,51.897,-8.48',
        'outside,Other City,52.65,-8.63',
      ].join('\n'),
    ),
  )
  zip.addFile(
    'routes.txt',
    Buffer.from(
      [
        'route_id,agency_id,route_short_name,route_long_name,route_type',
        '2_206_c_a,agency,206,Cork Route,3',
        'rail-route,agency,1,Rail Route,2',
      ].join('\n'),
    ),
  )
  zip.addFile(
    'trips.txt',
    Buffer.from(
      [
        'route_id,service_id,trip_id,trip_headsign,direction_id',
        '2_206_c_a,weekday,cork-trip,City Centre,0',
        'rail-route,weekday,rail-trip,Station,0',
      ].join('\n'),
    ),
  )
  zip.addFile(
    'stop_times.txt',
    Buffer.from(
      [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        'cork-trip,24:10:00,24:10:30,cork-1,1',
        'cork-trip,24:20:00,24:20:30,cork-2,2',
      ].join('\n'),
    ),
  )
  return zip.toBuffer()
}

async function makeSubset() {
  return createCorkStaticSubset(
    staticArchive(),
    'https://feed.test/static.zip',
    '2026-12-16T17:00:00.000Z',
  )
}

async function createDatabase() {
  const database = new PGlite()
  await applyMigrations(database, await loadSqlMigrations())
  return database
}

test('publishes the validated Cork subset and records source/version metadata', async () => {
  const database = await createDatabase()
  try {
    const subset = await makeSubset()
    const result = await publishCorkStaticSubset(database, subset)
    assert.deepEqual(result.counts, { stops: 2, routes: 1, trips: 1, stopTimes: 2 })

    const rows = await database.query(`
      SELECT
        (SELECT count(*) FROM static_stops) AS stops,
        (SELECT count(*) FROM static_routes) AS routes,
        (SELECT count(*) FROM static_trips) AS trips,
        (SELECT count(*) FROM static_stop_times) AS stop_times
    `)
    assert.deepEqual(rows.rows[0], {
      stops: 2,
      routes: 1,
      trips: 1,
      stop_times: 2,
    })
    const version = await database.query(
      'SELECT version_id, source_url, boundary FROM static_gtfs_versions',
    )
    assert.equal(version.rows[0].version_id, result.versionId)
    assert.equal(version.rows[0].source_url, subset.sourceUrl)
    assert.deepEqual(version.rows[0].boundary, subset.boundary)

    const invalidSubset = structuredClone(subset)
    invalidSubset.stops[0].latitude = 52
    await assert.rejects(publishCorkStaticSubset(database, invalidSubset), /outside Cork/)
    const preserved = await database.query('SELECT stop_id FROM static_stops ORDER BY stop_id')
    assert.deepEqual(preserved.rows.map((row) => row.stop_id), ['cork-1', 'cork-2'])
  } finally {
    await database.close()
  }
})

test('rolls back the active dataset when a database write fails during replacement', async () => {
  const database = await createDatabase()
  try {
    const subset = await makeSubset()
    await publishCorkStaticSubset(database, subset)
    const failingConnection = {
      query(queryText, values) {
        if (queryText.startsWith('INSERT INTO static_stop_times')) {
          throw new Error('simulated stop-time insert failure')
        }
        return database.query(queryText, values)
      },
    }

    await assert.rejects(
      publishCorkStaticSubset(failingConnection, {
        ...subset,
        importedAt: '2026-12-17T17:00:00.000Z',
      }),
      /simulated stop-time insert failure/,
    )
    const rows = await database.query(`
      SELECT
        (SELECT count(*) FROM static_stops) AS stops,
        (SELECT count(*) FROM static_routes) AS routes,
        (SELECT count(*) FROM static_trips) AS trips,
        (SELECT count(*) FROM static_stop_times) AS stop_times,
        (SELECT count(*) FROM static_gtfs_versions) AS versions
    `)
    assert.deepEqual(rows.rows[0], {
      stops: 2,
      routes: 1,
      trips: 1,
      stop_times: 2,
      versions: 1,
    })
  } finally {
    await database.close()
  }
})

test('removes legacy records outside the tracked routes during an atomic import', async () => {
  const database = await createDatabase()
  try {
    await database.query(
      'INSERT INTO static_routes (route_id, short_name, route_type) VALUES ($1, $2, $3)',
      ['legacy-route', '215', '3'],
    )
    await database.query(
      'INSERT INTO static_stops (stop_id, name, latitude, longitude) VALUES ($1, $2, $3, $4)',
      ['legacy-stop', 'Legacy stop', 51.898, -8.47],
    )
    await database.query(
      'INSERT INTO static_trips (trip_id, route_id) VALUES ($1, $2)',
      ['legacy-trip', 'legacy-route'],
    )
    await database.query(
      `INSERT INTO static_stop_times (trip_id, stop_id, stop_sequence)
       VALUES ('legacy-trip', 'legacy-stop', 1)`,
    )
    await database.query(
      `INSERT INTO vehicle_observations (
        vehicle_key, capture_window_start, feed_entity_id, trip_id, route_id,
        retrieved_at, latitude, longitude
      ) VALUES ('vehicle:legacy', $1, 'legacy-entity', 'legacy-trip', 'legacy-route',
                $1, 51.898, -8.47)`,
      ['2026-12-16T17:00:00.000Z'],
    )
    await database.query(
      `INSERT INTO vehicle_observations (
        vehicle_key, capture_window_start, feed_entity_id, trip_id, route_id,
        retrieved_at, latitude, longitude
      ) VALUES
        ('vehicle:mismatched', $1, 'mismatched-entity', 'cork-trip', 'legacy-route',
         $1, 51.898, -8.47),
        ('vehicle:inferred', $1, 'inferred-entity', 'cork-trip', NULL,
         $1, 51.898, -8.47)`,
      ['2026-12-16T17:00:00.000Z'],
    )
    await database.query(
      `INSERT INTO stop_arrivals (
        arrival_key, trip_id, route_id, stop_id, observed_at, retrieved_at
      ) VALUES ('legacy-arrival', 'legacy-trip', 'legacy-route', 'legacy-stop', $1, $1)`,
      ['2026-12-16T17:00:00.000Z'],
    )
    await database.query(
      `INSERT INTO stop_arrivals (
        arrival_key, trip_id, route_id, stop_id, observed_at, retrieved_at
      ) VALUES
        ('mismatched-arrival', 'cork-trip', 'legacy-route', 'cork-1', $1, $1),
        ('inferred-arrival', 'cork-trip', NULL, 'cork-1', $1, $1)`,
      ['2026-12-16T17:00:00.000Z'],
    )
    await database.query(
      `INSERT INTO service_alerts (
        alert_id, route_ids, stop_ids, trip_ids, retrieved_at
      ) VALUES ('legacy-alert', ARRAY['legacy-route'], ARRAY['legacy-stop'],
                ARRAY['legacy-trip'], $1)`,
      ['2026-12-16T17:00:00.000Z'],
    )
    await database.query(
      `INSERT INTO daily_stop_summaries (service_date, stop_id, route_id, sample_count)
       VALUES ('2026-12-15', 'legacy-stop', 'legacy-route', 1)`,
    )
    await database.query(
      `INSERT INTO daily_bus_summaries (service_date, vehicle_key, route_id, sample_count)
       VALUES ('2026-12-15', 'vehicle:legacy', 'legacy-route', 1)`,
    )

    await publishCorkStaticSubset(database, await makeSubset())

    const result = await database.query(`
      SELECT
        (SELECT count(*) FROM vehicle_observations) AS vehicles,
        (SELECT count(*) FROM stop_arrivals) AS arrivals,
        (SELECT count(*) FROM service_alerts) AS alerts,
        (SELECT count(*) FROM daily_stop_summaries) AS stop_summaries,
        (SELECT count(*) FROM daily_bus_summaries) AS bus_summaries
    `)
    assert.deepEqual(result.rows[0], {
      vehicles: 1,
      arrivals: 1,
      alerts: 0,
      stop_summaries: 0,
      bus_summaries: 0,
    })
    const inferredRoutes = await database.query(`
      SELECT route_id FROM vehicle_observations
      UNION ALL
      SELECT route_id FROM stop_arrivals
      ORDER BY route_id
    `)
    assert.deepEqual(inferredRoutes.rows, [
      { route_id: '2_206_c_a' },
      { route_id: '2_206_c_a' },
    ])
  } finally {
    await database.close()
  }
})
