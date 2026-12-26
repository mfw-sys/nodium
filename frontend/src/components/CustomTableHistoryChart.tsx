import { useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { parseUtcDate } from '../contexts/SettingsContext'
import { useTheme } from '../contexts/ThemeContext'
import type { CustomTableChannelHistoryItem, HistoryRange } from '../types'

const CHANNEL_COLORS = [
  '#635BFF',
  '#30B130',
  '#0EA5E9',
  '#FFBB00',
  '#DF1B41',
  '#A259FF',
  '#EC4899',
  '#14B8A6',
  '#F97316',
  '#64748B',
]

interface CustomTableHistoryChartProps {
  sensorId: number
  channels: CustomTableChannelHistoryItem[]
  range: HistoryRange
  timezone?: string
  hour12?: boolean
}

export default function CustomTableHistoryChart({
  sensorId,
  channels,
  range,
  timezone = 'Asia/Jakarta',
  hour12 = false,
}: CustomTableHistoryChartProps) {
  const { isDark } = useTheme()
  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)

  const unitGroups = useMemo(() => {
    const groups: string[] = []
    for (const ch of channels) {
      const g = ch.unit_group || 'Count'
      if (!groups.includes(g)) groups.push(g)
    }
    return groups
  }, [channels])

  const [activeGroup, setActiveGroup] = useState<string>(() => unitGroups[0] || 'Count')
  const [hiddenIds, setHiddenIds] = useState<Set<number>>(new Set())
  const [hoverTime, setHoverTime] = useState<string | null>(null)

  useEffect(() => {
    setHiddenIds(new Set())
    if (unitGroups.length > 0) {
      setActiveGroup(unitGroups[0])
    }
  }, [sensorId, unitGroups])

  const groupChannels = useMemo(
    () => channels.filter(c => (c.unit_group || 'Count') === activeGroup),
    [channels, activeGroup],
  )

  const visibleChannels = useMemo(
    () => groupChannels.filter(c => !hiddenIds.has(c.id)),
    [groupChannels, hiddenIds],
  )

  // Collect all unique sorted timestamps across visible channels
  const { timesSec, alignedSeries } = useMemo(() => {
    const tsSet = new Set<number>()
    const perChMap = new Map<number, Map<number, number | null>>()

    for (const ch of visibleChannels) {
      const m = new Map<number, number | null>()
      for (const p of ch.points) {
        const ms = parseUtcDate(p.t)?.getTime()
        if (ms == null || Number.isNaN(ms)) continue
        const sec = Math.floor(ms / 1000)
        tsSet.add(sec)
        m.set(sec, p.v)
      }
      perChMap.set(ch.id, m)
    }

    const sortedSec = Array.from(tsSet).sort((a, b) => a - b)
    const seriesArrays = visibleChannels.map(ch => {
      const m = perChMap.get(ch.id)
      return sortedSec.map(sec => m?.get(sec) ?? null)
    })

    return { timesSec: sortedSec, alignedSeries: seriesArrays }
  }, [visibleChannels])

  useEffect(() => {
    if (!wrapRef.current || timesSec.length === 0 || visibleChannels.length === 0) {
      setHoverTime(null)
      return
    }

    const axisLabelColor = isDark ? '#8792A2' : '#697386'
    const gridColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const tickColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const warnColor = '#FFBB00'
    const errColor = isDark ? '#F2385A' : '#DF1B41'

    const includeDate = range === '7d' || range === '30d'
    const fmtTick = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12,
      ...(includeDate
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' }),
    })

    const yLabel = visibleChannels[0]?.unit_display || ''

    // Determine shared thresholds if 1 channel is active or all active share same thresholds
    const singleOrSharedWarn =
      visibleChannels.length === 1 ? visibleChannels[0].upper_warning : null
    const singleOrSharedErr =
      visibleChannels.length === 1 ? visibleChannels[0].upper_error : null
    const singleOrSharedLowWarn =
      visibleChannels.length === 1 ? visibleChannels[0].lower_warning : null
    const singleOrSharedLowErr =
      visibleChannels.length === 1 ? visibleChannels[0].lower_error : null

    const uSeries: uPlot.Series[] = [
      {},
      ...visibleChannels.map(ch => {
        const origIdx = channels.findIndex(c => c.id === ch.id)
        const stroke = CHANNEL_COLORS[(origIdx >= 0 ? origIdx : 0) % CHANNEL_COLORS.length]
        return {
          label: ch.name,
          stroke,
          width: 2,
          points: { show: timesSec.length <= 30, size: 4 },
        }
      }),
    ]

    const initialH = Math.max(250, Math.floor(wrapRef.current.clientHeight || 280))
    const opts: uPlot.Options = {
      width: wrapRef.current.clientWidth || 640,
      height: initialH,
      padding: [10, 12, 0, 0],
      legend: { show: false },
      series: uSeries,
      scales: {
        x: { time: true },
        y: { auto: true },
      },
      axes: [
        {
          stroke: axisLabelColor,
          font: '11px "Fira Code", monospace',
          size: 76,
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
            if (idx != null && idx >= 0 && idx < timesSec.length) {
              try {
                setHoverTime(fmtTick.format(new Date(timesSec[idx] * 1000)))
              } catch {
                setHoverTime(null)
              }
            } else {
              setHoverTime(null)
            }
          },
        ],
        draw: [
          u => {
            const ctx = u.ctx
            const drawThresh = (val: number | null | undefined, color: string) => {
              if (val == null || !Number.isFinite(val)) return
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
            drawThresh(singleOrSharedWarn, warnColor)
            drawThresh(singleOrSharedErr, errColor)
            drawThresh(singleOrSharedLowWarn, warnColor)
            drawThresh(singleOrSharedLowErr, errColor)
          },
        ],
      },
    }

    if (plotRef.current) plotRef.current.destroy()
    plotRef.current = new uPlot(opts, [timesSec, ...alignedSeries], wrapRef.current)

    const ro = new ResizeObserver(entries => {
      const w = Math.floor(entries[0]?.contentRect.width ?? wrapRef.current?.clientWidth ?? 0)
      const h = Math.max(250, Math.floor(entries[0]?.contentRect.height ?? wrapRef.current?.clientHeight ?? 280))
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
  }, [timesSec, alignedSeries, visibleChannels, channels, range, timezone, hour12, isDark])

  const toggleChannel = (cid: number) => {
    setHiddenIds(prev => {
      const next = new Set(prev)
      if (next.has(cid)) next.delete(cid)
      else next.add(cid)
      return next
    })
  }

  return (
    <div className="flex-1 flex flex-col gap-3 h-full min-h-0">
      {/* Unit-Group Switcher (only shown if >1 unit group) */}
      {unitGroups.length > 1 && (
        <div className="shrink-0 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#697386] mr-1">
            Unit Group:
          </span>
          {unitGroups.map(ug => (
            <button
              key={ug}
              type="button"
              onClick={() => setActiveGroup(ug)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                activeGroup === ug
                  ? 'bg-[#635BFF] text-white'
                  : 'bg-[#F6F9FC] dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#425466] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-white'
              }`}
            >
              {ug}
            </button>
          ))}
        </div>
      )}

      {/* Per-Channel Toggle Chips */}
      <div className="shrink-0 flex flex-wrap items-center gap-2">
        {groupChannels.map(ch => {
          const origIdx = channels.findIndex(c => c.id === ch.id)
          const color = CHANNEL_COLORS[(origIdx >= 0 ? origIdx : 0) % CHANNEL_COLORS.length]
          const isHidden = hiddenIds.has(ch.id)
          const dispVal =
            ch.last_display_value ||
            (ch.stats.current != null
              ? `${ch.stats.current}${ch.unit_display ? ` ${ch.unit_display}` : ''}`
              : '—')

          return (
            <button
              key={ch.id}
              type="button"
              onClick={() => toggleChannel(ch.id)}
              className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition-all cursor-pointer ${
                isHidden
                  ? 'opacity-45 border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36]'
                  : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] hover:border-[#635BFF]'
              }`}
            >
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
              <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{ch.name}:</span>
              <span className="font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                {dispVal}
              </span>
              {ch.stats.avg != null && ch.stats.max != null && (
                <span className="font-mono text-[10.5px] text-[#697386] dark:text-[#ADBDCC]">
                  (Avg {ch.stats.avg} · Max {ch.stats.max})
                </span>
              )}
            </button>
          )
        })}
        {hoverTime && (
          <span className="ml-auto font-mono text-[11px] text-[#697386] dark:text-[#ADBDCC]">
            {hoverTime}
          </span>
        )}
      </div>

      {/* Plot Area */}
      {timesSec.length === 0 || visibleChannels.length === 0 ? (
        <div className="flex-1 min-h-[250px] flex items-center justify-center rounded-lg border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] text-xs text-[#697386] dark:text-[#ADBDCC]">
          {visibleChannels.length === 0
            ? 'Enable at least one channel chip above to display the chart.'
            : 'No channel telemetry samples recorded in this time range yet.'}
        </div>
      ) : (
        <div ref={wrapRef} className="flex-1 min-h-[250px] w-full" />
      )}
    </div>
  )
}
