export interface DelayRiskInput {
  baselineSpeedSampleCount: number
  baselineAverageSpeedMps?: number | null
  baselineDelaySampleCount: number
  baselineAverageDelaySeconds?: number | null
  currentSpeedsMps: number[]
  currentDelaySeconds: number[]
  activeAlerts: Array<{ header?: string; description?: string; cause?: string; effect?: string }>
}

export function assessDelayRisk(input: DelayRiskInput) {
  const baselineSpeedSampleCount = nonNegativeCount(input.baselineSpeedSampleCount)
  const baselineDelaySampleCount = nonNegativeCount(input.baselineDelaySampleCount)
  const baselineSampleCount = Math.max(baselineSpeedSampleCount, baselineDelaySampleCount)
  const speeds = finiteValues(input.currentSpeedsMps).filter((speed) => speed >= 0)
  const delays = finiteValues(input.currentDelaySeconds)
  const currentAverageSpeedMps = average(speeds)
  const currentMedianDelaySeconds = median(delays)
  const evidence: Array<{
    kind: string
    direction: 'supporting' | 'counter'
    summary: string
    sampleCount?: number
  }> = []
  let score = 0

  if (delays.length > 0) {
    const baselineDelay = finiteValue(input.baselineAverageDelaySeconds)
    if (
      currentMedianDelaySeconds !== undefined &&
      currentMedianDelaySeconds >= 180 &&
      (baselineDelay === undefined || currentMedianDelaySeconds - baselineDelay >= 60)
    ) {
      score += 2
      evidence.push({
        kind: 'schedule-deviation',
        direction: 'supporting',
        summary: `Median reported delay is ${Math.round(currentMedianDelaySeconds)} seconds${
          baselineDelay === undefined
            ? ''
            : ` versus a ${Math.round(baselineDelay)}-second historical average`
        }`,
        sampleCount: delays.length,
      })
    } else if (
      currentMedianDelaySeconds !== undefined &&
      currentMedianDelaySeconds >= 60 &&
      (baselineDelay === undefined || currentMedianDelaySeconds - baselineDelay >= 30)
    ) {
      score += 1
      evidence.push({
        kind: 'schedule-deviation',
        direction: 'supporting',
        summary: `Median reported delay is ${Math.round(currentMedianDelaySeconds)} seconds${
          baselineDelay === undefined
            ? ''
            : ` versus a ${Math.round(baselineDelay)}-second historical average`
        }`,
        sampleCount: delays.length,
      })
    } else if (
      currentMedianDelaySeconds !== undefined &&
      currentMedianDelaySeconds < 60 &&
      baselineDelay !== undefined &&
      baselineDelay >= 60
    ) {
      evidence.push({
        kind: 'schedule-deviation',
        direction: 'counter',
        summary: `Current median delay is ${Math.round(currentMedianDelaySeconds)} seconds versus a ${Math.round(baselineDelay)}-second historical average`,
        sampleCount: delays.length,
      })
    }
  }

  if (
    currentAverageSpeedMps !== undefined &&
    finiteValue(input.baselineAverageSpeedMps) !== undefined &&
    baselineSpeedSampleCount >= 10
  ) {
    const baselineSpeed = finiteValue(input.baselineAverageSpeedMps)!
    if (baselineSpeed > 0 && currentAverageSpeedMps <= baselineSpeed * 0.5) {
      score += 2
      evidence.push({
        kind: 'movement',
        direction: 'supporting',
        summary: `Observed average speed is ${currentAverageSpeedMps.toFixed(1)} m/s versus a ${baselineSpeed.toFixed(1)} m/s comparable baseline`,
        sampleCount: speeds.length,
      })
    } else if (baselineSpeed > 0 && currentAverageSpeedMps <= baselineSpeed * 0.75) {
      score += 1
      evidence.push({
        kind: 'movement',
        direction: 'supporting',
        summary: `Observed average speed is ${currentAverageSpeedMps.toFixed(1)} m/s versus a ${baselineSpeed.toFixed(1)} m/s comparable baseline`,
        sampleCount: speeds.length,
      })
    } else if (baselineSpeed > 0 && currentAverageSpeedMps > baselineSpeed * 1.15) {
      evidence.push({
        kind: 'movement',
        direction: 'counter',
        summary: `Observed average speed is ${currentAverageSpeedMps.toFixed(1)} m/s versus a ${baselineSpeed.toFixed(1)} m/s comparable baseline`,
        sampleCount: speeds.length,
      })
    }
  }

  for (const alert of input.activeAlerts) {
    const detail = alert.header?.trim() || alert.description?.trim()
    evidence.push({
      kind: 'service-alert',
      direction: 'supporting',
      summary: detail ? `Reported service alert: ${detail}` : 'A matching service alert is active',
    })
  }
  if (input.activeAlerts.length > 0) score += 1

  const currentSampleCount = speeds.length + delays.length
  const conflictingSignals = evidence.some((item) => item.direction === 'counter')
  const insufficientHistory = baselineSampleCount < 10
  const noCurrentEvidence = currentSampleCount === 0 && input.activeAlerts.length === 0
  const risk =
    insufficientHistory || noCurrentEvidence
      ? 'unknown'
      : score >= 3
        ? 'high'
        : score >= 1
          ? 'moderate'
          : 'low'
  const confidence =
    risk === 'unknown'
      ? 'low'
      : baselineSampleCount >= 30 &&
          currentSampleCount >= 5 &&
          evidence.filter((item) => item.direction === 'supporting').length >= 2 &&
          !conflictingSignals
        ? 'high'
        : baselineSampleCount >= 10 && currentSampleCount >= 1 && !conflictingSignals
          ? 'medium'
          : 'low'

  return {
    risk,
    confidence,
    evidence,
    conflictingSignals,
    sampleCoverage: {
      baselineSpeedSamples: baselineSpeedSampleCount,
      baselineDelaySamples: baselineDelaySampleCount,
      currentSpeedSamples: speeds.length,
      currentDelaySamples: delays.length,
    },
    explanation:
      risk === 'unknown'
        ? insufficientHistory
          ? 'Insufficient comparable history for a reliable estimate.'
          : 'No recent delay or movement evidence is available.'
        : 'Signals are observational associations, not proof of a delay cause.',
  }
}

function finiteValues(values: number[]) {
  return values.filter(Number.isFinite)
}

function finiteValue(value: number | null | undefined) {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : undefined
}

function nonNegativeCount(value: number) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

function average(values: number[]) {
  if (values.length === 0) return undefined
  return values.reduce((total, value) => total + value, 0) / values.length
}

function median(values: number[]) {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle]
}
