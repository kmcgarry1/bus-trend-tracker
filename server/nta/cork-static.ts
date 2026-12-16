import { Buffer } from 'node:buffer'
import type { Readable } from 'node:stream'
import { parse } from 'csv-parse'
import * as yauzl from 'yauzl'
import { corkServiceBounds, isInsideCorkServiceArea } from './cork-boundary.ts'
import { isTrackedRouteShortName } from './tracked-routes.ts'

export const defaultStaticGtfsUrl =
  'https://www.transportforireland.ie/transitData/Data/GTFS_Realtime.zip'

const maximumArchiveBytes = 300 * 1024 * 1024

export interface CorkStaticStop {
  stopId: string
  name?: string
  latitude: number
  longitude: number
}

export interface CorkStaticRoute {
  routeId: string
  agencyId?: string
  shortName?: string
  longName?: string
  routeType: string
}

export interface CorkStaticTrip {
  tripId: string
  routeId: string
  serviceId?: string
  headsign?: string
  directionId?: string
}

export interface CorkStaticStopTime {
  tripId: string
  stopId: string
  stopSequence: number
  arrivalSeconds?: number
  departureSeconds?: number
}

export interface CorkStaticSubset {
  schemaVersion: 1
  sourceUrl: string
  importedAt: string
  boundary: typeof corkServiceBounds
  stops: CorkStaticStop[]
  routes: CorkStaticRoute[]
  trips: CorkStaticTrip[]
  stopTimes: CorkStaticStopTime[]
}

export interface StaticGtfsArchive {
  buffer: Buffer
  sourceUrl: string
}

export async function fetchStaticGtfsArchive(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<StaticGtfsArchive> {
  const sourceUrl = env.NTA_GTFS_STATIC_URL?.trim() || defaultStaticGtfsUrl
  const parsedUrl = new URL(sourceUrl)
  if (parsedUrl.protocol !== 'https:') {
    throw new TypeError('Static GTFS URL must use HTTPS')
  }

  const response = await fetchImpl(sourceUrl, {
    signal: AbortSignal.timeout(90_000),
  })
  if (!response.ok) {
    throw new Error(`Static GTFS feed returned HTTP ${response.status}`)
  }

  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maximumArchiveBytes) {
    throw new RangeError('Static GTFS archive exceeds the configured size limit')
  }

  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > maximumArchiveBytes) {
    throw new RangeError('Static GTFS archive exceeds the configured size limit')
  }

  return { buffer, sourceUrl }
}

export async function createCorkStaticSubset(
  archive: Buffer,
  sourceUrl: string,
  importedAt = new Date().toISOString(),
): Promise<CorkStaticSubset> {
  const stopsById = new Map<string, CorkStaticStop>()
  for await (const row of csvRows(archive, 'stops.txt')) {
    const stopId = row.stop_id?.trim()
    const latitude = parseCoordinate(row.stop_lat)
    const longitude = parseCoordinate(row.stop_lon)
    if (!stopId || latitude === undefined || longitude === undefined) continue
    if (!isInsideCorkServiceArea(longitude, latitude)) continue

    stopsById.set(stopId, {
      stopId,
      name: row.stop_name?.trim() || undefined,
      latitude,
      longitude,
    })
  }

  const routesById = new Map<string, CorkStaticRoute>()
  for await (const row of csvRows(archive, 'routes.txt')) {
    const routeId = row.route_id?.trim()
    const shortName = row.route_short_name?.trim()
    const routeType = row.route_type?.trim()
    if (!routeId || !routeType || !isTrackedRouteShortName(shortName) || !isBusRoute(routeType)) {
      continue
    }

    routesById.set(routeId, {
      routeId,
      agencyId: row.agency_id?.trim() || undefined,
      shortName,
      longName: row.route_long_name?.trim() || undefined,
      routeType,
    })
  }

  const tripsById = new Map<string, CorkStaticTrip>()
  for await (const row of csvRows(archive, 'trips.txt')) {
    const tripId = row.trip_id?.trim()
    const routeId = row.route_id?.trim()
    if (!tripId || !routeId || !routesById.has(routeId)) continue

    tripsById.set(tripId, {
      tripId,
      routeId,
      serviceId: row.service_id?.trim() || undefined,
      headsign: row.trip_headsign?.trim() || undefined,
      directionId: row.direction_id?.trim() || undefined,
    })
  }

  const relevantTripIds = new Set<string>()
  for await (const row of csvRows(archive, 'stop_times.txt')) {
    const tripId = row.trip_id?.trim()
    const stopId = row.stop_id?.trim()
    if (tripId && stopId && tripsById.has(tripId) && stopsById.has(stopId)) {
      relevantTripIds.add(tripId)
    }
  }

  const stopTimes: CorkStaticStopTime[] = []
  const retainedStopIds = new Set<string>()
  for await (const row of csvRows(archive, 'stop_times.txt')) {
    const tripId = row.trip_id?.trim()
    const stopId = row.stop_id?.trim()
    if (!tripId || !stopId || !relevantTripIds.has(tripId) || !stopsById.has(stopId)) continue

    const stopSequence = Number(row.stop_sequence)
    if (!Number.isInteger(stopSequence) || stopSequence < 0) continue
    stopTimes.push({
      tripId,
      stopId,
      stopSequence,
      arrivalSeconds: parseGtfsTime(row.arrival_time),
      departureSeconds: parseGtfsTime(row.departure_time),
    })
    retainedStopIds.add(stopId)
  }

  const trips = [...relevantTripIds]
    .map((tripId) => tripsById.get(tripId))
    .filter((trip): trip is CorkStaticTrip => trip !== undefined)
    .sort((left, right) => left.tripId.localeCompare(right.tripId))
  const routeIds = new Set(trips.map((trip) => trip.routeId))
  const stops = [...retainedStopIds]
    .map((stopId) => stopsById.get(stopId))
    .filter((stop): stop is CorkStaticStop => stop !== undefined)
    .sort((left, right) => left.stopId.localeCompare(right.stopId))
  const routes = [...routeIds]
    .map((routeId) => routesById.get(routeId))
    .filter((route): route is CorkStaticRoute => route !== undefined)
    .sort((left, right) => left.routeId.localeCompare(right.routeId))

  stopTimes.sort(
    (left, right) =>
      left.tripId.localeCompare(right.tripId) || left.stopSequence - right.stopSequence,
  )

  const subset: CorkStaticSubset = {
    schemaVersion: 1,
    sourceUrl,
    importedAt,
    boundary: corkServiceBounds,
    stops,
    routes,
    trips,
    stopTimes,
  }

  validateCorkStaticSubset(subset)
  return subset
}

