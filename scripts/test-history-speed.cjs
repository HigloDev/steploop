// node --test scripts/test-history-speed.cjs
// node scripts/test-history-speed.cjs --benchmark  (requires the local V03 Git commit)
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')

const root = path.resolve(__dirname, '..')
const baseline = '4ce8de58acdd36c11b6c7aca139cccbc5e36385a'
const benchmark = process.argv.includes('--benchmark')
process.env.TZ = 'Asia/Shanghai'

// Load each version from its own source tree in memory. No checkout or shared tsc cache.
function core(revision) {
  const modules = new Map()
  function load(name) {
    if (modules.has(name)) return modules.get(name)
    assert.match(name, /^\.\/[a-z0-9-]+$/)
    const file = 'src/core/' + name.slice(2) + '.ts'
    const source = revision
      ? execFileSync('git', ['show', revision + ':' + file], { cwd: root, encoding: 'utf8' })
      : fs.readFileSync(path.join(root, file), 'utf8')
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const exports = {}
    modules.set(name, exports)
    new Function('exports', 'require', compiled)(exports, load)
    return exports
  }
  return { ...load('./training-progress'), ...load('./progress-trends'), ...load('./weekly-achievement') }
}

const current = core()
const now = new Date(2026, 11, 12, 15).getTime()
const day = 86400000
function workout(index, at, rounds = 1) {
  return {
    id: 'w' + index, templateId: 'route' + (index % 4), status: 'completed',
    floorCounting: 'transitions', startedAt: at, endedAt: at + 300000 * rounds,
    updatedAt: at + 300000 * rounds, bodyWeightKg: 65,
    rounds: Array.from({ length: rounds }, (_, i) => ({
      roundNumber: i + 1, startFloor: 1, finalFloor: 16, floorCounting: 'transitions',
      floorsCompleted: 15, durationMs: 200000 + i * 1000, activeMs: 175000,
      steps: 300, ascentM: 45, confidence: 0.94, complete: true, interruptions: [],
      completionSource: 'automatic', trustworthy: true,
    })),
  }
}

test('weekly count skips old rounds while retaining ordinary untrusted and corrected climbs', () => {
  const old = { id: 'old', startedAt: now - day * 8, get rounds() { throw Error('read old details') } }
  const manual = workout(1, now - day)
  manual.rounds[0].trustworthy = false
  manual.rounds[0].userCorrectionCount = 1
  const cancelled = { ...workout(2, now), status: 'cancelled' }
  const pending = workout(3, now)
  pending.rounds[0].floorConfirmation = 'pending'
  const records = [manual, cancelled, pending, workout(4, now)]
  assert.equal(current.countWeeklyWorkouts([old, ...records], now), 2)
  assert.equal(current.countWeeklyWorkouts(records, now), current.deriveTrainingProgress(records, now).validWorkouts)
  assert.deepEqual(current.computeRoutePersonalBests(records).map(best => best.templateId), ['route0'])
})

test('missing route and broken round arrays cannot take down the rest of history', () => {
  const valid = { ...workout(1, now), routeSnapshot: { name: 'A' } }
  const records = [null, { id: 'unreadable' }, workout(2, now), valid, { ...valid, rounds: [null] }]
  assert.deepEqual(records.filter(current.isReadableWorkout), [valid])
})

test('day bars and weekly total use the same floor policy even when a round lacks its own flag', () => {
  const record = workout(1, now, 3)
  Object.assign(record.rounds[1], { floorCounting: undefined, finalFloor: 1, floorsCompleted: 999, ascentM: 0 })
  record.rounds[2].floorConfirmation = 'pending'
  const week = current.buildWeeklyAchievement([record], now)
  assert.equal(week.floors, 15)
  assert.deepEqual(week.days.map(point => point.floors), [0, 0, 0, 0, 0, 15, 0])
  assert.equal(week.ascentM, 45)
})

