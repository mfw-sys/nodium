import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { Loader2, RefreshCw } from 'lucide-react'
import { Badge, Button, Progress } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { formatBps } from '../components/SnmpHistoryChart'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { parseUtcDate, useSettings } from '../contexts/SettingsContext'
import { useTheme } from '../contexts/ThemeContext'
import {
  getDevices,
  getDeviceSnmpSensors,
  getDeviceTelemetry,
  getGroups,
  getOpticalPortHistory,
  getSnmpSensorHistory,
  pollSnmpSensorNow,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type {
  ChassisTrafficSensorBrief,
  HistoryRange,
  OpticalDdmMetric,
  OpticalHistoryPoint,
  SnmpHistoryResponse,
  SnmpSseUpdate,
} from '../types'

const RANGE_OPTIONS: { value: HistoryRange; label: string }[] = [
  { value: '1h', label: '1H' },
  { value: '6h', label: '6H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
]

function utilTone(pct: number): 'teal' | 'warning' | 'danger' {
  if (pct >= 90) return 'danger'
  if (pct >= 70) return 'warning'
  return 'teal'
}

function formatSpeed(mbps: number): string {
  if (!mbps || mbps <= 0) return 'Unknown'
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps % 1000 === 0 ? 0 : 1)} Gbps`
  return `${mbps} Mbps`
}

export default function InterfaceDetailPage() {
  const { id, sensorId } = useParams<{ id: string; sensorId: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { hasPermission } = useAuth()
  const { settings, formatDateTime } = useSettings()
  const { isDark } = useTheme()

  const deviceId = Number(id)
  const targetSensorId = Number(sensorId)
  const canPoll = hasPermission('device.actions')

  const navState = location.state as { from?: string; portLabel?: string } | null
  const backTo = navState?.from || `/devices/${deviceId}/snmp`

  const [deviceName, setDeviceName] = useState<string>(`Device #${deviceId}`)
  const [groupPath, setGroupPath] = useState<string>('root')
  const [sensor, setSensor] = useState<ChassisTrafficSensorBrief | null>(null)
  const [initLoading, setInitLoading] = useState(true)
  const [initError, setInitError] = useState<string | null>(null)

  const [range, setRange] = useState<HistoryRange>('24h')
  const [unitMode, setUnitMode] = useState<'bandwidth' | 'utilization'>('bandwidth')
  const [history, setHistory] = useState<SnmpHistoryResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [polling, setPolling] = useState(false)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [opticalMetric, setOpticalMetric] = useState<OpticalDdmMetric | null>(null)
  const [opticalHistory, setOpticalHistory] = useState<OpticalHistoryPoint[]>([])

  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)

  useEffect(() => {
    if (!Number.isFinite(deviceId) || !Number.isFinite(targetSensorId)) {
      setInitError('Invalid device or sensor ID.')
      setInitLoading(false)
      return
    }
    let cancelled = false
    setInitLoading(true)
    setInitError(null)

    Promise.all([getDevices(), getGroups(), getDeviceSnmpSensors(deviceId)])
      .then(([devices, groups, sensors]) => {
        if (cancelled) return
        const dev = devices.find(d => d.id === deviceId)
        if (dev) {
          setDeviceName(dev.name)
          const grp = groups.find(g => g.id === dev.group_id)
          setGroupPath(grp?.full_path || grp?.name || 'root')
        }
        const found = sensors.find(s => s.id === targetSensorId)
        if (!found) {
          setInitError('Interface / SNMP sensor not found.')
          return
        }
        const cfg = found.config || {}
        const lv = found.last_value || {}
        setSensor({
          id: found.id,
          name: found.name,
          if_index: typeof cfg.if_index === 'number' ? cfg.if_index : null,
          if_name: typeof cfg.if_name === 'string' ? cfg.if_name : found.name,
          if_descr: typeof cfg.if_descr === 'string' ? cfg.if_descr : found.name,
          if_alias: typeof cfg.if_alias === 'string' ? cfg.if_alias : '',
          if_speed_mbps: typeof cfg.speed_mbps === 'number' ? cfg.speed_mbps : 0,
          is_active: found.is_active,
          poll_interval_sec: found.poll_interval_sec,
          thresholds: found.thresholds,
          last_status: found.last_status,
          in_bps: typeof lv.in_bps === 'number' ? lv.in_bps : 0,
          out_bps: typeof lv.out_bps === 'number' ? lv.out_bps : 0,
          oper_status: typeof lv.oper_status === 'number' ? lv.oper_status : null,
          last_error: found.last_error,
          last_polled_at: found.last_polled_at,
        })
      })
      .catch(err => {
        if (!cancelled) {
          setInitError(err instanceof Error ? err.message : 'Failed to load interface details.')
        }
      })
      .finally(() => {
        if (!cancelled) setInitLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [deviceId, targetSensorId])

  const portLabel = navState?.portLabel || sensor?.if_name || sensor?.name || `Sensor #${targetSensorId}`

  useEffect(() => {
    if (!deviceId || !sensor) {
      setOpticalMetric(null)
      setOpticalHistory([])
      return
    }
    const rawCandidates = [portLabel, sensor.if_name, sensor.name]
      .filter((x): x is string => Boolean(x && x.trim()))
      .map(x => x.trim().toLowerCase())

    const expandedCandidates = new Set<string>(rawCandidates)
    for (const c of rawCandidates) {
      const token = c.split(/[-_\s(]/)[0]?.trim()
      if (token) expandedCandidates.add(token)
    }

    const matchesOptical = (m: OpticalDdmMetric): boolean => {
      const pk = m.port_key.trim().toLowerCase()
      const ifName = m.interface_name.trim().toLowerCase()
      const ifToken = ifName.split(/[-_\s(]/)[0]?.trim()
      if (expandedCandidates.has(pk) || expandedCandidates.has(ifName)) return true
      if (ifToken && expandedCandidates.has(ifToken)) return true
      for (const c of rawCandidates) {
        if (
          c.startsWith(`${pk}-`) ||
          c.startsWith(`${pk}_`) ||
          c.startsWith(`${pk} `) ||
          c.startsWith(`${pk}(`)
        ) {
          return true
        }
      }
      return false
    }

    let cancelled = false
    getDeviceTelemetry(deviceId)
      .then(tel => {
        if (cancelled) return
        const matched = tel.optical_ddm.find(matchesOptical) ?? null
        setOpticalMetric(matched)
        if (matched) {
          getOpticalPortHistory(deviceId, matched.port_key, range)
            .then(h => {
              if (!cancelled) setOpticalHistory(h.points)
            })
            .catch(() => {
              if (!cancelled) setOpticalHistory([])
            })
        } else {
          setOpticalHistory([])
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOpticalMetric(null)
          setOpticalHistory([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [deviceId, portLabel, sensor?.if_name, sensor?.name, range])

  const loadHistory = useCallback(
    async (sid: number, r: HistoryRange) => {
      setLoading(true)
      try {
        const res = await getSnmpSensorHistory(sid, r)
        setHistory(res)
      } catch (err) {
        showToast(
          'Failed to Load Interface History',
          'error',
          err instanceof Error ? err.message : 'Unable to load history',
        )
      } finally {
        setLoading(false)
      }
    },
    [showToast],
  )

  useEffect(() => {
    if (sensor) {
      void loadHistory(sensor.id, range)
    }
  }, [sensor?.id, range, loadHistory])

  useEffect(() => {
    if (!sensor) return
    const sid = sensor.id
    return subscribeSseEvent('snmp_update', rawData => {
      try {
        const upd = JSON.parse(rawData) as SnmpSseUpdate
        if (upd.device_id !== deviceId || upd.sensor_id !== sid) return
        setSensor(prev =>
          prev
            ? {
                ...prev,
                last_status: upd.last_status,
                in_bps:
                  typeof upd.last_value?.in_bps === 'number'
                    ? upd.last_value.in_bps
                    : prev.in_bps,
                out_bps:
                  typeof upd.last_value?.out_bps === 'number'
                    ? upd.last_value.out_bps
                    : prev.out_bps,
                oper_status:
                  typeof upd.last_value?.oper_status === 'number'
                    ? upd.last_value.oper_status
                    : prev.oper_status,
                last_error: upd.last_error,
                last_polled_at: upd.last_polled_at,
              }
            : prev,
        )
        void loadHistory(sid, range)
      } catch {
        // ignore
      }
    })
  }, [deviceId, sensor?.id, range, loadHistory])

  const speedMbps = sensor?.if_speed_mbps ?? 0
  const speedBps = speedMbps > 0 ? speedMbps * 1_000_000 : 0

  const bwScale = useMemo(() => {
    const maxRaw = Math.max(
      history?.summary.max_v1 ?? 0,
      history?.summary.max_v2 ?? 0,
      0,
    )
    if (maxRaw >= 1_000_000_000) return { divisor: 1_000_000_000, unit: 'Gbps' }
    if (maxRaw >= 1_000_000) return { divisor: 1_000_000, unit: 'Mbps' }
    if (maxRaw >= 1_000) return { divisor: 1_000, unit: 'Kbps' }
    return { divisor: 1, unit: 'bps' }
  }, [history?.summary.max_v1, history?.summary.max_v2])

  useEffect(() => {
    if (!wrapRef.current || !history || history.points.length === 0) {
      setHoverIdx(null)
      return
    }
    const pts = history.points
    const teal = isDark ? '#38C938' : '#30B130'
    const tealFill = isDark ? 'rgba(56, 201, 56, 0.14)' : 'rgba(48, 177, 48, 0.08)'
    const amber = isDark ? '#7A73FF' : '#635BFF'
    const amberFill = isDark ? 'rgba(122, 115, 255, 0.14)' : 'rgba(99, 91, 255, 0.10)'
    const axisLabelColor = isDark ? '#8792A2' : '#697386'
    const gridColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const tickColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const warnColor = '#FFBB00'
    const critColor = isDark ? '#F2385A' : '#DF1B41'

    const times = pts.map(p => (parseUtcDate(p.timestamp)?.getTime() ?? 0) / 1000)
    const toVal = (bps: number | null) => {
      if (bps == null) return null
      if (unitMode === 'utilization') {
        return speedBps > 0 ? Number(((bps / speedBps) * 100).toFixed(2)) : 0
      }
      return Number((bps / bwScale.divisor).toFixed(3))
    }

    const sIn = pts.map(p => toVal(p.value_1))
    const sOut = pts.map(p => toVal(p.value_2))

    const includeDate = range === '7d' || range === '30d'
    const fmtTick = new Intl.DateTimeFormat('en-US', {
      timeZone: settings.timezone,
      hour12: settings.time_format === '12h',
      ...(includeDate
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' }),
    })

    const thr = history.sensor.thresholds || {}
    const opts: uPlot.Options = {
      width: wrapRef.current.clientWidth || 720,
      height: 280,
      padding: [10, 12, 0, 0],
      legend: { show: false },
      series: [
        {},
        { label: 'Inbound', stroke: teal, fill: tealFill, width: 2, points: { show: false } },
        { label: 'Outbound', stroke: amber, fill: amberFill, width: 2, points: { show: false } },
      ],
      scales: {
        x: { time: true },
        y: unitMode === 'utilization' ? { auto: false, range: [0, 100] } : { auto: true },
      },
      axes: [
        {
          stroke: axisLabelColor,
          font: '11px "Fira Code", monospace',
          size: 88,
          gap: 6,
          space: 24,
          rotate: -90,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: tickColor, width: 1 },
          values: (_u, splits) =>
            splits.map(v => {
              if (v == null) return ''
              try {
                return fmtTick.format(new Date(v * 1000))
              } catch {
                return new Date(v * 1000).toLocaleTimeString()
              }
            }),
        },
        {
          scale: 'y',
          label: unitMode === 'utilization' ? '%' : bwScale.unit,
          stroke: axisLabelColor,
          font: '11px "Fira Code", monospace',
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: tickColor, width: 1 },
        },
      ],
      hooks: {
        setCursor: [
          u => {
            const idx = u.cursor.idx
            setHoverIdx(idx != null && idx >= 0 && idx < pts.length ? idx : null)
          },
        ],
        draw: [
          u => {
            if (unitMode !== 'utilization') return
            const ctx = u.ctx
            const drawLine = (val: unknown, color: string) => {
              if (typeof val !== 'number' || !Number.isFinite(val)) return
              const yPos = u.valToPos(val, 'y', true)
              if (yPos < u.bbox.top || yPos > u.bbox.top + u.bbox.height) return
              ctx.save()
              ctx.strokeStyle = color
              ctx.lineWidth = 1.25
              ctx.setLineDash([4, 4])
              ctx.beginPath()
              ctx.moveTo(u.bbox.left, yPos)
              ctx.lineTo(u.bbox.left + u.bbox.width, yPos)
              ctx.stroke()
              ctx.restore()
            }
            drawLine(thr.utilization_warn_pct, warnColor)
            drawLine(thr.utilization_crit_pct, critColor)
          },
        ],
      },
    }

    if (plotRef.current) plotRef.current.destroy()
    plotRef.current = new uPlot(opts, [times, sIn, sOut], wrapRef.current)

    const ro = new ResizeObserver(entries => {
      const w = Math.floor(entries[0]?.contentRect.width ?? wrapRef.current?.clientWidth ?? 0)
      if (w > 0 && plotRef.current) {
        plotRef.current.setSize({ width: w, height: 280 })
      }
    })
    ro.observe(wrapRef.current)

    return () => {
      ro.disconnect()
      plotRef.current?.destroy()
      plotRef.current = null
    }
  }, [history, unitMode, speedBps, bwScale.divisor, bwScale.unit, range, settings.timezone, settings.time_format, isDark])

  const handlePollNow = async () => {
    if (!sensor) return
    setPolling(true)
    try {
      await pollSnmpSensorNow(sensor.id)
      await loadHistory(sensor.id, range)
      showToast('Poll Completed', 'success', `Refreshed interface ${sensor.if_name || portLabel}.`)
    } catch (err) {
      showToast('Poll Failed', 'error', err instanceof Error ? err.message : 'Error polling sensor')
    } finally {
      setPolling(false)
    }
  }

  const calcUtil = (bps: number | null | undefined) =>
    bps != null && speedBps > 0 ? Math.min(100, (bps / speedBps) * 100) : null

  const inUtil = calcUtil(sensor?.in_bps)
  const outUtil = calcUtil(sensor?.out_bps)
  const peakInUtil = calcUtil(history?.summary.max_v1)
  const peakOutUtil = calcUtil(history?.summary.max_v2)
  const avgInUtil = calcUtil(history?.summary.avg_v1)
  const avgOutUtil = calcUtil(history?.summary.avg_v2)

  const hovered = hoverIdx !== null && history ? history.points[hoverIdx] : null

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Devices', to: '/devices' },
          { label: deviceName, to: `/devices/${deviceId}/icmp` },
          { label: portLabel },
        ]}
        backTo={backTo}
        backLabel={backTo === '/rack-view' ? 'Back to Rack View' : 'Back'}
        title={`${deviceName} — ${portLabel}`}
        subtitle={
          sensor
            ? `${groupPath} · ${sensor.if_alias || 'No interface description'} · Speed: ${formatSpeed(speedMbps)} · Last Polled: ${
                sensor.last_polled_at ? formatDateTime(sensor.last_polled_at) : 'Never'
              }`
            : 'Loading interface telemetry...'
        }
        actions={
          canPoll && sensor ? (
            <Button variant="secondary" size="sm" onClick={handlePollNow} disabled={polling}>
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${polling ? 'animate-spin' : ''}`} />
              {polling ? 'Polling...' : 'Poll Now'}
            </Button>
          ) : undefined
        }
      />

      {initLoading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 flex items-center gap-2 text-sm text-[#697386] dark:text-[#ADBDCC]">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading interface telemetry...
        </div>
      ) : initError || !sensor ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{initError || 'Interface not found.'}</p>
          <Button variant="secondary" onClick={() => navigate(backTo)}>
            Go Back
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge tone="neutral" size="sm">
              {sensor.if_name || sensor.if_descr || sensor.name}
            </Badge>
            <Badge
              color={sensor.last_status === 'up' ? 'teal' : undefined}
              tone={
                sensor.last_status === 'warning'
                  ? 'warning'
                  : sensor.last_status === 'down'
                    ? 'danger'
                    : sensor.last_status !== 'up'
                      ? 'neutral'
                      : undefined
              }
              size="sm"
              pill
            >
              {sensor.last_status.toUpperCase()}
            </Badge>
            <span className="text-xs text-[#425466] dark:text-[#ADBDCC]">
              Oper Status:{' '}
              <strong className={sensor.oper_status === 1 ? 'text-[#30B130]' : 'text-[#DF1B41]'}>
                {sensor.oper_status === 1
                  ? 'Up (1)'
                  : sensor.oper_status != null
                    ? `Down (${sensor.oper_status})`
                    : 'Unknown'}
              </strong>
            </span>
          </div>

          {/* 4 Utilization KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-3.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Inbound Utilization
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-lg font-heading font-bold text-[#30B130]">
                  {inUtil !== null ? `${inUtil.toFixed(1)}%` : 'N/A'}
                </span>
                <span className="text-xs font-semibold">{formatBps(sensor.in_bps)}</span>
              </div>
              {inUtil !== null ? (
                <Progress value={inUtil} tone={utilTone(inUtil)} />
              ) : (
                <div className="text-[11px] text-[#6B7280]">Util: N/A (Speed unknown)</div>
              )}
            </div>

            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-3.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Outbound Utilization
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-lg font-heading font-bold text-[#635BFF]">
                  {outUtil !== null ? `${outUtil.toFixed(1)}%` : 'N/A'}
                </span>
                <span className="text-xs font-semibold">{formatBps(sensor.out_bps)}</span>
              </div>
              {outUtil !== null ? (
                <Progress value={outUtil} tone={utilTone(outUtil)} />
              ) : (
                <div className="text-[11px] text-[#6B7280]">Util: N/A (Speed unknown)</div>
              )}
            </div>

            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-3.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Peak Utilization ({range.toUpperCase()})
              </div>
              <div className="text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#6B7280]">Peak In:</span>
                  <strong>
                    {formatBps(history?.summary.max_v1)}
                    {peakInUtil !== null ? ` (${peakInUtil.toFixed(1)}%)` : ''}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6B7280]">Peak Out:</span>
                  <strong>
                    {formatBps(history?.summary.max_v2)}
                    {peakOutUtil !== null ? ` (${peakOutUtil.toFixed(1)}%)` : ''}
                  </strong>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-3.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Average ({range.toUpperCase()})
              </div>
              <div className="text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#6B7280]">Avg In:</span>
                  <strong>
                    {formatBps(history?.summary.avg_v1)}
                    {avgInUtil !== null ? ` (${avgInUtil.toFixed(1)}%)` : ''}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6B7280]">Avg Out:</span>
                  <strong>
                    {formatBps(history?.summary.avg_v2)}
                    {avgOutUtil !== null ? ` (${avgOutUtil.toFixed(1)}%)` : ''}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {sensor.last_error && (
            <div className="rounded-lg border border-[#FECACA] dark:border-[#EF4444]/30 bg-[#FEF2F2] dark:bg-[#EF4444]/10 px-3 py-2 text-xs text-[#DF1B41] dark:text-[#FCA5A5]">
              {sensor.last_error}
            </div>
          )}

          {/* Chart Toolbar + Plot */}
          <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-0.5 bg-[#F6F9FC] dark:bg-[#061424]">
                <button
                  type="button"
                  onClick={() => setUnitMode('bandwidth')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                    unitMode === 'bandwidth'
                      ? 'bg-[#30B130] text-white'
                      : 'text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
                  }`}
                >
                  Bandwidth ({bwScale.unit})
                </button>
                <button
                  type="button"
                  onClick={() => setUnitMode('utilization')}
                  disabled={speedBps <= 0}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${
                    unitMode === 'utilization'
                      ? 'bg-[#30B130] text-white'
                      : 'text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
                  }`}
                >
                  Utilization (%)
                </button>
              </div>

              <div className="flex items-center gap-1">
                {RANGE_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setRange(opt.value)}
                    className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                      range === opt.value
                        ? 'bg-[#635BFF] text-white font-semibold'
                        : 'bg-[#EFF3F7] dark:bg-[#112B4A] text-[#4B5563] dark:text-[#9CA3AF]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {hovered && (
              <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC] tabular-nums flex flex-wrap items-center gap-3">
                <span>{formatDateTime(hovered.timestamp)}</span>
                <span>
                  Inbound:{' '}
                  <strong className="text-[#30B130]">
                    {formatBps(hovered.value_1)}
                    {calcUtil(hovered.value_1) !== null
                      ? ` (${calcUtil(hovered.value_1)!.toFixed(1)}%)`
                      : ''}
                  </strong>
                </span>
                <span>
                  Outbound:{' '}
                  <strong className="text-[#635BFF]">
                    {formatBps(hovered.value_2)}
                    {calcUtil(hovered.value_2) !== null
                      ? ` (${calcUtil(hovered.value_2)!.toFixed(1)}%)`
                      : ''}
                  </strong>
                </span>
              </div>
            )}

            {loading && !history ? (
              <div className="h-[280px] flex items-center justify-center text-xs text-[#6B7280] gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading interface telemetry...
              </div>
            ) : !history || history.points.length === 0 ? (
              <div className="h-[240px] flex items-center justify-center rounded-lg border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] text-xs text-[#6B7280]">
                No traffic samples recorded in this time range yet.
              </div>
            ) : (
              <div ref={wrapRef} className="w-full" />
            )}

            {/* Summary Table */}
            <div className="overflow-x-auto rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E]">
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-[#F6F9FC] dark:bg-[#061424] text-left text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                  <tr>
                    <th className="px-3 py-2">Direction</th>
                    <th className="px-3 py-2 text-right">Current</th>
                    <th className="px-3 py-2 text-right">Average</th>
                    <th className="px-3 py-2 text-right">Peak</th>
                    <th className="px-3 py-2 text-right">Current Util %</th>
                    <th className="px-3 py-2 text-right">Peak Util %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                  <tr>
                    <td className="px-3 py-1.5 font-semibold text-[#30B130]">Inbound</td>
                    <td className="px-3 py-1.5 text-right">{formatBps(sensor.in_bps)}</td>
                    <td className="px-3 py-1.5 text-right">{formatBps(history?.summary.avg_v1)}</td>
                    <td className="px-3 py-1.5 text-right">{formatBps(history?.summary.max_v1)}</td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {inUtil !== null ? `${inUtil.toFixed(1)}%` : 'N/A'}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {peakInUtil !== null ? `${peakInUtil.toFixed(1)}%` : 'N/A'}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-semibold text-[#635BFF]">Outbound</td>
                    <td className="px-3 py-1.5 text-right">{formatBps(sensor.out_bps)}</td>
                    <td className="px-3 py-1.5 text-right">{formatBps(history?.summary.avg_v2)}</td>
                    <td className="px-3 py-1.5 text-right">{formatBps(history?.summary.max_v2)}</td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {outUtil !== null ? `${outUtil.toFixed(1)}%` : 'N/A'}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {peakOutUtil !== null ? `${peakOutUtil.toFixed(1)}%` : 'N/A'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Optical DDM / DOM Metrics & Power Trend */}
            {opticalMetric && (
              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    Optical DDM / DOM Telemetry ({opticalMetric.interface_name})
                  </span>
                  <Badge
                    tone={
                      opticalMetric.health_status === 'normal'
                        ? 'success'
                        : opticalMetric.health_status === 'warning'
                          ? 'warning'
                          : 'danger'
                    }
                    size="sm"
                  >
                    {opticalMetric.health_status.toUpperCase()}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono">
                  <div className="rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-2">
                    <div className="text-[10px] text-[#697386] font-sans">Rx Power</div>
                    <div
                      className={`font-bold ${
                        opticalMetric.health_status === 'normal'
                          ? 'text-[#30B130]'
                          : opticalMetric.health_status === 'warning'
                            ? 'text-[#FFBB00]'
                            : 'text-[#DF1B41]'
                      }`}
                    >
                      {opticalMetric.rx_power_dbm != null ? `${opticalMetric.rx_power_dbm.toFixed(2)} dBm` : 'N/A'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-2">
                    <div className="text-[10px] text-[#697386] font-sans">Tx Power</div>
                    <div className="font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                      {opticalMetric.tx_power_dbm != null ? `${opticalMetric.tx_power_dbm.toFixed(2)} dBm` : 'N/A'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-2">
                    <div className="text-[10px] text-[#697386] font-sans">SFP Temp</div>
                    <div className="font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                      {opticalMetric.temperature_c != null ? `${opticalMetric.temperature_c.toFixed(1)} °C` : 'N/A'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-2">
                    <div className="text-[10px] text-[#697386] font-sans">Voltage</div>
                    <div className="font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                      {opticalMetric.voltage_v != null ? `${opticalMetric.voltage_v.toFixed(2)} V` : 'N/A'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-2">
                    <div className="text-[10px] text-[#697386] font-sans">Bias Current</div>
                    <div className="font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                      {opticalMetric.bias_current_ma != null ? `${opticalMetric.bias_current_ma.toFixed(1)} mA` : 'N/A'}
                    </div>
                  </div>
                </div>
                {opticalHistory.length > 1 && (() => {
                  const vals = opticalHistory
                    .flatMap(p => [p.rx_power_dbm, p.tx_power_dbm])
                    .filter((v): v is number => v != null)
                  if (vals.length === 0) return null
                  const minV = Math.min(...vals, -30)
                  const maxV = Math.max(...vals, 0)
                  const span = Math.max(1, maxV - minV)
                  const w = 640
                  const h = 80
                  const toPath = (arr: (number | null)[]) =>
                    arr
                      .map((v, i) => {
                        if (v == null) return null
                        const x = (i / Math.max(1, arr.length - 1)) * w
                        const y = h - ((v - minV) / span) * (h - 12) - 6
                        return `${x.toFixed(1)},${y.toFixed(1)}`
                      })
                      .filter((x): x is string => x !== null)
                  const rxPts = toPath(opticalHistory.map(p => p.rx_power_dbm))
                  const txPts = toPath(opticalHistory.map(p => p.tx_power_dbm))
                  return (
                    <div className="rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-2.5">
                      <div className="flex items-center justify-between text-[10px] text-[#697386] mb-1">
                        <span>Rx / Tx Optical Power Trend ({range.toUpperCase()})</span>
                        <span className="font-mono">
                          <span className="text-[#30B130]">■ Rx</span> · <span className="text-[#635BFF]">■ Tx</span>
                        </span>
                      </div>
                      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-20">
                        {txPts.length > 1 && (
                          <polyline
                            fill="none"
                            stroke="#635BFF"
                            strokeWidth="2"
                            points={txPts.join(' ')}
                          />
                        )}
                        {rxPts.length > 1 && (
                          <polyline
                            fill="none"
                            stroke="#30B130"
                            strokeWidth="2"
                            points={rxPts.join(' ')}
                          />
                        )}
                      </svg>
                    </div>
                  )
                })()}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
