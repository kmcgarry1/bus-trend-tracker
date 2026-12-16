import gtfsRealtimeBindings from 'gtfs-realtime-bindings'

const { transit_realtime } = gtfsRealtimeBindings

const defaultEndpoints = {
  vehicles: 'https://api.nationaltransport.ie/gtfsr/v2/Vehicles',
  tripUpdates: 'https://api.nationaltransport.ie/gtfsr/v2/TripUpdates',
  alerts: 'https://api.nationaltransport.ie/gtfsr/v2/ServiceAlerts',
} as const

const defaultRequestIntervalMs = 61_000
const defaultTimeoutMs = 15_000

export interface NtaVehicle {
  entityId: string
  vehicleId?: string
  tripId?: string
  routeId?: string
  latitude: number
  longitude: number
  bearing?: number
  speedMps?: number
  currentStopId?: string
  currentStopSequence?: number
  observedAt?: string
}

export interface NtaStopTimeUpdate {
  stopId?: string
  stopSequence?: number
  arrivalAt?: string
  departureAt?: string
  delaySeconds?: number
}

export interface NtaTripUpdate {
  entityId: string
  tripId?: string
  routeId?: string
  vehicleId?: string
  observedAt?: string
  stopUpdates: NtaStopTimeUpdate[]
}

export interface NtaServiceAlert {
  id: string
  cause?: string
  effect?: string
  header?: string
  description?: string
  url?: string
  activePeriods: Array<{ start?: number; end?: number }>
  routeIds: string[]
  stopIds: string[]
  tripIds: string[]
}

export type NtaFeedResult<T> =
  | {
      status: 'live'
      records: T[]
      retrievedAt: string
      feedTimestamp?: string
    }
  | {
      status: 'unavailable'
      records: []
      retrievedAt: string
      error: string
    }

interface NtaFeedClientOptions {
  env?: Readonly<Record<string, string | undefined>>
  fetchImpl?: typeof fetch
  now?: () => Date
  minRequestIntervalMs?: number
  timeoutMs?: number
  sleep?: (milliseconds: number) => Promise<void>
}

interface RequestLimiterOptions {
  intervalMs?: number
  now?: () => number
  sleep?: (milliseconds: number) => Promise<void>
}

export function createRequestLimiter({
  intervalMs = defaultRequestIntervalMs,
  now = Date.now,
  sleep = sleepFor,
}: RequestLimiterOptions = {}) {
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new RangeError('Request interval must be a non-negative number')
  }

  let queue = Promise.resolve()
  let nextRequestAt = 0

  return async function limit<T>(operation: () => Promise<T>): Promise<T> {
    const previous = queue
    let release = () => {}
    queue = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous

    try {
      const waitMs = nextRequestAt - now()
      if (waitMs > 0) await sleep(waitMs)
      nextRequestAt = now() + intervalMs
      return await operation()
    } finally {
      release()
    }
  }
}

export function createNtaFeedClient({
  env = process.env,
  fetchImpl = fetch,
  now = () => new Date(),
  minRequestIntervalMs = defaultRequestIntervalMs,
  timeoutMs = defaultTimeoutMs,
  sleep = sleepFor,
}: NtaFeedClientOptions = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('Request timeout must be a positive number')
  }

  const limitRequest = createRequestLimiter({
    intervalMs: minRequestIntervalMs,
    now: () => now().getTime(),
    sleep,
  })

  return {
    fetchVehicles: () =>
      fetchFeed(
        'vehicle positions',
        env.NTA_VEHICLE_POSITIONS_URL || defaultEndpoints.vehicles,
        decodeVehicles,
        env,
        fetchImpl,
        now,
        timeoutMs,
        limitRequest,
      ),
    fetchTripUpdates: () =>
      fetchFeed(
        'trip updates',
        env.NTA_TRIP_UPDATES_URL || defaultEndpoints.tripUpdates,
        decodeTripUpdates,
        env,
        fetchImpl,
        now,
        timeoutMs,
        limitRequest,
      ),
    fetchAlerts: () =>
      fetchFeed(
        'service alerts',
        env.NTA_SERVICE_ALERTS_URL || defaultEndpoints.alerts,
        decodeAlerts,
        env,
        fetchImpl,
        now,
        timeoutMs,
        limitRequest,
      ),
  }
}

const defaultClient = createNtaFeedClient()

