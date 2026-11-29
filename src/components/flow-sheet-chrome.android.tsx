import React, { useEffect, useRef, useState } from 'react'
import { Host, ModalBottomSheet, type ModalBottomSheetRef } from '@expo/ui/jetpack-compose'
import type { FlowSheetChromeProps } from './flow-sheet-chrome'

// The universal sheet exposes back/outside settings but not Compose's drag lock.
export function FlowSheetChrome({ visible, busy, onClose, seedColor, containerColor, colorScheme, children }: FlowSheetChromeProps) {
  const sheet = useRef<ModalBottomSheetRef>(null)
  const [mounted, setMounted] = useState(visible)
  useEffect(() => {
    if (visible) { setMounted(true); return }
    if (!sheet.current) { setMounted(false); return }
    let current = true
    void sheet.current.hide().catch(() => undefined).finally(() => { if (current) setMounted(false) })
    return () => { current = false }
  }, [visible])
  if (!mounted) return null

  return (
    <Host colorScheme={colorScheme} seedColor={seedColor} style={{ position: 'absolute' }} pointerEvents="none">
      <ModalBottomSheet ref={sheet} onDismissRequest={() => { if (visible && !busy) onClose() }} containerColor={containerColor}
        skipPartiallyExpanded showDragHandle={!busy} sheetGesturesEnabled={!busy}
        properties={{ shouldDismissOnBackPress: !busy, shouldDismissOnClickOutside: !busy }}>
        {children}
      </ModalBottomSheet>
    </Host>
  )
}
