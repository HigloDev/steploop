import React, { useEffect, useRef, useState } from 'react'
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { UIIcon, resolveUIIconName } from './ui-icon'
import { Button } from './ui'
import { sport, useTheme } from '../theme'
import {
  BackgroundTrainingStatus,
  getBackgroundTrainingStatus,
  openBatteryOptimizationSettings,
  requestIgnoreBatteryOptimizations,
} from '../services/background-training'
import { recordWorkoutEvidenceEvent, WorkoutEvidenceContext } from '../services/workout-evidence'

/** System exemption is readiness information; only measured samples prove continuity. */
export function BackgroundTrainingReadiness({ compact = false, grouped = false, evidenceContext }: {
  compact?: boolean
  grouped?: boolean
  evidenceContext?: WorkoutEvidenceContext
}) {
  const theme = useTheme()
  const [status, setStatus] = useState<BackgroundTrainingStatus | null>(null)
  const [reading, setReading] = useState(true)
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const mounted = useRef(true)
  const lastJournalKey = useRef('')
  const readSeq = useRef(0)

  const refresh = async () => {
    const request = ++readSeq.current
    setReading(true)
    setReadError('')
    try {
      const next = await getBackgroundTrainingStatus()
      if (mounted.current && request === readSeq.current) setStatus(next)
    } catch {
      if (mounted.current && request === readSeq.current) {
        setStatus(null)
        setReadError('未能读取锁屏采集设置，请重试或在系统中检查循阶权限。')
      }
    } finally {
      if (mounted.current && request === readSeq.current) setReading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    void refresh()
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh()
    })
    return () => { mounted.current = false; ++readSeq.current; subscription.remove() }
  }, [])

  useEffect(() => {
    if (!evidenceContext || !status) return
    const detail = {
      supported: status.supported,
      batteryOptimizationIgnored: status.batteryOptimizationIgnored,
      activityPermissionGranted: status.activityPermissionGranted,
      notificationsAllowed: status.notificationsAllowed,
    }
    const key = `${evidenceContext.workoutId}:${JSON.stringify(detail)}`
    if (lastJournalKey.current === key) return
    lastJournalKey.current = key
    recordWorkoutEvidenceEvent(evidenceContext, 'background_training_readiness', Date.now(), detail,
      () => { if (mounted.current) setError('锁屏设置状态未能写入分析记录，训练仍可继续。') })
  }, [evidenceContext, status])

  const open = async (request: boolean) => {
    if (opening) return
    setOpening(true)
    setError('')
    try {
      const result = await (request ? requestIgnoreBatteryOptimizations() : openBatteryOptimizationSettings())
      if (!result.opened && mounted.current) setError('无法打开系统页面，请在手机设置中将循阶的电池使用设为无限制。')
      await refresh()
    } catch {
      if (mounted.current) setError('无法打开系统页面，请在手机设置中将循阶的电池使用设为无限制。')
    } finally {
      if (mounted.current) setOpening(false)
    }
  }

  if (status && !status.supported) return compact ? null : (
    <Text style={{ color: theme.mutedStrong, fontSize: 13, lineHeight: 20 }}>当前运行环境不支持锁屏采集，请保持训练页面在前台。</Text>
  )
  if (compact && status?.batteryOptimizationIgnored && !error && !reading) return null
  if (!status) return (
    <View style={{ gap: 8 }}>
      {reading ? <Text accessibilityLiveRegion="polite" style={{ color: theme.mutedStrong, fontSize: 13, lineHeight: 20 }}>正在读取锁屏采集设置…</Text> : null}
      {readError ? <>
        <Text accessibilityRole="alert" style={{ color: theme.redInk, fontSize: 13, lineHeight: 20 }}>{readError}</Text>
        <Button title="重试读取权限" variant="secondary" onPress={() => void refresh()} />
      </> : null}
    </View>
  )

  if (grouped) return <View>
    {([
      ['运动权限', 'run', status?.activityPermissionGranted, '检查运动权限', '步数与活动识别'],
      ['通知权限', 'bell', status?.notificationsAllowed, '检查通知权限', '锁屏前台服务通知'],
      ['电池优化', 'battery-charging', status?.batteryOptimizationIgnored, '检查电池优化', '减少息屏中断采样'],
    ] as const).map(([label, icon, allowed, accessibilityLabel, hint], index) => <Pressable key={label}
      accessibilityRole="button" accessibilityLabel={`${accessibilityLabel}，${allowed ? '已允许' : index === 2 ? '待检查' : '未允许'}`} disabled={opening}
      onPress={() => { if (index === 2) void open(!status?.batteryOptimizationIgnored); else void Linking.openSettings().catch(() => setError('无法打开系统页面，请在手机设置中检查循阶的权限。')) }}
      style={({ pressed }) => ({
        minHeight: 60, paddingVertical: sport.space.sm, flexDirection: 'row', alignItems: 'center', gap: sport.space.md,
        borderTopWidth: index ? StyleSheet.hairlineWidth : 0, borderTopColor: theme.lineSoft,
        opacity: pressed ? sport.opacity.pressed : 1,
      })}>
      <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: theme.surfaceSoft, alignItems: 'center', justifyContent: 'center' }}>
        <UIIcon name={resolveUIIconName(icon)} size={19} color={theme.brandText} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: theme.ink, fontSize: sport.type.body, lineHeight: 22, fontWeight: '500' }}>{label}</Text>
        <Text style={{ color: theme.mutedStrong, fontSize: sport.type.caption, lineHeight: 18 }}>{hint}</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: allowed ? theme.success : theme.amberInk }}>
          {allowed ? '已允许' : index === 2 ? '待检查' : '未允许'}
        </Text>
        <UIIcon name="chevron-right" size={18} color={theme.mutedStrong} />
      </View>
    </Pressable>)}
    <Text style={{ color: theme.mutedStrong, fontSize: 12, lineHeight: 18, marginTop: 8 }}>权限就绪不代表后台采样一定连续，系统省电策略仍可能影响息屏记录。</Text>
    {error ? <Text accessibilityRole="alert" style={{ color: theme.amberInk, fontSize: 13, lineHeight: 20, marginTop: 4 }}>{error}</Text> : null}
  </View>

  return (
    <View style={{ marginVertical: 8, gap: 8 }}>
      <Text accessibilityLiveRegion="polite" style={{ color: theme.ink, fontSize: 15, fontWeight: '700' }}>锁屏采集</Text>
      <Text style={{ color: theme.mutedStrong, fontSize: 13, lineHeight: 20 }}>
        {status?.batteryOptimizationIgnored
          ? '已允许训练期间持续采集。部分手机还需将循阶的电池使用设为无限制；若发生缺段，会保留记录并提醒核实楼层。'
          : '系统省电限制仍可能造成锁屏漏记。请允许循阶在训练期间持续采集；也可保持亮屏继续训练。'}
      </Text>
      <Button title={opening ? '正在打开…' : status?.batteryOptimizationIgnored ? '检查系统电池设置' : '允许锁屏持续采集'}
        variant="secondary" disabled={opening} onPress={() => { void open(!status?.batteryOptimizationIgnored) }} />
      {error ? <Text accessibilityRole="alert" style={{ color: theme.amberInk, fontSize: 13, lineHeight: 20 }}>{error}</Text> : null}
    </View>
  )
}
