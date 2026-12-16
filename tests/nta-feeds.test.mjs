import assert from 'node:assert/strict'
import test from 'node:test'
import gtfsRealtimeBindings from 'gtfs-realtime-bindings'
import { createNtaFeedClient, createRequestLimiter } from '../server/nta/feeds.ts'

const { FeedMessage } = gtfsRealtimeBindings.transit_realtime
const feedTimestamp = 1_797_446_400

function protobufResponse(entities) {
  const bytes = FeedMessage.encode({
    header: { gtfsRealtimeVersion: '2.0', timestamp: feedTimestamp },
    entity: entities,
  }).finish()
  return new Response(bytes, {
    headers: { 'content-type': 'application/x-protobuf' },
  })
}

function makeClient(fetchImpl, overrides = {}) {
  return createNtaFeedClient({
    env: {
      NTA_API_KEY: 'test-key-not-a-real-credential',
      NTA_VEHICLE_POSITIONS_URL: 'https://feed.test/vehicles',
      NTA_TRIP_UPDATES_URL: 'https://feed.test/trip-updates',
      NTA_SERVICE_ALERTS_URL: 'https://feed.test/alerts',
      ...overrides.env,
    },
    fetchImpl,
    now: () => new Date('2026-12-16T17:00:00.000Z'),
    minRequestIntervalMs: 0,
    ...overrides,
  })
}

test('decodes vehicle position records and sends the server-only NTA key', async () => {
  let requestUrl
  let requestHeaders
  const client = makeClient(async (url, init) => {
    requestUrl = url
    requestHeaders = init.headers
    return protobufResponse([
      {
        id: 'vehicle-entity',
        vehicle: {
          trip: { tripId: 'trip-1', routeId: 'route-1' },
          vehicle: { id: 'bus-1' },
          position: { latitude: 51.9, longitude: -8.47, bearing: 180, speed: 6.5 },
          timestamp: feedTimestamp,
        },
      },
    ])
  })

  const result = await client.fetchVehicles()

  assert.equal(requestUrl, 'https://feed.test/vehicles')
  assert.equal(requestHeaders['x-api-key'], 'test-key-not-a-real-credential')
  assert.equal(result.status, 'live')
  assert.equal(result.records[0].vehicleId, 'bus-1')
  assert.equal(result.records[0].speedMps, 6.5)
  assert.equal(result.records[0].observedAt, new Date(feedTimestamp * 1000).toISOString())
  assert.equal(result.feedTimestamp, new Date(feedTimestamp * 1000).toISOString())
})

test('decodes trip stop updates with delay and arrival evidence', async () => {
  const client = makeClient(async () =>
    protobufResponse([
      {
        id: 'trip-update-entity',
        tripUpdate: {
          trip: { tripId: 'trip-1', routeId: 'route-1' },
          vehicle: { id: 'bus-1' },
          timestamp: feedTimestamp,
          stopTimeUpdate: [
            {
              stopId: 'stop-1',
              stopSequence: 4,
              arrival: { time: feedTimestamp + 180, delay: 120 },
            },
          ],
        },
      },
    ]),
  )

  const result = await client.fetchTripUpdates()

  assert.equal(result.status, 'live')
  assert.deepEqual(result.records[0].stopUpdates[0], {
    stopId: 'stop-1',
    stopSequence: 4,
    arrivalAt: new Date((feedTimestamp + 180) * 1000).toISOString(),
    departureAt: undefined,
    delaySeconds: 120,
  })
})

test('normalizes JSON service alerts and affected selectors', async () => {
  const client = makeClient(async () =>
    new Response(
      JSON.stringify({
        entity: [
          {
            id: 'alert-1',
            alert: {
              header_text: { translation: [{ text: 'Roadworks' }] },
              description_text: { translation: [{ text: 'Expect delays' }] },
              effect: 'SIGNIFICANT_DELAYS',
              active_period: [{ start: feedTimestamp, end: feedTimestamp + 3600 }],
              informed_entity: [{ route_id: 'route-1', stop_id: 'stop-1', trip: { trip_id: 'trip-1' } }],
            },
          },
        ],
      }),
      { headers: { 'content-type': 'application/json' } },
    ),
  )

  const result = await client.fetchAlerts()

  assert.equal(result.status, 'live')
  assert.equal(result.records[0].header, 'Roadworks')
  assert.deepEqual(result.records[0].routeIds, ['route-1'])
  assert.deepEqual(result.records[0].stopIds, ['stop-1'])
  assert.deepEqual(result.records[0].tripIds, ['trip-1'])
})

test('reports missing credentials without requesting an upstream feed', async () => {
  let requested = false
  const client = createNtaFeedClient({
    env: {},
    fetchImpl: async () => {
      requested = true
      return new Response()
    },
    now: () => new Date('2026-12-16T17:00:00.000Z'),
  })

  const result = await client.fetchVehicles()

  assert.equal(result.status, 'unavailable')
  assert.equal(result.error, 'NTA API key is not configured')
  assert.equal(requested, false)
})

test('reports HTTP and timeout failures explicitly', async () => {
  const rejected = makeClient(async () => new Response('', { status: 429 }))
  const limited = await rejected.fetchVehicles()
  assert.equal(limited.status, 'unavailable')
  assert.match(limited.error, /HTTP 429/)

  const timedOut = makeClient(
    async (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      }),
    { timeoutMs: 1 },
  )
  const timeout = await timedOut.fetchVehicles()
  assert.equal(timeout.status, 'unavailable')
  assert.match(timeout.error, /timed out/)
})

test('serializes requests with a shared minimum interval', async () => {
  let nowMs = 0
  const requestStarts = []
  const limiter = createRequestLimiter({
    intervalMs: 61_000,
    now: () => nowMs,
    sleep: async (milliseconds) => {
      nowMs += milliseconds
    },
  })

  await Promise.all(
    Array.from({ length: 3 }, () =>
      limiter(async () => {
        requestStarts.push(nowMs)
      }),
    ),
  )

  assert.deepEqual(requestStarts, [0, 61_000, 122_000])
})
