// 应用入口：SafeAreaProvider + NavigationContainer + NativeStack。
// 启动时检查隐私协议，未同意则初始路由为 Privacy；首次使用展示引导。
// fusion-v1 流程：首页 → 全屏训练 → 结算；所有页面共用所选轻量玻璃主题和明暗模式。

import React, { useEffect, useRef, useState } from 'react'
import { useAppFontsReady } from './src/components/app-fonts'
import { ActivityIndicator, View } from 'react-native'
import { NavigationContainer } from '@react-navigation/native'
import { ReduceMotion, ReducedMotionConfig } from 'react-native-reanimated'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'

import { AppErrorBoundary } from './src/components/app-error-boundary'

import { RootStackParamList } from './src/navigation/types'
import { isPrivacyAgreed } from './src/services/privacy'
import { hasSeenOnboarding } from './src/services/onboarding'
import { useTheme, useWorkoutPalette } from './src/theme'
import { useReduceMotion } from './src/components/ui'
import { useAppearance } from './src/appearance'
import { hydrateAppearance } from './src/services/appearance'

const Stack = createNativeStackNavigator<RootStackParamList>()

// Prevent the native launch screen from revealing the JS tree before the
// persisted appearance, fonts and first navigation layout are ready.
try { void SplashScreen.preventAutoHideAsync().catch(() => undefined) } catch { /* optional native module */ }

function hideLaunchScreen() {
  try { void SplashScreen.hideAsync().catch(() => undefined) } catch { /* optional native module */ }
}

function AppContent() {
  const theme = useTheme()
  const fontsReady = useAppFontsReady()
  const appearance = useAppearance()
  const workoutPalette = useWorkoutPalette()
  const reduceMotion = useReduceMotion()
  const [ready, setReady] = useState(false)
  const [initialRoute, setInitialRoute] = useState<keyof RootStackParamList>('Main')
  const firstLayoutReady = useRef(false)

  useEffect(() => {
    void hydrateAppearance()
    let mounted = true
    isPrivacyAgreed()
      .then(async (agreed) => {
        if (!mounted) return
        if (!agreed) {
          setInitialRoute('Privacy')
        } else {
          const seenOnboarding = await hasSeenOnboarding().catch(() => false)
          if (!mounted) return
          setInitialRoute(seenOnboarding ? 'Main' : 'Onboarding')
        }
        if (mounted) setReady(true)
      })
      .catch(() => {
        if (!mounted) return
        setInitialRoute('Privacy')
        setReady(true)
      })
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!appearance.hydrated) return
    try { void SystemUI.setBackgroundColorAsync(theme.paper).catch(() => undefined) } catch { /* optional native module */ }
  }, [appearance.hydrated, theme.paper])

  if (!ready || !appearance.hydrated || !fontsReady) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.paper, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={theme.brandText} />
        <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      </View>
    )
  }

  return (
    <SafeAreaProvider>
      <ReducedMotionConfig mode={reduceMotion ? ReduceMotion.Always : ReduceMotion.Never} />
      <View style={{ flex: 1, backgroundColor: theme.paper }} onLayout={() => {
        if (firstLayoutReady.current) return
        firstLayoutReady.current = true
        hideLaunchScreen()
      }}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      <NavigationContainer
        theme={{
          dark: theme.isDark,
          colors: {
            primary: theme.brand,
            background: theme.paper,
            card: theme.card,
            text: theme.ink,
            border: theme.line,
            notification: theme.red,
          },
          fonts: {
            regular: { fontFamily: '', fontWeight: '400' },
            medium: { fontFamily: '', fontWeight: '500' },
            bold: { fontFamily: '', fontWeight: '700' },
            heavy: { fontFamily: '', fontWeight: '800' },
          },
        }}
      >
        <Stack.Navigator
          initialRouteName={initialRoute}
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: theme.paper },
            animation: reduceMotion ? 'none' : 'fade',
            animationDuration: theme.motion.base,
          }}
        >
          <Stack.Screen name="Privacy" getComponent={() => require('./src/pages/Privacy').default} />
          <Stack.Screen name="Onboarding" getComponent={() => require('./src/pages/Onboarding').default} />
          <Stack.Screen name="Main" getComponent={() => require('./src/navigation/MainTabs').default} />
          <Stack.Screen name="LocationPicker" getComponent={() => require('./src/pages/LocationPicker').default} />
          <Stack.Screen
            name="ClimbWorkout"
            getComponent={() => require('./src/pages/Workout').default}
            options={{
              gestureEnabled: false,
              contentStyle: { backgroundColor: workoutPalette.bg },
            }}
          />
          <Stack.Screen name="CoachCourse" getComponent={() => require('./src/pages/coach-course').default} />
          <Stack.Screen name="CoachGoal" getComponent={() => require('./src/pages/coach-goal').default} />
          <Stack.Screen name="CoachSession" getComponent={() => require('./src/pages/coach-session').default} />
          <Stack.Screen name="CoachRecords" getComponent={() => require('./src/pages/coach-records').default} />
          <Stack.Screen name="CoachReview" getComponent={() => require('./src/pages/coach-review').default} />
          <Stack.Screen name="WorkoutResult" getComponent={() => require('./src/pages/Summary').default} />
          <Stack.Screen name="ShareStudio" getComponent={() => require('./src/pages/ShareStudio').default} />
          <Stack.Screen name="WeeklyShare" getComponent={() => require('./src/pages/WeeklyShare').default} />
          <Stack.Screen name="Result" getComponent={() => require('./src/pages/Result').default} />
          <Stack.Screen name="DiagnosticCapture" getComponent={() => require('./src/pages/DiagnosticCapture').default} />
        </Stack.Navigator>
      </NavigationContainer>
      </View>
    </SafeAreaProvider>
  )
}

export default function App() {
  return (
    <AppErrorBoundary onRecoveryLayout={hideLaunchScreen}>
      <AppContent />
    </AppErrorBoundary>
  )
}
