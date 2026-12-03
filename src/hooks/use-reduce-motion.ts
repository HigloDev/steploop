import { useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'
import { useReducedMotion } from 'react-native-reanimated'

// Reanimated supplies the synchronous launch value. Android can change its setting
// while the app is open. All controls share one native listener for those updates.
const listeners = new Set<() => void>()
let subscription: ReturnType<typeof AccessibilityInfo.addEventListener> | undefined
let current: boolean | undefined
let revision = 0

function update(value: boolean) {
  revision++
  if (current === value) return
  current = value
  listeners.forEach(notify => notify())
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  if (!subscription) {
    subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', update)
    const requestedAt = revision
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (requestedAt === revision) update(value)
    }).catch(() => undefined)
  }
  return () => {
    listeners.delete(notify)
    if (listeners.size === 0) {
      subscription?.remove()
      subscription = undefined
      revision++
    }
  }
}

const snapshot = () => current
export function useReduceMotion(): boolean {
  const initial = useReducedMotion()
  return useSyncExternalStore(subscribe, snapshot, snapshot) ?? initial
}
