const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const repo = path.join(__dirname, '..')
const core = name => require(path.join(repo, 'node_modules/.cache/steploop-core', `${name}.js`))

function loadSource(file, mocks, globals = {}) {
  const source = ts.transpileModule(fs.readFileSync(path.join(repo, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText
  const loaded = { exports: {} }
  const resolve = name => {
    if (name in mocks) return mocks[name]
    if (name.startsWith('../core/')) return core(name.slice('../core/'.length))
    throw Error(`Unexpected import: ${name}`)
  }
  new Function('require', 'module', 'exports', ...Object.keys(globals), source)(resolve, loaded, loaded.exports, ...Object.values(globals))
  return loaded.exports
}

function hookRuntime() {
  const slots = []
  let cursor = 0, effects = []
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: 'Fragment',
    useState(initial) {
      const index = cursor++
      slots[index] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slots[index].value, next => { slots[index].value = typeof next === 'function' ? next(slots[index].value) : next }]
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial } },
    useMemo(factory, deps) {
      const index = cursor++
      if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: factory(), deps }
      return slots[index].value
    },
    useCallback(callback, deps) { return react.useMemo(() => callback, deps) },
    useEffect(callback, deps) {
      const index = cursor++
      if (!slots[index] || !same(slots[index].deps, deps)) {
        const cleanup = slots[index]?.cleanup
        slots[index] = { deps, cleanup }
        effects.push(() => { cleanup?.(); slots[index].cleanup = callback() })
      }
    },
  }
  return { react, render(fn) { cursor = 0; const value = fn(); const pending = effects; effects = []; pending.forEach(effect => effect()); return value } }
}

async function sessionHarness(options = {}) {
  const runtime = hookRuntime()
  const state = { checkpoint: options.checkpoint ?? null, workouts: new Map(), pending: null, starts: 0, saves: 0, clears: 0, feedback: [] }
  let now = 100000, interval, saveFailures = options.saveFailures ?? 0,
    pendingFailures = options.pendingFailures ?? 0, clearFailures = options.clearFailures ?? 0,
    completedCheckpointFailures = options.completedCheckpointFailures ?? 0
  class TaskDate extends Date { static now() { return now } }
  class Recorder {
    constructor(settings) { state.recording = settings }
    async start() { state.starts++ }
    async stop() {}
    getStartedAt() { return 100000 }
  }
  const buildings = {
    loadFusionCheckpoint: async () => state.checkpoint,
    getBuilding: async () => undefined,
    saveFusionCheckpoint: async checkpoint => {
      if (checkpoint?.endedAt && completedCheckpointFailures > 0) { completedCheckpointFailures--; throw Error('completed checkpoint failed') }
      if (!checkpoint && clearFailures > 0) { clearFailures--; throw Error('checkpoint cleanup failed') }
      if (!checkpoint) state.clears++
      state.checkpoint = checkpoint ? structuredClone(checkpoint) : null
    },
    recordBuildingResult: async () => {},
    savePendingTemplate: async pending => {
      if (pendingFailures > 0) { pendingFailures--; throw Error('template save failed') }
      state.pending = structuredClone(pending)
    },
  }
  const exports = loadSource('src/hooks/useFusionWorkout.ts', {
    react: runtime.react,
    'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-keep-awake': { activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: options.releaseScreen ?? (() => {}) },
    '../services/building-storage': buildings,
    '../services/background-training': { isBackgroundTrainingSupported: () => false },
    '../services/preferences': { getPreferences: async () => options.cachedPreferences ?? ({ bodyWeightKg: 65, ...options.preferences }), triggerHaptic: async () => {}, triggerHapticPattern: async pattern => { state.feedback.push(pattern) } },
    '../services/sensor': { SensorRecorder: Recorder, sensorStartErrorMessage: () => '传感器启动失败' },
    '../services/voice-feedback': { createWorkoutVoiceService: () => ({ observe() {}, finish: async () => {}, dispose: async () => {} }) },
    '../services/workout-voice-settings': { workoutVoiceSettings: () => ({}) },
    '../services/workout-storage': { saveWorkout: async workout => {
      state.saves++
      if (saveFailures > 0) { saveFailures--; throw Error('workout save failed') }
      state.workouts.set(workout.id, structuredClone(workout))
    } },
    '../services/workout-evidence': { createWorkoutEvidenceJournal: (_, report) => {
      state.reportEvidence = report
      report('')
      return { pushSample() {}, gap() {}, close() {} }
    } },
  }, { Date: TaskDate, setInterval: fn => { interval = fn; return 1 }, clearInterval: () => { interval = undefined } })
  let api
  const render = () => api = runtime.render(() => exports.useFusionWorkout(options.params ?? {}))
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); return render() }
  render(); await settle(); state.beforeFirstTick = api; interval?.(); render()
  return { state, get api() { return api }, render, settle, advance(ms) { now += ms }, tick() { interval?.(); render() }, mark() { now += 3000; api.markFloor(); render() },
    motion(ms = 6000, motionOptions = {}) {
      const deliveryLagMs = motionOptions.deliveryLagMs ?? 0
      const data = require('./fusion-synth.cjs').synthesize([
        { type: 'walk', durMs: ms, stepIntervalMs: motionOptions.stepIntervalMs },
      ], { start: now - deliveryLagMs, noBaro: true, seed: 91 })
      let nextUiTick = now + 500
      for (const sample of data.samples) {
        if (deliveryLagMs > 0) {
          while (nextUiTick <= sample.t + deliveryLagMs) {
            now = nextUiTick
            interval?.()
            render()
            nextUiTick += 500
          }
          now = sample.t + deliveryLagMs
        } else {
          now = sample.t
        }
        state.recording.onSample(sample)
      }
      interval?.(); render()
    },
  }
}

