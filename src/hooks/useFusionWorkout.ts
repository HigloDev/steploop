/**
 * fusion-v1 训练会话 hook：把传感器、后台采样服务、识别引擎、语音、触感与存储串起来。
 *
 * 生命周期（status）：
 *   starting → running → finishing → done
 *                            ↘ save_failed → finishing（重试）
 *        ↘ error（传感器启动失败等，可重试或返回）
 * 训练阶段（标定/自动/下行…）完全由 FusionWorkoutEngine 决定，这里不维护第二套状态机。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { AppState } from 'react-native'

import { BuildingTemplate } from '../core/building-template'
import { FusionRoundResult, FusionSnapshot, FusionWorkoutEngine } from '../core/fusion-engine'
import { buildFusionWorkout, fusionRoundToWorkoutRound } from '../core/fusion-workout'
import { uid } from '../core/math'
import { liveWorkoutMetrics } from '../core/live-workout-metrics'
import { WorkoutFeedbackTracker } from '../core/workout-feedback'
import { FusionCalorieTracker } from '../core/fusion-calories'
import { calorieDisplayValue, createAutomaticStairCalorieProfile, isAutomaticStairCalorieProfile,
  StairCalorieProfile, WorkoutCalorieEstimate } from '../core/segmented-calories'
import type { VoiceObservation } from '../core/voice-events'
import {
  FusionCheckpoint,
  getBuilding,
  loadFusionCheckpoint,
  recordBuildingResult,
  saveFusionCheckpoint,
  savePendingTemplate,
} from '../services/building-storage'
import {
  isBackgroundTrainingSupported,
  startBackgroundTraining,
  stopBackgroundTraining,
} from '../services/background-training'
import { getPreferences, Preferences, triggerHaptic, triggerHapticPattern } from '../services/preferences'
import { SensorRecorder, sensorStartErrorMessage } from '../services/sensor'
import { createWorkoutVoiceService, WorkoutVoiceService } from '../services/voice-feedback'
import { workoutVoiceSettings } from '../services/workout-voice-settings'
import { saveWorkout } from '../services/workout-storage'
import { createWorkoutEvidenceJournal, WorkoutEvidenceJournal } from '../services/workout-evidence'

export interface FusionWorkoutParams {
  coach?: import('../core/types').CoachWorkoutLink
  coachBodyWeightKg?: number
  /** 选用已保存的楼栋模板（跳过标定）。 */
  templateId?: string
  /** 新楼标定的起始楼层（默认 1，跳过 0）。 */
  startFloor?: number
  buildingLocation?: import('../core/types').RouteLocation
  /** 重新标定：结算时覆盖这个模板。 */
  recalibrateTemplateId?: string
  /** 从检查点恢复。 */
  resume?: boolean
}

export type FusionSessionStatus = 'starting' | 'running' | 'finishing' | 'save_failed' | 'done' | 'error'

export interface FusionWorkoutApi {
  coach?: import('../core/types').CoachWorkoutLink
  status: FusionSessionStatus
  error?: string
  warning?: string
  snapshot?: FusionSnapshot
  rounds: FusionRoundResult[]
  template?: BuildingTemplate
  calories: number
  calorieEstimate?: WorkoutCalorieEstimate
  calorieProfile?: StairCalorieProfile
  workoutId: string
  /** Completed rounds have a durable recovery point, so leaving is safe. */
  canSaveLater: boolean
  markFloor(): void
  undoMark(): void
  markTop(): void
  nextRound(): void
  /** 结束训练并保存，返回训练 id；没有任何有效轮次时返回 undefined（不保存）。 */
  finish(): Promise<string | undefined>
  discard(): Promise<void>
  /** Explicit escape hatch after a save failure without a durable result. */
  abandonUnsaved(): void
  retry(): void
}

const TICK_MS = 500

