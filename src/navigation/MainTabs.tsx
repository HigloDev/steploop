import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { type FlatList, Platform, Pressable, type ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { BlurTargetView, BlurView } from 'expo-blur'
import { BottomTabBarHeightCallbackContext, BottomTabBarProps, createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { TabActions, useNavigationState, useScrollToTop } from '@react-navigation/native'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { MainTabParamList } from './types'
import { getDockSelectionPaint, motion, typography, useTheme } from '../theme'
import { useReduceMotion } from '../hooks/use-reduce-motion'
import { GLASS_DOCK_CONTENT_HEIGHT, GLASS_DOCK_H_MARGIN, GLASS_DOCK_MARGIN } from '../components/glass-material'
import { UIIcon } from '../components/ui-icon'
import { triggerHaptic } from '../services/preferences'

const Tab = createBottomTabNavigator<MainTabParamList>()

type TabRouteName = keyof MainTabParamList
type TabIconName = 'climb' | 'coach' | 'records' | 'settings'

const TAB_ICON: Record<TabRouteName, TabIconName> = {
  Train: 'climb',
  Coach: 'coach',
  History: 'records',
  Profile: 'settings',
}

const TAB_LABEL: Record<TabRouteName, string> = { Train: '训练', Coach: '教练', History: '记录', Profile: '设置' }

const GLASS_TAB_RADIUS = 14
const GLASS_TAB_PADDING = 4
const GLASS_TAB_GAP = 5

/** 大字号时 Dock 同步增高，保证标签在 130% 字号下不裁切。 */
function glacierDockHeight(fontScale: number): number {
  return GLASS_DOCK_CONTENT_HEIGHT + Math.max(0, Math.ceil((fontScale - 1) * 20))
}

function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hex.slice(1).match(/../g)!.map(channel => parseInt(channel, 16))
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 每个 route 一个稳定 ref：换肤不重建、不重挂；BlurView 按当前 route 重新绑定。 */
const blurTargetRefs: Record<TabRouteName, React.RefObject<View | null>> = {
  Train: React.createRef<View>(),
  Coach: React.createRef<View>(),
  History: React.createRef<View>(),
  Profile: React.createRef<View>(),
}

const GlacierTargetReadyContext = createContext<Partial<Record<TabRouteName, boolean>>>({})
const GlacierMarkReadyContext = createContext<(name: TabRouteName) => void>(() => {})

function makeGlacierScreen(routeName: TabRouteName, resolveScreen: () => React.ComponentType<any>) {
  function GlacierScreen(props: any) {
    const Screen = resolveScreen()
    const markReady = useContext(GlacierMarkReadyContext)
    const selected = useNavigationState(state => state.routes[state.index]?.name === routeName)
    const theme = useTheme()
    const reduced = useReduceMotion()
    // A second tap on the current destination returns to its first action.
    const scroll = React.useRef<ScrollView | FlatList | null>(null)
    const top = React.useMemo(() => ({
      current: {
        scrollToTop() {
          const list = scroll.current
          if (!list) return
          if ('scrollToOffset' in list) list.scrollToOffset({ offset: 0, animated: !reduced })
          else list.scrollTo({ y: 0, animated: !reduced })
        },
      },
    }), [reduced])
    useScrollToTop(top)
    const entrance = useSharedValue(routeName === 'Train' || reduced ? 1 : 0)
    useEffect(() => {
      if (reduced) entrance.set(1)
      else if (selected) entrance.set(withTiming(1, { duration: motion.base, easing: Easing.out(Easing.cubic) }))
      else entrance.set(0)
    }, [selected, reduced, entrance])
    // Fade the paper over the new content. Compositing the full glass scene into
    // a translucent layer re-renders the blur target on every animation frame.
    const entranceStyle = useAnimatedStyle(() => ({ opacity: 0.2 * (1 - entrance.get()) }))
    return (
      <View style={styles.screenFrame}>
        <BlurTargetView
          ref={blurTargetRefs[routeName]}
          style={styles.screenFrame}
          onLayout={() => markReady(routeName)}
        >
          <Screen {...props} tabScrollRef={scroll} />
        </BlurTargetView>
        {!reduced && <Animated.View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.paper }, entranceStyle]} />}
      </View>
    )
  }
  GlacierScreen.displayName = `GlacierScreen(${routeName})`
  return GlacierScreen
}