test('coach weight stays local and live metrics appear before the first 500 ms tick', async () => {
  const cachedPreferences = Object.freeze({ bodyWeightKg: 65 })
  const h = await sessionHarness({ cachedPreferences, params: { coach: { planId: 'a' }, coachBodyWeightKg: 78 } })
  assert.equal(h.state.beforeFirstTick.status, 'running')
  assert.equal(h.state.beforeFirstTick.snapshot.phase, 'calibrating')
  assert.equal(h.api.calorieProfile.bodyWeightKg, 78)
  assert.equal(cachedPreferences.bodyWeightKg, 65)
})

test('missing recovery or template does not start a blank workout or blame sensors', async () => {
  for (const [params, reason] of [[{ resume: true }, /恢复点/], [{ templateId: 'missing' }, /楼栋模板/]]) {
    const h = await sessionHarness({ params })
    assert.equal(h.api.status, 'error')
    assert.match(h.api.error, reason)
    assert.equal(h.state.starts, 0)
    assert.equal(h.state.checkpoint, null)
  }
})

test('session cleanup waits for an asynchronous screen-awake release', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const h = await sessionHarness({ releaseScreen: () => gate })
  const closing = h.api.discard()
  await h.settle()
  assert.equal(h.api.status, 'finishing')
  release()
  await closing
  assert.equal(h.render().status, 'done')
})

test('resumed rounds stay fresh after a same-length gap correction and another climb', async () => {
  const original = await sessionHarness()
  original.motion(18000)
  original.mark(); original.mark()
  original.api.markTop(); original.api.nextRound()
  await original.settle()
  const checkpoint = structuredClone(original.state.checkpoint)
  const h = await sessionHarness({ checkpoint, params: { resume: true } })
  h.advance(30000)
  h.state.recording.onGap({ startMs: 25000, endMs: 30000, reason: 'native_journal_loss' })
  await h.settle()
  assert.equal(h.api.rounds.length, 1)
  assert.equal(h.api.rounds[0].estimated, true)
  assert.equal(h.api.rounds[0].interruptions.at(-1).endMs, 130000)
  assert.deepEqual(h.api.rounds[0].calorieSegments, checkpoint.rounds[0].calorieSegments)
  assert.deepEqual(h.state.checkpoint.rounds, h.api.rounds)
  h.motion(48000)
  h.api.nextRound()
  await h.settle()
  h.tick()
  assert.equal(h.api.rounds.length, 2)
  assert.ok(h.api.rounds[1].activeMs > 0)
  assert.deepEqual(h.api.calorieEstimate.segments, h.api.rounds.flatMap(r => r.calorieSegments))
  const saved = h.state.workouts.get(await h.api.finish())
  assert.deepEqual(saved.rounds.map(r => r.calorieSegments), h.api.rounds.map(r => r.calorieSegments))
})

test('a marked floor vibrates immediately once; repeated timer snapshots do not repeat it', async () => {
  const h = await sessionHarness()
  h.mark()
  assert.deepEqual(h.state.feedback, ['floor'])
  h.tick(); h.tick()
  assert.deepEqual(h.state.feedback, ['floor'])
  h.api.undoMark(); h.render(); h.mark()
  assert.deepEqual(h.state.feedback, ['floor', 'floor'])
})

