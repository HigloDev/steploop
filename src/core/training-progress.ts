import { getFloorTransitionCount, getRoundAchievementCount } from './floors'
import {
  isEligiblePersonalBestWorkout,
  isEligibleTrendWorkout,
  localWeekRange,
  shiftLocalWeek,
  startOfLocalWeek,
} from './progress-trends'
import {
  ClimbWorkout,
  TrainingPersonalBest,
  TrainingProgress,
} from './types'

// 周起点与普通训练累计判定由 progress-trends 提供（D09 + PRD 新口径），
// 保证历史页「本周向上」卡片与周/月/季趋势口径一致；
// 这里转出 `startOfLocalWeek`，既有调用方与导出签名保持不变。
export { startOfLocalWeek }

/** 记录首页只显示本周训练次数，不必为它重算全部历史的个人最佳与连续周数。 */
export function countWeeklyWorkouts(workouts: ClimbWorkout[], now = Date.now()): number {
  const { weekStart, weekEnd } = localWeekRange(now)
  let count = 0
  for (const workout of workouts) {
    if (workout?.startedAt >= weekStart && workout.startedAt <= weekEnd && isEligibleTrendWorkout(workout)) count++
  }
  return count
}

/**
 * 由轮次派生训练口径的总量。周累计不再直接信任 workout 上缓存的旧值：
 * 人工修正只改轮次，缓存值会过期，导致周累计与详情（calculateWorkoutSummary）不一致。
 */
export function workoutTotals(workout: ClimbWorkout): {
  floors: number
  ascentM: number
  activeDurationMs: number
} {
  let floors = 0, ascentM = 0, activeDurationMs = 0
  const transitions = workout.floorCounting === 'transitions'
  for (const round of workout.rounds) {
    activeDurationMs += transitions
      ? Number.isFinite(round.durationMs) ? Math.max(0, round.durationMs) : 0
      : round.durationMs
    if (round.floorConfirmation === 'pending') continue
    floors += transitions
      ? getFloorTransitionCount(round.startFloor, round.finalFloor)
      : getRoundAchievementCount(round)
    ascentM += transitions
      ? Number.isFinite(round.ascentM) ? Math.max(0, round.ascentM) : 0
      : round.ascentM
  }
  return { floors, ascentM, activeDurationMs }
}

/** Personal best remains strict; ordinary cumulative progress has a separate eligibility rule. */
export function isPersonalBestEligible(workout: ClimbWorkout): boolean {
  return isEligiblePersonalBestWorkout(workout)
}

export function deriveTrainingProgress(
  workouts: ClimbWorkout[],
  now = Date.now(),
): TrainingProgress {
  const { weekStart, weekEnd } = localWeekRange(now)
  const activeWeeks = new Set<number>()
  const bestByRoute = new Map<string, TrainingPersonalBest>()
  let validWorkouts = 0, floors = 0, ascentM = 0
  for (const workout of workouts) {
    if (!isEligibleTrendWorkout(workout)) continue
    activeWeeks.add(startOfLocalWeek(workout.startedAt))
    const current = workout.startedAt >= weekStart && workout.startedAt <= weekEnd
    const eligible = typeof workout.templateId === 'string' && !!workout.templateId && isPersonalBestEligible(workout)
    if (!current && !eligible) continue
    const totals = workoutTotals(workout)
    if (current) {
      validWorkouts++
      floors += totals.floors
      ascentM += totals.ascentM
    }
    if (!eligible) continue
    const previous = bestByRoute.get(workout.templateId)
    if (previous && previous.durationMs <= totals.activeDurationMs) continue
    bestByRoute.set(workout.templateId, {
      routeId: workout.templateId,
      workoutId: workout.id,
      durationMs: totals.activeDurationMs,
      floors: totals.floors,
      ascentM: totals.ascentM,
      achievedAt: workout.endedAt ?? workout.updatedAt,
    })
  }
  let consecutiveWeeks = 0
  for (let cursor = weekStart; Number.isFinite(cursor) && activeWeeks.has(cursor); cursor = shiftLocalWeek(cursor, -1)) {
    consecutiveWeeks++
  }
  return {
    weekStart,
    weekEnd,
    validWorkouts,
    floors,
    ascentM,
    consecutiveWeeks,
    personalBests: Object.fromEntries(bestByRoute),
  }
}

export function trainingSuggestion(
  workout: ClimbWorkout,
  progress: TrainingProgress,
): string {
  if (!isPersonalBestEligible(workout)) {
    return '本次存在中断或人工修正，建议下次保持手机位置固定后再比较成绩。'
  }
  const best = progress.personalBests[workout.templateId]
  if (best?.workoutId === workout.id) {
    return '这是这条路线的新个人最佳；下次优先保持同样节奏，而不是盲目加速。'
  }
  const completeRounds = workout.rounds.filter((round) => round.complete)
  if (completeRounds.length >= 3) {
    const first = completeRounds[0].durationMs
    const last = completeRounds[completeRounds.length - 1].durationMs
    if (last > first * 1.08) {
      return '后程速度有所下降，下次尝试把前两轮节奏放稳。'
    }
  }
  return '本次节奏稳定；下次可以保持路线不变，尝试小幅提升总楼层。'
}
