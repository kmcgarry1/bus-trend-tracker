import type { FeedFreshness } from './current-data'

export type HistoryKind = 'bus' | 'stop'
export type HistoryRange = '24h' | '7d' | '30d' | '1y'

export interface HistoryPoint {
  timestamp: string | null
  granularity: '5-minute' | 'daily'
  routeId: string | null
  sampleCount: number
  speedMps: number | null
  averageDelaySeconds: number | null
  p90DelaySeconds: number | null
}

export interface HistorySnapshot {
  entity: { kind: HistoryKind; id: string }
  range: HistoryRange
  from: string
  to: string
  freshness: FeedFreshness
  coverage: { pointCount: number; sampleCount: number; truncated: boolean }
  points: HistoryPoint[]
}

export async function fetchHistorySnapshot(
  kind: HistoryKind,
  id: string,
  range: HistoryRange,
  fetchImpl: typeof fetch = fetch,
) {
  const parameters = new URLSearchParams({ kind, id, range })
  const response = await fetchImpl(`/api/history?${parameters.toString()}`, {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`Transit history request failed (HTTP ${response.status})`)
  }

  const payload: unknown = await response.json()
  if (!isHistorySnapshot(payload, kind, id, range)) {
    throw new TypeError('Transit history response has an invalid shape')
  }
  return payload
}

function isHistorySnapshot(
  value: unknown,
  kind: HistoryKind,
  id: string,
  range: HistoryRange,
): value is HistorySnapshot {
  if (!isRecord(value) || !isRecord(value.entity) || !isRecord(value.coverage)) return false
  return (
    value.entity.kind === kind &&
    value.entity.id === id &&
    value.range === range &&
    isFreshness(value.freshness) &&
    typeof value.from === 'string' &&
    typeof value.to === 'string' &&
    Number.isSafeInteger(value.coverage.pointCount) &&
    Number.isSafeInteger(value.coverage.sampleCount) &&
    typeof value.coverage.truncated === 'boolean' &&
    Array.isArray(value.points) &&
    value.points.every(isHistoryPoint)
  )
}

function isHistoryPoint(value: unknown): value is HistoryPoint {
  return (
    isRecord(value) &&
    (value.timestamp === null ||
      (typeof value.timestamp === 'string' && Number.isFinite(Date.parse(value.timestamp)))) &&
    (value.granularity === '5-minute' || value.granularity === 'daily') &&
    Number.isSafeInteger(value.sampleCount) &&
    (value.speedMps === null || typeof value.speedMps === 'number') &&
    (value.averageDelaySeconds === null || typeof value.averageDelaySeconds === 'number') &&
    (value.p90DelaySeconds === null || typeof value.p90DelaySeconds === 'number')
  )
}

function isFreshness(value: unknown): value is FeedFreshness {
  return value === 'fresh' || value === 'stale' || value === 'unavailable'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