const TrainTabScreen = makeGlacierScreen('Train', () => require('../pages/Home').default)
const CoachTabScreen = makeGlacierScreen('Coach', () => require('../pages/coach-home').default)
const HistoryTabScreen = makeGlacierScreen('History', () => require('../pages/History').default)
const ProfileTabScreen = makeGlacierScreen('Profile', () => require('../pages/Settings').default)

function GlassDockBackground({ routeName }: { routeName: TabRouteName }) {
  const theme = useTheme()
  const ready = useContext(GlacierTargetReadyContext)
  const supportsBlur = Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) >= 31)
  if (!supportsBlur || !ready[routeName]) {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: theme.card }]} />
  }
  const overlayFill = withAlpha(theme.glass.fill, theme.glass.dockOpacity)
  return (
    <>
      <BlurView
        blurTarget={Platform.OS === 'android' ? blurTargetRefs[routeName] : undefined}
        tint={Platform.OS === 'android' ? (theme.isDark ? 'dark' : 'light') : (theme.isDark ? 'systemUltraThinMaterialDark' : 'systemUltraThinMaterial')}
        intensity={theme.glass.blurIntensity}
        blurReductionFactor={theme.glass.blurReductionFactor}
        blurMethod={Platform.OS === 'android' ? 'dimezisBlurViewSdk31Plus' : 'none'}
        pointerEvents="none"
        style={StyleSheet.absoluteFill}
      />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: overlayFill }]} />
    </>
  )
}

/** 浮动玻璃胶囊位于内容之上，四个真实原生触区共用 React Navigation 的标签事件。 */
function GlacierDockBar(props: BottomTabBarProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { fontScale, width } = useWindowDimensions()
  const { index, routes } = props.state
  const focusedName = routes[index].name as TabRouteName
  const dockShadow = theme.elevation.level3.shadow
  const selectionPaint = getDockSelectionPaint(theme)
  const pressFill = withAlpha(theme.brand, theme.isDark ? 0.17 : 0.09)
  const dockHeight = glacierDockHeight(fontScale)
  const reportHeight = useContext(BottomTabBarHeightCallbackContext)
  const dockSlot = dockHeight + insets.bottom + GLASS_DOCK_MARGIN
  const reduced = useReduceMotion()
  const [settledRoute, setSettledRoute] = useState(focusedName)
  useEffect(() => {
    if (settledRoute === focusedName) return
    if (reduced) {
      setSettledRoute(focusedName)
      return
    }
    const timer = setTimeout(() => setSettledRoute(focusedName), motion.base)
    return () => clearTimeout(timer)
  }, [settledRoute, focusedName, reduced])
  const horizontalInset = Math.max(GLASS_DOCK_H_MARGIN, insets.left, insets.right)
  const tabWidth = (width - 2 * (horizontalInset + GLASS_TAB_PADDING) - GLASS_TAB_GAP * (routes.length - 1)) / routes.length
  const activeX = index * (tabWidth + GLASS_TAB_GAP)
  const position = useSharedValue(activeX)
  const activeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: position.get() }] }))

  useEffect(() => {
    position.set(reduced ? activeX : withSpring(activeX, motion.touchSpring))
  }, [activeX, position, reduced])

  return (
    <View collapsable={false} pointerEvents="box-none" style={[styles.dockSlot, { height: dockSlot, marginTop: -dockSlot }]}>
      <View
        onLayout={event => reportHeight?.(event.nativeEvent.layout.height)}
        style={[
          styles.dockFrame,
          {
            left: horizontalInset,
            right: horizontalInset,
            bottom: GLASS_DOCK_MARGIN + insets.bottom,
            height: dockHeight,
            borderRadius: theme.radius.lg,
            boxShadow: [{
              offsetX: 0,
              offsetY: 4,
              blurRadius: 16,
              spreadDistance: 0,
              color: theme.isDark ? 'rgba(0, 0, 0, 0.50)' : withAlpha(dockShadow.shadowColor, 0.12),
            }],
          },
        ]}
      >
        <View style={[styles.dockShell, { borderRadius: theme.radius.lg }]}>
          {settledRoute === focusedName ? <GlassDockBackground routeName={focusedName} />
            : <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: theme.card }]} />}
          <View accessibilityRole="tablist" style={styles.dockButtons}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.dockSelection,
                activeStyle,
                {
                  width: tabWidth,
                  borderColor: selectionPaint.stroke,
                  backgroundColor: selectionPaint.fill,
                },
              ]}
            />
            {routes.map((route, routeIndex) => {
              const name = route.name as TabRouteName
              const selected = routeIndex === index
              const color = selected ? selectionPaint.ink : theme.mutedStrong
              return (
                <Pressable
                  key={route.key}
                  accessibilityRole="tab"
                  accessibilityLabel={TAB_LABEL[name]}
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [styles.dockButton, pressed && { backgroundColor: pressFill }]}
                  onLongPress={() => props.navigation.emit({ type: 'tabLongPress', target: route.key })}
                  onPress={() => {
                    const event = props.navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true })
                    if (!selected && !event.defaultPrevented) {
                      props.navigation.dispatch({ ...TabActions.jumpTo(route.name, route.params), target: props.state.key })
                    }
                  }}
                >
                  <UIIcon name={TAB_ICON[name]} size={23} color={color} accessible={false} />
                  <Text style={{ fontSize: typography.caption.fontSize, color, fontWeight: selected ? '700' : '500' }}>
                    {TAB_LABEL[name]}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { borderRadius: theme.radius.lg, borderWidth: 1, borderColor: theme.glass.stroke, borderTopColor: theme.glass.highlight },
          ]}
        />
      </View>
    </View>
  )
}