test('a missing route does not break the ranking and special route keys stay ordinary own properties', () => {
  const valid = workout(1, now)
  const other = { ...workout(2, now), templateId: undefined }
  assert.deepEqual(current.computeRoutePersonalBests([valid, other]).map(best => best.templateId), ['route1'])
  const mixed = current.deriveTrainingProgress([valid, other], now)
  assert.equal(mixed.validWorkouts, 2)
  assert.deepEqual(Object.keys(mixed.personalBests), ['route1'])
  const record = { ...valid, templateId: '__proto__' }
  const progress = current.deriveTrainingProgress([record], now)
  assert.equal(Object.getPrototypeOf(progress.personalBests), Object.prototype)
  assert.equal(Object.hasOwn(progress.personalBests, record.templateId), true)
})

test('calendar weeks and streaks survive both 167 and 169 hour weeks', () => {
  process.env.TZ = 'America/New_York'
  try {
    for (const [month, monday, hours] of [[2, 2, 167], [9, 26, 169]]) {
      const start = new Date(2026, month, monday).getTime()
      const next = new Date(2026, month, monday + 7).getTime()
      const records = [workout(1, start), workout(2, next - 1), workout(3, next)]
      assert.equal(next - start, hours * 3600000)
      assert.equal(current.countWeeklyWorkouts(records, start), 2)
      assert.equal(current.deriveTrainingProgress(records, next).consecutiveWeeks, 2)
      assert.equal(current.computeWeekGoal(records, {}, start).doneWorkouts, 2)
      const week = current.buildWeeklyAchievement(records, start)
      assert.equal(week.weekEnd, next - 1)
      assert.deepEqual(week.days.map(point => point.floors), [15, 0, 0, 0, 0, 0, 15])
    }
  } finally {
    process.env.TZ = 'Asia/Shanghai'
  }
})

// JS statistics only. Excludes storage, creating cards, rendering and deferred
// expand work. A speed ratio is deliberately not a CI pass/fail condition.
if (benchmark) {
  const original = core(baseline)
  function compare(name, before, after) {
    assert.deepEqual(after(), before())
    let result = 0
    function sample(fn, iterations) {
      const start = performance.now()
      for (let n = 0; n < iterations; n++) result += fn()
      return (performance.now() - start) * 1000 / iterations
    }
    const prepare = fn => {
      sample(fn, 50)
      const reps = Math.min(50000, Math.max(20, Math.ceil(20000 / sample(fn, 100))))
      return () => sample(fn, reps)
    }
    const a = prepare(before), b = prepare(after)
    const oldTimes = [], newTimes = []
    for (let i = 0; i < 11; i++) {
      if (i % 2) { oldTimes.push(a()); newTimes.push(b()) }
      else { newTimes.push(b()); oldTimes.push(a()) }
    }
    assert.ok(Number.isFinite(result))
    const median = values => values.sort((x, y) => x - y)[5]
    const beforeUs = median(oldTimes), afterUs = median(newTimes)
    console.log(JSON.stringify({ name, beforeUs, afterUs, speedup: beforeUs / afterUs }))
  }
  console.log(JSON.stringify({ baseline, node: process.version, tz: process.env.TZ, statistic: 'median of 11 batches, us/call' }))
  for (const [size, rounds] of [[7, 1], [100, 5]]) {
    const records = Array.from({ length: size }, (_, i) => workout(i, now - (i * 2 + 0.125) * day, rounds))
    assert.deepEqual(current.buildWeeklyAchievement(records, now), original.buildWeeklyAchievement(records, now))
    assert.deepEqual(current.deriveTrainingProgress(records, now), original.deriveTrainingProgress(records, now))
    const label = size + ' workouts x ' + rounds + ' rounds: '
    const count = () => current.countWeeklyWorkouts(records, now)
    compare(label + 'history weekly count', () => original.deriveTrainingProgress(records, now).validWorkouts, count)
    compare(label + 'history stats while collapsed', () => {
      const { validWorkouts } = original.deriveTrainingProgress(records, now)
      original.computeRoutePersonalBests(records)
      original.buildTrend(records, { bucket: 'week', ...original.recentTrendWindow('week', 8, now) })
      return validWorkouts
    }, count)
    compare(label + 'weekly summary', () => original.buildWeeklyAchievement(records, now).floors,
      () => current.buildWeeklyAchievement(records, now).floors)
  }
}
