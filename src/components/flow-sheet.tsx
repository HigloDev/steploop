import React from 'react'
import { ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { RNHostView } from '@expo/ui'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { isGlacier, useTheme } from '../theme'
import { FlowSheetChrome } from './flow-sheet-chrome'

/** Native sheet chrome with scrollable app content, including large text and forms. */
export function FlowSheet({ visible, title, onClose, busy = false, expanded = false, children }: {
  visible: boolean
  title: string
  onClose: () => void
  busy?: boolean
  expanded?: boolean
  children: React.ReactNode
}) {
  const theme = useTheme()
  const glass = isGlacier(theme)
  const insets = useSafeAreaInsets()
  const { height, width } = useWindowDimensions()
  const scrollMaxHeight = Math.max(0, Math.min(height * (expanded ? 0.90 : 0.82), height - insets.top - insets.bottom - 32))
  return (
    <FlowSheetChrome visible={visible} busy={busy} onClose={onClose} seedColor={theme.brand}
      colorScheme={theme.isDark ? 'dark' : 'light'} containerColor={glass ? theme.card : theme.cardSoft}>
        <RNHostView matchContents>
          <View style={{ width: Math.min(width, 640) }}>
            <ScrollView style={{ width: '100%', maxHeight: scrollMaxHeight, flexGrow: 0 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
              contentContainerStyle={{ paddingHorizontal: 24, paddingTop: busy ? 20 : 12, paddingBottom: Math.max(20, insets.bottom + 8), gap: 8 }}>
              <Text accessibilityRole="header" style={{ color: theme.ink, fontSize: 20, fontWeight: '700' }}>{title}</Text>
              <View style={{ gap: 12 }}>{children}</View>
            </ScrollView>
          </View>
        </RNHostView>
    </FlowSheetChrome>
  )
}
