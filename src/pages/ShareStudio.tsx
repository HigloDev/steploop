import { TrackedImageBackground } from '../components/tracked-image'
import { UIIcon } from '../components/ui-icon'
import * as Clipboard from 'expo-clipboard'
import * as MediaLibrary from 'expo-media-library/legacy'
import * as Sharing from 'expo-sharing'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { captureRef } from 'react-native-view-shot'

import { Disclosure } from '../components/disclosure'
import { Header } from '../components/Header'
import { BrandMark } from '../components/brand-mark'
import { BrandWordmark } from '../components/brand-wordmark'
import { MetricText } from '../components/metric-text'
import { Button } from '../components/ui'
import { formatCalories } from '../core/segmented-calories'
import { formatDuration } from '../core/math'
import { workoutCalories } from '../core/fusion-workout'
import { ClimbWorkout, WorkoutSummary } from '../core/types'
import {
  buildSharePayload,
  formatShareDate,
  formatShareDuration,
  isShareableResult,
  shareOutcomeFromSheetResult,
  ShareOutcome,
} from '../core/share-payload'
import { calculateWorkoutSummary } from '../core/workout-summary'
import { deriveTrainingProgress } from '../core/training-progress'
import { RootStackScreen } from '../navigation/types'
import { getWorkout, listWorkouts, saveWorkout } from '../services/workout-storage'
import { Theme, typography as themeTypography, useTheme, useThemeStyles, getPosterPalette, getThemeKey, isMotionRing } from '../theme'
import { getThemeStairwell } from '../skin-assets'
import { GlassBackdrop, getGlassSurfaceStyle } from '../components/glass-material'
import { MotionBrandBadge, MotionPosterBackdrop } from '../components/motion-ring-graphics'

type EditorTab = 'template' | 'copy' | 'size'
type PosterTemplate = 'hero' | 'editorial' | 'report' | 'streak'
type PosterRatio = '4:5' | '3:4' | '1:1'
type ShareAction = 'save' | 'share'
type PosterAsset = 'mark' | 'background'

interface WeekStats {
  floors: number
  ascentM: number
  workouts: number
  consecutiveWeeks: number
}

const LIGHT_STAIRCASE_IMAGE = require('../../assets/share/staircase-editorial-light.webp')
const DARK_STAIRCASE_IMAGE = require('../../assets/share/staircase-editorial-dark.webp')

const QUOTES = [
  '',
  '今天不走平路，\n只往上。',
  '把压力变成海拔。',
  '一步一步，向上生活。',
  '楼梯不会辜负每一步。',
  '这周也在向上。',
  '周周向上，不掉线。',
]

const RATIO_VALUES: Record<PosterRatio, number> = {
  '4:5': 1.25,
  '3:4': 4 / 3,
  '1:1': 1,
}

const TEMPLATE_LABELS: Record<PosterTemplate, string> = {
  hero: '简洁',
  editorial: '画报',
  report: '数据',
  streak: '本周累计',
}

interface PosterProps {
  workout: ClimbWorkout
  summary: WorkoutSummary
  quote: string
  width: number
  calories: number
  template: PosterTemplate
  ratio: PosterRatio
  onImageStatus?: (asset: PosterAsset, loaded: boolean) => void
  week?: WeekStats
}

