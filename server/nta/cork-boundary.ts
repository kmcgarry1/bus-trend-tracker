export const corkServiceBounds = Object.freeze({
  west: -8.62,
  south: 51.82,
  east: -8.33,
  north: 51.98,
})

export function isInsideCorkServiceArea(longitude: number, latitude: number) {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= corkServiceBounds.west &&
    longitude <= corkServiceBounds.east &&
    latitude >= corkServiceBounds.south &&
    latitude <= corkServiceBounds.north
  )
}
