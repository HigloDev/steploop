import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePreventRemove } from '@react-navigation/native'

import { UIIcon } from '../components/ui-icon'
import { FlowSheet } from '../components/flow-sheet'
import { describeReading, DigitRun } from '../components/digit-run'
import { formatDuration } from '../core/math'
import { Header } from '../components/Header'
import { Button, Card } from '../components/ui'
import {
  DiagnosticActivity,
  DiagnosticAnnotation,
  DiagnosticBundle,
  DiagnosticGap,
  DIAGNOSTIC_ALGORITHM_VERSION,
  DIAGNOSTIC_BUNDLE_VERSION,
  DIAGNOSTIC_PARAMETER_VERSION,
  calculateDiagnosticQuality,
  isValidDeviceBrand,
  isValidParticipantId,
  normalizeDiagnosticSamples,
  sanitizeDiagnosticBundleForExport,
  sanitizeDiagnosticRoute,
} from '../core/diagnostics'
import { CarryMode, RouteTemplate } from '../core/types'
import { uid } from '../core/math'
import { RootStackScreen } from '../navigation/types'
import { exportDiagnosticBundle } from '../services/diagnostics'
import {
  SensorRecorder,
  SensorStatus,
  sensorStartErrorMessage,
} from '../services/sensor'
import { listRoutes } from '../services/storage'
import { Theme, sport, typography, useTheme, useThemeStyles } from '../theme'
import { GlassBackdrop, getGlassSurfaceStyle } from '../components/glass-material'

const ACTIVITY_OPTIONS: Array<{
  key: DiagnosticActivity
  label: string
  negative?: boolean
}> = [
  { key: 'climb_up', label: '向上爬楼' },
  { key: 'walk_flat', label: '平地行走', negative: true },
  { key: 'stationary', label: '原地静止', negative: true },
  { key: 'elevator_up', label: '电梯上行', negative: true },
  { key: 'elevator_down', label: '电梯下行', negative: true },
  { key: 'stairs_down', label: '向下走楼梯', negative: true },
  { key: 'escalator', label: '乘扶梯', negative: true },
]

