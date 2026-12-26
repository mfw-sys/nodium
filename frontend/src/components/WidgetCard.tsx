import { useEffect, useMemo, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Pencil,
  Trash2,
} from 'lucide-react'
import { formatBps } from './SnmpHistoryChart'
import type { WidgetResolvedData, WidgetTimeRange } from '../types'

interface WidgetCardProps {
  data: WidgetResolvedData
  dark?: boolean
  readOnly?: boolean
  canManage?: boolean
  reorderMode?: boolean
  isFirst?: boolean
  isLast?: boolean
  onChangeTimeRange?: (widgetId: number, range: WidgetTimeRange) => void
  onEdit?: (widgetId: number) => void
  onDuplicate?: (widgetId: number) => void
  onDelete?: (widgetId: number) => void
  onMove?: (widgetId: number, dir: 'left' | 'right') => void
}

const RANGES: WidgetTimeRange[] = ['1h', '6h', '24h', '7d']

function formatMetricValue(val: number | null | undefined, unit: string): string {
  if (val == null || !Number.isFinite(val)) return '—'
  if (unit === 'bps') return formatBps(val)
  if (unit === 'ms') return `${val.toFixed(1)} ms`
  if (unit === '%') return `${val.toFixed(1)}%`
  if (unit === '°C') return `${val.toFixed(1)} °C`
  if (unit === 'dBm') return `${val.toFixed(2)} dBm`
  if (unit) return `${val} ${unit}`
  return String(val)
}

