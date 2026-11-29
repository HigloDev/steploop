import React from 'react'
import { Platform } from 'react-native'
import { BottomSheet, Host } from '@expo/ui'
import { interactiveDismissDisabled } from '@expo/ui/swift-ui/modifiers'

export interface FlowSheetChromeProps {
  visible: boolean
  busy: boolean
  onClose: () => void
  seedColor: string
  containerColor: string
  colorScheme: 'light' | 'dark'
  children: React.ReactNode
}

export function FlowSheetChrome({ visible, busy, onClose, seedColor, containerColor, colorScheme, children }: FlowSheetChromeProps) {
  return (
    <Host colorScheme={colorScheme} seedColor={seedColor} style={{ position: 'absolute' }}>
      <BottomSheet isPresented={visible} onDismiss={() => { if (!busy) onClose() }}
        containerColor={containerColor} showDragIndicator={!busy} contentPadding={0}
        modifiers={Platform.OS === 'ios' ? [interactiveDismissDisabled(busy)] : undefined}>
        {children}
      </BottomSheet>
    </Host>
  )
}
