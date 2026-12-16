import type { HistoryKind, HistorySnapshot } from './history-data'

const chartWidth = 720
const chartHeight = 210
const padding = { left: 36, right: 20, top: 18, bottom: 30 }

export function createHistoryChartModel(history: HistorySnapshot, kind: HistoryKind) {
  const hasDelayData = history.points.some(
    (point) =>
      point.averageDelaySeconds !== null && Number.isFinite(point.averageDelaySeconds),
  )
  const metric = hasDelayData
    ? 'delay'
    : kind === 'bus' &&
        history.points.some((point) => point.speedMps !== null && Number.isFinite(point.speedMps))
      ? 'speed'
      : null
  const metricLabel =
    metric === 'delay'
      ? 'Reported schedule deviation'
      : metric === 'speed'
        ? 'Observed vehicle speed'
        : 'Reported delay'
  const unit = metric === 'speed' ? 'km/h' : 'min'

  const values = history.points.flatMap((point) => {
    const timestamp = point.timestamp ? Date.parse(point.timestamp) : Number.NaN
    const sourceValue =
      metric === 'delay'
        ? point.averageDelaySeconds
        : metric === 'speed'
          ? point.speedMps
          : null
    if (sourceValue === null || sourceValue === undefined || !Number.isFinite(sourceValue)) {
      return []
    }
    return [
      {
        timestamp,
        value: metric === 'speed' ? sourceValue * 3.6 : sourceValue / 60,
        sampleCount: point.sampleCount,
        granularity: point.granularity,
      },
    ]
  })
    .filter((point) => Number.isFinite(point.timestamp))
    .sort((left, right) => left.timestamp - right.timestamp)

  if (metric === null || values.length === 0) {
    return {
      empty: true,
      metric,
      metricLabel,
      unit,
      points: [],
      path: '',
      minLabel: '',
      maxLabel: '',
      sampleCount: 0,
      sparse: true,
      explanation:
        kind === 'bus'
          ? 'No speed or schedule-deviation samples are available for this bus and period.'
          : 'No reported stop-delay samples are available for this period.',
    }
  }

  const plotWidth = chartWidth - padding.left - padding.right
  const plotHeight = chartHeight - padding.top - padding.bottom
  const firstTime = values[0].timestamp
  const lastTime = values[values.length - 1].timestamp
  const minValue = Math.min(0, ...values.map((point) => point.value))
  const rawMax = Math.max(0, ...values.map((point) => point.value))
  const maxValue = rawMax === minValue ? minValue + 1 : rawMax
  const timeRange = lastTime - firstTime
  const points = values.map((point, index) => {
    const x =
      timeRange === 0
        ? padding.left + plotWidth / 2
        : padding.left + ((point.timestamp - firstTime) / timeRange) * plotWidth
    const y = padding.top + ((maxValue - point.value) / (maxValue - minValue)) * plotHeight
    return {
      ...point,
      x,
      y,
      label: `${point.value.toFixed(1)} ${unit}`,
      key: `${point.timestamp}-${index}`,
    }
  })
  const sampleCount = values.reduce((total, point) => total + point.sampleCount, 0)

  return {
    empty: false,
    metric,
    metricLabel,
    unit,
    points,
    path: points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`).join(' '),
    minLabel: `${minValue.toFixed(1)} ${unit}`,
    maxLabel: `${maxValue.toFixed(1)} ${unit}`,
    sampleCount,
    sparse: sampleCount < 5 || points.length < 3,
    explanation:
      metric === 'delay'
        ? 'Reported schedule deviation is a feed observation, not a confirmed cause.'
        : 'Speed is observed movement, not an arrival-time prediction.',
  }
}
