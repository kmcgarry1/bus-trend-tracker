export type FeedFreshness = 'fresh' | 'stale' | 'unavailable'

const staleAfterMs = 10 * 60 * 1000
const allowedClockSkewMs = 60 * 1000

export function getFeedFreshness(
  observedAt: string | null | undefined,
  nowMs = Date.now(),
): FeedFreshness {
  if (!observedAt?.trim()) return 'unavailable'

  const observedAtMs = Date.parse(observedAt)
  if (!Number.isFinite(observedAtMs)) return 'unavailable'

  const ageMs = nowMs - observedAtMs
  if (ageMs < -allowedClockSkewMs || ageMs > staleAfterMs) return 'stale'

  return 'fresh'
}
