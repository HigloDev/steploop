import { registerRootComponent } from 'expo'
import { LogBox } from 'react-native'

// Separate entry selected only by the isolated .uiqa native debug package.
if (process.env.EXPO_PUBLIC_UI_QA_REAL_APP === '1') {
  // Exercise the genuine boot/hydration path using only the lab's sandbox.
  registerRootComponent(require('./App').default)
} else {
  LogBox.ignoreAllLogs(true)
  registerRootComponent(require('./src/dev/UiQaApp').default)
}