export const fetchNtaVehicles = defaultClient.fetchVehicles
export const fetchNtaTripUpdates = defaultClient.fetchTripUpdates
export const fetchNtaAlerts = defaultClient.fetchAlerts

async function fetchFeed<T>(
  feedName: string,
  endpoint: string,
  decode: (response: Response) => Promise<{ records: T[]; feedTimestamp?: string }>,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  now: () => Date,
  timeoutMs: number,
  limitRequest: <R>(operation: () => Promise<R>) => Promise<R>,
): Promise<NtaFeedResult<T>> {
  const retrievedAt = () => now().toISOString()
  const key = env.NTA_API_KEY?.trim() || env.NTA_GTFSR_API_KEY?.trim()

  if (!key) {
    return {
      status: 'unavailable',
      records: [],
      retrievedAt: retrievedAt(),
      error: 'NTA API key is not configured',
    }
  }

  let response: Response
  try {
    response = await limitRequest(() =>
      fetchImpl(endpoint, {
        headers: {
          'Cache-Control': 'no-cache',
          'Ocp-Apim-Subscription-Key': key,
          'x-api-key': key,
        },
        signal: AbortSignal.timeout(timeoutMs),
      }),
    )
  } catch (error) {
    return {
      status: 'unavailable',
      records: [],
      retrievedAt: retrievedAt(),
      error:
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? `NTA ${feedName} request timed out`
          : `NTA ${feedName} request failed`,
    }
  }

  if (!response.ok) {
    return {
      status: 'unavailable',
      records: [],
      retrievedAt: retrievedAt(),
      error: `NTA ${feedName} feed returned HTTP ${response.status}`,
    }
  }

  try {
    const result = await decode(response)
    return {
      status: 'live',
      ...result,
      retrievedAt: retrievedAt(),
    }
  } catch {
    return {
      status: 'unavailable',
      records: [],
      retrievedAt: retrievedAt(),
      error: `NTA ${feedName} response could not be decoded`,
    }
  }
}

async function decodeVehicles(response: Response) {
  const feed = await decodeProtobuf(response)
  const records = feed.entity.flatMap((entity): NtaVehicle[] => {
    const vehicle = entity.vehicle
    const position = vehicle?.position
    if (
      !vehicle ||
      !position ||
      !Number.isFinite(position.latitude) ||
      !Number.isFinite(position.longitude)
    ) {
      return []
    }

    return [
      {
        entityId: entity.id,
        vehicleId: optionalString(vehicle.vehicle?.id),
        tripId: optionalString(vehicle.trip?.tripId),
        routeId: optionalString(vehicle.trip?.routeId),
        latitude: position.latitude,
        longitude: position.longitude,
        bearing: finiteNumber(position.bearing),
        speedMps: finiteNumber(position.speed),
        currentStopId: optionalString(vehicle.stopId),
        currentStopSequence: finiteNumber(vehicle.currentStopSequence),
        observedAt: epochSecondsToIso(vehicle.timestamp),
      },
    ]
  })

  return { records, feedTimestamp: epochSecondsToIso(feed.header.timestamp) }
}

async function decodeTripUpdates(response: Response) {
  const feed = await decodeProtobuf(response)
  const records = feed.entity.flatMap((entity): NtaTripUpdate[] => {
    const update = entity.tripUpdate
    if (!update) return []

    return [
      {
        entityId: entity.id,
        tripId: optionalString(update.trip?.tripId),
        routeId: optionalString(update.trip?.routeId),
        vehicleId: optionalString(update.vehicle?.id),
        observedAt: epochSecondsToIso(update.timestamp),
        stopUpdates: (update.stopTimeUpdate ?? []).map((stopUpdate) => ({
          stopId: optionalString(stopUpdate.stopId),
          stopSequence: finiteNumber(stopUpdate.stopSequence),
          arrivalAt: epochSecondsToIso(stopUpdate.arrival?.time),
          departureAt: epochSecondsToIso(stopUpdate.departure?.time),
          delaySeconds:
            finiteNumber(stopUpdate.arrival?.delay) ??
            finiteNumber(stopUpdate.departure?.delay),
        })),
      },
    ]
  })

  return { records, feedTimestamp: epochSecondsToIso(feed.header.timestamp) }
}