export async function refreshCorkStaticSubset(
  loadArchive: () => Promise<StaticGtfsArchive>,
  publishAtomically: (subset: CorkStaticSubset) => Promise<void>,
  now: () => Date = () => new Date(),
) {
  const { buffer, sourceUrl } = await loadArchive()
  const candidate = await createCorkStaticSubset(buffer, sourceUrl, now().toISOString())
  await publishAtomically(candidate)
  return candidate
}

export function validateCorkStaticSubset(subset: CorkStaticSubset) {
  if (!subset.stops.length || !subset.routes.length || !subset.trips.length || !subset.stopTimes.length) {
    throw new Error('Static GTFS subset is incomplete')
  }
  if (
    subset.boundary.west !== corkServiceBounds.west ||
    subset.boundary.south !== corkServiceBounds.south ||
    subset.boundary.east !== corkServiceBounds.east ||
    subset.boundary.north !== corkServiceBounds.north
  ) {
    throw new Error('Static GTFS subset uses an unexpected service boundary')
  }
  if (!Number.isFinite(Date.parse(subset.importedAt))) {
    throw new Error('Static GTFS subset has an invalid import timestamp')
  }
  const sourceUrl = new URL(subset.sourceUrl)
  if (sourceUrl.protocol !== 'https:' || sourceUrl.username || sourceUrl.password) {
    throw new Error('Static GTFS source URL must use HTTPS and contain no credentials')
  }

  const stopIds = new Set(subset.stops.map((stop) => stop.stopId))
  const routeIds = new Set(subset.routes.map((route) => route.routeId))
  const tripIds = new Set(subset.trips.map((trip) => trip.tripId))
  if (
    stopIds.size !== subset.stops.length ||
    routeIds.size !== subset.routes.length ||
    tripIds.size !== subset.trips.length
  ) {
    throw new Error('Static GTFS subset contains duplicate identifiers')
  }

  for (const stop of subset.stops) {
    if (!stop.stopId.trim()) throw new Error('Static GTFS subset contains an empty stop ID')
    if (!isInsideCorkServiceArea(stop.longitude, stop.latitude)) {
      throw new Error('Static GTFS subset contains a stop outside Cork')
    }
  }
  for (const route of subset.routes) {
    if (
      !route.routeId.trim() ||
      !isTrackedRouteShortName(route.shortName) ||
      !isBusRoute(route.routeType)
    ) {
      throw new Error('Static GTFS subset contains an untracked or invalid route')
    }
  }
  for (const trip of subset.trips) {
    if (!routeIds.has(trip.routeId)) throw new Error('Static GTFS subset contains an unknown route')
  }
  const stopTimeKeys = new Set<string>()
  for (const stopTime of subset.stopTimes) {
    if (!tripIds.has(stopTime.tripId) || !stopIds.has(stopTime.stopId)) {
      throw new Error('Static GTFS subset contains an unresolved stop-time reference')
    }
    if (!Number.isInteger(stopTime.stopSequence) || stopTime.stopSequence < 0) {
      throw new Error('Static GTFS subset contains an invalid stop sequence')
    }
    for (const time of [stopTime.arrivalSeconds, stopTime.departureSeconds]) {
      if (time !== undefined && (!Number.isInteger(time) || time < 0)) {
        throw new Error('Static GTFS subset contains an invalid stop time')
      }
    }
    const key = `${stopTime.tripId}\u0000${stopTime.stopSequence}`
    if (stopTimeKeys.has(key)) {
      throw new Error('Static GTFS subset contains a duplicate stop sequence')
    }
    stopTimeKeys.add(key)
  }
}

async function* csvRows(archive: Buffer, fileName: string) {
  const zip = await yauzl.fromBufferPromise(archive, {
    autoClose: false,
    lazyEntries: true,
    validateEntrySizes: true,
  })
  let input: Readable | undefined
  let parser: ReturnType<typeof parse> | undefined

  try {
    let target: yauzl.Entry | undefined
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.split('/').pop()?.toLowerCase() === fileName.toLowerCase()) {
        target = entry
        break
      }
    }
    if (!target) throw new Error(`Static GTFS archive is missing ${fileName}`)

    input = await zip.openReadStreamPromise(target)
    parser = input.pipe(parse({ bom: true, columns: true, skip_empty_lines: true }))
    for await (const row of parser) {
      if (!isCsvRecord(row)) throw new TypeError(`Invalid CSV row in ${fileName}`)
      yield row
    }
  } finally {
    parser?.destroy()
    input?.destroy()
    zip.close()
  }
}

function isCsvRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCoordinate(value: string | undefined) {
  if (!value?.trim()) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function parseGtfsTime(value: string | undefined) {
  if (!value) return undefined
  const match = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(value)
  if (!match) return undefined
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

function isBusRoute(routeType: string) {
  const type = Number(routeType)
  return type === 3 || (type >= 700 && type < 800)
}
