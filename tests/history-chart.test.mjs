import assert from 'node:assert/strict'
import test from 'node:test'
import { createHistoryChartModel } from '../src/lib/history-chart.ts'
import { fetchHistorySnapshot } from '../src/lib/history-data.ts'

function historyFixture(overrides = {}) {
  return {
    entity: { kind: 'stop', id: 'stop-1' },
    range: '7d',
    from: '2026-12-09T17:00:00.000Z',
    to: '2026-12-16T17:00:00.000Z',
    freshness: 'fresh',
    coverage: { pointCount: 3, sampleCount: 7, truncated: false },
    points: [
      {
        timestamp: '2026-12-10T12:00:00.000Z',
        granularity: '5-minute',
        routeId: 'route-1',
        sampleCount: 2,
        speedMps: null,
        averageDelaySeconds: 30,
        p90DelaySeconds: 60,
      },
      {
        timestamp: '2026-12-13T12:00:00.000Z',
        granularity: '5-minute',
        routeId: 'route-1',
        sampleCount: 3,
        speedMps: null,
        averageDelaySeconds: 120,
        p90DelaySeconds: 180,
      },
      {
        timestamp: '2026-12-15T12:00:00.000Z',
        granularity: 'daily',
        routeId: 'route-1',
        sampleCount: 2,
        speedMps: null,
        averageDelaySeconds: 60,
        p90DelaySeconds: 90,
      },
    ],
    ...overrides,
  }
}

test('builds a populated stop-delay chart with sample coverage and an evidence label', () => {
  const model = createHistoryChartModel(historyFixture(), 'stop')

  assert.equal(model.empty, false)
  assert.equal(model.metric, 'delay')
  assert.equal(model.sampleCount, 7)
  assert.equal(model.points.length, 3)
  assert.match(model.path, /^M/)
  assert.equal(model.sparse, false)
  assert.match(model.explanation, /not a confirmed cause/)
})

test('marks single-sample bus speed data as sparse', () => {
  const model = createHistoryChartModel(
    historyFixture({
      entity: { kind: 'bus', id: 'vehicle:bus-1' },
      points: [
        {
          timestamp: '2026-12-16T16:55:00.000Z',
          granularity: '5-minute',
          routeId: 'route-1',
          sampleCount: 1,
          speedMps: 5,
          averageDelaySeconds: null,
          p90DelaySeconds: null,
        },
      ],
      coverage: { pointCount: 1, sampleCount: 1, truncated: false },
    }),
    'bus',
  )

  assert.equal(model.metric, 'speed')
  assert.equal(model.points[0].label, '18.0 km/h')
  assert.equal(model.sparse, true)
  assert.match(model.explanation, /not an arrival-time prediction/)
})

test('shows an explicit empty state when no selected metric has history', () => {
  const model = createHistoryChartModel(
    historyFixture({
      points: [],
      coverage: { pointCount: 0, sampleCount: 0, truncated: false },
    }),
    'stop',
  )

  assert.equal(model.empty, true)
  assert.equal(model.points.length, 0)
  assert.match(model.explanation, /No reported stop-delay samples/)
})

test('loads history for a selected entity and surfaces API failures', async () => {
  let requestUrl
  const fixture = historyFixture()
  const result = await fetchHistorySnapshot(
    'stop',
    'stop-1',
    '7d',
    async (url) => {
      requestUrl = url
      return new Response(JSON.stringify(fixture), {
        headers: { 'content-type': 'application/json' },
      })
    },
  )
  assert.match(requestUrl, /kind=stop/)
  assert.match(requestUrl, /id=stop-1/)
  assert.equal(result.coverage.sampleCount, 7)

  await assert.rejects(
    fetchHistorySnapshot('bus', 'vehicle:bus-1', '24h', async () =>
      new Response('', { status: 503 }),
    ),
    /HTTP 503/,
  )
})