test('live calories require recorded motion and include the unfinished calibration round', async () => {
  const h = await sessionHarness()
  h.mark(); h.mark()
  assert.equal(h.api.rounds.length, 0)
  assert.equal(h.api.snapshot.ascentM, 6)
  assert.equal(h.api.calories, 0, 'manual floor marks alone must not invent metabolic time')
  h.motion()
  assert.ok(h.api.calorieEstimate.kilocalories > 0, 'recorded movement earns unrounded activity energy')
  assert.equal(h.api.calories, Math.round(h.api.calorieEstimate.kilocalories))
  const climbingMs = h.api.snapshot.ascentMs
  h.api.markTop(); h.render()
  const toppedAscent = h.api.snapshot.ascentM
  h.advance(60000); h.tick()
  assert.equal(h.api.snapshot.ascentMs, climbingMs)
  assert.equal(h.api.snapshot.ascentM, toppedAscent)
})

test('标定到顶后立即重启：已完成层数、模板与训练身份均可恢复', async () => {
  const h = await sessionHarness()
  h.mark(); h.mark(); h.mark()
  h.api.markTop(); await h.settle()
  assert.equal(h.api.snapshot.phase, 'calibration_top')
  const checkpoint = structuredClone(h.state.checkpoint)
  assert.equal(checkpoint.rounds.length, 1)
  assert.equal(checkpoint.rounds[0].floors, 3)
  assert.equal(checkpoint.template.floors.length, 3)
  assert.equal(checkpoint.endedAt, undefined)
  const restored = await sessionHarness({ checkpoint, params: { resume: true } })
  assert.equal(restored.api.snapshot.totalFloors, 3)
  assert.equal(restored.api.snapshot.phase, 'waiting')
  const id = await restored.api.finish()
  assert.equal(id, checkpoint.workoutId)
  assert.equal(restored.state.workouts.get(id).totalFloorsCompleted, 3)
  assert.equal(restored.state.pending.template.id, checkpoint.template.id)
})

test('到顶恢复点与随后切轮结算使用同一标定身份且不重复累计', async () => {
  const h = await sessionHarness()
  h.mark(); h.mark(); h.mark()
  h.api.markTop(); await h.settle()
  const checkpoint = structuredClone(h.state.checkpoint)
  h.api.nextRound(); await h.settle()
  assert.equal(h.api.rounds.length, 1)
  assert.equal(h.api.snapshot.totalFloors, 3)
  assert.equal(h.api.template.id, checkpoint.template.id)
  assert.equal(h.api.rounds[0].id, checkpoint.rounds[0].id)
  const id = await h.api.finish()
  assert.equal(h.state.workouts.get(id).rounds.length, 1)
  assert.equal(h.state.workouts.get(id).totalFloorsCompleted, 3)
})

test('failed workout save retains completed rounds and retries without duplicate results or elapsed time', async () => {
  const h = await sessionHarness({ saveFailures: 1 })
  h.mark(); h.mark()
  await assert.rejects(h.api.finish(), /workout save failed/)
  await h.settle()
  assert.equal(h.api.status, 'save_failed')
  assert.equal(h.api.canSaveLater, true)
  assert.equal(h.state.clears, 0)
  assert.equal(h.state.checkpoint.rounds[0].floors, 2)
  const endedAt = h.state.checkpoint.endedAt
  h.advance(60000)
  const id = await h.api.finish()
  await h.settle()
  assert.equal(h.state.workouts.size, 1)
  assert.equal(h.state.workouts.get(id).endedAt, endedAt)
  assert.equal(h.state.workouts.get(id).totalFloorsCompleted, 2)
  assert.equal(h.state.checkpoint, null)
  assert.equal(h.api.status, 'done')
})

