<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { createHistoryChartModel } from '../lib/history-chart'
import {
  fetchHistorySnapshot,
  type HistoryKind,
  type HistoryRange,
  type HistorySnapshot,
} from '../lib/history-data'

const props = defineProps<{
  kind: HistoryKind
  id: string
  label: string
}>()

const selectedRange = ref<HistoryRange>('7d')
const history = ref<HistorySnapshot>()
const loading = ref(false)
const errorMessage = ref('')
let activeRequest: AbortController | undefined

const chart = computed(() =>
  history.value ? createHistoryChartModel(history.value, props.kind) : undefined,
)

watch(
  () => [props.kind, props.id, selectedRange.value] as const,
  async ([kind, id, range]) => {
    activeRequest?.abort()
    const controller = new AbortController()
    activeRequest = controller
    loading.value = true
    errorMessage.value = ''
    try {
      history.value = await fetchHistorySnapshot(kind, id, range, (input, init) =>
        fetch(input, { ...init, signal: controller.signal }),
      )
    } catch (error) {
      if (controller.signal.aborted) return
      errorMessage.value =
        error instanceof Error ? error.message : 'Transit history could not be loaded'
      history.value = undefined
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => activeRequest?.abort())
</script>

<template>
  <section class="history-panel" aria-live="polite">
    <div class="history-heading">
      <div>
        <p class="eyebrow">HISTORICAL PERFORMANCE</p>
        <h2>{{ label }}</h2>
        <p class="history-subtitle">{{ kind === 'bus' ? 'Bus-level trend' : 'Stop-level trend' }}</p>
      </div>
      <label class="range-control">
        <span>TIME RANGE</span>
        <select v-model="selectedRange" aria-label="History time range">
          <option value="24h">Last 24 hours</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
          <option value="1y">Last year</option>
        </select>
      </label>
    </div>

    <div v-if="loading" class="history-state">
      <span class="loader-dot"></span>
      Loading historical samples...
    </div>
    <div v-else-if="errorMessage" class="history-state history-error" role="alert">
      {{ errorMessage }}
    </div>
    <template v-else-if="history && chart">
      <div class="history-summary">
        <div>
          <span class="history-metric">{{ chart.metricLabel }}</span>
          <span class="freshness-tag" :class="`status-${history.freshness}`">
            {{ history.freshness }} data
          </span>
        </div>
        <div class="coverage-summary">
          <strong>{{ chart.sampleCount.toLocaleString() }}</strong>
          <span>samples / {{ chart.points.length }} plotted points</span>
        </div>
      </div>

      <div v-if="chart.empty" class="history-empty">
        <span class="empty-chart-icon"></span>
        <strong>No history for this period</strong>
        <span>{{ chart.explanation }}</span>
      </div>
      <div v-else class="chart-wrap">
        <div class="axis-labels" aria-hidden="true">
          <span>{{ chart.maxLabel }}</span>
          <span>{{ chart.minLabel }}</span>
        </div>
        <svg
          class="trend-chart"
          viewBox="0 0 720 210"
          role="img"
          :aria-label="`${chart.metricLabel} trend for ${label}`"
        >
          <line x1="36" y1="18" x2="700" y2="18" class="chart-grid-line" />
          <line x1="36" y1="99" x2="700" y2="99" class="chart-grid-line" />
          <line x1="36" y1="180" x2="700" y2="180" class="chart-grid-line" />
          <path :d="chart.path" class="chart-line" />
          <circle
            v-for="point in chart.points"
            :key="point.key"
            :cx="point.x"
            :cy="point.y"
            r="3.5"
            class="chart-point"
          >
            <title>{{ point.label }} / {{ new Date(point.timestamp).toLocaleString('en-IE', { timeZone: 'Europe/Dublin' }) }}</title>
          </circle>
        </svg>
        <div class="chart-x-labels">
          <span>{{ new Date(history.from).toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin' }) }}</span>
          <span>{{ new Date(history.to).toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin' }) }}</span>
        </div>
      </div>

      <div class="history-foot">
        <p :class="{ 'sparse-note': chart.sparse }">
          {{ chart.sparse ? 'Sparse coverage: compare cautiously. ' : '' }}{{ chart.explanation }}
        </p>
        <span v-if="history.coverage.truncated">Showing the most recent 1,000 points.</span>
      </div>
    </template>
  </section>
</template>
