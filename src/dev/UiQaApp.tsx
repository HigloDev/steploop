/** Explicit development-only visual lab. Never loaded by a release bundle. */
import React, { useEffect, useRef, useState } from 'react'
import { useAppFontsReady } from '../components/app-fonts'
import { ActivityIndicator, Appearance, Linking, LogBox, View } from 'react-native'
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import AsyncStorage from '@react-native-async-storage/async-storage'
import MainTabs from '../navigation/MainTabs'
import type { RootStackParamList, RootStackScreen } from '../navigation/types'
import Summary from '../pages/Summary'
import ShareStudio from '../pages/ShareStudio'
import Privacy from '../pages/Privacy'
import Onboarding from '../pages/Onboarding'
import Result from '../pages/Result'
import DiagnosticCapture from '../pages/DiagnosticCapture'
import Workout, { WorkoutContent } from '../pages/Workout'
import WeeklyShare from '../pages/WeeklyShare'
import { useTheme } from '../theme'
import LocationPicker from '../pages/LocationPicker'
import CoachCourse from '../pages/coach-course'
import CoachGoal from '../pages/coach-goal'
import CoachSession from '../pages/coach-session'
import CoachRecords from '../pages/coach-records'
import CoachReview from '../pages/coach-review'
import { addDays, buildSessions, emptyCoachState, localDate, weekStart, CoachEnrollment } from '../core/coach'
import { floorAfter } from '../core/floors'
import { COACH_STORAGE_KEY, COACH_DRAFT_KEY } from '../services/coach-storage'
import { hydrateAppearance, saveAppearance } from '../services/appearance'
import { normalizeSkinId, normalizeAppearanceMode } from '../skin-catalog'
import { FusionWorkoutApi } from '../hooks/useFusionWorkout'
import { FusionPhase, FusionRoundResult, FusionSnapshot } from '../core/fusion-engine'
import { BuildingTemplate } from '../core/building-template'
import { buildFusionWorkout, fusionRoundToWorkoutRound } from '../core/fusion-workout'
import { clearPendingTemplate, deleteBuilding, saveBuilding, savePendingTemplate } from '../services/building-storage'
import { deleteWorkout, saveWorkout } from '../services/workout-storage'
import { savePreferences } from '../services/preferences'
import { agreePrivacy } from '../services/privacy'
import { exportDiagnosticBundle } from '../services/diagnostics'

