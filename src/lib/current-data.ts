export type FeedFreshness = 'fresh' | 'stale' | 'unavailable'

export interface CurrentVehicle {
  vehicleKey: string
  vehicleId: string | null
  tripId: string | null
  routeId: string | null
  observedAt: string | null
  retrievedAt: string | null
  latitude: number
  longitude: number
  bearing: number | null
  speedMps: number | null
  currentStopId: string | null
  currentStopName: string | null
  currentStopSequence: number | null
  freshness: FeedFreshness
}

export interface CurrentStop {
  stopId: string
  name: string | null
  latitude: number
  longitude: number
}

export interface CurrentRoute {
  routeId: string
  shortName: string | null
  longName: string | null
  routeType: string
}

export interface CurrentAlert {
  id: string
  cause: string | null
  effect: string | null
  header: string | null
  description: string | null
  url: string | null
  routeIds: string[]
  stopIds: string[]
  tripIds: string[]
  retrievedAt: string | null
}

export interface CurrentSnapshot {
  generatedAt: string
  freshness: FeedFreshness
  lastCollection: {
    startedAt: string | null
    completedAt: string | null
    status: string
    feeds: Record<string, unknown>
  }
  bounds: {
    west: number
    south: number
    east: number
    north: number
  }
  vehicles: CurrentVehicle[]
  stops: CurrentStop[]
  routes: CurrentRoute[]
  alerts: CurrentAlert[]
}

export async function fetchCurrentSnapshot(fetchImpl: typeof fetch = fetch) {
  const response = await fetchImpl('/api/current', {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`Current Cork data request failed (HTTP ${response.status})`)
  }

  const payload: unknown = await response.json()
  if (!isCurrentSnapshot(payload)) {
    throw new TypeError('Current Cork data response has an invalid shape')
  }
  return payload
}

function isCurrentSnapshot(value: unknown): value is CurrentSnapshot {
  if (!isRecord(value)) return false
  return (
    typeof value.generatedAt === 'string' &&
    isFreshness(value.freshness) &&
    isRecord(value.lastCollection) &&
    typeof value.lastCollection.status === 'string' &&
    isRecord(value.bounds) &&
    Array.isArray(value.vehicles) &&
    value.vehicles.every(isCurrentVehicle) &&
    Array.isArray(value.stops) &&
    value.stops.every(isCurrentStop) &&
    Array.isArray(value.routes) &&
    value.routes.every(isCurrentRoute) &&
    Array.isArray(value.alerts) &&
    value.alerts.every(isCurrentAlert)
  )
}

function isCurrentVehicle(value: unknown): value is CurrentVehicle {
  return (
    isRecord(value) &&
    typeof value.vehicleKey === 'string' &&
    typeof value.latitude === 'number' &&
    typeof value.longitude === 'number' &&
    isFreshness(value.freshness)
  )
}

function isCurrentStop(value: unknown): value is CurrentStop {
  return (
    isRecord(value) &&
    typeof value.stopId === 'string' &&
    typeof value.latitude === 'number' &&
    typeof value.longitude === 'number'
  )
}

function isCurrentRoute(value: unknown): value is CurrentRoute {
  return (
    isRecord(value) &&
    typeof value.routeId === 'string' &&
    typeof value.routeType === 'string'
  )
}

function isCurrentAlert(value: unknown): value is CurrentAlert {
  return isRecord(value) && typeof value.id === 'string'
}

function isFreshness(value: unknown): value is FeedFreshness {
  return value === 'fresh' || value === 'stale' || value === 'unavailable'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