test('automatic cadence earns sensor portions from engine snapshots and recovery keeps the workout weight', async () => {
  const h = await sessionHarness({ preferences: { bodyWeightKg: 60, stairPace: 'slow' } })
  assert.equal(h.api.calorieProfile.paceMode, 'automatic')
  assert.equal(h.api.calorieProfile.pace, 'general')
  assert.equal(h.api.calorieProfile.paceSource, 'default')
  assert.equal(h.api.setStairPace, undefined, 'the removed manual hook action must not exist')
  h.mark()
  h.motion(12000, { stepIntervalMs: 400, deliveryLagMs: 700 })
  h.mark()
  h.api.markTop(); h.render(); h.api.nextRound(); await h.settle()
  const checkpoint = structuredClone(h.state.checkpoint)
  assert.equal(checkpoint.calorieProfile.bodyWeightKg, 60)
  assert.equal(checkpoint.calorieProfile.paceMode, 'automatic')
  assert.ok(checkpoint.rounds[0].calorieSegments.some(segment => segment.paceSource === 'sensor'),
    'real engine steps must earn automatic sensor evidence')
  const before = h.api.calorieEstimate.kilocalories
  const recovered = await sessionHarness({ checkpoint, params: { resume: true }, preferences: { bodyWeightKg: 99, stairPace: 'general' } })
  assert.equal(recovered.api.calorieProfile.bodyWeightKg, 60)
  assert.equal(recovered.api.calorieProfile.paceMode, 'automatic')
  assert.equal(recovered.api.calorieEstimate.kilocalories, before)
  const id = await recovered.api.finish()
  const saved = recovered.state.workouts.get(id)
  assert.equal(saved.bodyWeightKg, 60)
  assert.deepEqual(saved.rounds[0].calorieSegments, checkpoint.rounds[0].calorieSegments)
  assert.equal(core('fusion-workout').workoutCalories(saved), before)
})

test('non-ended pre-segmentation checkpoint keeps height-based calories and completed round data', async () => {
  const original = await sessionHarness({ preferences: { bodyWeightKg: 72 } })
  original.mark(); original.mark()
  original.api.markTop(); original.render(); original.api.nextRound(); await original.settle()
  const checkpoint = structuredClone(original.state.checkpoint)
  assert.ok(!checkpoint.endedAt)
  assert.equal(checkpoint.rounds.length, 1)
  const completedFloors = checkpoint.rounds[0].floors
  assert.ok(completedFloors > 0)
  delete checkpoint.calorieProfile
  for (const round of checkpoint.rounds) delete round.calorieSegments

  const recovered = await sessionHarness({ checkpoint, params: { resume: true }, preferences: { bodyWeightKg: 99 } })
  assert.equal(recovered.api.calorieProfile, undefined)
  assert.notEqual(recovered.api.calorieEstimate.metric, 'active')
  assert.ok(recovered.api.calorieEstimate.kilocalories > 0)
  const id = await recovered.api.finish()
  const saved = recovered.state.workouts.get(id)
  assert.equal(saved.rounds.length, 1)
  assert.equal(saved.rounds[0].floorsCompleted, completedFloors)
  assert.ok(!saved.rounds[0].calorieSegments?.length)
  assert.equal(saved.totalFloorsCompleted, completedFloors)
  assert.equal(saved.bodyWeightKg, 72)
  assert.ok(core('fusion-workout').workoutCalories(saved) > 0)
})

test('successful evidence writes clear only evidence errors and preserve recovery guidance', async () => {
  const original = await sessionHarness({ saveFailures: 1 })
  original.mark()
  await assert.rejects(original.api.finish())
  const checkpoint = { ...structuredClone(original.state.checkpoint), endedAt: undefined }
  const restored = await sessionHarness({ checkpoint, params: { resume: true } })
  assert.match(restored.api.warning, /已恢复上次训练/)
  restored.state.reportEvidence('原始数据保存失败：磁盘已满')
  restored.render()
  assert.equal(restored.api.warning, '原始数据保存失败：磁盘已满')
  restored.state.reportEvidence('')
  restored.render()
  assert.match(restored.api.warning, /已恢复上次训练/)
  const fresh = await sessionHarness()
  assert.equal(fresh.api.warning, undefined)
})

test('failed calibration draft save remains retryable even after the workout itself was saved', async () => {
  const h = await sessionHarness({ pendingFailures: 1 })
  h.mark()
  await assert.rejects(h.api.finish(), /template save failed/)
  await h.settle()
  assert.equal(h.state.workouts.size, 1)
  assert.ok(h.state.checkpoint.endedAt)
  const id = await h.api.finish()
  assert.equal(h.state.pending.workoutId, id)
  assert.equal(h.state.workouts.size, 1)
  assert.equal(h.state.checkpoint, null)
})

test('checkpoint cleanup failure keeps the final save available for retry', async () => {
  const h = await sessionHarness({ clearFailures: 1 })
  h.mark()
  await assert.rejects(h.api.finish(), /checkpoint cleanup failed/)
  await h.settle()
  assert.equal(h.api.status, 'save_failed')
  assert.ok(h.state.checkpoint)
  await h.api.finish()
  assert.equal(h.state.workouts.size, 1)
  assert.equal(h.state.checkpoint, null)
})