const Stack = createNativeStackNavigator<RootStackParamList>()
const NOW = new Date(2026, 9, 18, 20).getTime()
const START = new Date(2026, 9, 18, 9).getTime()
export const building: BuildingTemplate = {
  schemaVersion: 1, id: 'uiqa-building-a', name: '城市花园·A座', startFloor: 1,
  floors: Array.from({ length: 15 }, (_, i) => ({ floorFrom: i + 1, floorTo: i + 2, heightM: 3, steps: 18, turns: 2, durationMs: 12800 })),
  barometer: true, createdAt: START, updatedAt: START, version: 1,
}
function round(floors: number, n: number, start = START): FusionRoundResult {
  return { id: `uiqa-round-${start}-${n}`, roundNumber: n, kind: 'auto', startedAt: start + (n - 1) * 250000,
    topAt: start + (n - 1) * 250000 + 192000, endedAt: start + (n - 1) * 250000 + 192000,
    startFloor: 1, finalFloor: floors + 1, floors, ascentM: floors * 3, steps: floors * 18,
    activeMs: 192000, durationMs: 192000, estimated: false, confidence: 0.95, floorRecords: [],
    endReason: 'elevator_down', interruptions: [], baroCoverage: 1, notes: [] }
}
async function seed(state: string) {
  // Reset only our named synthetic records; ordinary user IDs are never touched.
  if (state === 'persist') return
  let clock = NOW
  let liveAt = 0
  globalThis.Date = new Proxy(Date, { construct: (target, args) => Reflect.construct(target, args.length ? args : [clock]), get: (target, key) => key === 'now' ? () => clock + (liveAt ? performance.now() - liveAt : 0) : Reflect.get(target, key) })
  LogBox.ignoreLogs(['Require cycle:'])
  await Promise.all(['uiqa-summary', 'uiqa-yesterday', 'uiqa-earlier', 'uiqa-week-fourth', 'uiqa-legacy', 'uiqa-template',
    'uiqa-height', ...[2, 10, 30, 60, 100, 200, 300].map(floors => `uiqa-height-${floors}`)].map(deleteWorkout))
  await deleteBuilding('uiqa-building-a')
  await deleteBuilding('uiqa-building-b')
  await deleteBuilding('uiqa-unsaved')
  await clearPendingTemplate()
  await AsyncStorage.removeItem('palou.routes.v3')
  await savePreferences({ bodyWeightKg: 65, voiceMode: 'standard', voiceVolume: 0.85, voiceRate: 1, hapticFeedback: true })
  await agreePrivacy()
  if (state === 'privacy-first') {
    await AsyncStorage.removeItem('palou.privacy.agreed.v1')
    await AsyncStorage.removeItem('palou.onboarding.v1')
  }
  if (state === 'empty' || state === 'weekly-empty' || state === 'home-empty') {
    // Older lab sessions may have their own IDs. Use a separate empty week
    // rather than deleting records that this fixture did not create.
    clock = NOW + 60 * 86400000
    return
  }
  await saveBuilding({ ...building, id: 'uiqa-building-b', name: '运动中心', floors: building.floors.slice(0, 10), updatedAt: START - 86400000 })
  await saveBuilding(building)
  for (const [id, floors, count, day, duration] of [
    ['uiqa-summary', 15, 2, 0, 560000], ['uiqa-yesterday', 10, 1, 1, 468000],
    ['uiqa-earlier', 5, 1, 2, 240000], ['uiqa-week-fourth', 5, 1, 2, 260000],
  ] as const) {
    const at = START - day * 86400000
    clock = at + duration
    await saveWorkout(buildFusionWorkout({ id, startedAt: at, endedAt: at + duration, status: 'completed',
      template: id === 'uiqa-yesterday' ? { ...building, id: 'uiqa-building-b', name: '运动中心' } : building,
      rounds: Array.from({ length: count }, (_, i) => fusionRoundToWorkoutRound(round(floors, i + 1, at))), bodyWeightKg: 65 }))
  }
  clock = NOW
  if (state.startsWith('references-') || state === 'history-heights') {
    // Use a different synthetic week so older isolated-lab records cannot affect these totals.
    const featureAt = new Date(2026, 9, 17, 9).getTime()
    if (state === 'history-heights') {
      for (const [index, floors] of [2, 10, 30, 60, 100, 200, 300].entries()) {
        const at = featureAt - index * 600000
        clock = at + 192000
        await saveWorkout(buildFusionWorkout({ id: `uiqa-height-${floors}`, startedAt: at, endedAt: at + 192000,
          status: 'completed', template: { ...building, name: `${floors} 层训练` },
          rounds: [fusionRoundToWorkoutRound(round(floors, 1, at))], bodyWeightKg: 65 }))
      }
    } else {
      const heights: Record<string, number> = { 'references-low': 12, 'references-mid': 632,
        'references-everest': 8848.86, 'references-beyond': 18000 }
      const ascentM = heights[state] ?? 0
      clock = featureAt + 192000
      await saveWorkout(buildFusionWorkout({ id: 'uiqa-height', startedAt: featureAt, endedAt: clock,
        status: 'completed', template: building,
        rounds: [fusionRoundToWorkoutRound({ ...round(Math.round(ascentM / 3), 1, featureAt), ascentM })], bodyWeightKg: 65 }))
    }
    clock = new Date(2026, 9, 17, 20).getTime()
  }
  if (state === 'summary-long') {
    await saveWorkout(buildFusionWorkout({ id: 'uiqa-summary', startedAt: START, endedAt: START + 560000,
      status: 'completed', template: building,
      rounds: [fusionRoundToWorkoutRound(round(150, 1)), fusionRoundToWorkoutRound(round(150, 2))], bodyWeightKg: 65 }))
  }
  if (state === 'legacy') {
  const legacy = buildFusionWorkout({ id: 'uiqa-legacy', startedAt: START - 86400000, endedAt: START - 86400000 + 192000,
    status: 'completed', template: building, rounds: [fusionRoundToWorkoutRound(round(15, 1, START - 86400000))], bodyWeightKg: 65 })
  await saveWorkout({ ...legacy, recognitionVersion: 'motion-v3' })
  }
  // Diagnostic config gets a synthetic reference; actual sensors still run normally.
  if (state.startsWith('diagnostic')) await AsyncStorage.setItem('palou.routes.v3', JSON.stringify([{ id: 'uiqa-route', name: '测试楼梯',
    startFloor: 1, endFloor: 16, carryMode: 'pocket', schemaVersion: 3, createdAt: START, updatedAt: START,
    floorHeightM: 3, totalAscentM: 45, device: { platform: 'android', model: 'synthetic-test-device', system: '14' },
    markers: [], version: 1, status: 'verified', modelVersion: 3,
    location: { name: '测试楼梯', address: '合成测试地点', latitude: 0, longitude: 0, accuracy: 1, source: 'map', confirmedAt: START },
    segments: [{ id: 'uiqa-segment', type: 'flight', floorFrom: 1, floorTo: 2, startMs: 0, endMs: 12800,
      ascentM: 3, stepCount: 18, features: [], durationMs: 12800, steps: 18, samples: [] }] }]))
  if (state === 'template') {
    const w = buildFusionWorkout({ id: 'uiqa-template', startedAt: START, endedAt: START + 192000, status: 'completed',
      rounds: [fusionRoundToWorkoutRound({ ...round(15, 1), kind: 'calibration' })], bodyWeightKg: 65 })
    await saveWorkout(w)
    await savePendingTemplate({ workoutId: w.id, template: { ...building, id: 'uiqa-unsaved' }, warnings: [] })
  }
  if (state === 'home-long') await saveBuilding({ ...building, name: '城市花园北区三期·超长名称办公楼A座' })
  if (state === 'summary-single') await saveWorkout(buildFusionWorkout({ id: 'uiqa-summary', startedAt: START, endedAt: START + 192000,
    status: 'completed', template: building, rounds: [fusionRoundToWorkoutRound(round(15, 1))], bodyWeightKg: 65 }))
  // This entry is native-package gated to .uiqa. All coach data here is synthetic.
  const coachState = emptyCoachState()
  const goalDraftKey = COACH_DRAFT_KEY + ':goal:weight:new'
  const reviewDraftKey = COACH_DRAFT_KEY + ':uiqa-skins-coach:' + weekStart(localDate(NOW))
  await AsyncStorage.multiRemove([goalDraftKey, reviewDraftKey])
  if (state === 'coach-goal-corrupt') await AsyncStorage.setItem(goalDraftKey, '{invalid')
  if (state === 'coach-review-corrupt') await AsyncStorage.setItem(reviewDraftKey, '{invalid')
  if (state.startsWith('coach-') || state === 'summary-coach' || state === 'course-climbing') {
    const enrollment: CoachEnrollment = { id: 'uiqa-skins-coach', courseId: 'weight', status: 'active',
      startedOn: state === 'coach-expired' ? addDays(localDate(NOW), -175) : localDate(NOW),
      weeks: state === 'coach-expired' ? 12 : 24, weekdays: [1, 3, 7], level: 'new',
      initialWeightKg: 80, targetWeightKg: 76, heightCm: 175, goalMode: 'lose', createdAt: NOW, updatedAt: NOW }
    if (state === 'coach-paused') enrollment.status = 'paused'
    coachState.enrollments = [enrollment]
    coachState.sessions = buildSessions(enrollment)
    coachState.weighIns = [{ id: localDate(NOW), date: localDate(NOW), weightKg: 80, updatedAt: NOW }]
    if (state === 'coach-100') {
      const session = coachState.sessions.find(item => item.date === localDate(NOW))
      if (session) coachState.workouts.push({
        id: 'uiqa-coach-complete', sessionId: session.id, enrollmentId: enrollment.id,
        endedAt: NOW, minutes: session.targetMinutes, floors: 15, routeId: building.id, effort: 'comfortable',
      })
    }
    if (state === 'summary-coach') {
      const session = coachState.sessions[0]
      await saveWorkout(buildFusionWorkout({ id: 'uiqa-summary', startedAt: START, endedAt: START + 290000,
        status: 'completed', template: building, rounds: [fusionRoundToWorkoutRound({ ...round(2, 1), activeMs: 0 })], bodyWeightKg: 80,
        coach: { enrollmentId: enrollment.id, courseId: 'weight', sessionId: session.id, scheduledDate: session.date, targetMinutes: session.targetMinutes } }))
    }
  }
  await AsyncStorage.setItem(COACH_STORAGE_KEY, JSON.stringify(coachState))
  liveAt = performance.now()
}

