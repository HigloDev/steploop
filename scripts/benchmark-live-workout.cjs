'use strict'
// npm run build:core && node scripts/benchmark-live-workout.cjs
// Replays identical 50 Hz batches through the real hook callback, engine and
// calorie tracker. React rendering, device I/O, voice and native bridges are
// intentionally outside this CPU measurement. No personal records required.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const ts = require('typescript')
const { synthesize, runEngine } = require('./fusion-synth.cjs')
const root = join(__dirname, '..')
const baseline = '4ce8de58acdd36c11b6c7aca139cccbc5e36385a'
const core = name => require(join(root, 'node_modules/.cache/steploop-core', name))
const engine = core('fusion-engine')
const calories = core('segmented-calories')
const profile = calories.createAutomaticStairCalorieProfile(65)

function compile(file, before) {
  const code = before
    ? execFileSync('git', ['show', baseline + ':' + file], { cwd: root, encoding: 'utf8' })
    : readFileSync(join(root, file), 'utf8')
  const js = ts.transpileModule(code, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText
  return new Function('require', 'exports', 'Date', 'setInterval', js)
}

function variant(before) {
  const tracker = {}
  compile('src/core/fusion-calories.ts', before)(name => core(name.slice(2)), tracker, Date)
  const hook = compile('src/hooks/useFusionWorkout.ts', before)
  return async checkpoint => {
    const state = { copies: 0, samples: 0 }
    const noop = () => {}
    const mocks = {
      react: {
        useRef: current => ({ current }), useCallback: fn => fn, useEffect: fn => fn(),
        useState: initial => [initial, noop],
      },
      'react-native': { AppState: { addEventListener: noop } },
      'expo-keep-awake': { activateKeepAwakeAsync: async () => {} },
      '../core/fusion-calories': { FusionCalorieTracker: class extends tracker.FusionCalorieTracker {
        constructor(...args) { super(...args); state.tracker = this }
      } },
      '../core/fusion-engine': { FusionWorkoutEngine: class extends engine.FusionWorkoutEngine {
        constructor(options) { super(options); state.engine = this }
        getRounds() {
          const rounds = super.getRounds()
          state.copies++
          return rounds
        }
      } },
      '../services/preferences': { getPreferences: async () => ({ bodyWeightKg: 65 }), triggerHaptic: noop, triggerHapticPattern: noop },
      '../services/building-storage': { loadFusionCheckpoint: async () => checkpoint, saveFusionCheckpoint: noop },
      '../services/background-training': { isBackgroundTrainingSupported: () => false },
      '../services/sensor': { SensorRecorder: class {
        constructor(options) { state.sample = options.onSample }
        async start() {}
      } },
      '../services/voice-feedback': { createWorkoutVoiceService: () => ({ observe: value => { state.voice = value } }) },
      '../services/workout-voice-settings': { workoutVoiceSettings: noop },
      '../services/workout-evidence': { createWorkoutEvidenceJournal: () => ({ pushSample: () => { state.samples++ } }) },
      '../services/workout-storage': {},
    }
    const api = {}
    hook(name => mocks[name] ?? core(name.slice('../core/'.length)), api,
      class extends Date { static now() { return state.now ?? start } }, tick => { state.tick = tick })
    api.useFusionWorkout({ resume: true })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(state.tick)
    state.copies = 0
    return state
  }
}

const start = 1_700_000_000_000
const fixture = synthesize([
  { type: 'stand', durMs: 3000 }, { type: 'climb', floors: 20, tap: true, tapTop: true },
  { type: 'stand', durMs: 2000 },
], { start: start - 300000 })
const calibration = runEngine(engine, fixture).engine.getRecoveryState()
const samples = synthesize([
  { type: 'stand', durMs: 4000 }, { type: 'climb', floors: 9 }, { type: 'stand', durMs: 8000 },
], { hz: 50, start }).samples

function checkpoint(count) {
  const round = calibration.rounds[0]
  return {
    workoutId: 'benchmark', startedAt: start - count * 300000, startFloor: 1,
    calorieProfile: profile, template: calibration.template,
    rounds: Array.from({ length: count }, (_, i) => {
      const shift = (count - 1 - i) * 300000
      return { ...round, id: 'prior-' + i, roundNumber: i + 1, startedAt: round.startedAt - shift,
        endedAt: round.endedAt - shift, topAt: round.topAt - shift,
        floorRecords: round.floorRecords.map(r => ({ ...r, reachedAt: r.reachedAt - shift })),
        calorieSegments: calories.recordStairCalorieDuration([], round.activeMs, profile, i + 1) }
    }),
  }
}

async function measure(mount, prior) {
  const state = await mount(prior)
  const t = performance.now()
  for (const sample of samples) state.sample(sample)
  const ms = performance.now() - t
  assert.equal(state.samples, samples.length)
  const copies = state.copies
  state.now = samples.at(-1).t
  state.tick()
  const snapshot = state.engine.snapshot(state.now)
  assert.ok(snapshot.totalFloors > prior.rounds.length * 20)
  const estimate = state.tracker.estimate(snapshot, state.engine.getRounds())
  return { ms, copies, snapshot, estimate, voice: state.voice }
}

async function main() {
  const mounts = [variant(true), variant(false)]
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const result = []
  for (const count of [0, 10, 25]) {
    const prior = checkpoint(count)
    const runs = [[], []]
    let copies
    for (let i = 0; i < 10; i++) {
      const pair = []
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        pair[index] = await measure(mounts[index], prior)
        if (i >= 3) runs[index].push(pair[index].ms)
      }
      assert.deepEqual(pair[0].snapshot, pair[1].snapshot)
      assert.deepEqual(pair[0].estimate, pair[1].estimate)
      assert.deepEqual(pair[0].voice, pair[1].voice)
      copies = pair.map(item => item.copies)
    }
    const [beforeMs, afterMs] = runs.map(median)
    result.push({ completedRounds: count, floorsPerRound: 20, beforeMs, afterMs,
      speedup: beforeMs / afterMs, getRoundsCalls: copies, sortedRunsMs: runs })
  }
  console.log(JSON.stringify({ baseline, node: process.version, samples: samples.length,
    hz: 50, warmup: 3, metric: 'median JS onSample batch, excluding UI and I/O', result }, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
