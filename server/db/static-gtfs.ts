import { createHash } from 'node:crypto'
import type { CorkStaticSubset } from '../nta/cork-static.ts'
import { validateCorkStaticSubset } from '../nta/cork-static.ts'
import { trackedRouteShortNames } from '../nta/tracked-routes.ts'
import type { MigrationConnection } from './migrations.ts'

const insertBatchSize = 1_000
const staticImportLockId = 541245779

export interface StaticGtfsImportResult {
  versionId: string
  counts: {
    stops: number
    routes: number
    trips: number
    stopTimes: number
  }
}

export async function publishCorkStaticSubset(
  connection: MigrationConnection,
  subset: CorkStaticSubset,
): Promise<StaticGtfsImportResult> {
  validateCorkStaticSubset(subset)
  const versionId = createVersionId(subset)

  await connection.query('BEGIN')
  try {
    await connection.query(`SELECT pg_advisory_xact_lock(${staticImportLockId})`)
    await connection.query(
      'TRUNCATE TABLE static_gtfs_versions, static_stop_times, static_trips, static_stops, static_routes',
    )

    await insertRows(
      connection,
      'static_routes',
      ['route_id', 'agency_id', 'short_name', 'long_name', 'route_type'],
      subset.routes.map((route) => [
        route.routeId,
        route.agencyId ?? null,
        route.shortName ?? null,
        route.longName ?? null,
        route.routeType,
      ]),
    )
    await insertRows(
      connection,
      'static_stops',
      ['stop_id', 'name', 'latitude', 'longitude'],
      subset.stops.map((stop) => [
        stop.stopId,
        stop.name ?? null,
        stop.latitude,
        stop.longitude,
      ]),
    )
    await insertRows(
      connection,
      'static_trips',
      ['trip_id', 'route_id', 'service_id', 'headsign', 'direction_id'],
      subset.trips.map((trip) => [
        trip.tripId,
        trip.routeId,
        trip.serviceId ?? null,
        trip.headsign ?? null,
        trip.directionId ?? null,
      ]),
    )
    await insertRows(
      connection,
      'static_stop_times',
      [
        'trip_id',
        'stop_id',
        'stop_sequence',
        'arrival_seconds',
        'departure_seconds',
      ],
      subset.stopTimes.map((stopTime) => [
        stopTime.tripId,
        stopTime.stopId,
        stopTime.stopSequence,
        stopTime.arrivalSeconds ?? null,
        stopTime.departureSeconds ?? null,
      ]),
    )
    await deleteOutOfScopeHistory(connection)
    await connection.query(
      `INSERT INTO static_gtfs_versions (version_id, source_url, boundary, imported_at)
       VALUES ($1, $2, $3::jsonb, $4)`,
      [versionId, subset.sourceUrl, JSON.stringify(subset.boundary), subset.importedAt],
    )
    await connection.query('COMMIT')
  } catch (error) {
    await connection.query('ROLLBACK')
    throw error
  }

  return {
    versionId,
    counts: {
      stops: subset.stops.length,
      routes: subset.routes.length,
      trips: subset.trips.length,
      stopTimes: subset.stopTimes.length,
    },
  }
}

async function deleteOutOfScopeHistory(connection: MigrationConnection) {
  const allowedRoutes =
    'SELECT route_id FROM static_routes WHERE short_name = ANY($1::text[])'
  const allowedTrips = `SELECT trip_id FROM static_trips WHERE route_id IN (${allowedRoutes})`

  await connection.query(
    `UPDATE vehicle_observations AS observations
     SET route_id = trips.route_id
     FROM static_trips AS trips
     WHERE observations.route_id IS NULL
       AND observations.trip_id = trips.trip_id
       AND trips.route_id IN (${allowedRoutes})`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `UPDATE stop_arrivals AS arrivals
     SET route_id = trips.route_id
     FROM static_trips AS trips
     WHERE arrivals.route_id IS NULL
       AND arrivals.trip_id = trips.trip_id
       AND trips.route_id IN (${allowedRoutes})`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `DELETE FROM vehicle_observations
     WHERE route_id IS NULL OR route_id NOT IN (${allowedRoutes})`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `DELETE FROM stop_arrivals
     WHERE stop_id NOT IN (SELECT stop_id FROM static_stops)
        OR route_id IS NULL OR route_id NOT IN (${allowedRoutes})`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `DELETE FROM service_alerts
     WHERE NOT (
       route_ids && ARRAY(${allowedRoutes})
       OR stop_ids && ARRAY(SELECT stop_id FROM static_stops)
       OR trip_ids && ARRAY(${allowedTrips})
     )`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `UPDATE service_alerts
     SET route_ids = ARRAY(
           SELECT candidate.route_id FROM unnest(route_ids) AS candidate(route_id)
           WHERE candidate.route_id IN (${allowedRoutes})
         ),
         stop_ids = ARRAY(
           SELECT candidate.stop_id FROM unnest(stop_ids) AS candidate(stop_id)
           WHERE candidate.stop_id IN (SELECT stop_id FROM static_stops)
         ),
         trip_ids = ARRAY(
           SELECT candidate.trip_id FROM unnest(trip_ids) AS candidate(trip_id)
           WHERE candidate.trip_id IN (${allowedTrips})
         )`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `DELETE FROM daily_stop_summaries
     WHERE stop_id NOT IN (SELECT stop_id FROM static_stops)
        OR route_id NOT IN (${allowedRoutes})`,
    [trackedRouteShortNames],
  )
  await connection.query(
    `DELETE FROM daily_bus_summaries
     WHERE route_id NOT IN (${allowedRoutes})`,
    [trackedRouteShortNames],
  )
}

async function insertRows(
  connection: MigrationConnection,
  tableName: string,
  columns: string[],
  rows: unknown[][],
) {
  for (let offset = 0; offset < rows.length; offset += insertBatchSize) {
    const batch = rows.slice(offset, offset + insertBatchSize)
    const values: unknown[] = []
    const placeholders = batch.map((row) => {
      const rowPlaceholders = row.map((value) => {
        values.push(value)
        return `$${values.length}`
      })
      return `(${rowPlaceholders.join(', ')})`
    })
    await connection.query(
      `INSERT INTO ${tableName} (${columns.join(', ')}) VALUES ${placeholders.join(', ')}`,
      values,
    )
  }
}

function createVersionId(subset: CorkStaticSubset) {
  const hash = createHash('sha256')
  hash.update(subset.sourceUrl)
  hash.update(JSON.stringify(subset.boundary))
  for (const row of [
    ...subset.stops,
    ...subset.routes,
    ...subset.trips,
    ...subset.stopTimes,
  ]) {
    hash.update(JSON.stringify(row))
    hash.update('\n')
  }
  return hash.digest('hex')
}