export const SharePoster = React.forwardRef<View, PosterProps>(
  ({ workout, summary, quote, width, calories, template, ratio, week, onImageStatus }, ref) => {
    const compact = ratio === '1:1'
    const streak = template === 'streak'
    const unit = width / 320
    const theme = useTheme()
    const motionRing = isMotionRing(theme)
    const P = getPosterPalette(theme)
    const posterHeight = Math.round(width * RATIO_VALUES[ratio])
    const floors = streak ? week?.floors ?? 0 : summary.totalFloors
    const ascent = streak ? week?.ascentM ?? 0 : summary.totalAscentM
    const textBase = { color: P.ink, fontSize: 14 * unit }
    const footerText = { ...textBase, color: P.muted, fontSize: (compact ? 13 : 15) * unit, lineHeight: (compact ? 17 : 20) * unit, textAlign: 'center' as const, includeFontPadding: false }
    return <View ref={ref} collapsable={false} accessible accessibilityRole="image"
      accessibilityLabel={`成果海报：${floors} 层，日期 ${formatShareDate(workout.startedAt)}。地点与身份信息已隐藏。`}
      style={{ width, height: posterHeight, backgroundColor: P.background, overflow: 'hidden', borderRadius: 20 * unit }}>
      {motionRing && template !== 'editorial' ? <MotionPosterBackdrop width={width} height={posterHeight} variant="single" /> : null}
      {template === 'editorial' ? (
        <TrackedImageBackground
          identity={motionRing ? `share/motion-ring-editorial-${theme.isDark ? 'dark' : 'light'}` : `share/editorial-background-${theme.isDark ? 'dark' : 'light'}`}
          source={motionRing ? getThemeStairwell('motion-ring', theme.isDark ? 'dark' : 'light') : (theme.isDark ? DARK_STAIRCASE_IMAGE : LIGHT_STAIRCASE_IMAGE)}
          resizeMode="cover"
          fadeDuration={0}
          style={StyleSheet.absoluteFill}
          imageStyle={{ opacity: motionRing ? (theme.isDark ? 0.42 : 0.36) : (theme.isDark ? 0.22 : 0.14) }}
          onLoad={() => onImageStatus?.('background', true)}
          onError={() => onImageStatus?.('background', false)}
        />
      ) : null}
      <View style={{ flex: 1, padding: (compact ? 17 : 19) * unit, alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 * unit }}>
          {motionRing ? (
            <MotionBrandBadge size={Math.round((compact ? 28 : 34) * unit)}>
              <BrandMark size={19 * unit} color={theme.heroInk} onLoad={() => onImageStatus?.('mark', true)} onError={() => onImageStatus?.('mark', false)} />
            </MotionBrandBadge>
          ) : (
            <BrandMark size={(compact ? 28 : 32) * unit} color={P.orange} onLoad={() => onImageStatus?.('mark', true)} onError={() => onImageStatus?.('mark', false)} />
          )}
          <BrandWordmark color={P.ink} size={(compact ? 23 : 28) * unit} />
        </View>
        <Text allowFontScaling={false} numberOfLines={2} style={{ ...textBase, fontSize: (compact ? 22 : 28) * unit, fontWeight: '900', textAlign: 'center', lineHeight: (compact ? 27 : 34) * unit, includeFontPadding: false }}>{quote || (streak ? '这周也在向上' : '每一步向上')}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center' }}>
          <Text allowFontScaling={false} numberOfLines={1} adjustsFontSizeToFit style={{ ...themeTypography.digits, color: P.orange, fontSize: (compact ? 92 : 135) * unit, lineHeight: (compact ? 98 : 142) * unit, maxWidth: width * 0.65, includeFontPadding: false }}>{floors}</Text>
          <Text allowFontScaling={false} style={{ color: P.orange, fontSize: (compact ? 25 : 32) * unit, fontWeight: '900', marginLeft: 6 * unit, includeFontPadding: false }}>层</Text>
        </View>
        <View style={{ alignItems: 'center', gap: 3 * unit }}>
          <Text allowFontScaling={false} style={{ ...textBase, color: P.muted, fontWeight: '800', fontSize: (compact ? 17 : 21) * unit, includeFontPadding: false }}>
            实际爬升 <Text style={{ ...themeTypography.digits, color: P.orange, fontSize: (compact ? 22 : 26) * unit }}>{Math.round(ascent)}</Text> 米
          </Text>
          {template === 'report' ? <MetricText allowFontScaling={false} style={{ ...footerText, fontSize: 12 * unit }}>{`${summary.totalSteps} 步 · 估算 ${formatCalories(calories)} 千卡`}</MetricText> : null}
        </View>
        <View style={{ alignSelf: 'stretch', borderTopWidth: 1, borderTopColor: P.line, paddingTop: (compact ? 6 : 9) * unit, alignItems: 'center', gap: (compact ? 4 : 7) * unit }}>
          <MetricText allowFontScaling={false} style={{ ...footerText, fontWeight: '700' }}>{streak ? `本周训练 ${week?.workouts ?? 0} 次 · 连续 ${week?.consecutiveWeeks ?? 0} 周` : `净爬楼 ${formatDuration(summary.activeDurationMs)} · 完成 ${summary.completeRounds} 轮`}</MetricText>
          <Text allowFontScaling={false} style={footerText}>{formatShareDate(workout.startedAt).replace(/-/g, '.')}</Text>
        </View>
      </View>
    </View>
  },
)
SharePoster.displayName = 'SharePoster'

