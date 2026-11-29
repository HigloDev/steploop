import React from 'react'
import { Appearance, Pressable, ScrollView, StatusBar, Text, View } from 'react-native'

// Keep these fallback colors independent of theme initialization and animation.
const recoveryColors = {
  light: { paper: '#F5F7FB', ink: '#172338', muted: '#46566B', action: '#174DB0', onAction: '#FFFFFF' },
  dark: { paper: '#111B2C', ink: '#F4F7FF', muted: '#C0CCE0', action: '#A8C8FF', onAction: '#102849' },
}

function RecoveryScreen({ onRetry, onLayout }: { onRetry: () => void; onLayout?: () => void }) {
  const dark = Appearance.getColorScheme() === 'dark'
  const colors = dark ? recoveryColors.dark : recoveryColors.light
  return (
    <ScrollView onLayout={onLayout} style={{ flex: 1, backgroundColor: colors.paper }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 28, paddingVertical: 64 }}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <View style={{ gap: 20, width: '100%', maxWidth: 440, alignSelf: 'center' }}>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: 28, lineHeight: 38, fontWeight: '800' }}>页面暂时未能打开</Text>
        <Text accessibilityRole="alert" style={{ color: colors.muted, fontSize: 16, lineHeight: 26 }}>可以重新打开应用界面。此操作不会清空记录；返回首页后，请检查是否有待恢复的训练。</Text>
        <Pressable accessibilityRole="button" onPress={onRetry} style={{ minHeight: 48, padding: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.action }}>
          <Text style={{ color: colors.onAction, fontSize: 17, lineHeight: 24, fontWeight: '700' }}>重新打开</Text>
        </Pressable>
      </View>
    </ScrollView>
  )
}

/** Render failures unmount the workout so its normal checkpoint/cleanup runs.
 * Recovery remounts the app without clearing storage or starting a workout. */
export class AppErrorBoundary extends React.Component<React.PropsWithChildren<{ onRecoveryLayout?: () => void }>, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  componentDidCatch(error: Error) {
    console.warn('[app] 页面渲染失败', error)
  }

  private retry = () => this.setState({ hasError: false })

  render() {
    return this.state.hasError ? <RecoveryScreen onRetry={this.retry} onLayout={this.props.onRecoveryLayout} /> : this.props.children
  }
}
