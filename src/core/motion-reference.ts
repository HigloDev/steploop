import type { ManualMark, RouteTemplate } from './types'

// Both preparation and check flows need this constructor before either is initialized.
export function createMotionReference(carryMode: RouteTemplate['carryMode'], startFloor: number,
  endFloor: number, marks: ManualMark[]): NonNullable<RouteTemplate['motionReference']> {
  const anchors = marks.filter(mark => mark.type === 'floor' && Number.isSafeInteger(mark.floor))
    .map(mark => ({ floor: mark.floor!, atMs: mark.atMs })).sort((a, b) => a.atMs - b.atMs)
  let previousAt = -1
  const allBoundariesMarked = endFloor > startFloor && Array.from({ length: Math.max(0, endFloor - startFloor) },
    (_, index) => startFloor + index + 1).every(floor => {
      const anchor = anchors.find(anchor => anchor.floor === floor && anchor.atMs > previousAt)
      if (!anchor) return false
      previousAt = anchor.atMs
      return true
    })
  return { version: 1, carryMode, allBoundariesMarked, checkedRuns: 0, checkedDays: [], checkedSessionIds: [], floorAnchors: anchors }
}