const WORKOUT_STATES = ['calibrating', 'calibration_top', 'climbing', 'climbing-long', 'climbing-estimated', 'climbing-motion',
  'climbing-basement-motion', 'climbing-three-digit-motion',
  'descending', 'waiting', 'save-failed', 'save-failed-no-recovery', 'discard-retry', 'starting', 'start-error', 'finishing', 'course-climbing']

function WorkoutFixture({ navigation, state }: { navigation: any; state: string }) {
  const [phase, setPhase] = useState<FusionPhase>(state.startsWith('save-failed') || state.startsWith('climbing-') || ['starting', 'start-error', 'finishing', 'course-climbing', 'discard-retry'].includes(state) ? 'climbing' : state as FusionPhase)
  const startFloor = state === 'climbing-basement-motion' ? -1 : 1
  const [floors, setFloors] = useState(state === 'climbing-long' ? 100 : state === 'climbing-three-digit-motion' ? 98 : startFloor < 0 ? 0
    : phase === 'calibrating' ? 4 : phase === 'climbing' ? 8 : phase === 'waiting' ? 0 : 15)
  useEffect(() => {
    if (!state.endsWith('-motion')) return
    const update = setTimeout(() => setFloors(value => value + 1), 4500)
    return () => clearTimeout(update)
  }, [state])
  const [saveFailed, setSaveFailed] = useState(state.startsWith('save-failed'))
  const [status, setStatus] = useState<FusionWorkoutApi['status']>(state === 'start-error' ? 'error' : state === 'starting' ? 'starting' : state === 'finishing' ? 'finishing' : 'running')
  const estimated = state === 'climbing-estimated'
  const labels = { calibrating: '标定中 · 每到一层点一下', calibration_top: '标定完成', climbing: '正在向上 · 自动计层',
    descending: '下行中 · 到楼下自动开始下一轮', waiting: '在楼下准备 · 开始爬就自动计层', finished: '已结束' }
  const snapshot: FusionSnapshot = { phase, roundNumber: phase === 'waiting' ? 3 : phase === 'descending' ? 2 : 1,
    roundKind: phase === 'calibrating' || phase === 'calibration_top' ? 'calibration' : 'auto', startFloor,
    currentFloor: floorAfter(startFloor, floors), roundFloors: floors, totalFloors: phase === 'waiting' || phase === 'descending' ? 30 : floors,
    completedRounds: phase === 'waiting' || phase === 'descending' ? 2 : 0, templateFloors: phase === 'calibrating' ? undefined : state === 'climbing-three-digit-motion' ? 120 : 15,
    elapsedMs: phase === 'waiting' ? 560000 : phase === 'descending' ? 500000 : phase === 'calibrating' ? 92000 : 192000,
    activeMs: 192000, ascentMs: 192000, ascentM: (phase === 'waiting' || phase === 'descending' ? 30 : floors) * 3,
    steps: (phase === 'waiting' || phase === 'descending' ? 30 : floors) * 18, baro: estimated ? 'none' : 'ok', estimated, canUndo: floors > 0, canMarkTop: floors > 0,
    status: { text: estimated ? '正在向上 · 按步数估算' : labels[phase], tone: estimated ? 'warn' : 'good' } }
  const api = { snapshot: status === 'starting' || status === 'error' ? null : snapshot, status: saveFailed ? 'save_failed' : status,
    coach: state === 'course-climbing' ? { enrollmentId: 'uiqa-skins-coach', courseId: 'weight', sessionId: 'uiqa-skins-coach:' + localDate(NOW), scheduledDate: localDate(NOW), targetMinutes: 4 } : undefined,
    error: saveFailed ? '模拟存储写入失败。' : status === 'error' ? '传感器暂时未连接，请检查权限后重试。' : undefined,
    warning: estimated ? '此设备无气压计，楼层为步数估算。' : undefined,
    calories: 12 + floors * 0.46, workoutId: 'uiqa-live', rounds: Array.from({ length: saveFailed || status === 'finishing' ? 2 : snapshot.completedRounds }, (_, index) => round(15, index + 1)), canSaveLater: state !== 'save-failed-no-recovery',
    markFloor: () => setFloors(f => f + 1), undoMark: () => setFloors(f => Math.max(0, f - 1)),
    markTop: () => setPhase('calibration_top'), nextRound: () => { setFloors(0); setPhase('waiting') },
    finish: async () => { setSaveFailed(false); return 'uiqa-summary' },
    discard: async () => {
      if (state === 'discard-retry' && !saveFailed) { setSaveFailed(true); throw new Error('模拟放弃失败') }
      setSaveFailed(false)
      setStatus('done')
    },
    abandonUnsaved: () => {}, retry: () => { setSaveFailed(false); setStatus('running') },
  } as FusionWorkoutApi
  return <WorkoutContent navigation={navigation} session={api} />
}

