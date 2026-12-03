import React, { useEffect, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { Easing, FadeIn, FadeOut } from 'react-native-reanimated'
import { useReduceMotion } from '../hooks/use-reduce-motion'
import { useTheme } from '../theme'

/** Keep the card and its layout mounted. Fast local reads finish before the skeleton appears. */
export function DataRefreshRegion({ busy, label, children, style }: {
  busy: boolean
  label: string
  children: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  const theme = useTheme()
  const reduced = useReduceMotion()
  const [showSkeleton, setShowSkeleton] = useState(false)
  const { fast, base, easing } = theme.motion
  useEffect(() => {
    if (!busy) {
      setShowSkeleton(false)
      return
    }
    const timer = setTimeout(() => setShowSkeleton(true), fast)
    return () => clearTimeout(timer)
  }, [busy, fast])
  const fades = useMemo(() => ({
    enter: FadeIn.duration(fast).easing(Easing.bezier(...easing.enter)),
    exit: FadeOut.duration(base).easing(Easing.bezier(...easing.exit)),
  }), [fast, base, easing])
  return (
    <View style={style}>
      <View
        pointerEvents={busy ? 'none' : 'auto'}
        accessibilityElementsHidden={busy}
        importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {busy ? <View
        pointerEvents="none" accessible accessibilityLabel={label} accessibilityState={{ busy: true }}
        style={StyleSheet.absoluteFill}
      /> : null}
      {busy && showSkeleton ? (
        <Animated.View
          pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          entering={reduced ? undefined : fades.enter}
          exiting={reduced ? undefined : fades.exit}
          style={[styles.mask, { backgroundColor: theme.card, borderRadius: theme.radius.lg }]}
        >
          <Animated.View style={[styles.lines, !reduced && pulse]}>
            <View style={[styles.line, styles.heading, { backgroundColor: theme.brandSoft }]} />
            <View style={[styles.line, styles.shortLine, { backgroundColor: theme.lineSoft }]} />
            <View style={[styles.line, styles.longLine, { backgroundColor: theme.lineSoft }]} />
          </Animated.View>
        </Animated.View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  mask: { ...StyleSheet.absoluteFill, justifyContent: 'center', paddingHorizontal: 16, overflow: 'hidden' },
  lines: { gap: 12 },
  line: { height: 14, borderRadius: 8 },
  heading: { height: 24, width: '44%' },
  shortLine: { width: '72%' },
  longLine: { width: '88%' },
})

const pulse = {
  animationName: { from: { opacity: 0.65 }, to: { opacity: 1 } },
  animationDuration: 800,
  animationDirection: 'alternate',
  animationTimingFunction: 'ease-in-out',
  animationIterationCount: 'infinite',
} as const