export default function DiagnosticCaptureScreen({
  navigation,
  exportBundle = exportDiagnosticBundle,
}: RootStackScreen<'DiagnosticCapture'> & { exportBundle?: typeof exportDiagnosticBundle }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const styles = useThemeStyles(makeStyles)
  const recorderRef = useRef<SensorRecorder | undefined>(undefined)
  const annotationsRef = useRef<DiagnosticAnnotation[]>([])
  const gapsRef = useRef<DiagnosticGap[]>([])
  const sampleCountRef = useRef(0)
  const renderAtRef = useRef(0)
  const operationRef = useRef<'start' | 'export' | 'leave' | null>(null)
  const pendingBundleRef = useRef<DiagnosticBundle | null>(null)

  const [configOpen, setConfigOpen] = useState(false)
  const [routes, setRoutes] = useState<RouteTemplate[]>([])
  const [routeId, setRouteId] = useState('')
  const [activity, setActivity] =
    useState<DiagnosticActivity>('climb_up')
  const [carryMode, setCarryMode] = useState<CarryMode>('pocket')
  const [recording, setRecording] = useState(false)
  const [starting, setStarting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [hasPendingBundle, setHasPendingBundle] = useState(false)
  const [startedAt, setStartedAt] = useState(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [sampleCount, setSampleCount] = useState(0)
  const [markedFloor, setMarkedFloor] = useState(0)
  const [turnCount, setTurnCount] = useState(0)
  const [barometerAvailable, setBarometerAvailable] = useState(false)
  const [sensorSignal, setSensorSignal] =
    useState<SensorStatus['signal']>('waiting')
  const [message, setMessage] = useState('')
  const [messageIsError, setMessageIsError] = useState(false)
  const [validationMessage, setValidationMessage] = useState('')
  const [deviceCohortId, setDeviceCohortId] = useState('android-a')
  // 化名与品牌是数据集要求的采集元数据（门禁按条目校验，缺失即 fail closed）。
  // 只允许化名代码：不写姓名/手机号/邮箱。
  const [participantId, setParticipantId] = useState('p01')
  const [deviceBrand, setDeviceBrand] = useState('')

  const selectedRoute = useMemo(
    () => routes.find((route) => route.id === routeId),
    [routeId, routes],
  )
  const isNegative = activity !== 'climb_up'
  const configLocked = recording || starting || exporting || hasPendingBundle
  usePreventRemove(starting || exporting, () => {
    setMessage(starting ? '正在启动采集，请稍等。' : '正在导出本次采集，请稍等。')
  })

  useEffect(() => {
    let live = true
    listRoutes()
      .then((items) => {
        if (!live) return
        const usable = items.filter((route) => route.segments.length > 0)
        setRoutes(usable)
        if (usable[0]) {
          setRouteId(usable[0].id)
          setCarryMode(usable[0].carryMode)
          setMarkedFloor(usable[0].startFloor)
        }
      })
      .catch(() => {
        if (!live) return
        setMessageIsError(true)
        setMessage('路线读取失败')
      })
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!recording) return
    const timer = setInterval(() => setElapsedMs(Date.now() - startedAt), 250)
    return () => clearInterval(timer)
  }, [recording, startedAt])

  useEffect(
    () => () => {
      recorderRef.current?.stop().catch(() => undefined)
      recorderRef.current = undefined
    },
    [],
  )

  const chooseRoute = (route: RouteTemplate) => {
    if (configLocked || operationRef.current) return
    setRouteId(route.id)
    setCarryMode(route.carryMode)
    setMarkedFloor(route.startFloor)
  }

  const startCapture = async () => {
    if (!selectedRoute || configLocked || operationRef.current) return
    const participant = participantId.trim()
    const brand = deviceBrand.trim().toLowerCase()
    const invalid = !isValidParticipantId(participant)
      ? '采集者化名只可使用字母数字、下划线与连字符，须含字母，最多 32 字符。'
      : !isValidDeviceBrand(brand)
        ? '请先填写设备品牌，例如 xiaomi 或 samsung。只使用小写字母数字与连字符。'
        : ''
    if (invalid) {
      setValidationMessage(invalid)
      setMessageIsError(true)
      setMessage(invalid)
      setConfigOpen(true)
      return
    }
    operationRef.current = 'start'
    setStarting(true)
    setValidationMessage('')
    setMessageIsError(false)
    const captureStartedAt = Date.now()
    annotationsRef.current = []
    gapsRef.current = []
    sampleCountRef.current = 0
    renderAtRef.current = 0
    setSampleCount(0)
    setTurnCount(0)
    setMarkedFloor(selectedRoute.startFloor)
    setElapsedMs(0)
    setBarometerAvailable(false)
    setMessage('正在启动传感器…')

    const recorder = new SensorRecorder({
      retainSamples: true,
      onSample: (sample) => {
        sampleCountRef.current += 1
        if (sample.t - renderAtRef.current >= 500) {
          renderAtRef.current = sample.t
          setSampleCount(sampleCountRef.current)
        }
      },
      onGap: (gap) => gapsRef.current.push(gap),
      onStatus: (status) => setSensorSignal(status.signal),
      onBarometer: (status) => setBarometerAvailable(status.available),
    })
    recorderRef.current = recorder
    try {
      await recorder.start()
      const actualStartedAt = recorder.getStartedAt() || captureStartedAt
      setStartedAt(actualStartedAt)
      setRecording(true)
      setMessage('正在本地采集。请按真实动作完成本次样本。')
    } catch (error) {
      recorderRef.current = undefined
      await recorder.stop().catch(() => undefined)
      setMessageIsError(true)
      setMessage(sensorStartErrorMessage(error))
    } finally {
      operationRef.current = null
      setStarting(false)
    }
  }

  const markFloor = () => {
    if (!recording || !selectedRoute || isNegative || operationRef.current) return
    const next = markedFloor + 1
    setMarkedFloor(next)
    annotationsRef.current.push({
      type: 'floor',
      floor: next,
      atMs: Date.now() - startedAt,
    })
  }

  const markTurn = () => {
    if (!recording || operationRef.current) return
    setTurnCount((count) => count + 1)
    annotationsRef.current.push({
      type: 'turn',
      atMs: Date.now() - startedAt,
    })
  }

  const exportPendingBundle = async (bundle: DiagnosticBundle) => {
    const result = await exportBundle(sanitizeDiagnosticBundleForExport(bundle))
    if (result.shared) {
      pendingBundleRef.current = null
      setHasPendingBundle(false)
    }
    setMessage(result.message)
  }

  const reportExportFailure = (error: unknown) => {
    setMessageIsError(true)
    setMessage(`诊断包生成失败，${pendingBundleRef.current ? '样本仍保留，可重试导出' : '请重试结束采集'}：${error instanceof Error ? error.message : String(error)}`)
  }

  const retryExport = async () => {
    const bundle = pendingBundleRef.current
    if (!bundle || operationRef.current) return
    operationRef.current = 'export'
    setExporting(true)
    setMessageIsError(false)
    setMessage('正在重新导出本次采集…')
    try {
      await exportPendingBundle(bundle)
    } catch (error) {
      reportExportFailure(error)
    } finally {
      operationRef.current = null
      setExporting(false)
    }
  }

  const finishCapture = async () => {
    if (!recording || !selectedRoute || !recorderRef.current || operationRef.current) return
    operationRef.current = 'export'
    setRecording(false)
    setExporting(true)
    setMessageIsError(false)
    setMessage('正在整理本地诊断包…')
    try {
      const recorder = recorderRef.current
      const samples = await recorder.stop()
      const endedAt = Date.now()
      const durationMs = Math.max(0, endedAt - startedAt)
      const normalizedSamples = normalizeDiagnosticSamples(samples, startedAt)
      const quality = calculateDiagnosticQuality(
        normalizedSamples,
        20,
        durationMs,
      )
      const participant = participantId.trim()
      const brand = deviceBrand.trim().toLowerCase()
      const markedInvalid = await new Promise<boolean>((resolve) => {
        Alert.alert(
          '确认样本真值',
          `真实终点：${isNegative ? selectedRoute.startFloor : markedFloor}层\n采样质量：${quality.sampleQuality}\n请确认楼层标注正确；动作异常时将样本标记为无效。`,
          [
            {
              text: '标记无效并导出',
              style: 'destructive',
              onPress: () => resolve(true),
            },
            { text: '确认并导出', onPress: () => resolve(false) },
          ],
          { cancelable: false },
        )
      })
      const truthEndFloor = isNegative
        ? selectedRoute.startFloor
        : markedFloor
      const bundle: DiagnosticBundle = {
        version: DIAGNOSTIC_BUNDLE_VERSION,
        id: uid('diagnostic'),
        createdAt: 0,
        durationMs,
        activity,
        carryMode,
        routeTemplate: sanitizeDiagnosticRoute(selectedRoute),
        truth: {
          startFloor: selectedRoute.startFloor,
          endFloor: truthEndFloor,
          completedFloors: Math.max(
            0,
            truthEndFloor - selectedRoute.startFloor,
          ),
        },
        samples: normalizedSamples,
        annotations: annotationsRef.current,
        gaps: gapsRef.current,
        capture: {
          platform: process.env.EXPO_OS ?? 'unknown',
          systemVersion: String(Platform.Version),
          sampleIntervalTargetMs: 20,
          barometerAvailable,
          deviceCohortId: deviceCohortId.trim() || 'android-unknown',
          participantId: participant,
          deviceBrand: brand,
        },
        algorithmVersion: DIAGNOSTIC_ALGORITHM_VERSION,
        parameterVersion: DIAGNOSTIC_PARAMETER_VERSION,
        datasetId: 'collection-unassigned',
        routeModelVersion: selectedRoute.version,
        sampleQuality: markedInvalid ? 'invalid' : quality.sampleQuality,
        samplingStats: quality.samplingStats,
        barometerStats: quality.barometerStats,
        invalidReasons: markedInvalid
          ? [...quality.invalidReasons, 'marked_invalid_by_tester']
          : quality.invalidReasons,
      }
      pendingBundleRef.current = bundle
      setHasPendingBundle(true)
      recorderRef.current = undefined
      setSampleCount(samples.length)
      setElapsedMs(durationMs)
      await exportPendingBundle(bundle)
    } catch (error) {
      if (recorderRef.current) setRecording(true)
      reportExportFailure(error)
    } finally {
      operationRef.current = null
      setExporting(false)
    }
  }

  const requestLeave = () => {
    if (operationRef.current) {
      if (operationRef.current !== 'leave') {
        setMessageIsError(false)
        setMessage(operationRef.current === 'export' ? '正在导出本次采集，请稍等。' : '正在启动采集，请稍等。')
      }
      return
    }
    if (!recording && !pendingBundleRef.current) {
      navigation.goBack()
      return
    }
    Alert.alert(recording ? '正在采集' : '离开本次采集？', recording
      ? '退出会丢弃本次尚未导出的诊断数据。'
      : '退出后无法在此页重试导出。已经保存的文件不受影响。', [
      { text: recording ? '继续采集' : '留下并重试', style: 'cancel' },
      {
        text: '丢弃并退出',
        style: 'destructive',
        onPress: async () => {
          if (operationRef.current) return
          operationRef.current = 'leave'
          await recorderRef.current?.stop().catch(() => undefined)
          recorderRef.current = undefined
          pendingBundleRef.current = null
          setRecording(false)
          navigation.goBack()
        },
      },
    ])
  }

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!recording && !operationRef.current && !pendingBundleRef.current) return false
      requestLeave()
      return true
    })
    return () => subscription.remove()
  })

  const clock = formatDuration(elapsedMs)
  return (
    <View style={styles.page}>
      <GlassBackdrop />
      <Header title="传感器诊断" align="left" back onBackPress={requestLeave} rightLabel="关闭" onRightPress={requestLeave} />
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <ScrollView
        style={styles.flex}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: 24 },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={styles.hero}>
          <Text style={styles.eyebrow}>本机诊断</Text>
          <Text style={styles.title}>记录真实动作</Text>
        </View>
        <Card style={[getGlassSurfaceStyle(theme, 'card'), { padding: 16 }]}>
          <Text style={styles.annotationTitle}>本次采集设置</Text>
          {([
            ['compass', '参考路线', selectedRoute?.name ?? '未选择'],
            ['smartphone', '设备品牌', deviceBrand.trim() || '必填 · 未填'],
            ['run', '真实动作', ACTIVITY_OPTIONS.find(item => item.key === activity)?.label ?? '向上爬楼'],
            ['smartphone', '手机位置', carryMode === 'pocket' ? '裤子口袋' : '贴身腰包'],
            ['group', '设备分组', deviceCohortId],
            ['user', '采集者化名', participantId],
          ] as const).map(([icon, label, value]) => <Pressable key={label} disabled={configLocked} accessibilityRole="button"
            accessibilityState={{ disabled: configLocked }} accessibilityLabel={`${configLocked ? '' : '修改'}${label}，${value}`} onPress={() => setConfigOpen(true)}
            style={{ flexDirection: 'row', alignItems: 'center', minHeight: theme.tapMin, paddingVertical: 8, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.line }}>
            <UIIcon name={icon} size={22} color={theme.brandText} /><Text style={{ flex: 1, color: theme.mutedStrong, fontSize: 16 }}>{label}</Text>
            <Text style={{ flex: 1, textAlign: 'right', color: theme.ink, fontSize: 16, fontWeight: '800' }}>{value}</Text>
            {!configLocked ? <UIIcon name="chevron-right" size={18} color={theme.muted} /> : null}
          </Pressable>)}
        </Card>
        <FlowSheet visible={configOpen} title="本次采集设置" onClose={() => setConfigOpen(false)}>
          <Text style={styles.subtitle}>原始运动数据只保存在本机。导出文件会移除路线地点和经纬度；只有点击结束并导出才会打开系统分享。</Text>
        {validationMessage ? <Text accessibilityRole="alert" style={[styles.subtitle, { color: theme.redInk }]}>{validationMessage}</Text> : null}
        <Text style={styles.sectionLabel}>设备品牌（小写，例如 xiaomi）</Text>
        <TextInput
          value={deviceBrand}
          onChangeText={value => { setDeviceBrand(value); setValidationMessage('') }}
          editable={!recording}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={24}
          accessibilityLabel="设备品牌"
          placeholder="例如 xiaomi"
          placeholderTextColor={theme.muted}
          style={styles.cohortInput}
        />
        <Text style={styles.sectionLabel}>采集者化名（不要填姓名/手机号）</Text>
        <TextInput
          value={participantId}
          onChangeText={value => { setParticipantId(value); setValidationMessage('') }}
          editable={!recording}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={32}
          accessibilityLabel="采集者化名代码"
          accessibilityHint="只填写化名代码，例如 p01；不要填写真实姓名或联系方式"
          placeholder="例如 p01"
          placeholderTextColor={theme.muted}
          style={styles.cohortInput}
        />
        <Text style={styles.sectionLabel}>参考路线</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="参考路线">
        {routes.length ? (
          routes.map((route) => (
            <Pressable
              key={route.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: route.id === routeId, disabled: recording }}
              disabled={recording}
              onPress={() => chooseRoute(route)}
            >
              <Card
                raised
                style={
                  route.id === routeId
                    ? { ...styles.optionCard, ...styles.optionCardActive }
                    : styles.optionCard
                }
              >
                <View style={styles.optionHead}>
                  <Text style={styles.optionTitle}>{route.name}</Text>
                  {route.id === routeId ? <Text style={styles.optionSelected}>已选择</Text> : null}
                </View>
                <Text style={styles.optionDesc}>
                  {route.startFloor}层 → {route.endFloor}层 · {route.segments.length} 个模板段
                </Text>
              </Card>
            </Pressable>
          ))
        ) : (
          <Card raised>
            <Text style={styles.emptyText}>至少需要一条已经完成首次采集的路线。</Text>
          </Card>
        )}
        </View>

        <Text style={styles.sectionLabel}>真实动作</Text>
        <View style={styles.chipGrid} accessibilityRole="radiogroup" accessibilityLabel="真实动作">
          {ACTIVITY_OPTIONS.map((item) => (
            <Pressable
              key={item.key}
              accessibilityRole="radio"
              accessibilityState={{ checked: activity === item.key, disabled: recording }}
              disabled={recording}
              style={[
                styles.chip,
                activity === item.key && styles.chipActive,
              ]}
              onPress={() => setActivity(item.key)}
            >
              <Text
                style={[
                  styles.chipText,
                  activity === item.key && styles.chipTextActive,
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.sectionLabel}>手机位置</Text>
        <View style={styles.segmented} accessibilityRole="radiogroup" accessibilityLabel="手机位置">
          {([
            ['pocket', '裤袋'],
            ['waist', '腰部'],
          ] as const).map(([key, label]) => (
            <Pressable
              key={key}
              accessibilityRole="radio"
              accessibilityState={{ checked: carryMode === key, disabled: recording }}
              disabled={recording}
              style={[
                styles.segment,
                carryMode === key && styles.segmentActive,
              ]}
              onPress={() => setCarryMode(key)}
            >
              <Text
                style={[
                  styles.segmentText,
                  carryMode === key && styles.segmentTextActive,
                ]}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.sectionLabel}>匿名设备组</Text>
        <TextInput
          value={deviceCohortId}
          onChangeText={setDeviceCohortId}
          editable={!recording}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={32}
          accessibilityLabel="匿名设备组编号"
          placeholder="例如 android-a"
          placeholderTextColor={theme.muted}
          style={styles.cohortInput}
        />

        <Button title="完成设置" variant="secondary" onPress={() => setConfigOpen(false)} />
        </FlowSheet>
        <Card raised style={[getGlassSurfaceStyle(theme, 'feature'), styles.liveCard]}>
          <View style={styles.liveHead}>
            <Text style={styles.annotationTitle}>采集状态</Text>
            <Text style={{ color: recording ? theme.brandText : theme.mutedStrong, fontSize: 17, fontWeight: '800' }}>{recording ? '● 采集中' : exporting ? '正在导出' : hasPendingBundle ? '可重试导出' : '待机'}</Text>
          </View>
          <View style={{ alignItems: 'center', marginVertical: 8 }}>
            <DigitRun value={clock} color={theme.ink} fontSize={62} lineHeight={74} accessibilityLabel={`采集用时 ${describeReading(clock)}`} />
          </View>
          <View style={[styles.metrics, { borderTopWidth: 1, borderTopColor: theme.line, paddingTop: 10, marginTop: 0 }]}>
            {[
              ['样本', String(sampleCount)], ['气压计', barometerAvailable ? '有' : '无'],
              ['频率', `${elapsedMs > 0 ? Math.round((sampleCount * 1000) / elapsedMs) : 0} Hz`],
            ].map(([label, value]) => <View key={label} style={{ flex: 1, alignItems: 'center', gap: 4 }}>
              <Text style={[styles.metricLabel, { marginTop: 0 }]}>{label}</Text><Text style={[styles.metricValue, { fontSize: 24, lineHeight: 30 }]}>{value}</Text>
            </View>)}
          </View>
        </Card>
        {recording && !isNegative ? <Card style={[getGlassSurfaceStyle(theme, 'card'), { padding: 16 }]}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <Text style={styles.annotationTitle}>人工真值标注</Text>
            <Text style={[styles.annotationHint, { marginTop: 0 }]}>{markedFloor} 楼 · {turnCount} 次转弯</Text>
          </View>
          <View style={styles.annotationActions}>
            <Pressable accessibilityRole="button" accessibilityLabel={`标记到达 ${markedFloor + 1} 层`} accessibilityHint="双脚到达新楼层平台时点按" onPress={markFloor}
              style={[styles.annotationButton, { flex: 1.5, backgroundColor: theme.brand }]}><Text style={{ color: theme.onBrand, fontSize: 19, fontWeight: '900' }}>到达下一层 +1</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="标记刚刚完成的转弯" onPress={markTurn}
              style={[styles.annotationButton, { backgroundColor: 'transparent' }]}><Text style={{ color: theme.ink, fontSize: 16, fontWeight: '800' }}>标记转弯</Text></Pressable>
          </View>
        </Card> : null}
        {message ? <Text selectable accessibilityRole={messageIsError ? 'alert' : undefined} accessibilityLiveRegion={messageIsError ? 'polite' : undefined} style={[styles.message, messageIsError && { color: theme.redInk }]}>{message}</Text> : null}

      </ScrollView>
      <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
        {recording ? (
          <Button
            title="结束并导出"
            accessibilityLabel="结束传感器诊断并导出本地文件"
            onPress={finishCapture}
          />
        ) : hasPendingBundle ? (
          <>
            <Button title="重试导出本次采集" loading={exporting} onPress={retryExport} />
            <Button title="结束本次采集" variant="secondary" disabled={exporting} onPress={() => {
              if (operationRef.current) return
              Alert.alert('结束本次采集？', '结束后无法再重试导出本次样本。已经保存的文件不受影响。', [
                { text: '取消', style: 'cancel' },
                { text: '结束本次', style: 'destructive', onPress: () => {
                  if (operationRef.current) return
                  pendingBundleRef.current = null
                  setHasPendingBundle(false)
                  setMessageIsError(false)
                  setMessage('')
                } },
              ])
            }} />
          </>
        ) : (
          <Button
            title="开始诊断采集"
            accessibilityLabel="开始本地传感器诊断采集"
            onPress={startCapture}
            disabled={!selectedRoute || exporting || starting}
            loading={exporting || starting}
          />
        )}
      </View>
      </KeyboardAvoidingView>
    </View>
  )
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: theme.paper },
    flex: { flex: 1 },
    content: { paddingHorizontal: theme.pagePaddingH, paddingTop: 16, gap: 12 },
    hero: { gap: 8 },
    eyebrow: {
      color: theme.brandText,
      fontSize: theme.fontSmall,
      fontWeight: '900',
    },
    title: {
      color: theme.ink,
      fontSize: theme.fontTitle,
      lineHeight: 34,
      fontWeight: '900',
    },
    subtitle: {
      color: theme.mutedStrong,
      fontSize: theme.fontBase,
      lineHeight: 22,
    },
    sectionLabel: {
      marginTop: 24,
      marginBottom: 12,
      color: theme.ink,
      fontSize: 17,
      lineHeight: 24,
      fontWeight: '800',
    },
    optionCard: { padding: 16, marginBottom: 12 },
    optionCardActive: {
      borderWidth: 1,
      borderColor: theme.brandText,
      backgroundColor: theme.brandSoft,
    },
    optionHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      flexWrap: 'wrap',
    },
    optionTitle: { flex: 1, minWidth: 140, color: theme.ink, fontSize: theme.fontBase, lineHeight: 22, fontWeight: '800' },
    optionDesc: { marginTop: 8, color: theme.mutedStrong, fontSize: theme.fontSubtitle, lineHeight: 21 },
    optionSelected: { color: theme.brandText, fontSize: theme.fontSmall, lineHeight: 18, fontWeight: '800' },
    emptyText: { color: theme.muted, fontSize: theme.fontSubtitle, lineHeight: 21 },
    chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: {
      minHeight: theme.tapMin,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderRadius: theme.radiusMd,
      borderWidth: 1,
      borderColor: theme.line,
      backgroundColor: theme.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chipActive: { borderColor: theme.brandText, backgroundColor: theme.brandSoft },
    chipText: { color: theme.inkSoft, fontSize: theme.fontSubtitle, lineHeight: 21, fontWeight: '800' },
    chipTextActive: { color: theme.brandText, fontWeight: '900' },
    segmented: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      padding: 4,
      borderRadius: theme.radiusMd,
      backgroundColor: theme.surfaceSoft,
    },
    cohortInput: {
      minHeight: theme.tapMin,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderRadius: theme.radiusMd,
      borderWidth: 1,
      borderColor: theme.line,
      backgroundColor: theme.card,
      color: theme.ink,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
    },
    segment: {
      flex: 1,
      minHeight: theme.tapMin,
      minWidth: 100,
      paddingVertical: 12,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 10,
    },
    segmentActive: { backgroundColor: theme.card, ...theme.shadowSoft },
    segmentText: { color: theme.mutedStrong, fontSize: theme.fontSubtitle, lineHeight: 21, fontWeight: '800' },
    segmentTextActive: { color: theme.ink, fontWeight: '900' },
    liveCard: { padding: 16, borderRadius: theme.radiusLg },
    liveHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 12,
    },
    liveHeading: { flex: 1, minWidth: 120 },
    liveLabel: { color: theme.mutedStrong, fontSize: theme.fontSmall, lineHeight: 18 },
    liveValue: { marginTop: 8, color: theme.ink, fontSize: 20, lineHeight: 28, fontWeight: '900' },
    metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 16 },
    metricItem: {
      flexGrow: 1,
      flexBasis: '45%',
      minWidth: 0,
      paddingVertical: 12,
      borderRadius: theme.radiusMd,
      alignItems: 'center',
      backgroundColor: theme.cardSoft,
    },
    metricValue: {
      ...typography.digits,
      color: theme.ink,
      fontSize: 32,
      lineHeight: 42,
    },
    metricLabel: { marginTop: 4, color: theme.mutedStrong, fontSize: theme.fontSmall, lineHeight: 18 },
    annotationBlock: {
      marginTop: 16,
      paddingTop: 14,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.line,
    },
    annotationTitle: { color: theme.ink, fontSize: 17, lineHeight: 24, fontWeight: '800' },
    annotationHint: { marginTop: 4, color: theme.muted, fontSize: theme.fontSmall, lineHeight: 18 },
    annotationActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 12 },
    annotationButton: {
      flex: 1,
      minWidth: 120,
      minHeight: 56,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: theme.brandText,
      backgroundColor: theme.brandSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    annotationButtonValue: { color: theme.brandText, fontSize: 21, fontWeight: '900' },
    annotationButtonLabel: { marginTop: 4, color: theme.brandText, fontSize: theme.fontSmall, lineHeight: 18, fontWeight: '800' },
    message: { marginTop: sport.space.md, color: theme.mutedStrong, fontSize: theme.fontSmall, lineHeight: 18 },
    footer: { backgroundColor: theme.paper, borderTopWidth: 0, borderTopColor: theme.line, paddingHorizontal: theme.pagePaddingH, paddingTop: 8, gap: 8 },
  })