function UPlotTimeSeries({
  data,
  dark,
}: {
  data: WidgetResolvedData
  dark: boolean
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const plotRef = useRef<uPlot | null>(null)

  const aligned = useMemo(() => {
    const tsSet = new Set<number>()
    const seriesMaps = data.series.map((s) => {
      const m = new Map<number, number>()
      for (const p of s.points) {
        const sec = Math.floor(new Date(p.t).getTime() / 1000)
        if (Number.isFinite(sec)) {
          tsSet.add(sec)
          m.set(sec, p.v)
        }
      }
      return m
    })
    const xs = Array.from(tsSet).sort((a, b) => a - b)
    const ys = seriesMaps.map((m) => xs.map((x) => (m.has(x) ? (m.get(x) as number) : null)))
    return { xs, ys }
  }, [data.series])

  useEffect(() => {
    const host = hostRef.current
    if (!host || aligned.xs.length === 0) return

    if (plotRef.current) {
      plotRef.current.destroy()
      plotRef.current = null
    }

    const width = Math.max(260, host.clientWidth)
    const height = 210
    const textColor = dark ? '#ADBDCC' : '#697386'
    const gridColor = dark ? 'rgba(255,255,255,0.07)' : 'rgba(10,37,64,0.07)'
    const isArea = data.chart_type === 'area'

    const uSeries: uPlot.Series[] = [
      {},
      ...data.series.map((s) => ({
        label: s.label,
        stroke: s.color || '#635BFF',
        width: 2,
        fill: isArea
          ? (u: uPlot) => {
              const ctx = u.ctx
              const grad = ctx.createLinearGradient(0, u.bbox.top, 0, u.bbox.top + u.bbox.height)
              grad.addColorStop(0, `${s.color || '#635BFF'}38`)
              grad.addColorStop(1, `${s.color || '#635BFF'}03`)
              return grad
            }
          : undefined,
        spanGaps: true,
      })),
    ]

    const warnThresh = data.warning_threshold
    const critThresh = data.critical_threshold

    const opts: uPlot.Options = {
      width,
      height,
      padding: [10, 12, 0, 6],
      cursor: { show: true },
      legend: { show: false },
      scales: { x: { time: true } },
      axes: [
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          font: '11px Inter, sans-serif',
        },
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          font: '11px Fira Code, monospace',
          size: 58,
          values: (_u, vals) =>
            vals.map((v) => {
              if (data.unit === 'bps') return formatBps(v).replace(' ', '')
              if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`
              return String(Math.round(v * 10) / 10)
            }),
        },
      ],
      series: uSeries,
      hooks: {
        draw: [
          (u) => {
            const ctx = u.ctx
            const left = u.bbox.left
            const right = u.bbox.left + u.bbox.width
            const drawLine = (val: number | null | undefined, color: string) => {
              if (val == null || !Number.isFinite(val)) return
              const y = u.valToPos(val, 'y', true)
              if (y < u.bbox.top || y > u.bbox.top + u.bbox.height) return
              ctx.save()
              ctx.strokeStyle = color
              ctx.lineWidth = 1.5
              ctx.setLineDash([5, 4])
              ctx.beginPath()
              ctx.moveTo(left, y)
              ctx.lineTo(right, y)
              ctx.stroke()
              ctx.restore()
            }
            drawLine(warnThresh, '#FFBB00')
            drawLine(critThresh, '#DF1B41')
          },
        ],
      },
    }

    const plotData: uPlot.AlignedData = [aligned.xs, ...aligned.ys]
    const plot = new uPlot(opts, plotData, host)
    plotRef.current = plot

    const ro = new ResizeObserver(() => {
      if (hostRef.current && plotRef.current) {
        plotRef.current.setSize({
          width: Math.max(260, hostRef.current.clientWidth),
          height,
        })
      }
    })
    ro.observe(host)

    return () => {
      ro.disconnect()
      if (plotRef.current) {
        plotRef.current.destroy()
        plotRef.current = null
      }
    }
  }, [aligned, data.chart_type, data.series, data.unit, data.warning_threshold, data.critical_threshold, dark])

  if (aligned.xs.length === 0) {
    return (
      <div className="h-[210px] flex items-center justify-center text-xs text-[#697386] dark:text-[#ADBDCC]">
        No telemetry points recorded for this time range.
      </div>
    )
  }

  return <div ref={hostRef} className="w-full overflow-hidden" />
}

function BarComparisonView({
  data,
  dark,
}: {
  data: WidgetResolvedData
  dark: boolean
}) {
  const items = data.snapshot_items
  if (items.length === 0) {
    return (
      <div className="h-[210px] flex items-center justify-center text-xs text-[#697386] dark:text-[#ADBDCC]">
        No sensor data available.
      </div>
    )
  }

  const maxVal = Math.max(
    1,
    ...items.map((it) => (it.value != null && Number.isFinite(it.value) ? Math.abs(it.value) : 0)),
  )

  return (
    <div className="min-h-[210px] flex flex-col justify-center gap-3 py-2">
      {items.map((it, idx) => {
        const val = it.value ?? 0
        const pct = Math.max(4, Math.min(100, (Math.abs(val) / maxVal) * 100))
        let barColor = it.color || '#635BFF'
        if (data.critical_threshold != null && val >= data.critical_threshold) {
          barColor = '#DF1B41'
        } else if (data.warning_threshold != null && val >= data.warning_threshold) {
          barColor = '#FFBB00'
        }
        return (
          <div key={`${it.label}-${idx}`} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className={`truncate font-medium ${dark ? 'text-[#F6F9FC]' : 'text-[#0A2540]'}`}>
                {it.label}
              </span>
              <span className="font-mono font-semibold shrink-0" style={{ color: barColor }}>
                {formatMetricValue(it.value, it.unit || data.unit)}
              </span>
            </div>
            <div
              className={`w-full h-2.5 rounded-full overflow-hidden ${
                dark ? 'bg-[#071A2E]' : 'bg-[#F6F9FC]'
              }`}
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${pct}%`, backgroundColor: barColor }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function GaugeStatView({
  data,
  dark,
}: {
  data: WidgetResolvedData
  dark: boolean
}) {
  const items = data.snapshot_items
  if (items.length === 0) {
    return (
      <div className="h-[210px] flex items-center justify-center text-xs text-[#697386] dark:text-[#ADBDCC]">
        No metric value available.
      </div>
    )
  }

  const primary = items[0]
  const val = primary.value
  let ringColor = '#30B130'
  let statusText = primary.status?.toUpperCase() || 'OK'
  if (primary.status === 'critical' || primary.status === 'down' || primary.status === 'DOWN') {
    ringColor = '#DF1B41'
  } else if (primary.status === 'warning' || primary.status === 'WARN') {
    ringColor = '#FFBB00'
  }
  if (val != null) {
    if (data.critical_threshold != null && val >= data.critical_threshold) {
      ringColor = '#DF1B41'
      statusText = 'CRITICAL'
    } else if (data.warning_threshold != null && val >= data.warning_threshold) {
      ringColor = '#FFBB00'
      statusText = 'WARNING'
    }
  }

  const unit = primary.unit || data.unit
  const pct =
    unit === '%' && val != null
      ? Math.max(0, Math.min(100, val))
      : val != null && data.critical_threshold
        ? Math.max(0, Math.min(100, (val / data.critical_threshold) * 100))
        : 65
  const radius = 44
  const circumference = Math.PI * radius
  const dashOffset = circumference - (pct / 100) * circumference

  return (
    <div className="min-h-[210px] flex flex-col items-center justify-center gap-3 py-2">
      <div className="relative flex flex-col items-center">
        <svg width="136" height="78" viewBox="0 0 136 78">
          <path
            d="M 24 68 A 44 44 0 0 1 112 68"
            fill="none"
            stroke={dark ? '#1D3B5E' : '#E3E8EE'}
            strokeWidth="10"
            strokeLinecap="round"
          />
          <path
            d="M 24 68 A 44 44 0 0 1 112 68"
            fill="none"
            stroke={ringColor}
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <div className="text-center -mt-4">
          <div
            className={`font-mono text-2xl font-bold ${
              dark ? 'text-[#F6F9FC]' : 'text-[#0A2540]'
            }`}
          >
            {formatMetricValue(val, unit)}
          </div>
          <div className="text-[11px] text-[#697386] dark:text-[#ADBDCC] mt-0.5 truncate max-w-[240px]">
            {primary.label}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <span
          className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border uppercase"
          style={{
            color: ringColor,
            borderColor: `${ringColor}45`,
            backgroundColor: `${ringColor}18`,
          }}
        >
          {statusText}
        </span>
        {items.slice(1, 4).map((extra, idx) => (
          <span
            key={`${extra.label}-${idx}`}
            className={`px-2 py-0.5 rounded-md text-[11px] font-mono border ${
              dark
                ? 'bg-[#071A2E] border-[#1D3B5E] text-[#ADBDCC]'
                : 'bg-[#F6F9FC] border-[#E3E8EE] text-[#0A2540]'
            }`}
          >
            {extra.label}: {formatMetricValue(extra.value, extra.unit || data.unit)}
          </span>
        ))}
      </div>
    </div>
  )
}

export default function WidgetCard({
  data,
  dark = false,
  readOnly = false,
  canManage = false,
  reorderMode = false,
  isFirst = false,
  isLast = false,
  onChangeTimeRange,
  onEdit,
  onDuplicate,
  onDelete,
  onMove,
}: WidgetCardProps) {
  const catLabel =
    data.category === 'hardware_health'
      ? 'Hardware Health'
      : data.category === 'traffic'
        ? 'Traffic'
        : 'ICMP Latency'

  return (
    <div
      className={`rounded-xl border p-4 flex flex-col gap-3 transition-colors ${
        dark
          ? 'bg-[#0A2540] border-[#1D3B5E] text-[#F6F9FC]'
          : 'bg-white border-[#E3E8EE] text-[#0A2540]'
      }`}
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold truncate">{data.title}</h3>
            <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#635BFF]/10 text-[#635BFF]">
              {catLabel}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {/* Quick Time Range Switcher */}
          {data.chart_type !== 'gauge_stat' && onChangeTimeRange && (
            <div
              className={`inline-flex items-center rounded-lg border p-0.5 ${
                dark ? 'bg-[#071A2E] border-[#1D3B5E]' : 'bg-[#F6F9FC] border-[#E3E8EE]'
              }`}
            >
              {RANGES.map((r) => {
                const active = data.time_range === r
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => onChangeTimeRange(data.widget_id, r)}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold uppercase transition-colors ${
                      active
                        ? 'bg-[#635BFF] text-white'
                        : dark
                          ? 'text-[#ADBDCC] hover:text-white'
                          : 'text-[#697386] hover:text-[#0A2540]'
                    }`}
                  >
                    {r}
                  </button>
                )
              })}
            </div>
          )}

          {!readOnly && canManage && reorderMode && onMove && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={isFirst}
                onClick={() => onMove(data.widget_id, 'left')}
                title="Move Left"
                className="p-1.5 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] disabled:opacity-35 hover:border-[#635BFF]"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={isLast}
                onClick={() => onMove(data.widget_id, 'right')}
                title="Move Right"
                className="p-1.5 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] disabled:opacity-35 hover:border-[#635BFF]"
              >
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!readOnly && canManage && !reorderMode && (
            <div className="inline-flex items-center gap-1">
              {onEdit && (
                <button
                  type="button"
                  onClick={() => onEdit(data.widget_id)}
                  title="Edit Widget"
                  className="p-1.5 rounded-lg text-[#697386] hover:text-[#635BFF] hover:bg-[#635BFF]/10"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
              {onDuplicate && (
                <button
                  type="button"
                  onClick={() => onDuplicate(data.widget_id)}
                  title="Duplicate Widget"
                  className="p-1.5 rounded-lg text-[#697386] hover:text-[#635BFF] hover:bg-[#635BFF]/10"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(data.widget_id)}
                  title="Delete Widget"
                  className="p-1.5 rounded-lg text-[#697386] hover:text-[#DF1B41] hover:bg-[#DF1B41]/10"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Visualization Body */}
      {data.chart_type === 'gauge_stat' ? (
        <GaugeStatView data={data} dark={dark} />
      ) : data.chart_type === 'bar' ? (
        <BarComparisonView data={data} dark={dark} />
      ) : (
        <UPlotTimeSeries data={data} dark={dark} />
      )}

      {/* Compact Legend & Stats Footer */}
      {data.show_legend && data.series.length > 0 && data.chart_type !== 'gauge_stat' && (
        <div
          className={`pt-2 border-t flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] ${
            dark ? 'border-[#1D3B5E]' : 'border-[#E3E8EE]'
          }`}
        >
          {data.series.map((s, idx) => (
            <div key={`${s.label}-${idx}`} className="inline-flex items-center gap-1.5">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: s.color || '#635BFF' }}
              />
              <span className={dark ? 'text-[#ADBDCC]' : 'text-[#697386]'}>{s.label}:</span>
              <span className="font-mono font-semibold">
                {formatMetricValue(s.current, s.unit || data.unit)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
