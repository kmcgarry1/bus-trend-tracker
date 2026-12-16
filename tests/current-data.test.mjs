import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchCurrentSnapshot } from '../src/lib/current-data.ts'

const fixture = {
  generatedAt: '2026-12-16T17:00:00.000Z',
  freshness: 'fresh',
  lastCollection: {
    startedAt: '2026-12-16T16:59:00.000Z',
    completedAt: '2026-12-16T17:00:00.000Z',
    status: 'succeeded',
    feeds: { vehicles: { status: 'live' } },
  },
  bounds: { west: -8.62, south: 51.82, east: -8.33, north: 51.98 },
  vehicles: [
    {
      vehicleKey: 'vehicle:bus-1',
      vehicleId: 'bus-1',
      tripId: 'trip-1',
      routeId: 'route-1',
      observedAt: '2026-12-16T17:00:00.000Z',
      retrievedAt: '2026-12-16T17:00:00.000Z',
      latitude: 51.898,
      longitude: -8.47,
      bearing: 90,
      speedMps: 5.2,
      currentStopId: 'stop-1',
      currentStopName: 'Cork stop',
      currentStopSequence: 4,
      freshness: 'fresh',
    },
  ],
  stops: [],
  routes: [],
  alerts: [],
}

test('loads a validated current snapshot from a controlled API response', async () => {
  let requestUrl
  let requestHeaders
  const result = await fetchCurrentSnapshot(async (url, init) => {
    requestUrl = url
    requestHeaders = init.headers
    return new Response(JSON.stringify(fixture), {
      headers: { 'content-type': 'application/json' },
    })
  })

  assert.equal(requestUrl, '/api/current')
  assert.equal(requestHeaders.Accept, 'application/json')
  assert.equal(result.vehicles[0].vehicleKey, 'vehicle:bus-1')
})

test('surfaces unavailable and malformed current-data responses', async () => {
  await assert.rejects(
    fetchCurrentSnapshot(async () => new Response('', { status: 503 })),
    /HTTP 503/,
  )
  await assert.rejects(
    fetchCurrentSnapshot(async () =>
      new Response(JSON.stringify({ freshness: 'fresh', vehicles: [] })),
    ),
    /invalid shape/,
  )
})
