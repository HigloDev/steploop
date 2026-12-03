import React, { memo, useState } from 'react'
import { StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextStyle } from 'react-native'
import { typography } from '../theme'

// The bundled Barlow tabular alternates still have slightly different advances.
// Keep each digit in a 0.52 em column. Punctuation keeps its own narrower column.
function columnWidth(char: string) {
  if (char === ':') return 0.33
  if (char === '-') return 0.42
  return 0.52
}

export function describeReading(value: string) {
  const [minutes, seconds] = value.split(':')
  return seconds === undefined ? value : `${Number(minutes)} 分 ${Number(seconds)} 秒`
}

export const DigitRun = memo(function DigitRun({
  value, fontSize, lineHeight, color, minWidthEm = 0, fitDigits = 0, accessibilityLabel, unit, unitStyle, unitGap = 4, align = 'center',
}: {
  value: string
  fontSize: number
  lineHeight: number
  color: string
  minWidthEm?: number
  fitDigits?: number
  accessibilityLabel?: string
  unit?: string
  unitStyle?: StyleProp<TextStyle>
  unitGap?: number
  align?: 'flex-start' | 'center'
}) {
  const { fontScale } = useWindowDimensions()
  const [availableWidth, setAvailableWidth] = useState<number>()
  const [unitWidth, setUnitWidth] = useState(0)
  const cells = Array.from(value)
  const widthEm = Math.max(minWidthEm, cells.reduce((width, char) => width + columnWidth(char), 0))
  const requestedSize = fontSize * fontScale
  // Measure the container and unit, whose widths are independent of the number of digits.
  // A new hundreds or minutes column can then use the available space on its first frame.
  const roomForDigits = (availableWidth ?? Infinity) - (unit ? unitWidth + unitGap : 0)
  // Size the floor face for three digits on a narrow device before the user gets
  // there. The visible number still takes only the columns it actually needs.
  const fitWidthEm = Math.max(widthEm, fitDigits * columnWidth('0'))
  const fittedSize = Math.min(requestedSize, Math.max(1, roomForDigits) / fitWidthEm)
  return (
    <View
      style={[styles.available, { justifyContent: align }]}
      onLayout={event => setAvailableWidth(event.nativeEvent.layout.width)}
      accessible={!!accessibilityLabel}
      accessibilityRole="text"
      accessibilityLabel={accessibilityLabel}
      accessibilityElementsHidden={!accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? 'yes' : 'no-hide-descendants'}
    >
      <View style={[styles.row, { width: fittedSize * widthEm }]}>
        {cells.map((char, index) => (
          <Text
            key={cells.length - index}
            accessible={false}
            importantForAccessibility="no"
            allowFontScaling={false}
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.cell, {
              width: fittedSize * columnWidth(char),
              fontSize: fittedSize,
              lineHeight: Math.ceil(fittedSize * lineHeight / fontSize),
              color,
            }]}
          >{char}</Text>
        ))}
      </View>
      {unit ? <Text
        style={[unitStyle, { marginLeft: unitGap }]}
        onLayout={event => setUnitWidth(event.nativeEvent.layout.width)}
      >{unit}</Text> : null}
    </View>
  )
})

const styles = StyleSheet.create({
  available: { width: '100%', flexDirection: 'row', alignItems: 'baseline' },
  row: { flexShrink: 1, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'baseline' },
  cell: { ...typography.digits, textAlign: 'center' },
})
