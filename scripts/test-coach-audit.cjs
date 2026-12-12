const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const root = path.join(__dirname, '..')
function load(source, imports = {}, fileName = 'source.ts') {
  const js = ts.transpileModule(source, { fileName, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
    jsx: ts.JsxEmit.React,
  } }).outputText
  const module = { exports: {} }
  new Function('exports', 'module', 'require', '__DEV__', js)(module.exports, module, name => {
    if (!(name in imports)) throw new Error('Unexpected dependency ' + name)
    return imports[name]
  }, false)
  return module.exports
}
const sensorParams = { './sensor-params': { FUSION_RECOGNITION_VERSION: 'fusion' } }
const source = file => fs.readFileSync(path.join(root, file), 'utf8')
const core = load(source('src/core/coach.ts'), sensorParams)
const today = '2026-12-12'

// 52 weeks per plan, four scheduled sessions per week, two efforts per completed session.
function history(plans) {
  const state = core.emptyCoachState()
  for (let i = 0; i < plans; i++) {
    const e = {
      id: 'p' + i, startedOn: core.addDays(today, -364 * i - 14), status: i === 0 ? 'active' : 'completed',
      courseId: 'cardio', goalMode: 'maintain', weeks: 52, weekdays: [1, 3, 5, 6], level: 'new', createdAt: 1, updatedAt: 1,
    }
    state.enrollments.push(e)
    for (const s of core.buildSessions(e)) {
      state.sessions.push(s)
      if (s.date > today) continue
      for (const j of [0, 1]) {
        if (s.date === today && j === 1) break
        state.workouts.push({
          id: s.id + '-' + j, endedAt: core.dateTimestamp(s.date), enrollmentId: e.id, sessionId: s.id,
          minutes: s.targetMinutes / 2, floors: 12, effort: 'comfortable', routeId: 'a',
        })
      }
    }
  }
  for (let i = 0; i < 364 * plans; i++) {
    const date = core.addDays(today, -i)
    state.weighIns.push({ id: date, date, weightKg: 75 + i % 3, updatedAt: i })
  }
  return core.parseCoachState(state)
}

test('bulk progress matches single-session math, rejects mismatched linkage and respects skipped or partial sessions', () => {
  const state = history(2)
  const session = state.sessions.find(s => s.date === today)
  state.workouts.push({ ...state.workouts[0], id: 'foreign', enrollmentId: 'p1', sessionId: session.id, minutes: 12 })
  state.sessions.reverse()
  const index = core.indexSessionProgress(state)
  for (const s of state.sessions) {
    const { minutes, completed } = core.sessionProgress(state, s)
    assert.deepEqual(index(s), { minutes, completed })
  }
  const view = core.coachOverview(state, today)
  assert.equal(view.next, session)
  assert.equal(view.summary.attempted, 4)
  assert.equal(view.summary.completed, 3)
  assert.equal(view.completedByEnrollment.get('p1'), 208)
  assert.deepEqual(view.weekSessions.map(s => s.session.date), ['2026-12-07', '2026-12-09', '2026-12-11', today])
  session.skipped = true
  assert.equal(core.coachOverview(state, today).next.date, '2026-12-14')
})

test('coach calculations scan the workout list a bounded number of times as past plans accumulate', () => {
  const state = history(5)
  let lookups = 0
  for (const w of state.workouts) {
    const id = w.sessionId
    Object.defineProperty(w, 'sessionId', { get() { lookups++; return id } })
  }
  core.coachOverview(state, today)
  assert.ok(lookups > 0 && lookups <= state.workouts.length * 2)
})

test('workout reconciliation handles index zero, corrections within the same batch and repeat calls', async () => {
  let raw = JSON.stringify(history(1)), writes = 0
  const service = load(source('src/services/coach-storage.ts'), {
    '../core/coach': core, './storage-journal': { runSerial: fn => fn() },
    '@react-native-async-storage/async-storage': { getItem: async () => raw, setItem: async (_, data) => { raw = data; writes++ } },
  })
  const initial = JSON.parse(raw).workouts
  const w = initial[0]
  const original = { id: w.id, status: 'completed', endedAt: w.endedAt, coach: w, activeDurationMs: 60000, totalFloorsCompleted: 9 }
  const added = { ...original, id: 'added' }
  const batch = [original, added, { ...added, totalFloorsCompleted: 10 }]
  const state = await service.syncCoachWorkouts(batch)
  assert.equal(state.workouts[0].floors, 9)
  assert.equal(state.workouts[0].effort, w.effort)
  assert.equal(state.workouts.length, initial.length + 1)
  assert.equal(state.workouts.at(-1).floors, 10)
  await service.syncCoachWorkouts([original, batch[2]])
  assert.equal(writes, 1)
})