function PosterThumbnail({ active, disabled, template, workout, summary, calories, week, onPress }: {
  active: boolean; template: PosterTemplate; workout: ClimbWorkout; summary: WorkoutSummary;
  disabled: boolean; calories: number; week?: WeekStats; onPress: () => void
}) {
  const theme = useTheme()
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active, disabled }}
    accessibilityLabel={`${TEMPLATE_LABELS[template]}模板`} onPress={onPress} disabled={disabled}
    style={{ width: 112, padding: 4, borderRadius: 10, borderWidth: 2, borderColor: active ? theme.brandText : 'transparent' }}>
    <SharePoster width={100} ratio="4:5" template={template} workout={workout} summary={summary}
      calories={calories} week={week} quote={template === 'editorial' ? '持续向上' : template === 'report' ? '今天也向上了' : ''} />
  </Pressable>
}

export default function ShareStudioScreen({
  navigation,
  route: screenRoute,
}: RootStackScreen<'ShareStudio'>) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { width: windowWidth, fontScale } = useWindowDimensions()
  const stackActions = windowWidth <= 340 && fontScale >= 1.2
  const styles = useThemeStyles(makeStyles)
  const [workout, setWorkout] = useState<ClimbWorkout | null>(null)
  const [summary, setSummary] = useState<WorkoutSummary | null>(null)
  const [week, setWeek] = useState<WeekStats | null>(null)
  const [quote, setQuote] = useState(QUOTES[0])
  const [template, setTemplate] = useState<PosterTemplate>('hero')
  const [ratio, setRatio] = useState<PosterRatio>('4:5')
  const [editorTab, setEditorTab] = useState<EditorTab>('template')
  const [busyAction, setBusyAction] = useState<'save' | 'share' | null>(null)
  const busyRef = useRef(false)
  const [lastAction, setLastAction] = useState<ShareAction | null>(null)
  const [lastOutcome, setLastOutcome] = useState<ShareOutcome | null>(null)
  const posterRef = useRef<View>(null)
  const [posterAttempt, setPosterAttempt] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const posterWidth = Math.min(312, windowWidth - 64)
  const posterKey = JSON.stringify([getThemeKey(theme), template, ratio, quote, posterWidth, screenRoute.params.id, loadAttempt, posterAttempt])
  const poster = useMemo(() => ({ key: posterKey }), [posterKey])
  const latestPoster = useRef(poster)
  latestPoster.current = poster
  const [assets, setAssets] = useState<{ poster: typeof poster; mark?: boolean; background?: boolean }>()
  const currentAssets = assets?.poster === poster ? assets : undefined
  const posterFailed = currentAssets?.mark === false || currentAssets?.background === false
  const posterReady = currentAssets?.mark === true && (template !== 'editorial' || currentAssets.background === true)
  const editorLocked = busyAction !== null
  const exportDisabled = editorLocked || !posterReady || posterFailed

  const updateImageStatus = (asset: PosterAsset, loaded: boolean) => {
    if (latestPoster.current !== poster) return
    setAssets(previous => ({ ...(previous?.poster === poster ? previous : { poster }), [asset]: loaded }))
  }

  useEffect(() => {
    let mounted = true
    setLoadError('')
    setWorkout(null)
    setSummary(null)
    setWeek(null)
    const load = async () => {
      try {
        const stored = await getWorkout(screenRoute.params.id)
        if (!stored) throw new Error('训练记录不存在')
        const all = await listWorkouts()
        if (!mounted) return
        const progress = deriveTrainingProgress(all, stored.endedAt ?? stored.startedAt)
        setWorkout(stored)
        setSummary(
          calculateWorkoutSummary(
            stored.rounds,
            stored.startedAt,
            stored.endedAt,
          ),
        )
        setWeek({ floors: progress.floors, ascentM: progress.ascentM, workouts: progress.validWorkouts, consecutiveWeeks: progress.consecutiveWeeks })
      } catch (error) {
        if (mounted) setLoadError(error instanceof Error && error.message === '训练记录不存在' ? '这条训练记录不存在。' : '暂时无法读取成绩，请重试。')
      }
    }
    void load()
    return () => { mounted = false }
  }, [screenRoute.params.id, loadAttempt])

  const capturePoster = async (target: View) => {
    const verifyTarget = () => {
      if (latestPoster.current !== poster || posterRef.current !== target) {
        throw new Error('海报样式已变化，请等待准备完成后重新导出。')
      }
    }
    verifyTarget()
    const uri = await captureRef(target, {
      format: 'png',
      quality: 1,
      width: 1080,
      height: Math.round(1080 * RATIO_VALUES[ratio]),
      result: 'tmpfile',
    })
    verifyTarget()
    return uri
  }

  const markPosterCreated = async () => {
    if (!workout || workout.sharePosterCreatedAt) return
    const updated = { ...workout, sharePosterCreatedAt: Date.now() }
    await saveWorkout(updated)
    setWorkout(updated)
  }

  /**
   * D10 验收 2：保存 / 分享的统一收口。
   *
   * 只有 `isShareableResult` 为真（即 'success'）才写「已生成分享海报」记录并给出成功文案；
   * 'cancelled'（用户取消 / 系统面板未回报）与 'failed' 一律不写记录、不显示成功。
   */
  const settleShareResult = async (
    action: ShareAction,
    outcome: ShareOutcome,
    detail?: string,
  ) => {
    setLastAction(action)
    setLastOutcome(outcome)
    if (!isShareableResult(outcome)) {
      if (!detail) return
      Alert.alert(
        outcome === 'failed'
          ? action === 'save'
            ? '保存失败'
            : '分享失败'
          : action === 'save'
            ? '未保存'
            : '未确认分享结果',
        detail,
      )
      return
    }
    await markPosterCreated()
    Alert.alert('完成', '海报已保存到相册，并记入分享记录。')
  }

  const savePoster = async () => {
    const target = posterRef.current
    if (!workout || !target || exportDisabled || busyRef.current) return
    busyRef.current = true
    setBusyAction('save')
    try {
      const permission = await MediaLibrary.requestPermissionsAsync(true)
      if (permission.status !== 'granted') {
        await settleShareResult(
          'save',
          'cancelled',
          '没有获得相册权限，海报没有保存，也不会计入分享记录。',
        )
        return
      }
      const uri = await capturePoster(target)
      await MediaLibrary.saveToLibraryAsync(uri)
      await settleShareResult('save', 'success')
    } catch (error) {
      await settleShareResult(
        'save',
        'failed',
        error instanceof Error ? error.message : '请稍后再试。',
      )
    } finally {
      busyRef.current = false
      setBusyAction(null)
    }
  }

  const sharePoster = async () => {
    const target = posterRef.current
    if (!workout || !target || exportDisabled || busyRef.current) return
    busyRef.current = true
    setBusyAction('share')
    try {
      const available = await Sharing.isAvailableAsync()
      if (!available) {
        await settleShareResult(
          'share',
          'failed',
          '这台设备没有可用的分享方式。',
        )
        return
      }
      const uri = await capturePoster(target)
      await Sharing.shareAsync(uri, {
        mimeType: 'image/png',
        dialogTitle: '分享我的爬楼成果',
      })
      // 分享面板返回 ≠ 用户真的发出去了（Android chooser 恒返回 sharedAction，
      // iOS 也不回报结果），所以这里按「未确认」收口：不写记录、不显示成功。
      await settleShareResult(
        'share',
        shareOutcomeFromSheetResult('resolved'),
      )
    } catch (error) {
      await settleShareResult(
        'share',
        'failed',
        error instanceof Error ? error.message : '无法生成分享海报。',
      )
    } finally {
      busyRef.current = false
      setBusyAction(null)
    }
  }

  const copyWorkoutData = async () => {
    if (!workout || !summary) return
    // D10：分享文本只能由 core/share-payload 生成（地点/身份/时分秒已剔除），
    // 页面不得再自行拼接任何一行分享文案。
    const payload = buildSharePayload({
      workout,
      mode: 'summary',
      includeRouteName: false,
      includeDate: true,
    })
    const text = `${payload.title}\n${payload.body}`

    try {
      await Clipboard.setStringAsync(text)
      Alert.alert(
        '复制成功',
        `运动数据已经复制，并已剔除 ${payload.redacted.length} 项隐私字段（地点、身份、时分秒），可以直接交给文生图软件。`,
      )
    } catch {
      Alert.alert('复制失败', '暂时无法复制运动数据，请稍后再试。')
    }
  }

  if (!workout || !summary) {
    return (
      <View style={styles.page}>
        <GlassBackdrop />
        <Header title="分享成绩" back />
        <View style={styles.center}>
          <Text
            style={styles.loadingText}
            accessibilityLiveRegion="polite"
            accessibilityLabel={loadError || '正在制作你的成果'}
          >
            {loadError || '正在制作你的成果…'}
          </Text>
          {loadError ? <>
            <Button title="重新读取" onPress={() => setLoadAttempt(value => value + 1)} />
            <Button title="返回训练总结" style={{ marginTop: 12 }} variant="secondary" onPress={() => navigation.goBack()} />
          </> : <ActivityIndicator color={theme.brandText} />}
        </View>
      </View>
    )
  }

  // 热量按爬升机械功 + 活动/休息代谢估算（与结算页同一口径）。
  const calories = workoutCalories(workout)
  // D10：页面不再自己拼分享文案；隐私剔除结果（redacted）由纯函数给出，UI 只负责展示。
  const sharePayload = buildSharePayload({
    workout,
    mode: 'summary',
    includeRouteName: false,
    includeDate: true,
  })
  const editorTabs: Array<{ key: EditorTab; label: string }> = [
    { key: 'template', label: '模板' },
    { key: 'copy', label: '文案' },
    { key: 'size', label: '尺寸' },
  ]
  const outcomeLabel = (() => {
    if (!lastOutcome) return ''
    if (isShareableResult(lastOutcome)) {
      return '已确认保存成功，并记入分享记录。'
    }
    if (lastAction === 'share') {
      return '未确认分享结果：系统分享面板不会回报用户是否真的发出，本次不计为成功。'
    }
    return lastOutcome === 'failed'
      ? '操作失败：没有记入分享记录。'
      : '已取消：没有记入分享记录。'
  })()

  return (
    <View style={styles.page}>
      <GlassBackdrop />
      <Header title="分享成绩" back />
      <ScrollView
        style={styles.flex}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, { paddingBottom: 32 }]}
      >
        <View style={styles.previewHeading}>
          <Text style={styles.previewLabel}>成果预览</Text>
          <Text style={styles.previewRatio}>{ratio}</Text>
        </View>
        <View style={styles.previewWrap}>
          <SharePoster
            key={poster.key}
            ref={posterRef}
            onImageStatus={updateImageStatus}
            workout={workout}
            summary={summary}
            quote={quote}
            width={posterWidth}
            calories={calories}
            template={template}
            ratio={ratio}
            week={week ?? undefined}
          />
        </View>
        {posterFailed ? (
          <>
            <Text accessibilityRole="alert" style={{ color: theme.redInk }}>海报图片加载失败，请重新加载后再导出。</Text>
            <Button title="重新加载海报" variant="secondary" disabled={editorLocked} onPress={() => {
              if (!busyRef.current) setPosterAttempt(value => value + 1)
            }} />
          </>
        ) : !posterReady ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.inkSoft }}>正在准备海报…</Text>
        ) : null}
        <View
          style={styles.privacyRow}
          accessible
          accessibilityRole="text"
          accessibilityLabel={'分享内容已隐藏 ' + sharePayload.redacted.length + ' 项隐私字段：' + sharePayload.redacted.join('、')}
        >
          <UIIcon name="lock" size={16} color={theme.mutedStrong} />
          <Text style={styles.privacyText}>地点已隐藏 · 不含身份信息</Text>
        </View>
        {outcomeLabel ? <Text style={styles.outcomeText} accessibilityLiveRegion="polite" accessibilityLabel={outcomeLabel}>{outcomeLabel}</Text> : null}

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}><Text accessibilityRole="header" style={styles.sectionTitle}>海报样式</Text>
        <View style={styles.editorTabs} accessibilityRole="tablist">
          {editorTabs.map(tab => <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: editorTab === tab.key }}
            onPress={() => setEditorTab(tab.key)}
            style={[styles.editorTab, editorTab === tab.key && styles.editorTabActive]}
          ><Text style={[styles.editorTabText, editorTab === tab.key && styles.editorTabTextActive]}>{tab.label}</Text></Pressable>)}
        </View>

        </View>
        {editorTab === 'template' ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbnailRow}>
          {(['hero', 'editorial', 'report', 'streak'] as PosterTemplate[]).map(value => <PosterThumbnail
            key={value}
            active={template === value}
            disabled={editorLocked}
            template={value}
            workout={workout} summary={summary} calories={calories} week={week ?? undefined}
            onPress={() => { if (!busyRef.current) setTemplate(value) }}
          />)}
        </ScrollView> : null}

        {editorTab === 'copy' ? <View style={styles.optionList}>
          {QUOTES.map(item => <Pressable
            key={item}
            accessibilityRole="button"
            accessibilityState={{ selected: quote === item, disabled: editorLocked }}
            accessibilityLabel={item.replace('\n', '') || '无文案'}
            disabled={editorLocked}
            onPress={() => { if (!busyRef.current) setQuote(item) }}
            style={[getGlassSurfaceStyle(theme, 'card'), styles.option, quote === item && styles.optionActive]}
          >
            <Text style={[styles.optionText, quote === item && styles.optionTextActive]}>{item.replace('\n', '') || '无文案'}</Text>
          </Pressable>)}
        </View> : null}

        {editorTab === 'size' ? <View style={styles.sizeRow}>
          {(Object.keys(RATIO_VALUES) as PosterRatio[]).map(item => <Pressable
            key={item}
            accessibilityRole="button"
            accessibilityState={{ selected: ratio === item, disabled: editorLocked }}
            accessibilityLabel={item + ' ' + (item === '4:5' ? '社交平台' : item === '3:4' ? '手机海报' : '方形图片')}
            disabled={editorLocked}
            onPress={() => { if (!busyRef.current) setRatio(item) }}
            style={[getGlassSurfaceStyle(theme, 'card'), styles.sizeOption, ratio === item && styles.sizeOptionActive]}
          >
            <Text style={[styles.sizeValue, ratio === item && styles.sizeValueActive]}>{item}</Text>
            <Text style={styles.sizeHint}>{item === '4:5' ? '社交平台' : item === '3:4' ? '手机海报' : '方形图片'}</Text>
          </Pressable>)}
        </View> : null}

        <Disclosure icon="file-text" title="复制成绩数据" summary="文字分享">
          <Text style={styles.copyNote}>仅复制运动摘要，地点、身份与具体时分秒已剔除。</Text>
          <Button title="复制数据" variant="secondary" disabled={busyAction !== null} onPress={copyWorkoutData} />
        </Disclosure>
      </ScrollView>
      <View style={[getGlassSurfaceStyle(theme, 'overlay'), styles.dock, stackActions && { flexDirection: 'column', gap: 8 }, { paddingBottom: insets.bottom + 12 }]}>
        <Button
          title={busyAction === 'save' ? '保存中…' : '保存图片'}
          variant="secondary"
          fullWidth={false}
          style={!stackActions && styles.dockButton}
          accessibilityLabel="保存图片到相册"
          accessibilityState={{ disabled: exportDisabled, busy: busyAction === 'save' }}
          disabled={exportDisabled}
          onPress={savePoster}
        />
        <Button
          title={busyAction === 'share' ? '生成中…' : '立即分享'}
          fullWidth={false}
          style={!stackActions && styles.dockButton}
          accessibilityLabel="立即分享海报"
          accessibilityState={{ disabled: exportDisabled, busy: busyAction === 'share' }}
          disabled={exportDisabled}
          onPress={sharePoster}
        />
      </View>
    </View>
  )
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: theme.paper },
    flex: { flex: 1 },
    content: { paddingHorizontal: theme.pagePaddingH, paddingTop: 4, gap: 10,},
    center: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 },
    loadingText: { color: theme.mutedStrong, fontSize: 15, lineHeight: 22, marginBottom: 24 },
    previewHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    previewLabel: { color: theme.ink, fontSize: 16, lineHeight: 21, fontWeight: '800',},
    previewRatio: { color: theme.mutedStrong, fontSize: 12, lineHeight: 18, fontVariant: ['tabular-nums'] },
    previewWrap: { alignItems: 'center', paddingVertical: 0, backgroundColor: 'transparent', borderRadius: 20 },
    privacyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 32 },
    privacyText: { color: theme.mutedStrong, fontSize: 12, lineHeight: 18, flexShrink: 1 },
    sectionTitle: { color: theme.ink, fontSize: 20, lineHeight: 24, fontWeight: '900', marginTop: 0 },
    editorTabs: { flexDirection: 'row', flex: 1, minWidth: 210, padding: 3, borderRadius: 24, backgroundColor: theme.card, gap: 0 },
    editorTab: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 4 },
    editorTabActive: { backgroundColor: theme.brand,},
    editorTabText: { color: theme.mutedStrong, fontSize: 14, lineHeight: 21, fontWeight: '500' },
    editorTabTextActive: { color: theme.onBrand, fontWeight: '800',},
    thumbnailRow: { flexDirection: 'row', flexWrap: 'nowrap', gap: 8,},
    optionList: { gap: 8 },
    option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.card },
    optionActive: { borderColor: theme.brandText, backgroundColor: theme.brandSoft },
    optionText: { flex: 1, color: theme.ink, fontSize: 15, lineHeight: 22 },
    optionTextActive: { color: theme.brandText, fontWeight: '600' },
    sizeRow: { flexDirection: 'row', gap: 12 },
    sizeOption: { flex: 1, minHeight: 88, alignItems: 'center', justifyContent: 'center', padding: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.card },
    sizeOptionActive: { borderColor: theme.brandText, backgroundColor: theme.brandSoft },
    sizeValue: { ...themeTypography.digits, color: theme.ink, fontSize: 24, lineHeight: 32 },
    sizeValueActive: { color: theme.brandText },
    sizeHint: { marginTop: 4, color: theme.mutedStrong, fontSize: 12, lineHeight: 18, textAlign: 'center' },
    copyNote: { color: theme.mutedStrong, fontSize: 14, lineHeight: 21, marginBottom: 16 },
    outcomeText: { color: theme.mutedStrong, fontSize: 14, lineHeight: 21 },
    dock: { flexDirection: 'row', gap: 12, paddingHorizontal: 20, paddingTop: 8, backgroundColor: theme.card, borderRadius: 0, borderWidth: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.line },
    dockButton: { flex: 1, minWidth: 0 },
  })
