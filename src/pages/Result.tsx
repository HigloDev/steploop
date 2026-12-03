// 成绩页：从 getSession(id) 加载，展示楼层/爬升/用时/步数等，含"再爬一次"和"返回首页"。
// D06：新增「修正本轮最终楼层」入口 —— 原值保留、追加修正记录、重复提交同一值不产生新记录。

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { UIIcon, resolveUIIconName } from '../components/ui-icon'
import { Disclosure } from '../components/disclosure'
import { Header } from '../components/Header'
import { MetricText } from '../components/metric-text'
import { Button, Field, Metric, Pill } from '../components/ui'
import { isMotionRing, typography, useTheme, useThemeStyles, Theme } from '../theme'
import { GlassBackdrop, getGlassSurfaceStyle } from '../components/glass-material'
import { MotionHeroSurfaceArt } from '../components/motion-ring-graphics'
import { RootStackScreen } from '../navigation/types'
import { deleteSession, getRoute, getSession } from '../services/storage'
import { getWorkout, saveWorkout } from '../services/workout-storage'
import { listBuildings, loadFusionCheckpoint } from '../services/building-storage'
import { waitForFusionCleanup } from '../hooks/useFusionWorkout'
import { formatDuration } from '../core/math'
import { splitDurations, normalizeSession } from '../core/session'
import {
  applyRoundCorrection,
  summarizeCorrectionChain,
  CorrectionChainSummary,
} from '../core/corrections'
import { buildWorkoutFromSession, calculateWorkoutSummary } from '../core/workout-summary'
import { ClimbSession, ClimbWorkout, RouteTemplate } from '../core/types'
import { getFloorAchievementCount } from '../core/floors'

function sessionFloorCount(session: ClimbSession): number {
  if (session.floorConfirmation === 'pending') return 0
  return session.recognitionVersion === 'motion-v3' ? Math.max(0, session.finalFloor - session.startFloor)
    : getFloorAchievementCount(session.startFloor, session.finalFloor) || session.floorsCompleted
}