// Shared across remounts: a new screen must not start native capture until the
// previous screen has cleaned up even a start that resolved after unmount.
let pendingFusionCleanup: Promise<void> = Promise.resolve()
let unsavedCheckpoint: FusionCheckpoint | undefined
let checkpointRecovery: Promise<void> | undefined

function forgetUnsavedCheckpoint(workoutId: string) {
  if (unsavedCheckpoint?.workoutId === workoutId) unsavedCheckpoint = undefined
}

/** Recovery entry points wait for the departing screen's durable checkpoint. */
export async function waitForFusionCleanup(): Promise<void> {
  await pendingFusionCleanup
  if (!unsavedCheckpoint) return
  if (!checkpointRecovery) {
    const checkpoint = unsavedCheckpoint
    checkpointRecovery = saveFusionCheckpoint(checkpoint).then(() => {
      if (unsavedCheckpoint === checkpoint) unsavedCheckpoint = undefined
    }).catch(() => {
      throw new Error('上次训练尚未保存成功，请释放存储空间后重试。暂时无法开始新训练。')
    }).finally(() => { checkpointRecovery = undefined })
  }
  await checkpointRecovery
}

function voicePhase(phase: FusionSnapshot['phase']): string {
  switch (phase) {
    case 'calibrating':
    case 'climbing':
      return 'climbing'
    case 'calibration_top':
      return 'round_complete'
    case 'descending':
      return 'returning'
    case 'waiting':
      return 'resting'
    default:
      return 'finished'
  }
}

