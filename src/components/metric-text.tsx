import React from 'react'
import { Text, type TextProps } from 'react-native'
import { typography } from '../theme'

/** Set only the readings in the numeric face so units and status text keep the system font. */
export function MetricText({ children, ...props }: TextProps & { children: string }) {
  const parts = children.split(/([+-]?\d+(?:[.,:]\d+)*%?)/)
  return (
    <Text {...props}>
      {parts.map((part, index) => index % 2 === 0 ? part : (
        <Text key={index} allowFontScaling={props.allowFontScaling} style={typography.digits}>{part}</Text>
      ))}
    </Text>
  )
}
