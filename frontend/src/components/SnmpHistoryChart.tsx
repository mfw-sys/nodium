import { useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { parseUtcDate } from '../contexts/SettingsContext'
import { useTheme } from '../contexts/ThemeContext'
import type {
  HistoryRange,
  SnmpHistoryPoint,
  SnmpHistorySummary,
  SnmpSensor,
  SnmpTableChannelMeta,
} from '../types'

const TABLE_CHANNEL_COLORS = [
  '#30B130', // Green
  '#635BFF', // Stripe Purple
  '#0A2540', // Stripe Navy
  '#A259FF', // Orchid
  '#0EA5E9', // Sky
  '#FFBB00', // Warning Gold
  '#DF1B41', // Error Red
  '#EC4899', // Pink
  '#38C938', // Cyan
  '#7A73FF', // Lavender
]

interface SnmpHistoryChartProps {
  sensor: SnmpSensor
  points: SnmpHistoryPoint[]
  summary: SnmpHistorySummary
  channels?: SnmpTableChannelMeta[]
  range: HistoryRange
  timezone?: string
  hour12?: boolean
  height?: number
  fillHeight?: boolean
}

export function formatBps(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps)) return '—'
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`
  if (bps >= 1_000) return `${(bps / 1_000).toFixed(1)} Kbps`
  return `${Math.round(bps)} bps`
}

export function formatUptimeSec(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '—'
  const total = Math.max(0, Math.floor(sec))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

function chooseTrafficScale(maxBps: number): { divisor: number; unit: string } {
  if (maxBps >= 1_000_000_000) return { divisor: 1_000_000_000, unit: 'Gbps' }
  if (maxBps >= 1_000_000) return { divisor: 1_000_000, unit: 'Mbps' }
  if (maxBps >= 1_000) return { divisor: 1_000, unit: 'Kbps' }
  return { divisor: 1, unit: 'bps' }
}

export default function SnmpHistoryChart({
  sensor,
  points,
  summary,
  channels = [],
  range,
  timezone = 'Asia/Jakarta',
  hour12 = false,
  height = 240,
  fillHeight = false,
}: SnmpHistoryChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)
  const { isDark } = useTheme()
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [hiddenChannels, setHiddenChannels] = useState<Set<string>>(new Set())

  useEffect(() => {
    setHiddenChannels(new Set())
  }, [sensor.id])

  const trafficScale = useMemo(() => {
    if (sensor.sensor_type !== 'traffic') return { divisor: 1, unit: '' }
    const maxRaw = Math.max(summary.max_v1 ?? 0, summary.max_v2 ?? 0, 0)
    return chooseTrafficScale(maxRaw)
  }, [sensor.sensor_type, summary.max_v1, summary.max_v2])

  const customUnit =
    sensor.sensor_type === 'custom_oid' ? String(sensor.config?.unit || '') : ''

  useEffect(() => {
    if (!wrapRef.current || points.length === 0) {
      setHoverIdx(null)
      return
    }

    const teal = isDark ? '#38C938' : '#30B130'
    const tealFill = isDark ? 'rgba(56, 201, 56, 0.14)' : 'rgba(48, 177, 48, 0.08)'
    const amber = isDark ? '#7A73FF' : '#635BFF'
    const amberFill = isDark ? 'rgba(122, 115, 255, 0.14)' : 'rgba(99, 91, 255, 0.10)'
    const memColor = isDark ? '#38BDF8' : '#0A2540'
    const memFill = isDark ? 'rgba(56, 189, 248, 0.12)' : 'rgba(10, 37, 64, 0.08)'
    const axisLabelColor = isDark ? '#8792A2' : '#697386'
    const gridColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const tickColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const warnColor = '#FFBB00'
    const critColor = isDark ? '#F2385A' : '#DF1B41'

    const times = points.map(p => (parseUtcDate(p.timestamp)?.getTime() ?? 0) / 1000)

    const s1 = points.map(p => {
      if (p.value_1 == null) return null
      return sensor.sensor_type === 'traffic'
        ? Number((p.value_1 / trafficScale.divisor).toFixed(3))
        : p.value_1
    })
    const s2 = points.map(p => {
      if (p.value_2 == null) return null
      return sensor.sensor_type === 'traffic'
        ? Number((p.value_2 / trafficScale.divisor).toFixed(3))
        : p.value_2
    })

    const includeDate = range === '7d' || range === '30d'
    const fmtTick = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12,
      ...(includeDate
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' }),
    })

    const yLabel =
      sensor.sensor_type === 'traffic'
        ? trafficScale.unit
        : sensor.sensor_type === 'system_health'
          ? '%'
          : sensor.sensor_type === 'custom_table'
            ? ''
            : customUnit || 'val'

    const seriesList: uPlot.Series[] = [{}]
    const dataCols: uPlot.AlignedData = [times]

    if (sensor.sensor_type === 'custom_table') {
      channels.forEach((ch, idx) => {
        if (hiddenChannels.has(ch.key)) return
        const color = TABLE_CHANNEL_COLORS[idx % TABLE_CHANNEL_COLORS.length]
        seriesList.push({
          label: ch.name,
          stroke: color,
          width: 2,
          points: { show: false },
        })
        dataCols.push(
          points.map(p => (p.values && p.values[ch.key] != null ? p.values[ch.key]! : null)),
        )
      })
    } else {
      seriesList.push({
        label:
          sensor.sensor_type === 'traffic'
            ? 'Traffic In'
            : sensor.sensor_type === 'system_health'
              ? 'CPU %'
              : sensor.name,
        stroke: sensor.sensor_type === 'system_health' ? amber : teal,
        fill: sensor.sensor_type === 'system_health' ? amberFill : tealFill,
        width: 2,
        points: { show: false },
      })
      dataCols.push(s1)

      if (sensor.sensor_type === 'traffic' || sensor.sensor_type === 'system_health') {
        seriesList.push({
          label: sensor.sensor_type === 'traffic' ? 'Traffic Out' : 'Memory %',
          stroke: sensor.sensor_type === 'system_health' ? memColor : amber,
          fill: sensor.sensor_type === 'system_health' ? memFill : amberFill,
          width: 2,
          points: { show: false },
        })
        dataCols.push(s2)
      }
    }

    const opts: uPlot.Options = {
      width: wrapRef.current.clientWidth || 640,
      height,
      padding: [10, 12, 0, 0],
      legend: { show: false },
      series: seriesList,
      scales: {
        x: { time: true },
        y:
          sensor.sensor_type === 'system_health'
            ? { auto: false, range: [0, 100] }
            : { auto: true },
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
          label: yLabel,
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
            setHoverIdx(idx != null && idx >= 0 && idx < points.length ? idx : null)
          },
        ],
        draw: [
          u => {
            const ctx = u.ctx
            const drawThresh = (val: unknown, color: string) => {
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
            const thr = sensor.thresholds || {}
            if (sensor.sensor_type === 'system_health') {
              drawThresh(thr.cpu_warn_pct ?? 80, warnColor)
              drawThresh(thr.cpu_crit_pct ?? 95, critColor)
            } else if (sensor.sensor_type === 'custom_oid') {
              drawThresh(thr.warn_high, warnColor)
              drawThresh(thr.crit_high, critColor)
              drawThresh(thr.warn_low, warnColor)
              drawThresh(thr.crit_low, critColor)
            }
          },
        ],
      },
    }

    if (plotRef.current) plotRef.current.destroy()
    const initialH = fillHeight
      ? Math.max(260, Math.floor(wrapRef.current.clientHeight || height))
      : height
    opts.height = initialH
    plotRef.current = new uPlot(opts, dataCols, wrapRef.current)

    const ro = new ResizeObserver(entries => {
      const w = Math.floor(entries[0]?.contentRect.width ?? wrapRef.current?.clientWidth ?? 0)
      const h = fillHeight
        ? Math.max(260, Math.floor(entries[0]?.contentRect.height ?? wrapRef.current?.clientHeight ?? height))
        : height
      if (w > 0 && plotRef.current) {
        plotRef.current.setSize({ width: w, height: h })
      }
    })
    ro.observe(wrapRef.current)

    return () => {
      ro.disconnect()
      plotRef.current?.destroy()
      plotRef.current = null
    }
  }, [points, range, timezone, hour12, height, fillHeight, isDark, sensor, trafficScale.divisor, trafficScale.unit, customUnit, channels, hiddenChannels])

  const hovered = hoverIdx !== null ? points[hoverIdx] : null

  return (
    <div className={fillHeight ? 'flex-1 flex flex-col gap-2.5 h-full min-h-0' : 'space-y-2.5'}>
      {/* Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums bg-[#F6F9FC] dark:bg-[#061424]/60 border border-[#E3E8EE] dark:border-[#1D3B5E] rounded-lg px-3 py-2">
        {sensor.sensor_type === 'traffic' && (
          <>
            <div className="flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#30B130]" />
                <strong>In:</strong> {formatBps(summary.current_v1)}
                <span className="text-[#425466] dark:text-[#ADBDCC]">
                  (Avg {formatBps(summary.avg_v1)} · Peak {formatBps(summary.max_v1)})
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#635BFF]" />
                <strong>Out:</strong> {formatBps(summary.current_v2)}
                <span className="text-[#425466] dark:text-[#ADBDCC]">
                  (Avg {formatBps(summary.avg_v2)} · Peak {formatBps(summary.max_v2)})
                </span>
              </span>
            </div>
            <span className="text-[#425466] dark:text-[#ADBDCC]">
              Oper:{' '}
              <strong
                className={
                  Number(sensor.last_value?.oper_status) === 1
                    ? 'text-[#30B130]'
                    : 'text-[#DF1B41]'
                }
              >
                {Number(sensor.last_value?.oper_status) === 1 ? 'UP' : 'DOWN'}
              </strong>
            </span>
          </>
        )}

        {sensor.sensor_type === 'system_health' && (
          <>
            <div className="flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#635BFF]" />
                <strong>CPU:</strong> {summary.current_v1 != null ? `${summary.current_v1.toFixed(1)}%` : '—'}
                <span className="text-[#425466] dark:text-[#ADBDCC]">
                  (Avg {summary.avg_v1 != null ? `${summary.avg_v1.toFixed(1)}%` : '—'} · Max{' '}
                  {summary.max_v1 != null ? `${summary.max_v1.toFixed(1)}%` : '—'})
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#30B130]" />
                <strong>Memory:</strong>{' '}
                {summary.current_v2 != null ? `${summary.current_v2.toFixed(1)}%` : '—'}
                <span className="text-[#425466] dark:text-[#ADBDCC]">
                  (Avg {summary.avg_v2 != null ? `${summary.avg_v2.toFixed(1)}%` : '—'} · Max{' '}
                  {summary.max_v2 != null ? `${summary.max_v2.toFixed(1)}%` : '—'})
                </span>
              </span>
            </div>
            <span className="text-[#425466] dark:text-[#ADBDCC]">
              Uptime:{' '}
              <strong className="text-[#0A2540] dark:text-[#F6F9FC]">
                {formatUptimeSec(sensor.last_value?.uptime_sec as number | undefined)}
              </strong>
            </span>
          </>
        )}

        {sensor.sensor_type === 'custom_oid' && (
          <div className="flex items-center gap-3 flex-wrap">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#30B130]" />
              <strong>Current:</strong>{' '}
              {summary.current_v1 != null ? `${summary.current_v1} ${customUnit}` : '—'}
            </span>
            <span className="text-[#425466] dark:text-[#ADBDCC]">
              Avg: {summary.avg_v1 != null ? `${summary.avg_v1} ${customUnit}` : '—'} · Min:{' '}
              {summary.min_v1 != null ? `${summary.min_v1} ${customUnit}` : '—'} · Max:{' '}
              {summary.max_v1 != null ? `${summary.max_v1} ${customUnit}` : '—'}
            </span>
          </div>
        )}

        {sensor.sensor_type === 'custom_table' && (
          <div className="flex items-center gap-2 flex-wrap">
            {channels.map((ch, idx) => {
              const color = TABLE_CHANNEL_COLORS[idx % TABLE_CHANNEL_COLORS.length]
              const active = !hiddenChannels.has(ch.key)
              return (
                <button
                  key={ch.key}
                  type="button"
                  onClick={() =>
                    setHiddenChannels(prev => {
                      const next = new Set(prev)
                      if (next.has(ch.key)) next.delete(ch.key)
                      else next.add(ch.key)
                      return next
                    })
                  }
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium transition-opacity cursor-pointer ${
                    active
                      ? 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] opacity-100'
                      : 'border-dashed border-[#D1D5DB] dark:border-[#374151] opacity-45'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span>{ch.name}</span>
                  {ch.unit && <span className="text-[#6B7280]">({ch.unit})</span>}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Hover readout */}
      {hovered && (
        <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC] tabular-nums flex flex-wrap items-center gap-3 px-1">
          <span>
            {(() => {
              const dt = parseUtcDate(hovered.timestamp)
              if (!dt) return hovered.timestamp
              try {
                return new Intl.DateTimeFormat('en-US', {
                  timeZone: timezone,
                  hour12,
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                }).format(dt)
              } catch {
                return hovered.timestamp
              }
            })()}
          </span>
          {sensor.sensor_type === 'traffic' ? (
            <span>
              In: <strong className="text-[#30B130]">{formatBps(hovered.value_1)}</strong> · Out:{' '}
              <strong className="text-[#635BFF]">{formatBps(hovered.value_2)}</strong>
            </span>
          ) : sensor.sensor_type === 'system_health' ? (
            <span>
              CPU: <strong className="text-[#635BFF]">{hovered.value_1 ?? '—'}%</strong> · Memory:{' '}
              <strong className="text-[#30B130]">{hovered.value_2 ?? '—'}%</strong>
            </span>
          ) : sensor.sensor_type === 'custom_table' ? (
            <span className="flex flex-wrap items-center gap-2">
              {channels
                .filter(ch => !hiddenChannels.has(ch.key))
                .map((ch, idx) => {
                  const val = hovered.values?.[ch.key]
                  const color = TABLE_CHANNEL_COLORS[idx % TABLE_CHANNEL_COLORS.length]
                  return (
                    <span key={ch.key}>
                      {ch.name}:{' '}
                      <strong style={{ color }}>
                        {val != null ? `${val}${ch.unit ? ` ${ch.unit}` : ''}` : '—'}
                      </strong>
                    </span>
                  )
                })}
            </span>
          ) : (
            <span>
              Value:{' '}
              <strong className="text-[#30B130]">
                {hovered.value_1 ?? '—'} {customUnit}
              </strong>
            </span>
          )}
        </div>
      )}

      {points.length === 0 ? (
        <div
          className={`${
            fillHeight ? 'flex-1 min-h-[280px]' : 'h-[200px]'
          } flex items-center justify-center rounded-lg border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] text-xs text-[#425466] dark:text-[#ADBDCC]`}
        >
          No SNMP telemetry samples recorded in this time range yet.
        </div>
      ) : (
        <div ref={wrapRef} className={fillHeight ? 'flex-1 min-h-[280px] w-full' : 'w-full'} />
      )}

      {sensor.sensor_type === 'custom_table' && channels.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E]">
          <table className="w-full text-xs tabular-nums">
            <thead className="bg-[#F6F9FC] dark:bg-[#061424] text-left text-[11px] text-[#425466] dark:text-[#ADBDCC]">
              <tr>
                <th className="px-3 py-2">Channel</th>
                <th className="px-3 py-2 text-right">Current</th>
                <th className="px-3 py-2 text-right">Min</th>
                <th className="px-3 py-2 text-right">Avg</th>
                <th className="px-3 py-2 text-right">Max</th>
                <th className="px-3 py-2 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
              {channels.map((ch, idx) => {
                const liveChs = Array.isArray(sensor.last_value?.channels)
                  ? (sensor.last_value.channels as { key: string; status?: string }[])
                  : []
                const chStatus =
                  liveChs.find(lc => lc.key === ch.key)?.status || sensor.last_status
                const unitStr = ch.unit ? ` ${ch.unit}` : ''
                return (
                  <tr key={ch.key}>
                    <td className="px-3 py-1.5 font-medium flex items-center gap-2">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor:
                            TABLE_CHANNEL_COLORS[idx % TABLE_CHANNEL_COLORS.length],
                        }}
                      />
                      {ch.name}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {ch.stats.current != null ? `${ch.stats.current}${unitStr}` : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-[#425466] dark:text-[#ADBDCC]">
                      {ch.stats.min != null ? `${ch.stats.min}${unitStr}` : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-[#425466] dark:text-[#ADBDCC]">
                      {ch.stats.avg != null ? `${ch.stats.avg}${unitStr}` : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-[#425466] dark:text-[#ADBDCC]">
                      {ch.stats.max != null ? `${ch.stats.max}${unitStr}` : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right uppercase font-semibold">
                      <span
                        className={
                          chStatus === 'up'
                            ? 'text-[#30B130]'
                            : chStatus === 'warning'
                              ? 'text-[#D97706]'
                              : chStatus === 'down'
                                ? 'text-[#DF1B41]'
                                : 'text-[#6B7280]'
                        }
                      >
                        {chStatus}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
