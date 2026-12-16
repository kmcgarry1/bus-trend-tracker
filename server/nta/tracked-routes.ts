export const trackedRouteShortNames = ['206', '207', '216', '219', '220', '223'] as const

export type TrackedRouteShortName = (typeof trackedRouteShortNames)[number]

const trackedRouteShortNameSet = new Set<string>(trackedRouteShortNames)

export function isTrackedRouteShortName(
  value: string | undefined,
): value is TrackedRouteShortName {
  return value !== undefined && trackedRouteShortNameSet.has(value)
}