function dateText(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 把多轮训练记录的最后一轮映射回单轮视图，供本页复用既有渲染。
 * 修正后重新进入本页时（旧单轮会话已升级为训练记录）仍能看到修正后的成绩。
 */
function sessionViewFromWorkout(workout: ClimbWorkout, roundId?: string): ClimbSession {
  const round = workout.rounds.find(round => round.id === roundId) ?? workout.rounds[workout.rounds.length - 1]
  return {
    id: workout.id,
    templateId: workout.templateId,
    templateVersion: workout.templateVersion,
    startedAt: round.startedAt,
    endedAt: round.endedAt,
    startFloor: round.startFloor,
    finalFloor: round.finalFloor,
    floorsCompleted: round.floorsCompleted,
    ascentM: round.ascentM,
    steps: round.steps,
    confidence: round.confidence,
    complete: round.complete,
    floorConfirmation: round.floorConfirmation,
    recognitionVersion: round.recognitionVersion,
    events: round.events,
    floorSplits: round.floorSplits.map((split) => ({
      floor: split.floorTo,
      atMs: split.reachedAtMs,
      elapsedMs: split.splitDurationMs,
    })),
    interruptions: round.interruptions,
    durationMs: round.durationMs,
    averageFloorMs: round.averageFloorMs,
    bestFloorSplitMs: round.bestFloorSplitMs,
    routeSnapshot: {
      name: workout.routeSnapshot.name,
      locationName: workout.routeSnapshot.locationName,
      startFloor: workout.routeSnapshot.startFloor,
      endFloor: workout.routeSnapshot.endFloor,
      totalAscentM: workout.routeSnapshot.ascentPerRoundM,
    },
  }
}

/** 由单轮会话构造「修正目标」训练记录（与 buildWorkoutFromSession 同一 id，便于回读）。 */
function correctionTargetFor(
  storedWorkout: ClimbWorkout | undefined,
  session: ClimbSession,
): ClimbWorkout {
  return storedWorkout ?? buildWorkoutFromSession(session)
}

export default function ResultScreen({ navigation, route }: RootStackScreen<'Result'>) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const styles = useThemeStyles(makeStyles)
  const { id, roundId } = route.params
  const [session, setSession] = useState<ClimbSession | null>(null)
  const [correctionTarget, setCorrectionTarget] = useState<ClimbWorkout | null>(null)
  const [promoteOnSave, setPromoteOnSave] = useState(false)
  const [routeName, setRouteName] = useState('')
  const [statusTitle, setStatusTitle] = useState('')
  const [statusText, setStatusText] = useState('')
  const [floorSplits, setFloorSplits] = useState<
    Array<{ floor: number; time: string; split: string; fastest: boolean }>
  >([])
  const [loadError, setLoadError] = useState('')
  const [chain, setChain] = useState<CorrectionChainSummary | null>(null)
  const [manualCount, setManualCount] = useState(0)
  const [floorInput, setFloorInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [starting, setStarting] = useState(false)
  const startLock = useRef(false)

  const applyView = useCallback(
    (
      view: ClimbSession,
      options: {
        route?: RouteTemplate
        routeName: string
        target: ClimbWorkout
        promote: boolean
      },
    ) => {
      const normalized = normalizeSession(view, options.route)
      setSession(normalized)
      setCorrectionTarget(options.target)
      setPromoteOnSave(options.promote)
      setRouteName(options.routeName)
      const durations = splitDurations(normalized)
      const best = durations.length ? Math.min(...durations) : 0
      let title = '本次记录'
      let text = `路线匹配到${normalized.finalFloor}层，未到达模板终点。`
      if (normalized.complete) {
        title = '完整完成'
        text = '路线全程匹配，且没有检测到传感器中断。'
      } else if (normalized.interruptions.length) {
        text = '本次出现锁屏、切出应用或传感器断流，因此不是完整成绩。'
      } else if (normalized.confidence < 0.72) {
        text = '路线未完整匹配，系统保持最后确认楼层，没有补猜。'
      }
      setStatusTitle(title)
      if (normalized.floorConfirmation === 'pending') { title = '楼层待确认'; text = '脚步和时间已经保存，楼层还是估计值。请在下面确认实际到达楼层，确认后再计入成绩。'; setStatusTitle(title) }
      setStatusText(text)
      setFloorSplits(
        normalized.floorSplits.map((split, index) => ({
          floor: split.floor,
          time: formatDuration(split.elapsedMs),
          split: formatDuration(durations[index] ?? 0),
          fastest: best > 0 && durations[index] === best,
        })),
      )
      const lastRound =
        options.target.rounds.find(round => round.id === roundId) ?? options.target.rounds[options.target.rounds.length - 1]
      setChain(lastRound ? summarizeCorrectionChain(lastRound) : null)
      setManualCount(lastRound?.userCorrectionCount ?? 0)
      setFloorInput(String(normalized.finalFloor))
    },
    [roundId],
  )

  useEffect(() => {
    let mounted = true
    setSession(null)
    setLoadError('')
    const load = async () => {
      // D06：同一 id 可能已经升级为多轮训练记录（修正过），训练记录优先。
      const storedWorkout = await getWorkout(id).catch(() => undefined)
      if (storedWorkout && storedWorkout.rounds.length) {
        const storedRoute = await getRoute(storedWorkout.templateId).catch(
          () => undefined,
        )
        if (!mounted) return
        applyView(sessionViewFromWorkout(storedWorkout, roundId), {
          route: storedRoute,
          routeName:
            storedWorkout.routeSnapshot.locationName ||
            storedWorkout.routeSnapshot.name ||
            storedRoute?.name ||
            '已删除的路线',
          target: storedWorkout,
          promote: false,
        })
        return
      }

      const stored = await getSession(id)
      if (!mounted) return
      if (!stored) {
        setLoadError('记录不存在')
        Alert.alert('记录不存在', '该成绩可能已被删除。', [
          { text: '返回', onPress: () => navigation.navigate('Main', { screen: 'Train' }) },
        ])
        return
      }
      const storedRoute: RouteTemplate | undefined = await getRoute(
        stored.templateId,
      ).catch(() => undefined)
      if (!mounted) return
      const normalized = normalizeSession(stored, storedRoute)
      applyView(normalized, {
        route: storedRoute,
        routeName:
          normalized.routeSnapshot?.locationName ??
          storedRoute?.name ??
          '已删除的路线',
        target: correctionTargetFor(undefined, normalized),
        promote: true,
      })
    }
    load().catch((err) => {
      console.warn('[steploop] load session failed', err)
      if (mounted) setLoadError('加载失败')
    })
    return () => {
      mounted = false
    }
  }, [id, roundId, navigation, applyView])

  const submitCorrection = useCallback(async () => {
    if (!session || !correctionTarget || !correctionTarget.rounds.length || saving) return
    const parsed = Number.parseInt(floorInput.replace(/[^\d]/g, ''), 10)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      Alert.alert('楼层无效', '请输入有效的楼层数字。')
      return
    }
    const selectedIndex = correctionTarget.rounds.findIndex(round => round.id === roundId)
    const lastIndex = selectedIndex >= 0 ? selectedIndex : correctionTarget.rounds.length - 1
    const lastRound = correctionTarget.rounds[lastIndex]
    let correctedRound = applyRoundCorrection(
      lastRound,
      { finalFloor: parsed, ...(lastRound.floorConfirmation === 'pending' ? { complete: parsed > lastRound.startFloor } : {}) },
      { reason: '结果页人工修正最终楼层' },
    )
    // 幂等：重复提交同一楼层不追加记录，也不改写成绩来源/可信状态。
    if (correctedRound === lastRound && lastRound.floorConfirmation !== 'pending') {
      Alert.alert(
        '无需修正',
        `本轮最终楼层已经是 ${parsed} 层，没有新增修正记录。`,
      )
      return
    }
    correctedRound = { ...correctedRound, floorConfirmation: 'manual', completionSource: 'manual', trustworthy: false }
    const rounds = correctionTarget.rounds.map((round, index) =>
      index === lastIndex ? correctedRound : round,
    )
    // 训练级缓存总量按轮次重算，保证导出/备份/周累计与轮次详情同一口径。
    const nextWorkout: ClimbWorkout = {
      ...correctionTarget,
      rounds,
      totalFloorsCompleted: calculateWorkoutSummary(rounds, correctionTarget.startedAt, correctionTarget.endedAt).totalFloors,
      totalRoundsCompleted: calculateWorkoutSummary(rounds, correctionTarget.startedAt, correctionTarget.endedAt).completeRounds,
      bestRoundMs: calculateWorkoutSummary(rounds, correctionTarget.startedAt, correctionTarget.endedAt).bestRoundMs,
      averageRoundMs: calculateWorkoutSummary(rounds, correctionTarget.startedAt, correctionTarget.endedAt).averageRoundMs,
      totalAscentM: Number(
        rounds.reduce((sum, round) => sum + (round.floorConfirmation === 'pending' ? 0 : round.ascentM), 0).toFixed(1),
      ),
      totalSteps: rounds.reduce((sum, round) => sum + round.steps, 0),
      activeDurationMs: rounds.reduce((sum, round) => sum + round.durationMs, 0),
      userCorrectionCount: rounds.reduce(
        (sum, round) => sum + (round.corrections?.length ?? 0),
        0,
      ),
      trustQuality: 'degraded',
      personalBestEligible: false,
      completionSource: 'manual',
      updatedAt: Date.now(),
    }

    setSaving(true)
    try {
      await saveWorkout(nextWorkout)
      if (promoteOnSave) {
        // 旧单轮会话升级为多轮记录后删除，避免历史页出现同一条成绩的两张卡片。
        try {
          await deleteSession(id)
        } catch (error) {
          console.warn('[steploop] drop legacy session after correction failed', error)
        }
      }
      applyView(sessionViewFromWorkout(nextWorkout, roundId), {
        routeName:
          nextWorkout.routeSnapshot.locationName ||
          nextWorkout.routeSnapshot.name ||
          routeName,
        target: nextWorkout,
        promote: false,
      })
      Alert.alert(
        '修正已保存',
        `已确认到达 ${correctedRound.finalFloor} 楼。原来的估计值仍然保留。`,
      )
    } catch (error) {
      console.warn('[steploop] save round correction failed', error)
      Alert.alert('保存失败', '修正没有保存，原记录保持不变。')
    } finally {
      setSaving(false)
    }
  }, [
    applyView,
    correctionTarget,
    floorInput,
    id,
    roundId,
    promoteOnSave,
    routeName,
    saving,
    session,
  ])

  const repeatWorkout = async () => {
    if (!session || startLock.current) return
    startLock.current = true
    setStarting(true)
    try {
      await waitForFusionCleanup()
      const checkpoint = await loadFusionCheckpoint()
      if (checkpoint) {
        Alert.alert('还有一次训练未处理', '请先继续、保存或放弃上次训练。', [
          { text: '取消', style: 'cancel' },
          { text: '处理上次训练', onPress: () => navigation.navigate('ClimbWorkout', { resume: true }) },
        ])
        return
      }
      const buildings = await listBuildings()
      const routeId = session.templateId?.replace(/^legacy_/, '')
      const building = buildings.find(item => item.id === correctionTarget?.buildingId)
        ?? buildings.find(item => item.id === session.templateId)
        ?? (routeId ? buildings.find(item => item.legacyRouteId === routeId) : undefined)
      if (!building) {
        Alert.alert('找不到原楼栋', '历史成绩已保留。你可以回首页选另一栋楼，或重新标定。', [
          { text: '取消', style: 'cancel' },
          { text: '去训练首页', onPress: () => navigation.navigate('Main', { screen: 'Train' }) },
        ])
        return
      }
      navigation.navigate('ClimbWorkout', { templateId: building.id })
    } catch (error) {
      Alert.alert('暂时无法开始训练', error instanceof Error ? error.message : '读取楼栋或恢复点失败，请重试。')
    } finally {
      startLock.current = false
      setStarting(false)
    }
  }

  if (!session && !loadError) {
    return (
      <View style={styles.page}>
        <GlassBackdrop />
        <Header title="成绩" back align="left" rightContent={<View style={{ backgroundColor: theme.brandSoft, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8 }}><Text style={{ color: theme.brandText, fontSize: 13, fontWeight: '800' }}>旧版单轮记录</Text></View>} />
        <View style={styles.loading}>
          <Text style={styles.loadingText}>加载中…</Text>
        </View>
      </View>
    )
  }

  if (!session) {
    return (
      <View style={styles.page}>
        <GlassBackdrop />
        <Header title="成绩" back align="left" rightContent={<View style={{ backgroundColor: theme.brandSoft, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8 }}><Text style={{ color: theme.brandText, fontSize: 13, fontWeight: '800' }}>旧版单轮记录</Text></View>} />
        <View style={styles.loading}>
          <Text style={styles.loadingText}>{loadError || '记录不存在'}</Text>
          <Button title="返回首页" onPress={() => navigation.navigate('Main', { screen: 'Train' })} />
        </View>
      </View>
    )
  }

  const correctionCount = chain?.count ?? 0

  return (
    <View style={styles.page}>
      <GlassBackdrop />
      <Header title="成绩" back align="left" rightContent={<View style={{ backgroundColor: theme.brandSoft, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8 }}><Text style={{ color: theme.brandText, fontSize: 13, fontWeight: '800' }}>旧版单轮记录</Text></View>} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        style={styles.flex}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, { paddingBottom: 24 }]}
      >
        <View style={[getGlassSurfaceStyle(theme, 'card'), styles.hero]}>
          <UIIcon name="building" size={36} color={theme.brandText} />
          <View style={{ flex: 1 }}><Text style={styles.routeName}>{routeName}</Text>
            <Text style={styles.dateText}>{new Date(session.endedAt).getFullYear()} 年 {new Date(session.endedAt).getMonth() + 1} 月 {new Date(session.endedAt).getDate()} 日</Text></View>
          <View accessible accessibilityLabel={statusTitle} style={{ alignItems: 'center', gap: 4 }}>
            <UIIcon name={resolveUIIconName(session.complete ? 'check-circle' : 'alert-circle')} size={30} color={session.complete ? theme.brandText : theme.amber} />
            <Text style={{ color: session.complete ? theme.brandText : theme.amberInk, fontSize: 14, fontWeight: '800' }}>{statusTitle}</Text>
          </View>
        </View>

        <View style={[styles.achievement, isMotionRing(theme) && { backgroundColor: theme.heroSurface, overflow: 'hidden', borderWidth: 1, borderColor: theme.brandVisual.frostStroke }]}>
          {isMotionRing(theme) ? <MotionHeroSurfaceArt variant="summary" /> : null}
          <Text style={[styles.achievementLabel, isMotionRing(theme) && { color: theme.heroMuted }]}>本次完成</Text>
          <View style={styles.achievementLine}>
            <Text selectable numberOfLines={1} adjustsFontSizeToFit style={[styles.achievementValue, isMotionRing(theme) && { color: theme.heroAccent }]}>{sessionFloorCount(session)}</Text>
            <Text style={[styles.achievementUnit, isMotionRing(theme) && { color: theme.heroInk }]}>层</Text>
          </View>
          <MetricText selectable style={[styles.achievementDuration, isMotionRing(theme) && { color: theme.heroInk }]}>{`用时 ${formatDuration(session.durationMs ?? 0)}`}</MetricText>
        </View>
        <View style={[getGlassSurfaceStyle(theme, 'card'), { borderRadius: 20, paddingHorizontal: 16 }]}>
        <Disclosure icon="chart" marginTop={0} title="详细成绩" initiallyOpen compact>
          {[
            ['arrow-up', '上升高度', `${session.ascentM} 米`],
            ['shoe-print', '步数', `${session.steps} 步`],
            ['chart-bar', '平均单层', session.averageFloorMs ? `${Number((session.averageFloorMs / 1000).toFixed(1))} 秒` : '—'],
            ['lightning-bolt', '最快单层', session.bestFloorSplitMs ? `${Number((session.bestFloorSplitMs / 1000).toFixed(1))} 秒` : '—'],
          ].map(([icon, label, value]) => <View key={label} style={styles.detailRow}>
            <UIIcon name={resolveUIIconName(icon)} size={22} color={theme.brandText} />
            <Text style={[styles.detailLabel, { flex: 1 }]}>{label}</Text><MetricText style={styles.detailValue}>{value}</MetricText>
          </View>)}
        </Disclosure></View>
        <Disclosure icon="stairs" marginTop={0} title="修正最终楼层" summary={correctionCount || manualCount ? '已人工修正' : undefined}>
        <View style={styles.correctionCard}>
          <Text style={styles.correctionTitle}>修正本轮最终楼层</Text>
          <Text style={styles.correctionHint}>
            修正只追加记录：原值会保留，成绩来源标记为人工，且该轮不再进入算法学习、
            不会提高置信度。
          </Text>
          <Field
            label="实际到达楼层"
            value={floorInput}
            onChangeText={setFloorInput}
            keyboardType="number-pad"
            placeholder="例如 13"
          />
          <Button
            title="保存修正"
            onPress={submitCorrection}
            loading={saving}
            disabled={saving}
          />
          {chain?.corrected ? (
            <Text style={styles.chainText}>
              原值 {chain.originalFinalFloor} 层 → 修正值 {chain.latestFinalFloor} 层 ·
              已修正 {chain.count} 次
            </Text>
          ) : manualCount > 0 ? (
            <Text style={styles.chainText}>
              该轮为人工确认成绩 · 修正次数 {manualCount}
            </Text>
          ) : (
            <Text style={styles.chainText}>当前没有人工修正记录。</Text>
          )}
        </View>

        </Disclosure>
        <Disclosure icon="clock" marginTop={0} title="单层用时">
        {floorSplits.length > 0 ? (
          <View style={styles.splitCard}>
            <Text style={styles.splitTitle}>单层用时</Text>
            {floorSplits.map((split, index) => (
              <View key={`${split.floor}-${index}`} style={styles.splitRow}>
                <MetricText style={styles.splitFloor}>{`${split.floor}层`}</MetricText>
                <Text style={styles.splitTime}>{split.time}</Text>
                <MetricText
                  style={[
                    styles.splitDuration,
                    split.fastest && styles.splitFastest,
                  ]}
                >
                  {split.split + (split.fastest ? ' 最快' : '')}
                </MetricText>
              </View>
            ))}
          </View>
        ) : <Text style={styles.correctionHint}>这条旧版记录没有单层用时明细。</Text>}

        </Disclosure>
        <Disclosure icon="info" marginTop={0} title="更多训练信息">
          <Text style={styles.statusText}>{statusText}</Text>
          <Text style={styles.dateText}>{dateText(session.endedAt)}</Text>
        <View style={styles.detailCard}>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>起止楼层</Text>
            <MetricText style={styles.detailValue}>{`${session.startFloor}层 → ${session.finalFloor}层`}</MetricText>
          </View>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>置信度</Text>
            <MetricText style={styles.detailValue}>{`${Math.round(session.confidence * 100)}%`}</MetricText>
          </View>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>中断次数</Text>
            <MetricText style={styles.detailValue}>{String(session.interruptions.length)}</MetricText>
          </View>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>人工修正</Text>
            <MetricText style={styles.detailValue}>
              {correctionCount > 0
                ? `${correctionCount} 次`
                : manualCount > 0
                  ? '已人工确认'
                  : '无'}
            </MetricText>
          </View>
        </View>

        <Button
          title="再爬一次"
          variant="secondary"
          loading={starting}
          onPress={() => void repeatWorkout()}
        />
        </Disclosure>

      </ScrollView>
      <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
        <Button title="完成" onPress={() => navigation.navigate('Main', { screen: 'Train' })} />
      </View>
      </KeyboardAvoidingView>
    </View>
  )
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: theme.paper },
    flex: { flex: 1 },
    content: { paddingHorizontal: theme.pagePaddingH, paddingTop: 8, gap: 12 },
    loading: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 20,
    },
    loadingText: {
      color: theme.mutedStrong,
      fontSize: theme.fontBase,
      lineHeight: 22,
      marginBottom: 12,
    },
    hero: {
      gap: 12, flexDirection: 'row', alignItems: 'center',
     backgroundColor: theme.card, borderRadius: theme.radiusLg, padding: 14,},
    eyebrow: {
      color: theme.brandText,
      fontSize: theme.fontEyebrow,
      fontWeight: '700',
    },
    routeName: {
      color: theme.ink,
      fontSize: 18,
      fontWeight: '900',
      lineHeight: 24,
    },
    dateText: {
      color: theme.mutedStrong,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
    },
    statusRow: {
      paddingTop: 8,
    },
    statusText: {
      color: theme.inkSoft,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
    },
    metricGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 12,
    },
    metric: {
      flexGrow: 1,
      flexBasis: '45%',
      minWidth: 0,
    },
    detailCard: {
      paddingTop: 16,
    },
    detailRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 12,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.line,
    },
    detailLabel: {
      color: theme.mutedStrong,
      fontSize: 16,
      lineHeight: 24,
    },
    detailValue: {
      ...typography.label,
      color: theme.ink,
      fontSize: 18,
      lineHeight: 24,
    },
    correctionCard: {
      paddingTop: 8,
      gap: 12,
    },
    correctionTitle: {
      color: theme.ink,
      fontSize: 17,
      lineHeight: 24,
      fontWeight: '600',
    },
    correctionHint: {
      color: theme.mutedStrong,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
    },
    chainText: {
      color: theme.inkSoft,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
      fontWeight: '600',
    },
    splitCard: {
      paddingTop: 8,
    },
    splitTitle: {
      color: theme.ink,
      fontSize: 17,
      lineHeight: 24,
      fontWeight: '600',
      marginBottom: 12,
    },
    splitRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.line,
    },
    splitFloor: {
      color: theme.ink,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
      fontWeight: '600',
      minWidth: 56,
    },
    splitTime: {
      ...typography.digits,
      flex: 1,
      color: theme.muted,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
      minWidth: 72,
    },
    splitDuration: {
      color: theme.ink,
      fontSize: theme.fontSubtitle,
      lineHeight: 21,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    splitFastest: {
      color: theme.success,
    },
    achievement: { paddingVertical: 12, gap: 6, backgroundColor: theme.brand, borderRadius: theme.radiusXl, padding: 24, alignItems: 'center', marginTop: 0,},
    achievementLabel: { color: theme.onBrand, fontSize: 18, lineHeight: 25, fontWeight: '900',},
    achievementLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 },
    achievementValue: { ...typography.digits, color: theme.onBrand, fontSize: 110, lineHeight: 118, includeFontPadding: false, flexShrink: 1, minWidth: 0 },
    achievementUnit: { color: theme.onBrand, fontSize: 28, lineHeight: 36, fontWeight: '800',},
    achievementDuration: { ...typography.label, color: theme.onBrand, fontSize: 22, lineHeight: 30 },
    footer: { backgroundColor: theme.paper, borderTopWidth: 0, borderTopColor: theme.line, paddingHorizontal: theme.pagePaddingH, paddingTop: 8 },
  })