async function decodeAlerts(response: Response) {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.includes('application/json')) {
    const payload: unknown = await response.json()
    return { records: decodeJsonAlerts(payload) }
  }

  const feed = await decodeProtobuf(response)
  const records = feed.entity.flatMap((entity): NtaServiceAlert[] => {
    const alert = entity.alert
    if (!alert) return []

    return [
      {
        id: entity.id,
        cause: alert.cause === undefined ? undefined : String(alert.cause),
        effect: alert.effect === undefined ? undefined : String(alert.effect),
        header: translatedText(alert.headerText),
        description: translatedText(alert.descriptionText),
        url: translatedText(alert.url),
        activePeriods: (alert.activePeriod ?? []).map((period) => ({
          start: finiteNumber(period.start),
          end: finiteNumber(period.end),
        })),
        routeIds: (alert.informedEntity ?? []).flatMap((selector) =>
          presentString(optionalString(selector.routeId)),
        ),
        stopIds: (alert.informedEntity ?? []).flatMap((selector) =>
          presentString(optionalString(selector.stopId)),
        ),
        tripIds: (alert.informedEntity ?? []).flatMap((selector) =>
          presentString(optionalString(selector.trip?.tripId)),
        ),
      },
    ]
  })

  return { records, feedTimestamp: epochSecondsToIso(feed.header.timestamp) }
}

async function decodeProtobuf(response: Response) {
  const bytes = new Uint8Array(await response.arrayBuffer())
  return transit_realtime.FeedMessage.decode(bytes)
}

function decodeJsonAlerts(payload: unknown): NtaServiceAlert[] {
  if (!isRecord(payload) || !Array.isArray(payload.entity)) {
    throw new TypeError('Invalid GTFS-Realtime alert document')
  }

  return payload.entity.flatMap((entity, index): NtaServiceAlert[] => {
    if (!isRecord(entity)) return []
    const alert = valueOf(entity, 'alert')
    if (!isRecord(alert)) return []

    const informedEntities = arrayValue(alert, 'informedEntity', 'informed_entity')
    const activePeriods = arrayValue(alert, 'activePeriod', 'active_period').map((period) =>
      isRecord(period)
        ? {
            start: finiteNumber(valueOf(period, 'start')),
            end: finiteNumber(valueOf(period, 'end')),
          }
        : {},
    )

    return [
      {
        id: stringValue(valueOf(entity, 'id')) ?? `alert-${index}`,
        cause: stringValue(valueOf(alert, 'cause')),
        effect: stringValue(valueOf(alert, 'effect')),
        header: translatedText(valueOf(alert, 'headerText', 'header_text')),
        description: translatedText(valueOf(alert, 'descriptionText', 'description_text')),
        url: translatedText(valueOf(alert, 'url')),
        activePeriods,
        routeIds: informedEntities.flatMap((selector) =>
          isRecord(selector)
            ? presentString(stringValue(valueOf(selector, 'routeId', 'route_id')))
            : [],
        ),
        stopIds: informedEntities.flatMap((selector) =>
          isRecord(selector)
            ? presentString(stringValue(valueOf(selector, 'stopId', 'stop_id')))
            : [],
        ),
        tripIds: informedEntities.flatMap((selector) => {
          if (!isRecord(selector)) return []
          const trip = valueOf(selector, 'trip')
          return isRecord(trip)
            ? presentString(stringValue(valueOf(trip, 'tripId', 'trip_id')))
            : []
        }),
      },
    ]
  })
}

function translatedText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!isRecord(value)) return undefined

  const translations = arrayValue(value, 'translation')
  for (const translation of translations) {
    if (!isRecord(translation)) continue
    const text = stringValue(valueOf(translation, 'text'))
    if (text?.trim()) return text
  }
  return undefined
}

function epochSecondsToIso(value: unknown): string | undefined {
  const seconds = finiteNumber(value)
  return seconds === undefined ? undefined : new Date(seconds * 1000).toISOString()
}

function finiteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function optionalString(value: string | null | undefined): string | undefined {
  return value?.trim() ? value.trim() : undefined
}

function presentString(value: string | undefined): string[] {
  return value ? [value] : []
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function valueOf(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in record) return record[key]
  }
  return undefined
}

function arrayValue(record: Record<string, unknown>, ...keys: string[]): unknown[] {
  const value = valueOf(record, ...keys)
  return Array.isArray(value) ? value : []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function sleepFor(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
}
