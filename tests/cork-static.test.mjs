import assert from 'node:assert/strict'
import test from 'node:test'
import AdmZip from 'adm-zip'
import {
  createCorkStaticSubset,
  refreshCorkStaticSubset,
} from '../server/nta/cork-static.ts'

function staticArchive() {
  const zip = new AdmZip()
  zip.addFile(
    'feeds/stops.txt',
    Buffer.from(
      [
        'stop_id,stop_name,stop_lat,stop_lon',
        'cork-1,Patrick Street,51.898,-8.47',
        'cork-2,Grand Parade,51.897,-8.48',
        'outside,Other City,52.65,-8.63',
      ].join('\n'),
    ),
  )
  zip.addFile(
    'feeds/routes.txt',
    Buffer.from(
      [
        'route_id,agency_id,route_short_name,route_long_name,route_type',
        '215,agency,215,Cork Route,3',
        'outside-route,agency,X1,Outside Route,3',
        'rail-route,agency,1,Rail Route,2',
      ].join('\n'),
    ),
  )
  zip.addFile(
    'feeds/trips.txt',
    Buffer.from(
      [
        'route_id,service_id,trip_id,trip_headsign,direction_id',
        '215,weekday,cork-trip,City Centre,0',
        'outside-route,weekday,outside-trip,Elsewhere,0',
        'rail-route,weekday,rail-trip,Station,0',
      ].join('\n'),
    ),
  )
  zip.addFile(
    'feeds/stop_times.txt',
    Buffer.from(
      [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        'cork-trip,24:10:00,24:10:30,cork-1,1',
        'cork-trip,24:20:00,24:20:30,cork-2,2',
        'outside-trip,08:00:00,08:00:30,outside,1',
        'rail-trip,08:00:00,08:00:30,cork-1,1',
      ].join('\n'),
    ),
  )
  return zip.toBuffer()
}

test('builds a bus-only static subset for Cork stops and schedules', async () => {
  const subset = await createCorkStaticSubset(
    staticArchive(),
    'https://feed.test/static.zip',
    '2026-12-16T17:00:00.000Z',
  )

  assert.deepEqual(subset.routes.map((route) => route.routeId), ['215'])
  assert.deepEqual(subset.trips.map((trip) => trip.tripId), ['cork-trip'])
  assert.deepEqual(subset.stops.map((stop) => stop.stopId), ['cork-1', 'cork-2'])
  assert.deepEqual(
    subset.stopTimes.map((stopTime) => [stopTime.stopId, stopTime.arrivalSeconds]),
    [
      ['cork-1', 87_000],
      ['cork-2', 87_600],
    ],
  )
})

test('does not publish an invalid refresh, preserving the previous valid subset', async () => {
  const previous = { version: 'previous-valid-subset' }
  let published = previous
  let publishCalls = 0
  const invalidZip = new AdmZip().toBuffer()

  await assert.rejects(
    refreshCorkStaticSubset(
      async () => ({
        buffer: invalidZip,
        sourceUrl: 'https://feed.test/invalid.zip',
      }),
      async (candidate) => {
        publishCalls += 1
        published = candidate
      },
    ),
    /missing stops\.txt/,
  )

  assert.equal(publishCalls, 0)
  assert.equal(published, previous)
})