export function useFusionWorkout(params: FusionWorkoutParams): FusionWorkoutApi {
  const [status, setStatus] = useState<FusionSessionStatus>('starting')
  const [error, setError] = useState<string>()
  const [warning, setWarning] = useState<string>()
  const [evidenceWarning, setEvidenceWarning] = useState<string>()
  const [sensorWarning, setSensorWarning] = useState<string>()
  const [captureGapWarning, setCaptureGapWarning] = useState<string>()
  const [snapshot, setSnapshot] = useState<FusionSnapshot>()
  const [rounds, setRounds] = useState<FusionRoundResult[]>([])
  const [template, setTemplate] = useState<BuildingTemplate>()
  const [attempt, setAttempt] = useState(0)
  const [canSaveLater, setCanSaveLater] = useState(false)

  const coachRef = useRef(params.coach)
  const coachWeightRef = useRef(params.coachBodyWeightKg)
  const buildingLocationRef = useRef(params.buildingLocation)
  const workoutIdRef = useRef<string>(uid('workout'))
  const startedAtRef = useRef<number>(Date.now())
  const engineRef = useRef<FusionWorkoutEngine | undefined>(undefined)
  const recorderRef = useRef<SensorRecorder | undefined>(undefined)
  const evidenceRef = useRef<WorkoutEvidenceJournal | undefined>(undefined)
  const voiceRef = useRef<WorkoutVoiceService | undefined>(undefined)
  const prefsRef = useRef<Preferences | undefined>(undefined)
  const calorieTrackerRef = useRef<FusionCalorieTracker | undefined>(undefined)
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const feedbackRef = useRef<WorkoutFeedbackTracker | undefined>(undefined)
  const calibratedRef = useRef(false)
  const closedRef = useRef(false)
  const replaceTemplateIdRef = useRef(params.recalibrateTemplateId)
  const endedAtRef = useRef<number | undefined>(undefined)
  const checkpointWriteRef = useRef<Promise<void>>(Promise.resolve())
  const stopPromiseRef = useRef<Promise<void> | undefined>(undefined)
  const finishPromiseRef = useRef<Promise<string | undefined> | undefined>(undefined)

  const persistCheckpoint = useCallback(() => {
    const engine = engineRef.current
    if (!engine || closedRef.current) return checkpointWriteRef.current
    const recovery = engine.getRecoveryState()
    const energy = calorieTrackerRef.current
    energy?.observe(engine.snapshot(endedAtRef.current ?? Date.now()), recovery.rounds, 'bookkeeping')
    const checkpoint = {
      schemaVersion: 1 as const,
      ...(coachRef.current ? { coach: coachRef.current, coachBodyWeightKg: coachWeightRef.current } : {}),
      workoutId: workoutIdRef.current,
      startedAt: startedAtRef.current,
      savedAt: Date.now(),
      // Replayed rounds may checkpoint while finish is still draining. Only a
      // frozen engine is a complete result that may safely be saved later.
      endedAt: engine.getPhase() === 'finished' ? endedAtRef.current : undefined,
      startFloor: engine.snapshot().startFloor,
      template: recovery.template,
      ...(buildingLocationRef.current ? { buildingLocation: buildingLocationRef.current } : {}),
      calibrated: calibratedRef.current,
      replaceTemplateId: replaceTemplateIdRef.current,
      rounds: energy?.decorate(recovery.rounds) ?? recovery.rounds,
      ...(energy?.profile ? { calorieProfile: energy.profile, bodyWeightKg: energy.profile.bodyWeightKg } : {}),
    }
    checkpointWriteRef.current = checkpointWriteRef.current.then(async () => {
      await saveFusionCheckpoint(checkpoint)
      forgetUnsavedCheckpoint(checkpoint.workoutId)
      if (checkpoint.endedAt !== undefined) setCanSaveLater(true)
    }).catch(e => {
      // Keep the latest snapshot in memory across a render failure. Resource
      // cleanup must finish, but a new session must wait for a durable retry.
      unsavedCheckpoint = checkpoint
      if (checkpoint.endedAt !== undefined) setCanSaveLater(false)
      setWarning(e instanceof Error ? e.message : String(e))
    })
    return checkpointWriteRef.current
  }, [])

  const stopSensors = useCallback((): Promise<void> => {
    if (stopPromiseRef.current) return stopPromiseRef.current
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = undefined
    const recorder = recorderRef.current
    const evidence = evidenceRef.current
    recorderRef.current = undefined
    evidenceRef.current = undefined
    const task = (async () => {
      try { await recorder?.stop() } catch (e) { console.warn('[fusion] 停止传感器失败', e) }
      if (isBackgroundTrainingSupported()) {
        try { await stopBackgroundTraining() } catch (e) { console.warn('[fusion] 停止后台采样失败', e) }
      }
      try { evidence?.close(Date.now()) } catch { /* 证据文件写入失败不影响成绩 */ }
      try { await deactivateKeepAwake('fusion-workout') } catch (e) { console.warn('[fusion] 释放屏幕常亮失败', e) }
    })().finally(() => { stopPromiseRef.current = undefined })
    stopPromiseRef.current = task
    return task
  }, [])

  // ---------- 启动 ----------
  useEffect(() => {
    let cancelled = false
    closedRef.current = false
    setStatus('starting')
    setSnapshot(undefined)
    setError(undefined)
    setSensorWarning(undefined)
    setCaptureGapWarning(undefined)
    const previousCleanup = waitForFusionCleanup()
    const startup = (async () => {
      let openingSensors = false
      try {
        await previousCleanup
        if (cancelled) return
        engineRef.current = undefined
        // getPreferences may return the shared settings cache. A coach's
        // weigh-in is scoped to this session, never to the next solo workout.
        const prefs = { ...await getPreferences() }
        if (cancelled) return
        if (coachRef.current && !params.resume && coachWeightRef.current !== undefined) {
          prefs.bodyWeightKg = coachWeightRef.current
        }
        prefsRef.current = prefs
        let calorieProfile: StairCalorieProfile | undefined = createAutomaticStairCalorieProfile(prefs.bodyWeightKg)
        let selected: BuildingTemplate | undefined
        let resumeRounds: FusionRoundResult[] | undefined
        let pendingEndAt: number | undefined
        let startFloor = params.startFloor ?? 1
        if (params.resume) {
          const checkpoint = await loadFusionCheckpoint()
          if (cancelled) return
          if (!checkpoint) throw new Error('找不到上次训练的恢复点，请返回首页查看记录。')
          coachRef.current = checkpoint.coach
          coachWeightRef.current = checkpoint.coachBodyWeightKg
          workoutIdRef.current = checkpoint.workoutId
          startedAtRef.current = checkpoint.startedAt
          selected = checkpoint.template
          buildingLocationRef.current = checkpoint.buildingLocation
          resumeRounds = checkpoint.rounds
          const checkpointWeight = checkpoint.calorieProfile?.bodyWeightKg ?? checkpoint.bodyWeightKg ??
            checkpoint.coachBodyWeightKg ?? prefs.bodyWeightKg
          if (checkpoint.endedAt !== undefined) {
            // Ended checkpoints are frozen results: use their stored profile and estimates as-is.
            calorieProfile = checkpoint.calorieProfile
          } else if (checkpoint.calorieProfile === undefined) {
            // Legacy checkpoints predate segmented profiles. Keep their original
            // whole-workout estimate path so previously measured calories survive.
            calorieProfile = undefined
          } else if (isAutomaticStairCalorieProfile(checkpoint.calorieProfile)) {
            calorieProfile = checkpoint.calorieProfile
          } else {
            // Existing legacy segmented checkpoints keep completed portions while
            // subsequent rounds use automatic cadence evidence.
            calorieProfile = createAutomaticStairCalorieProfile(checkpointWeight)
          }
          prefsRef.current = { ...prefs, bodyWeightKg: checkpointWeight }
          startFloor = checkpoint.startFloor
          calibratedRef.current = checkpoint.calibrated
          replaceTemplateIdRef.current = checkpoint.replaceTemplateId
          pendingEndAt = checkpoint.endedAt
          if (checkpoint.rounds.length) setWarning('已恢复上次训练：已完成的轮次保留，当前这一轮请从楼下重新开始。')
        } else if (params.templateId) {
          selected = await getBuilding(params.templateId)
          if (!selected) throw new Error('找不到这个楼栋模板，可能已被删除。')
        }
        if (cancelled) return
        const engine = new FusionWorkoutEngine({
          startedAt: startedAtRef.current, startFloor, template: selected, resumeRounds,
        })
        if (!selected) calibratedRef.current = true
        engineRef.current = engine
        const energy = new FusionCalorieTracker(calorieProfile, resumeRounds)
        calorieTrackerRef.current = energy
        // getRounds deep-copies every floor. A sample never needs a fresh
        // copy unless the engine has announced a completion or correction.
        let done = engine.getRounds()
        const initial = engine.snapshot()
        energy.observe(initial, done, 'bookkeeping')
        setTemplate(engine.getTemplate())
        setRounds(energy.decorate(done))
        feedbackRef.current = new WorkoutFeedbackTracker(initial)
        if (pendingEndAt !== undefined) {
          endedAtRef.current = pendingEndAt
          engine.finish(pendingEndAt)
          setSnapshot(engine.snapshot(pendingEndAt))
          setError('上次训练已结束，成绩还未保存完成。请重试保存。')
          setCanSaveLater(true)
          setStatus('save_failed')
          return
        }
        engine.onRound(() => {
          // Includes same-length edits from a gap or barometer correction.
          done = engine.getRounds()
          energy.observe(engine.snapshot(), done, 'bookkeeping')
          setRounds(energy.decorate(done))
          setTemplate(engine.getTemplate())
          void persistCheckpoint()
        })

        await activateKeepAwakeAsync('fusion-workout').catch(() => undefined)
        if (cancelled) return
        voiceRef.current = createWorkoutVoiceService({ settings: workoutVoiceSettings(prefs) })
        const evidence = createWorkoutEvidenceJournal(
          { workoutId: workoutIdRef.current, roundNumber: 1, phase: 'ascending', startedAt: startedAtRef.current },
          message => setEvidenceWarning(message || undefined),
        )
        evidenceRef.current = evidence

        if (isBackgroundTrainingSupported()) {
          try {
            const native = await startBackgroundTraining(workoutIdRef.current)
            if (!native.running) setWarning('后台采样服务未启动，请保持屏幕常亮、应用在前台。')
          } catch (e) {
            setWarning(e instanceof Error ? e.message : String(e))
          }
        }
        if (cancelled) return
        openingSensors = true
        const recorder = new SensorRecorder({
          retainSamples: false,
          keepRunningInBackground: isBackgroundTrainingSupported(),
          onSample: sample => {
            if (cancelled || engine.getPhase() === 'finished' ||
                (endedAtRef.current !== undefined && sample.t > endedAtRef.current)) return
            engine.pushSample(sample)
            const next = engine.snapshot(sample.t)
            energy.observe(next, done, 'sample')
            const feedback = feedbackRef.current?.observe(next)
            if (feedback) {
              setSnapshot(next)
              void triggerHapticPattern(feedback)
            }
            evidence.pushSample(sample)
          },
          onGap: gap => {
            if (cancelled) return
            const origin = recorder.getStartedAt()
            const startAt = origin + gap.startMs
            const endAt = Math.min(origin + gap.endMs, endedAtRef.current ?? Infinity)
            if (endAt <= startAt) return
            energy.recordGap()
            engine.recordGap(startAt, endAt, gap.reason)
            evidence.gap(startAt, endAt, gap.reason)
            setCaptureGapWarning(previous => gap.reason === 'native_journal_loss'
              ? '部分后台运动数据已缺失，已保留可读取的成绩并标为估算，请核对层数。'
              : previous || '训练中存在采样中断，成绩已标为估算，请核对层数。')
          },
          onStatus: signal => {
            if (cancelled) return
            setSensorWarning(signal.signal === 'interrupted'
              ? '运动采样暂未更新，请保持应用在前台并检查手机状态；缺失期间可能漏计。'
              : undefined)
          },
        })
        recorderRef.current = recorder
        await recorder.start()
        if (cancelled) return
        openingSensors = false
        void persistCheckpoint()
        setSnapshot(engine.snapshot(Date.now()))
        setStatus('running')
        void triggerHaptic('success')

        timerRef.current = setInterval(() => {
          if (cancelled || endedAtRef.current !== undefined) return
          const now = Date.now()
          engine.tick(now)
          const next = engine.snapshot(now)
          energy.observe(next, done, 'bookkeeping')
          setSnapshot(next)
          const feedback = feedbackRef.current?.observe(next)
          if (feedback) void triggerHapticPattern(feedback)
          const observation: VoiceObservation = {
            workoutId: workoutIdRef.current,
            mode: 'full_auto',
            phase: voicePhase(next.phase),
            currentRoundNumber: next.roundNumber,
            elapsedMs: next.elapsedMs,
            calories: energy.display(next, done, prefsRef.current?.bodyWeightKg),
            cumulativeFloors: next.totalFloors,
            cumulativeSteps: next.steps,
            startFloor: next.startFloor,
            completedRounds: done.map(r => ({ id: r.id, roundNumber: r.roundNumber, floorsCompleted: r.floors })),
            elevatorDescending: next.phase === 'descending',
          }
          try { voiceRef.current?.observe(observation) } catch { /* 语音失败不影响计数 */ }
        }, TICK_MS)
      } catch (e) {
        if (cancelled) return
        setError(openingSensors ? sensorStartErrorMessage(e) : (e instanceof Error ? e.message : String(e)))
        setStatus('error')
        await stopSensors()
      }
    })()
    return () => {
      cancelled = true
      if (!closedRef.current) {
        // 页面被卸载但训练未结束：保留检查点，停止采样（首页可恢复）。
        const checkpoint = persistCheckpoint()
        // Cancel an already-created recorder immediately, then clean up again
        // after pending native/keep-awake starts settle. The next mount/retry
        // waits for this barrier, so old cleanup cannot stop its new resources.
        const stopping = stopSensors()
        const voice = voiceRef.current
        voiceRef.current = undefined
        const disposing = voice?.dispose().catch(() => undefined)
        pendingFusionCleanup = Promise.all([startup, stopping, disposing, checkpoint]).then(() => stopSensors())
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])

  // 回到前台时立刻刷新一次（后台期间原生服务仍在采样，样本会回放进引擎）。
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active' && engineRef.current) setSnapshot(engineRef.current.snapshot(Date.now()))
    })
    return () => sub.remove()
  }, [])

  const refresh = () => {
    const engine = engineRef.current
    if (engine) {
      const next = engine.snapshot(Date.now())
      calorieTrackerRef.current?.observe(next, engine.getRounds(), 'bookkeeping')
      setSnapshot(next)
      const feedback = feedbackRef.current?.observe(next)
      if (feedback) void triggerHapticPattern(feedback)
    }
  }

  const markFloor = useCallback(() => {
    engineRef.current?.markFloor(Date.now())
    refresh()
  }, [])
  const undoMark = useCallback(() => {
    engineRef.current?.undoMark()
    void triggerHaptic('selection')
    refresh()
  }, [])
  const markTop = useCallback(() => {
    engineRef.current?.markTop(Date.now())
    refresh()
    void persistCheckpoint()
  }, [persistCheckpoint])
  const nextRound = useCallback(() => {
    engineRef.current?.nextRound(Date.now())
    void triggerHaptic('medium')
    refresh()
    void persistCheckpoint()
  }, [persistCheckpoint])

  const finish = useCallback((): Promise<string | undefined> => {
    if (finishPromiseRef.current) return finishPromiseRef.current
    const engine = engineRef.current
    if (!engine) return Promise.resolve(undefined)
    const task = (async () => {
      setStatus('finishing')
      setError(undefined)
      const endedAt = endedAtRef.current ?? Date.now()
      endedAtRef.current = endedAt
      if (timerRef.current) clearInterval(timerRef.current)
      timerRef.current = undefined
      // Native acquisition can be ahead of the JS engine after a bridge pause.
      // Stop its producer, replay the journal through the fixed finish time,
      // and only then freeze the result. A failed drain leaves the engine open
      // for a retry and never presents an incomplete result as safely saved.
      const recorder = recorderRef.current
      if (recorder) {
        if (isBackgroundTrainingSupported()) await stopBackgroundTraining()
        await recorder.flush?.(endedAt)
      }
      const finalRounds = engine.finish(endedAt)
      calorieTrackerRef.current?.observe(engine.snapshot(endedAt), finalRounds, 'bookkeeping')
      setSnapshot(engine.snapshot(endedAt))
      setRounds(calorieTrackerRef.current?.decorate(finalRounds) ?? finalRounds)
      // Keep a completed checkpoint until every required save has succeeded.
      await persistCheckpoint()
      await stopSensors()
      const voice = voiceRef.current
      voiceRef.current = undefined
      if (prefsRef.current?.completionSound) {
        // 结算铃声开始前结束播报，避免语音与铃声重叠。
        await voice?.dispose().catch(() => undefined)
        await voice?.flushJournal?.(workoutIdRef.current).catch(() => undefined)
      } else void voice?.finish(workoutIdRef.current).catch(() => undefined)
      let id: string | undefined
      if (finalRounds.length) {
        const template = engine.getTemplate()
        const finalTemplate = template && buildingLocationRef.current
          ? { ...template, location: buildingLocationRef.current }
          : template
        const workout = buildFusionWorkout({
          id: workoutIdRef.current, startedAt: startedAtRef.current, endedAt, status: 'completed',
          template: finalTemplate, rounds: (calorieTrackerRef.current?.decorate(finalRounds) ?? finalRounds).map(fusionRoundToWorkoutRound),
          calorieProfile: calorieTrackerRef.current?.profile,
          coach: coachRef.current,
          bodyWeightKg: coachRef.current ? coachWeightRef.current ?? prefsRef.current?.bodyWeightKg : prefsRef.current?.bodyWeightKg,
        })
        await saveWorkout(workout)
        if (calibratedRef.current && finalTemplate) {
          await savePendingTemplate({
            workoutId: workout.id, template: finalTemplate, warnings: engine.getCalibrationWarnings(),
            replaceTemplateId: replaceTemplateIdRef.current,
          })
        } else if (finalTemplate) {
          await recordBuildingResult(finalTemplate.id, {
            workoutId: workout.id, at: endedAt, rounds: workout.rounds.length,
            floors: workout.totalFloorsCompleted, ascentM: workout.totalAscentM, bestRoundMs: workout.bestRoundMs,
          })
        }
        id = workout.id
      }
      await checkpointWriteRef.current
      await saveFusionCheckpoint(null)
      forgetUnsavedCheckpoint(workoutIdRef.current)
      closedRef.current = true
      setStatus('done')
      return id
    })().catch(e => {
      setError(e instanceof Error ? e.message : String(e))
      setStatus('save_failed')
      void triggerHaptic('error')
      throw e
    }).finally(() => { finishPromiseRef.current = undefined })
    finishPromiseRef.current = task
    return task
  }, [persistCheckpoint, stopSensors])

  const discard = useCallback(async () => {
    setStatus('finishing')
    const endedAt = endedAtRef.current ?? Date.now()
    endedAtRef.current = endedAt
    const engine = engineRef.current
    if (engine) {
      setRounds(engine.finish(endedAt))
      setSnapshot(engine.snapshot(endedAt))
    }
    try {
      await persistCheckpoint()
      await stopSensors()
      await voiceRef.current?.dispose().catch(() => undefined)
      voiceRef.current = undefined
      await checkpointWriteRef.current
      await saveFusionCheckpoint(null)
      forgetUnsavedCheckpoint(workoutIdRef.current)
      closedRef.current = true
      setStatus('done')
    } catch (e) {
      setError(`未能放弃训练：${e instanceof Error ? e.message : String(e)}。可以先保存成绩，再从记录页删除。`)
      setStatus('save_failed')
      throw e
    }
  }, [persistCheckpoint, stopSensors])

  const retry = useCallback(() => setAttempt(value => value + 1), [])

  const abandonUnsaved = useCallback(() => {
    closedRef.current = true
    const workoutId = workoutIdRef.current
    const voice = voiceRef.current
    voiceRef.current = undefined
    const abandoning = checkpointWriteRef.current.then(async () => {
      forgetUnsavedCheckpoint(workoutId)
      try {
        const stored = await loadFusionCheckpoint()
        if (stored?.workoutId === workoutId) await saveFusionCheckpoint(null)
      } catch { /* Storage is already failing. Do not block explicit exit. */ }
    })
    pendingFusionCleanup = Promise.all([
      abandoning,
      stopSensors(),
      voice?.dispose().catch(() => undefined),
    ]).then(() => undefined)
  }, [stopSensors])

  const calorieEstimate = snapshot ? calorieTrackerRef.current?.estimate(snapshot, rounds, prefsRef.current?.bodyWeightKg) : undefined
  const calories = calorieEstimate ? calorieDisplayValue(calorieEstimate.kilocalories) :
    snapshot ? liveWorkoutMetrics(snapshot, rounds, prefsRef.current?.bodyWeightKg).calories : 0

  return {
    coach: coachRef.current, status, error, warning: captureGapWarning || sensorWarning || evidenceWarning || warning, snapshot, rounds, template, calories, calorieEstimate,
    calorieProfile: calorieTrackerRef.current?.profile, workoutId: workoutIdRef.current, canSaveLater,
    markFloor, undoMark, markTop, nextRound, finish, discard, abandonUnsaved, retry,
  }
}