function renderMainTabBar(props: BottomTabBarProps) {
  return <GlacierDockBar {...props} />
}

export default function MainTabs() {
  const { fontScale } = useWindowDimensions()
  const [readyRoutes, setReadyRoutes] = useState<Partial<Record<TabRouteName, boolean>>>({})
  const markReady = useCallback((name: TabRouteName) => {
    setReadyRoutes(prev => (prev[name] ? prev : { ...prev, [name]: true }))
  }, [])
  return (
    <GlacierMarkReadyContext.Provider value={markReady}>
    <GlacierTargetReadyContext.Provider value={readyRoutes}>
      <View style={styles.screenFrame}>
        <Tab.Navigator
          initialRouteName="Train"
          tabBar={renderMainTabBar}
          screenListeners={{ tabPress: () => { void triggerHaptic('selection') } }}
          screenOptions={({ route }) => ({
            headerShown: false,
            // The entering scene animates above. Detach the outgoing scene immediately
            // so the two glass surfaces never have to be composited together.
            animation: 'none',
            tabBarAccessibilityLabel: TAB_LABEL[route.name],
            tabBarStyle: {
              height: glacierDockHeight(fontScale),
              backgroundColor: 'transparent',
              borderTopWidth: 0,
              borderWidth: 0,
              paddingTop: 0,
              elevation: 0,
            },
          })}
        >
          <Tab.Screen name="Train" component={TrainTabScreen} options={{ title: '训练' }} />
          <Tab.Screen name="Coach" component={CoachTabScreen} options={{ title: '教练' }} />
          <Tab.Screen name="History" component={HistoryTabScreen} options={{ title: '记录' }} />
          <Tab.Screen name="Profile" component={ProfileTabScreen} options={{ title: '设置' }} />
        </Tab.Navigator>
      </View>
    </GlacierTargetReadyContext.Provider>
    </GlacierMarkReadyContext.Provider>
  )
}

const styles = StyleSheet.create({
  screenFrame: { flex: 1 },
  dockSlot: { position: 'relative', zIndex: 10 },
  dockFrame: {
    position: 'absolute',
    left: GLASS_DOCK_H_MARGIN,
    right: GLASS_DOCK_H_MARGIN,
  },
  dockShell: {
    flex: 1,
    overflow: 'hidden',
  },
  dockButtons: { flex: 1, flexDirection: 'row', gap: GLASS_TAB_GAP, padding: GLASS_TAB_PADDING },
  dockSelection: {
    position: 'absolute',
    left: GLASS_TAB_PADDING,
    top: GLASS_TAB_PADDING,
    bottom: GLASS_TAB_PADDING,
    borderWidth: 1,
    borderRadius: GLASS_TAB_RADIUS,
  },
  dockButton: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    borderRadius: GLASS_TAB_RADIUS,
  },
})
