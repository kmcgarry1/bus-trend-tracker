<script setup lang="ts">
import type { Map as MapLibreMap } from 'maplibre-gl'
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CurrentStop, CurrentVehicle } from '../lib/current-data'

const props = defineProps<{
  vehicles: CurrentVehicle[]
  stops: CurrentStop[]
  selectedStopId: string | null
}>()

const emit = defineEmits<{
  selectStop: [stopId: string]
  selectVehicle: [vehicleKey: string]
}>()

const container = ref<HTMLDivElement | null>(null)
const mapError = ref('')
let map: MapLibreMap | undefined
let geoJSONSourceClass: typeof import('maplibre-gl').GeoJSONSource | undefined
let loaded = false
let disposed = false

const emptyCollection = () => ({ type: 'FeatureCollection' as const, features: [] })

function vehicleFeatures() {
  return {
    type: 'FeatureCollection' as const,
    features: props.vehicles.map((vehicle) => ({
      type: 'Feature' as const,
      geometry: {
        type: 'Point' as const,
        coordinates: [vehicle.longitude, vehicle.latitude] as [number, number],
      },
      properties: {
        id: vehicle.vehicleKey,
        label: vehicle.vehicleId || vehicle.vehicleKey,
      },
    })),
  }
}

function stopFeatures() {
  return {
    type: 'FeatureCollection' as const,
    features: props.stops.map((stop) => ({
      type: 'Feature' as const,
      geometry: {
        type: 'Point' as const,
        coordinates: [stop.longitude, stop.latitude] as [number, number],
      },
      properties: {
        id: stop.stopId,
        label: stop.name || stop.stopId,
        selected: stop.stopId === props.selectedStopId,
      },
    })),
  }
}

function updateMapData() {
  if (!loaded || !map) return
  const vehicleSource = map.getSource('cork-vehicles')
  if (geoJSONSourceClass && vehicleSource instanceof geoJSONSourceClass) {
    vehicleSource.setData(vehicleFeatures())
  }
  const stopSource = map.getSource('cork-stops')
  if (geoJSONSourceClass && stopSource instanceof geoJSONSourceClass) {
    stopSource.setData(stopFeatures())
  }
}

onMounted(async () => {
  let maplibre: typeof import('maplibre-gl')
  try {
    maplibre = await import('maplibre-gl')
  } catch (error) {
    mapError.value = 'The map could not be loaded. Bus data remains available in the lists.'
    console.error(
      'MapLibre could not be loaded:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return
  }
  if (disposed) return
  geoJSONSourceClass = maplibre.GeoJSONSource
  maplibre.setWorkerUrl(mapWorkerUrl)
  if (!container.value) return
  map = new maplibre.Map({
    container: container.value,
    style: {
      version: 8,
      sources: {
        openstreetmap: {
          type: 'raster',
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          attribution: '&copy; OpenStreetMap contributors',
          maxzoom: 19,
        },
      },
      layers: [{ id: 'openstreetmap-tiles', type: 'raster', source: 'openstreetmap' }],
    },
    center: [-8.47, 51.9],
    zoom: 12,
    minZoom: 10,
    maxZoom: 17,
  })

  map.addControl(new maplibre.NavigationControl({ showCompass: false }), 'top-right')
  map.on('load', () => {
    if (!map) return
    map.addSource('cork-stops', { type: 'geojson', data: emptyCollection() })
    map.addLayer({
      id: 'cork-stop-points',
      type: 'circle',
      source: 'cork-stops',
      paint: {
        'circle-radius': ['case', ['get', 'selected'], 7, 4],
        'circle-color': ['case', ['get', 'selected'], '#d5683b', '#f7fbf8'],
        'circle-stroke-color': '#17665b',
        'circle-stroke-width': 2,
      },
    })
    map.addSource('cork-vehicles', { type: 'geojson', data: emptyCollection() })
    map.addLayer({
      id: 'cork-vehicle-points',
      type: 'circle',
      source: 'cork-vehicles',
      paint: {
        'circle-radius': 7,
        'circle-color': '#17665b',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    })
    map.on('click', 'cork-stop-points', (event) => {
      const stopId = event.features?.[0]?.properties?.id
      if (typeof stopId === 'string') emit('selectStop', stopId)
    })
    map.on('click', 'cork-vehicle-points', (event) => {
      const vehicleKey = event.features?.[0]?.properties?.id
      if (typeof vehicleKey === 'string') emit('selectVehicle', vehicleKey)
    })
    map.on('mouseenter', 'cork-stop-points', () => {
      if (map) map.getCanvas().style.cursor = 'pointer'
    })
    map.on('mouseleave', 'cork-stop-points', () => {
      if (map) map.getCanvas().style.cursor = ''
    })
    map.on('mouseenter', 'cork-vehicle-points', () => {
      if (map) map.getCanvas().style.cursor = 'pointer'
    })
    map.on('mouseleave', 'cork-vehicle-points', () => {
      if (map) map.getCanvas().style.cursor = ''
    })
    loaded = true
    updateMapData()
  })
})

watch(
  () => [props.vehicles, props.stops, props.selectedStopId],
  updateMapData,
  { deep: true },
)

onBeforeUnmount(() => {
  disposed = true
  map?.remove()
  map = undefined
  loaded = false
})
</script>

<template>
  <div ref="container" class="cork-map" role="application" aria-label="Map of Cork bus activity">
    <div v-if="mapError" class="map-load-error">{{ mapError }}</div>
    <div class="map-key">
      <span><i class="key-bus"></i> Live bus</span>
      <span><i class="key-stop"></i> Cork stop</span>
    </div>
  </div>
</template>