test('settings steppers preserve decimals and queue rapid taps while the first write is pending', async () => {
  const slots = [], effects = [], controls = new Map(), writes = []
  const gate = Promise.withResolvers()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  let cursor
  const react = {
    createElement(type, props) {
      if (props?.accessibilityLabel) controls.set(props.accessibilityLabel, props)
      return null
    },
    useState(value) {
      const slot = slots[cursor++] ??= { value }
      return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
    },
    useRef: value => slots[cursor++] ??= { current: value },
    useEffect(fn) {
      if (!slots[cursor]) effects.push(fn)
      slots[cursor++] = true
    },
  }
  const mocks = {
    react, '../../app.json': { expo: {} }, '@expo/ui': {}, 'react-native': { StyleSheet: {} },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    '../theme': { useTheme: () => ({}), useThemeStyles: () => ({}) },
    '../appearance': { useAppearance: () => ({}) }, '../skin-catalog': { skinName: () => '' },
    '../services/backup': {}, '../services/export-csv': {}, '../services/background-training': {},
    '../services/local-download-export': { isLocalDownloadExportAvailable: () => false },
    '../services/workout-voice-settings': { voiceModeChoice: () => 'standard' },
    '../services/preferences': {
      getPreferences: async () => ({ bodyWeightKg: 201.4 }),
      savePreferences: async value => { writes.push(value.bodyWeightKg); await gate.promise; return value },
      didPreferencesWriteFail: () => false,
    },
  }
  const screen = load(source('src/pages/Settings.tsx'), new Proxy(mocks, {
    has: (obj, key) => key in obj || key.startsWith('../components/'),
    get: (obj, key) => key in obj ? obj[key] : { useGlassDockInset: () => 0 },
  }), 'Settings.tsx').default
  function render() {
    cursor = 0
    controls.clear()
    screen({ navigation: { addListener: () => () => {} } })
    effects.splice(0).forEach(fn => fn())
  }
  render(); await settle(); render()
  const add = controls.get('体重加一千克').onPress
  add(); add()
  await settle(); render()
  assert.deepEqual(writes, [202.4])
  assert.ok(controls.has('当前体重 203.4 千克，点按输入'))
  gate.resolve()
  await settle(); render()
  assert.deepEqual(writes, [202.4, 203.4])
  controls.get('当前体重 203.4 千克，点按输入').onPress()
  render()
  const input = '输入体重（千克）'
  assert.equal(controls.get(input).value, '203.4')
  controls.get(input).onChangeText('250.1')
  render()
  controls.get(input).onSubmitEditing()
  await settle()
  assert.equal(writes.length, 2)
  controls.get(input).onChangeText('78,6')
  render()
  controls.get(input).onSubmitEditing()
  await settle()
  assert.equal(writes.at(-1), 78.6)
})

// Opt-in local comparison: node scripts/test-coach-audit.cjs --benchmark
if (process.argv.includes('--benchmark')) {
  const { execFileSync } = require('node:child_process')
  const baseline = load(execFileSync('git', ['show', '4ce8de5:src/core/coach.ts'], { cwd: root, encoding: 'utf8' }), sensorParams)
  // Same derivations as CoachHome at 4ce8de5, excluding React, storage and any device I/O.
  function before(state) {
    const active = baseline.activeEnrollment(state)
    const summary = baseline.weeklySummary(state, active, today)
    const next = baseline.nextSession(state, active, today)
    const recent = baseline.latestWeight(state, today)
    const weekSessions = state.sessions.filter(v => v.enrollmentId === active.id &&
      v.date >= baseline.weekStart(today) && v.date <= baseline.addDays(baseline.weekStart(today), 6))
      .map(session => {
        const { minutes, completed } = baseline.sessionProgress(state, session)
        return { session, progress: { minutes, completed } }
      })
    const completedByEnrollment = new Map()
    for (const e of state.enrollments) {
      if (e === active) continue
      completedByEnrollment.set(e.id, state.sessions.filter(s => s.enrollmentId === e.id && baseline.sessionProgress(state, s).completed).length)
    }
    return { active, summary, next, recent, weekSessions, completedByEnrollment }
  }
  const after = state => core.coachOverview(state, today)
  for (const plans of [1, 3, 8]) {
    const state = history(plans)
    const { readings, reached, ...view } = after(state)
    view.completedByEnrollment.delete(view.active.id)
    assert.deepEqual(view, before(state))
    const measure = fn => { const t = performance.now(); fn(state); return performance.now() - t }
    for (let i = 0; i < 5; i++) { measure(before); measure(after) }
    const samples = [[], []]
    for (let i = 0; i < 21; i++) {
      for (const which of (i % 2 ? [0, 1] : [1, 0])) samples[which].push(measure(which ? after : before))
    }
    const [beforeMs, afterMs] = samples.map(a => a.sort((x, y) => x - y)[10])
    console.log(JSON.stringify({ plans, sessions: state.sessions.length, workouts: state.workouts.length, readings: state.weighIns.length, beforeMs, afterMs, speedup: beforeMs / afterMs }))
  }
}
