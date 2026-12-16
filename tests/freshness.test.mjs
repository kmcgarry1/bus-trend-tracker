import assert from 'node:assert/strict'
import test from 'node:test'
import { getFeedFreshness } from '../src/lib/freshness.ts'

const now = Date.parse('2026-12-16T17:00:00.000Z')

test('marks observations within the freshness window as fresh', () => {
  assert.equal(getFeedFreshness('2026-12-16T16:50:00.000Z', now), 'fresh')
})

test('marks old and implausibly future observations as stale', () => {
  assert.equal(getFeedFreshness('2026-12-16T16:49:59.999Z', now), 'stale')
  assert.equal(getFeedFreshness('2026-12-16T17:02:00.000Z', now), 'stale')
})

test('marks absent or invalid timestamps as unavailable', () => {
  assert.equal(getFeedFreshness(null, now), 'unavailable')
  assert.equal(getFeedFreshness('not-a-timestamp', now), 'unavailable')
})