function DiagnosticExportFixture(props: RootStackScreen<'DiagnosticCapture'>) {
  const firstSnapshot = useRef<string | undefined>(undefined)
  return <DiagnosticCapture {...props} exportBundle={async bundle => {
    const fingerprint = `${bundle.id}:${bundle.samples.length}:${bundle.samples[0]?.t}:${bundle.samples.at(-1)?.t}`
    if (!firstSnapshot.current) {
      firstSnapshot.current = fingerprint
      await new Promise(resolve => setTimeout(resolve, 7000))
      throw new Error('隔离验收：模拟本机文件写入失败')
    }
    if (fingerprint !== firstSnapshot.current) throw new Error('重试未使用同一份原始样本')
    return exportDiagnosticBundle(bundle)
  }} />
}

export default function UiQaApp() {
  const theme = useTheme()
  const fontsReady = useAppFontsReady()
  const [state, setState] = useState('')
  useEffect(() => { void Linking.getInitialURL().then(async url => {
    const appearance = url?.match(/[?&]theme=(light|dark)/)?.[1]
    Appearance.setColorScheme(appearance === 'light' || appearance === 'dark' ? appearance : 'unspecified')
    await hydrateAppearance()
    const skin = url?.match(/[?&]skin=([^&]+)/)?.[1]
    const mode = url?.match(/[?&]mode=([^&]+)/)?.[1] ?? appearance
    if (skin || mode) await saveAppearance({ ...(skin ? { skinId: normalizeSkinId(skin) } : {}), ...(mode ? { mode: normalizeAppearanceMode(mode) } : {}) })
    const next = url?.split('state=')[1]?.split('&')[0] ?? 'home'
    await seed(next)
    setState(next)
  }) }, [])
  if (!state || !fontsReady) return <View style={{ flex: 1, backgroundColor: theme.paper, justifyContent: 'center' }}><ActivityIndicator color={theme.brandText} /></View>
  const target = state.startsWith('summary') || state === 'template' ? 'WorkoutResult' : state === 'share' ? 'ShareStudio'
    : state === 'onboarding' ? 'Onboarding' : state.startsWith('privacy') ? 'Privacy' : state === 'legacy' ? 'Result'
    : state === 'coach-course' ? 'CoachCourse' : state.startsWith('coach-goal') ? 'CoachGoal' : state === 'coach-session' ? 'CoachSession'
    : state === 'coach-records' ? 'CoachRecords' : state.startsWith('coach-review') ? 'CoachReview'
    : state.startsWith('weekly') ? 'WeeklyShare' : state.startsWith('diagnostic') ? 'DiagnosticCapture' : state === 'map' ? 'LocationPicker'
    : WORKOUT_STATES.includes(state) ? 'ClimbWorkout' : 'Main'
  const targetParams = target === 'WorkoutResult' ? { id: state === 'template' ? 'uiqa-template' : 'uiqa-summary', fresh: state !== 'summary-history' }
    : target === 'ShareStudio' ? { id: 'uiqa-summary' } : target === 'Result' ? { id: 'uiqa-legacy' }
    : target === 'CoachCourse' || target === 'CoachGoal' ? { courseId: 'weight' }
    : target === 'CoachSession' ? { sessionId: 'uiqa-skins-coach:' + localDate(NOW) }
    : target === 'CoachReview' ? { enrollmentId: 'uiqa-skins-coach' }
    : target === 'CoachRecords' ? { tab: 'weight' }
    : target === 'Onboarding' ? { from: 'settings' } : undefined
  const mainScreen = state.startsWith('history') ? 'History' : state === 'settings' || state === 'appearance' ? 'Profile' : state.startsWith('coach') ? 'Coach' : 'Train'
  const mainTabs = ['Train', 'Coach', 'History', 'Profile']
  const mainRoute = { name: 'Main',
    state: { index: mainTabs.indexOf(mainScreen), routes: mainTabs.map(name => ({ name })) } }
  const rootOnly = state === 'privacy-first'
  return <SafeAreaProvider><StatusBar style={theme.isDark ? 'light' : 'dark'} /><NavigationContainer initialState={{ index: target === 'Main' || rootOnly ? 0 : 1,
    routes: target === 'Main' ? [mainRoute] : rootOnly ? [{ name: target, params: targetParams }] : [mainRoute, { name: target, params: targetParams }] }} theme={{ ...(theme.isDark ? DarkTheme : DefaultTheme), colors: {
    ...(theme.isDark ? DarkTheme.colors : DefaultTheme.colors), background: theme.paper, card: theme.card, text: theme.ink, primary: theme.brand } }}
    onStateChange={root => {
      const active = root?.routes[root.index]
      const nested = active?.state
      console.info('[steploop-uiqa-route]', active?.name, nested?.routes[nested.index ?? 0]?.name)
    }}>
    <Stack.Navigator initialRouteName={target} screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.paper } }}>
      <Stack.Screen name="Main" component={MainTabs} />
      <Stack.Screen name="WorkoutResult" component={Summary} initialParams={{ id: state === 'template' ? 'uiqa-template' : 'uiqa-summary' }} />
      <Stack.Screen name="ShareStudio" component={ShareStudio} initialParams={{ id: 'uiqa-summary' }} />
      <Stack.Screen name="WeeklyShare" component={WeeklyShare} />
      <Stack.Screen name="LocationPicker" component={LocationPicker} />
      <Stack.Screen name="CoachCourse" component={CoachCourse} />
      <Stack.Screen name="CoachGoal" component={CoachGoal} />
      <Stack.Screen name="CoachSession" component={CoachSession} />
      <Stack.Screen name="CoachRecords" component={CoachRecords} />
      <Stack.Screen name="CoachReview" component={CoachReview} />
      <Stack.Screen name="Privacy" component={Privacy} /><Stack.Screen name="Onboarding" component={Onboarding} />
      <Stack.Screen name="Result" component={Result} initialParams={{ id: 'uiqa-legacy' }} />
      <Stack.Screen name="DiagnosticCapture" component={state === 'diagnostic-export-retry' ? DiagnosticExportFixture : DiagnosticCapture} />
      <Stack.Screen name="ClimbWorkout">{props => WORKOUT_STATES.includes(state) || state === 'home-flow'
        ? <WorkoutFixture navigation={props.navigation} state={state === 'home-flow' ? props.route.params?.templateId ? 'climbing' : 'calibrating' : state} /> : <Workout {...props} />}</Stack.Screen>
    </Stack.Navigator>
  </NavigationContainer></SafeAreaProvider>
}
