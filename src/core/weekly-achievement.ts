import { localDayKey, trainingStreakDays } from './landmarks'
import { workoutCalories } from './fusion-workout'
import { isEligibleTrendWorkout, localWeekRange } from './progress-trends'
import { workoutTotals } from './training-progress'
import type { ClimbWorkout } from './types'

export interface WeeklyAchievement {
  weekStart: number
  weekEnd: number
  floors: number
  ascentM: number
  workouts: number
  steps: number
  calories: number
  activeMs: number
  streak: number
  days: Array<{ at: number; label: string; floors: number }>
}

/** 历史仓库只校验 id；确认页面可以安全读取标题和各轮明细，不回写或修补原记录。 */
export function isReadableWorkout(workout: ClimbWorkout): boolean {
  const title = workout?.routeSnapshot?.locationName || workout?.routeSnapshot?.name
  return typeof title === 'string' && Array.isArray(workout.rounds) &&
    workout.rounds.every(round => !!round && typeof round === 'object' && !Array.isArray(round))
}

/** 首页与分享采用同一个周口径，仅导出汇总数，不带楼栋、位置或记录标识。 */
export function buildWeeklyAchievement(workouts: ClimbWorkout[], now = Date.now()): WeeklyAchievement {
  const { weekStart, weekEnd } = localWeekRange(now)
  const days = ['一', '二', '三', '四', '五', '六', '日'].map((label, index) => {
    const date = new Date(weekStart)
    date.setDate(date.getDate() + index)
    return { at: date.getTime(), label, floors: 0 }
  })
  const activeDays: string[] = []
  let floors = 0, ascentM = 0, count = 0, steps = 0, calories = 0, activeMs = 0
  for (const workout of workouts) {
    if (!isEligibleTrendWorkout(workout)) continue
    // 连续天数可能跨周。只为本周逐轮计算，日柱和周总量共用同一组数字。
    activeDays.push(localDayKey(workout.startedAt))
    if (!(workout.startedAt >= weekStart && workout.startedAt <= weekEnd)) continue
    const totals = workoutTotals(workout)
    count++
    floors += totals.floors
    ascentM += totals.ascentM
    days[(new Date(workout.startedAt).getDay() + 6) % 7].floors += totals.floors
    calories += workoutCalories(workout)
    for (const round of workout.rounds) {
      steps += Math.max(0, round.steps ?? 0)
      activeMs += Math.max(0, round.activeMs ?? round.durationMs ?? 0)
    }
  }
  return {
    weekStart, weekEnd, floors, ascentM, workouts: count, steps, calories, activeMs, days,
    streak: trainingStreakDays(activeDays, new Date(now)),
  }
}

export function weeklyDateRange(week: Pick<WeeklyAchievement, 'weekStart' | 'weekEnd'>): string {
  const from = new Date(week.weekStart), to = new Date(week.weekEnd)
  const date = (value: Date) => `${value.getMonth() + 1}.${String(value.getDate()).padStart(2, '0')}`
  return `${from.getFullYear()} / ${date(from)} — ${date(to)}`
}

export function weeklyShareText(week: WeeklyAchievement): string {
  return `这周也在向上。\n${weeklyDateRange(week)}\n我用 ${week.workouts} 次训练，爬了 ${week.floors} 层，累计向上 ${Math.round(week.ascentM)} 米。\n一步一步，向上生活。循阶。`
}
