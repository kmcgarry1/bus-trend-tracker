<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import CorkMap from './components/CorkMap.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import {
  fetchCurrentSnapshot,
  type CurrentSnapshot,
  type FeedFreshness,
} from './lib/current-data'

const snapshot = ref<CurrentSnapshot>()
const loading = ref(true)
const loadError = ref('')
const routeFilter = ref('')
const selectedStopId = ref<string | null>(null)
const selectedVehicleKey = ref<string | null>(null)
let refreshTimer: number | undefined
let requestInFlight = false

const visibleVehicles = computed(() => {
  const vehicles = snapshot.value?.vehicles ?? []
  return vehicles.filter((vehicle) => {
    if (routeFilter.value && vehicle.routeId !== routeFilter.value) return false
    if (selectedStopId.value && vehicle.currentStopId !== selectedStopId.value) return false
    return true
  })
})

const selectedStop = computed(
  () => snapshot.value?.stops.find((stop) => stop.stopId === selectedStopId.value),
)
const selectedVehicle = computed(
  () =>
    snapshot.value?.vehicles.find((vehicle) => vehicle.vehicleKey === selectedVehicleKey.value),
)
const selectedStopVehicles = computed(() =>
  selectedStop.value
    ? snapshot.value?.vehicles.filter((vehicle) => vehicle.currentStopId === selectedStop.value?.stopId) ?? []
    : [],
)
const freshness = computed<FeedFreshness>(() => {
  if (!snapshot.value) return 'unavailable'
  if (loadError.value && snapshot.value.freshness === 'fresh') return 'stale'
  return snapshot.value.freshness
})
const statusLabel = computed(() => {
  if (loading.value && !snapshot.value) return 'Connecting'
  if (freshness.value === 'fresh') return 'Live data'
  if (freshness.value === 'stale') return 'Data may be stale'
  return 'Data unavailable'
})
const updateTime = computed(() => {
  const timestamp = snapshot.value?.lastCollection.completedAt
  if (!timestamp) return 'No successful collection yet'
  return new Intl.DateTimeFormat('en-IE', {
    timeZone: 'Europe/Dublin',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestamp))
})

async function refreshSnapshot() {
  if (requestInFlight) return
  requestInFlight = true
  loading.value = true
  try {
    snapshot.value = await fetchCurrentSnapshot()
    loadError.value = ''
  } catch (error) {
    loadError.value =
      error instanceof Error ? error.message : 'Current Cork transit data could not be loaded'
  } finally {
    loading.value = false
    requestInFlight = false
  }
}

function selectStop(stopId: string) {
  if (!stopId) {
    selectedStopId.value = null
    selectedVehicleKey.value = null
    return
  }
  selectedStopId.value = stopId
  selectedVehicleKey.value = null
}

function selectVehicle(vehicleKey: string) {
  selectedVehicleKey.value = vehicleKey
  selectedStopId.value = null
}

function clearSelection() {
  selectedStopId.value = null
  selectedVehicleKey.value = null
}

function routeName(routeId: string | null) {
  if (!routeId) return 'Route not reported'
  const route = snapshot.value?.routes.find((item) => item.routeId === routeId)
  return route?.shortName ? `Route ${route.shortName}` : `Route ${routeId}`
}

onMounted(() => {
  void refreshSnapshot()
  refreshTimer = window.setInterval(() => void refreshSnapshot(), 60_000)
})

onBeforeUnmount(() => {
  if (refreshTimer !== undefined) window.clearInterval(refreshTimer)
})
</script>