test('restoring an ended checkpoint retries saving without starting sensors and retains recalibration identity', async () => {
  const original = await sessionHarness({ saveFailures: 1, params: { recalibrateTemplateId: 'existing-building' } })
  original.mark()
  await assert.rejects(original.api.finish())
  const checkpoint = structuredClone(original.state.checkpoint)
  const restored = await sessionHarness({ checkpoint, params: { resume: true } })
  assert.equal(restored.api.status, 'save_failed')
  assert.equal(restored.state.starts, 0)
  const id = await restored.api.finish()
  assert.equal(restored.state.workouts.get(id).endedAt, checkpoint.endedAt)
  assert.equal(restored.state.pending.replaceTemplateId, 'existing-building')
})

test('concurrent finish actions share one save', async () => {
  const h = await sessionHarness()
  h.mark()
  const first = h.api.finish(), second = h.api.finish()
  assert.equal(first, second)
  assert.equal(await first, await second)
  assert.equal(h.state.saves, 1)
})

test('ending an empty calibration does not create an empty workout or template', async () => {
  const h = await sessionHarness()
  assert.equal(await h.api.finish(), undefined)
  assert.equal(h.state.workouts.size, 0)
  assert.equal(h.state.pending, null)
  assert.equal(h.state.checkpoint, null)
})

test('failed discard retains the stopped result and can recover by saving', async () => {
  const h = await sessionHarness({ clearFailures: 1 })
  h.mark()
  await assert.rejects(h.api.discard(), /checkpoint cleanup failed/)
  await h.settle()
  assert.equal(h.api.status, 'save_failed')
  assert.equal(h.api.canSaveLater, true)
  const endedAt = h.state.checkpoint.endedAt
  h.advance(30000)
  const id = await h.api.finish()
  assert.equal(h.state.workouts.get(id).endedAt, endedAt)
  assert.equal(h.state.workouts.get(id).totalFloorsCompleted, 1)
  assert.equal(h.state.checkpoint, null)
})

test('failed recovery point and workout writes keep the user on the save retry screen', async () => {
  const h = await sessionHarness({ saveFailures: 1, completedCheckpointFailures: 2 })
  h.mark()
  await assert.rejects(h.api.finish(), /workout save failed/)
  await h.settle()
  assert.equal(h.api.status, 'save_failed')
  assert.equal(h.api.canSaveLater, false)
  await h.api.finish()
  assert.equal(h.state.workouts.size, 1)
})

function storageHarness() {
  const values = new Map()
  let failWrite = false, failRead = false
  const storage = loadSource('src/services/building-storage.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async key => { if (failRead) throw Error('read failure'); return values.get(key) ?? null },
      setItem: async (key, value) => { if (failWrite) throw Error('write failure'); values.set(key, value) },
      removeItem: async key => { if (failWrite) throw Error('remove failure'); values.delete(key) },
    },
    './storage': { listRoutes: async () => [] },
    './storage-journal': { runSerial: task => task() },
    './building-storage-keys': { BUILDINGS_KEY: 'steploop.buildings.v1', HIDDEN_LEGACY_KEY: 'steploop.hiddenLegacyRoutes.v1' },
  })
  return { storage, failWrite(value) { failWrite = value }, failRead(value) { failRead = value } }
}

test('failed building rename does not alter the cache; a subsequent retry persists the name', async () => {
  const h = storageHarness()
  const template = core('fusion-calibration').buildTemplateFromCalibration({
    startFloor: 1, boundaries: [{ t: 0, steps: 0, turns: 0 }, { t: 10000, steps: 20, turns: 2 }], barometer: false, name: 'Original', now: 10000,
  }).template
  await h.storage.saveBuilding(template)
  h.failWrite(true)
  await assert.rejects(h.storage.renameBuilding(template.id, 'Changed'), /保存失败/)
  assert.equal((await h.storage.getBuilding(template.id)).name, 'Original')
  h.failWrite(false)
  await h.storage.renameBuilding(template.id, 'Changed')
  assert.equal((await h.storage.getBuilding(template.id)).name, 'Changed')
})

test('building read failure is visible and a later read can recover', async () => {
  const h = storageHarness()
  h.failRead(true)
  await assert.rejects(h.storage.listBuildings(), /无法读取/)
  await assert.rejects(h.storage.loadFusionCheckpoint(), /恢复点暂时无法读取/)
  h.failRead(false)
  assert.deepEqual(await h.storage.listBuildings(), [])
})

test('checkpoint and calibration draft failures reject so the UI can offer recovery', async () => {
  const h = storageHarness()
  h.failWrite(true)
  await assert.rejects(h.storage.saveFusionCheckpoint(null), /恢复点保存失败/)
  await assert.rejects(h.storage.savePendingTemplate({ workoutId: 'test' }), /标定结果保存失败/)
})
