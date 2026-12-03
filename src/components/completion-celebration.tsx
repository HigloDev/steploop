import React, { useEffect, useRef } from 'react'
import { Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { useReduceMotion } from '../hooks/use-reduce-motion'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { getPrimaryActionPaint, isMotionRing, typography, useTheme } from '../theme'
import { GlassBackdrop } from './glass-material'
import { GlacierCompletionArt } from './glacier-completion'
import { MotionBrandBadge, MotionCompletionHalo } from './motion-ring-graphics'
import { BrandMark } from './brand-mark'

/** 结算盖楼预览弹窗：与真实结算页共用同一套动画与封顶音效节拍（1610ms）。 */
export function CompletionCelebration({
  floors,
  ascentM,
  onDone,
  preview = false,
}: {
  floors: number
  ascentM: number
  onDone: () => void
  preview?: boolean
}) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { width, height, fontScale } = useWindowDimensions()
  const reduced = useReduceMotion()
  const action = getPrimaryActionPaint(theme)
  const artSize = Math.min(220, width - 96, Math.max(128, height * 0.29))
  const previewHeadline = (width - 56) / fontScale < 10 * typography.title.fontSize
    ? '一步一步，\n筑起一栋楼'
    : '一步一步，筑起一栋楼'
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useEffect(() => {
    // A settings demo stays available for its explicit exit and screen readers.
    if (preview) return
    const limit = setTimeout(() => doneRef.current(), reduced ? 3200 : 4800)
    return () => clearTimeout(limit)
  }, [preview, reduced])

  return (
    <Modal visible animationType={reduced ? 'none' : 'fade'} statusBarTranslucent navigationBarTranslucent onRequestClose={() => doneRef.current()}>
    <StatusBar style={theme.isDark ? 'light' : 'dark'} />
    <View
      accessibilityViewIsModal
      style={{
          flex: 1,
          backgroundColor: theme.paper,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 16,
          paddingHorizontal: 28,
      }}
    >
      <GlassBackdrop />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {isMotionRing(theme) ? (
          <MotionBrandBadge size={34}>
            <BrandMark size={19} color={theme.heroInk} />
          </MotionBrandBadge>
        ) : (
          <BrandMark size={28} color={theme.brandText} />
        )}
        <Text style={{ color: theme.ink, fontSize: 19, fontWeight: '800' }}>循阶</Text>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingVertical: 12 }}>
        <Text accessibilityRole="header" style={{ color: theme.brandInk, fontSize: 16, fontWeight: '700', letterSpacing: 2 }}>
          每一步，都在筑高
        </Text>
        <MotionCompletionHalo size={artSize} reducedMotion={reduced}>
          <GlacierCompletionArt floors={floors} size={artSize} fresh sound />
        </MotionCompletionHalo>
        <View
          style={{ alignItems: 'center', gap: 8 }}
          accessible
          accessibilityLabel={
            preview
              ? '盖楼结算预览，不生成训练记录'
              : `训练完成，已保存 ${floors} 层，爬升 ${Math.round(ascentM)} 米`
          }
        >
          <Text style={{ ...typography.title, color: theme.ink, textAlign: 'center' }}>
            {preview ? previewHeadline : `你又向上了 ${floors} 层`}
          </Text>
          <Text style={{ ...typography.body, color: theme.inkSoft, textAlign: 'center' }}>
            {preview ? '示例效果 · 不生成训练记录' : `累计爬升 ${Math.round(ascentM)} 米 · 成绩已保存`}
          </Text>
        </View>
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={preview ? '结束结算预览' : '查看本次成绩'}
        onPress={() => doneRef.current()}
        style={{ minHeight: 54, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', borderRadius: theme.radius.md, backgroundColor: action.fill }}
      >
        <Text style={{ ...typography.control, color: action.ink }}>{preview ? '结束预览' : '查看成绩'}</Text>
      </Pressable>
    </View>
    </Modal>
  )
}