<template>
  <main class="dashboard-shell">
    <header class="topbar">
      <a class="brand" href="/" aria-label="Cork Bus Tracker home">
        <span class="brand-mark">C</span>
        <span class="brand-name">Cork<span>Transit</span></span>
      </a>
      <div class="topbar-right">
        <span class="area-pill"><span class="area-dot"></span> CORK CITY</span>
        <button class="refresh-button" type="button" :disabled="loading" @click="refreshSnapshot">
          <span class="refresh-icon" :class="{ spinning: loading }" aria-hidden="true"></span>
          {{ loading ? 'Refreshing' : 'Refresh' }}
        </button>
      </div>
    </header>

    <section class="page-heading">
      <div>
        <p class="eyebrow">TRANSPORT FOR IRELAND / REAL-TIME NETWORK</p>
        <h1>Cork bus pulse</h1>
        <p class="heading-copy">A live view of buses moving across Cork City.</p>
      </div>
      <div class="live-status" :class="`status-${freshness}`" role="status" aria-live="polite">
        <span class="status-indicator"></span>
        <span>
          <strong>{{ statusLabel }}</strong>
          <small>Updated {{ updateTime }}</small>
        </span>
      </div>
    </section>

    <div v-if="loadError" class="error-banner" role="alert">
      <strong>We couldn't refresh the live snapshot.</strong>
      <span>{{ loadError }}</span>
    </div>

    <section class="metric-row" aria-label="Current network summary">
      <article class="metric-card">
        <span class="metric-label">BUSES IN VIEW</span>
        <strong>{{ visibleVehicles.length }}</strong>
        <span class="metric-note">Cork-area positions</span>
      </article>
      <article class="metric-card">
        <span class="metric-label">ACTIVE ROUTES</span>
        <strong>{{ snapshot?.routes.length ?? '—' }}</strong>
        <span class="metric-note">Routes with Cork stops</span>
      </article>
      <article class="metric-card metric-alert">
        <span class="metric-label">SERVICE ALERTS</span>
        <strong>{{ snapshot?.alerts.length ?? '—' }}</strong>
        <span class="metric-note">Current matching notices</span>
      </article>
    </section>

    <section class="workspace-grid">
      <article class="map-panel">
        <div class="panel-heading map-heading">
          <div>
            <p class="eyebrow">LIVE MAP</p>
            <h2>Cork City network</h2>
          </div>
          <span class="map-count">{{ visibleVehicles.length }} buses shown</span>
        </div>
        <div class="map-frame">
          <CorkMap
            :vehicles="visibleVehicles"
            :stops="snapshot?.stops ?? []"
            :selected-stop-id="selectedStopId"
            @select-stop="selectStop"
            @select-vehicle="selectVehicle"
          />
          <div v-if="!snapshot && loading" class="map-overlay">
            <span class="loader-dot"></span>
            Loading Cork network...
          </div>
          <div v-else-if="snapshot && visibleVehicles.length === 0" class="map-overlay map-empty">
            <strong>No buses in this view</strong>
            <span>Try another route or clear the selected stop.</span>
          </div>
        </div>
        <div class="map-footnote">
          <span>Positions are filtered to the Cork service area.</span>
          <span>Map tiles © OpenStreetMap contributors</span>
        </div>
      </article>

      <aside class="side-panel">
        <section class="filter-card">
          <div class="panel-heading compact-heading">
            <div>
              <p class="eyebrow">EXPLORE</p>
              <h2>Find a bus or stop</h2>
            </div>
            <button v-if="selectedStopId || selectedVehicleKey" class="text-button" @click="clearSelection">
              Clear
            </button>
          </div>

          <label class="field-label" for="route-filter">Bus route</label>
          <select id="route-filter" v-model="routeFilter" class="select-field">
            <option value="">All Cork routes</option>
            <option v-for="route in snapshot?.routes ?? []" :key="route.routeId" :value="route.routeId">
              {{ route.shortName ? `Route ${route.shortName}` : route.routeId }}
              <template v-if="route.longName"> / {{ route.longName }}</template>
            </option>
          </select>

          <label class="field-label" for="stop-filter">Bus stop</label>
          <select
            id="stop-filter"
            class="select-field"
            :value="selectedStopId ?? ''"
            @change="selectStop(($event.target as HTMLSelectElement).value)"
          >
            <option value="">All Cork stops</option>
            <option v-for="stop in snapshot?.stops ?? []" :key="stop.stopId" :value="stop.stopId">
              {{ stop.name || stop.stopId }}
            </option>
          </select>
        </section>

        <section class="detail-card">
          <template v-if="selectedVehicle">
            <div class="detail-title">
              <span class="detail-symbol bus-symbol"></span>
              <div>
                <p class="eyebrow">SELECTED BUS</p>
                <h2>{{ selectedVehicle.vehicleId || selectedVehicle.vehicleKey }}</h2>
              </div>
            </div>
            <dl class="detail-list">
              <div><dt>Route</dt><dd>{{ routeName(selectedVehicle.routeId) }}</dd></div>
              <div><dt>Next reported stop</dt><dd>{{ selectedVehicle.currentStopName || 'Not reported' }}</dd></div>
              <div><dt>Speed</dt><dd>{{ selectedVehicle.speedMps == null ? '-' : `${(selectedVehicle.speedMps * 3.6).toFixed(0)} km/h` }}</dd></div>
              <div><dt>Observation</dt><dd>{{ selectedVehicle.freshness }}</dd></div>
            </dl>
          </template>
          <template v-else-if="selectedStop">
            <div class="detail-title">
              <span class="detail-symbol stop-symbol"></span>
              <div>
                <p class="eyebrow">SELECTED STOP</p>
                <h2>{{ selectedStop.name || selectedStop.stopId }}</h2>
              </div>
            </div>
            <p class="stop-id">Stop code {{ selectedStop.stopId }}</p>
            <div class="stop-activity">
              <strong>{{ selectedStopVehicles.length }}</strong>
              <span>live bus{{ selectedStopVehicles.length === 1 ? '' : 'es' }} reporting at this stop</span>
            </div>
            <ul v-if="selectedStopVehicles.length" class="bus-list">
              <li v-for="vehicle in selectedStopVehicles" :key="vehicle.vehicleKey">
                <button class="bus-list-button" @click="selectVehicle(vehicle.vehicleKey)">
                  <span>{{ vehicle.vehicleId || vehicle.vehicleKey }}</span>
                  <small>{{ routeName(vehicle.routeId) }}</small>
                </button>
              </li>
            </ul>
            <p v-else class="muted-copy">No live bus position is currently reported at this stop.</p>
          </template>
          <div v-else class="selection-empty">
            <span class="detail-symbol explore-symbol"></span>
            <h2>Choose a route, stop, or bus</h2>
            <p>Select a point on the map or use the filters to inspect current activity.</p>
          </div>
        </section>

        <section class="alerts-card">
          <div class="panel-heading compact-heading">
            <div>
              <p class="eyebrow">SERVICE STATUS</p>
              <h2>Current alerts</h2>
            </div>
            <span class="alert-count">{{ snapshot?.alerts.length ?? 0 }}</span>
          </div>
          <ul v-if="snapshot?.alerts.length" class="alert-list">
            <li v-for="alert in snapshot.alerts.slice(0, 4)" :key="alert.id">
              <span class="alert-marker"></span>
              <div>
                <strong>{{ alert.header || alert.effect || 'Service notice' }}</strong>
                <p>{{ alert.description || 'A TFI service notice is active for this area.' }}</p>
              </div>
            </li>
          </ul>
          <p v-else-if="snapshot" class="muted-copy">No active matching service alerts.</p>
          <p v-else class="muted-copy">Alert status is unavailable until the data feed responds.</p>
        </section>
      </aside>
    </section>

    <HistoryPanel
      v-if="selectedVehicle"
      :key="`bus:${selectedVehicle.vehicleKey}`"
      kind="bus"
      :id="selectedVehicle.vehicleKey"
      :label="selectedVehicle.vehicleId || selectedVehicle.vehicleKey"
    />
    <HistoryPanel
      v-else-if="selectedStop"
      :key="`stop:${selectedStop.stopId}`"
      kind="stop"
      :id="selectedStop.stopId"
      :label="selectedStop.name || selectedStop.stopId"
    />
    <section v-else class="history-prompt">
      <span class="history-prompt-mark"></span>
      <div>
        <strong>Explore a bus or stop to see its trend</strong>
        <p>Historical points include their time range and sample coverage.</p>
      </div>
    </section>

    <footer class="page-footer">
      <span>TFI / NTA real-time feeds | Cork City scope</span>
      <span>Historical delay patterns are estimates, not confirmed causes.</span>
    </footer>
  </main>
</template>
