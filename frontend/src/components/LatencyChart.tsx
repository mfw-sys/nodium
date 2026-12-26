import { useEffect, useRef, useState } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { parseUtcDate } from '../contexts/SettingsContext'
import { useTheme } from '../contexts/ThemeContext'
import type { DeviceHistoryPoint, HistoryRange } from '../types'

export type LatencyChartPoint = DeviceHistoryPoint

interface LatencyChartProps {
  data: LatencyChartPoint[]
  range: HistoryRange
  bucketSec: number
  timezone?: string
  hour12?: boolean
  warnThresholdMs?: number
  height?: number
}

interface TooltipState {
  left: number
  top: number
  point: LatencyChartPoint
}

export default function LatencyChart({
  data,
  range,
  bucketSec,
  timezone = 'Asia/Jakarta',
  hour12 = false,
  warnThresholdMs = 150,
  height = 250,
}: LatencyChartProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const plotWrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<uPlot | null>(null)
  const { isDark } = useTheme()
  const [tooltip, setTooltip] = useState<TooltipState | null>(null)

  useEffect(() => {
    if (!plotWrapRef.current || data.length === 0) {
      setTooltip(null)
      return
    }

    const avgColor = isDark ? '#7A73FF' : '#635BFF'
    const avgFillColor = isDark ? 'rgba(122, 115, 255, 0.14)' : 'rgba(99, 91, 255, 0.09)'
    const maxColor = '#FFBB00'
    const minColor = isDark ? '#38C938' : '#30B130'
    const lossColor = isDark ? '#F2385A' : '#DF1B41'
    const lossFillColor = isDark ? 'rgba(242, 56, 90, 0.22)' : 'rgba(223, 27, 65, 0.14)'
    const pointRingColor = isDark ? '#0A2540' : '#FFFFFF'
    const axisLabelColor = isDark ? '#8792A2' : '#697386'
    const gridColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const tickColor = isDark ? '#1D3B5E' : '#E3E8EE'
    const warnColor = '#FFBB00'
    const downBandColor = isDark ? 'rgba(242, 56, 90, 0.14)' : 'rgba(223, 27, 65, 0.08)'

    const times = data.map(d => (parseUtcDate(d.timestamp)?.getTime() ?? 0) / 1000)
    const avgSeries: (number | null)[] = data.map(d =>
      d.sample_count === 0 ? null : d.avg_latency_ms,
    )
    const maxSeries: (number | null)[] = data.map(d =>
      d.sample_count === 0 ? null : d.max_latency_ms,
    )
    const minSeries: (number | null)[] = data.map(d =>
      d.sample_count === 0 ? null : d.min_latency_ms,
    )
    const lossSeries: (number | null)[] = data.map(d =>
      d.sample_count === 0 ? null : d.packet_loss_pct,
    )

    // Detect if visible span crosses midnight in target timezone
    const fmtDateOnly = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    const firstValid = data.find(d => d.sample_count > 0) ?? data[0]
    const lastValid = [...data].reverse().find(d => d.sample_count > 0) ?? data[data.length - 1]
    const firstDateStr = firstValid ? fmtDateOnly.format(parseUtcDate(firstValid.timestamp) ?? new Date()) : ''
    const lastDateStr = lastValid ? fmtDateOnly.format(parseUtcDate(lastValid.timestamp) ?? new Date()) : ''
    const crossesMidnight = firstDateStr !== lastDateStr
    const includeDateInTick = range === '7d' || range === '30d' || crossesMidnight

    const fmtTick = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12,
      ...(includeDateInTick ? { month: 'short', day: 'numeric' } : {}),
      hour: '2-digit',
      minute: '2-digit',
    })

    const isAggregated = bucketSec > 0

    const opts: uPlot.Options = {
      width: plotWrapRef.current.clientWidth || 600,
      height,
      legend: { show: false },
      scales: {
        x: { time: true },
        y: { auto: true },
        loss: { auto: false, range: [0, 100] },
      },
      series: [
        { label: 'Time' },
        {
          label: 'Avg Latency',
          scale: 'y',
          stroke: avgColor,
          fill: avgFillColor,
          width: 2.25,
          spanGaps: false,
          points: {
            size: isAggregated ? 4 : 5,
            fill: avgColor,
            stroke: pointRingColor,
            width: 1.5,
          },
        },
        {
          label: 'Max Latency',
          scale: 'y',
          stroke: maxColor,
          width: 1.5,
          spanGaps: false,
          show: isAggregated,
          points: { show: false },
        },
        {
          label: 'Min Latency',
          scale: 'y',
          stroke: minColor,
          width: 1.25,
          dash: [3, 3],
          spanGaps: false,
          show: isAggregated,
          points: { show: false },
        },
        {
          label: 'Packet Loss',
          scale: 'loss',
          stroke: lossColor,
          fill: lossFillColor,
          width: 1.5,
          spanGaps: false,
          points: { show: false },
        },
      ],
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
          label: 'ms',
          stroke: axisLabelColor,
          font: '11px "Fira Code", monospace',
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: tickColor, width: 1 },
        },
        {
          side: 1,
          scale: 'loss',
          label: '%',
          stroke: lossColor,
          font: '11px "Fira Code", monospace',
          size: 44,
          grid: { show: false },
          ticks: { stroke: tickColor, width: 1 },
          values: (_u, splits) => splits.map(v => (v == null ? '' : `${Math.round(v)}%`)),
        },
      ],
      hooks: {
        setCursor: [
          u => {
            const idx = u.cursor.idx
            if (idx == null || idx < 0 || idx >= data.length) {
              setTooltip(null)
              return
            }
            const pt = data[idx]
            const left = (u.cursor.left ?? 0) + u.bbox.left / devicePixelRatio
            const top = (u.cursor.top ?? 0) + u.bbox.top / devicePixelRatio
            setTooltip({ left, top, point: pt })
          },
        ],
        draw: [
          u => {
            const ctx = u.ctx
            // Dashed Warning Latency Threshold Line
            const yPos = u.valToPos(warnThresholdMs, 'y', true)
            if (yPos >= u.bbox.top && yPos <= u.bbox.top + u.bbox.height) {
              ctx.save()
              ctx.strokeStyle = warnColor
              ctx.lineWidth = 1.25
              ctx.setLineDash([4, 4])
              ctx.beginPath()
              ctx.moveTo(u.bbox.left, yPos)
              ctx.lineTo(u.bbox.left + u.bbox.width, yPos)
              ctx.stroke()
              ctx.restore()
            }

            // Highlight points with Packet Loss or Latency Threshold Exceedance
            ctx.save()
            for (let i = 0; i < data.length; i += 1) {
              const pt = data[i]
              if (pt.sample_count === 0) continue
              const hasLoss = (pt.packet_loss_pct ?? 0) > 0
              const isAllDown = pt.avg_latency_ms === null
              const isWarn = !isAllDown && (pt.avg_latency_ms ?? 0) > warnThresholdMs
              if (!hasLoss && !isAllDown && !isWarn) continue

              const x = u.valToPos(times[i], 'x', true)
              if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue

              if (hasLoss || isAllDown) {
                ctx.fillStyle = downBandColor
                ctx.fillRect(x - 3, u.bbox.top, 6, u.bbox.height)
              }

              if (pt.avg_latency_ms !== null) {
                const y = u.valToPos(pt.avg_latency_ms, 'y', true)
                ctx.beginPath()
                ctx.arc(x, y, 4, 0, Math.PI * 2)
                ctx.fillStyle = hasLoss ? lossColor : warnColor
                ctx.fill()
                ctx.lineWidth = 1.5
                ctx.strokeStyle = pointRingColor
                ctx.stroke()
              }
            }
            ctx.restore()
          },
        ],
      },
      cursor: { sync: { key: 'pinger' } },
    }

    if (plotRef.current) {
      plotRef.current.destroy()
    }

    plotRef.current = new uPlot(
      opts,
      [times, avgSeries, maxSeries, minSeries, lossSeries],
      plotWrapRef.current,
    )

    let rafId = 0
    const resizeToContainer = (rawWidth?: number) => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        if (!plotWrapRef.current || !plotRef.current) return
        const nextWidth = Math.floor(rawWidth ?? plotWrapRef.current.clientWidth)
        if (nextWidth > 0) {
          plotRef.current.setSize({ width: nextWidth, height })
        }
      })
    }

    const ro = new ResizeObserver(entries => {
      resizeToContainer(entries[0]?.contentRect.width)
    })
    ro.observe(plotWrapRef.current)
    resizeToContainer()

    const settleTimer = window.setTimeout(() => resizeToContainer(), 340)

    return () => {
      window.clearTimeout(settleTimer)
      cancelAnimationFrame(rafId)
      ro.disconnect()
      plotRef.current?.destroy()
    }
  }, [data, range, bucketSec, timezone, hour12, warnThresholdMs, height, isDark])

  const formatTooltipTime = (pt: LatencyChartPoint) => {
    const fmtFull = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12,
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...(bucketSec === 0 ? { second: '2-digit' } : {}),
    })
    const fmtEndTime = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12,
      hour: '2-digit',
      minute: '2-digit',
    })
    try {
      const startDt = parseUtcDate(pt.timestamp)
      if (!startDt) return pt.timestamp
      if (bucketSec > 0 && pt.bucket_end) {
        const endDt = parseUtcDate(pt.bucket_end)
        if (endDt) {
          return `${fmtFull.format(startDt)} – ${fmtEndTime.format(endDt)}`
        }
      }
      return fmtFull.format(startDt)
    } catch {
      return pt.timestamp
    }
  }

  if (data.length === 0) {
    return (
      <div className="flex items-center justify-center h-56 text-[#425466] dark:text-[#ADBDCC] text-sm">
        No latency data for this period.
      </div>
    )
  }

  const containerWidth = containerRef.current?.clientWidth ?? 600
  const flipLeft = tooltip ? tooltip.left > containerWidth * 0.62 : false

  return (
    <div
      ref={containerRef}
      className="relative w-full min-w-0"
      onMouseLeave={() => setTooltip(null)}
    >
      <div ref={plotWrapRef} className="w-full min-w-0 overflow-hidden" />

      {tooltip && (
        <div
          className="pointer-events-none absolute z-20 rounded-[8px] border border-[#1D3B5E] bg-[#0A2540]/95 text-white shadow-[var(--shadow-level-3)] px-3 py-2 text-[13px] font-mono tabular-nums backdrop-blur-xs min-w-[180px]"
          style={{
            top: Math.max(8, Math.min(tooltip.top - 12, height - 110)),
            left: flipLeft ? Math.max(8, tooltip.left - 196) : Math.min(tooltip.left + 14, containerWidth - 196),
          }}
        >
          <div className="font-sans font-semibold text-white pb-1 mb-1 border-b border-[#1D3B5E]">
            {formatTooltipTime(tooltip.point)}
          </div>
          {tooltip.point.sample_count === 0 ? (
            <div className="text-[#ADBDCC] italic">No data</div>
          ) : (
            <div className="space-y-0.5 text-[#F6F9FC]">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[#7A73FF] font-sans font-medium">Avg Latency</span>
                <span className="font-semibold">
                  {tooltip.point.avg_latency_ms !== null
                    ? `${tooltip.point.avg_latency_ms.toFixed(2)} ms`
                    : '—'}
                </span>
              </div>
              {bucketSec > 0 && (
                <>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[#FFBB00] font-sans">Max Latency</span>
                    <span>
                      {tooltip.point.max_latency_ms !== null
                        ? `${tooltip.point.max_latency_ms.toFixed(2)} ms`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[#0284C7] dark:text-[#38BDF8]">Min Latency</span>
                    <span>
                      {tooltip.point.min_latency_ms !== null
                        ? `${tooltip.point.min_latency_ms.toFixed(2)} ms`
                        : '—'}
                    </span>
                  </div>
                </>
              )}
              <div className="flex items-center justify-between gap-4">
                <span className="text-[#DF1B41] dark:text-[#EF4444]">Packet Loss</span>
                <span className="font-semibold">
                  {tooltip.point.packet_loss_pct !== null
                    ? `${tooltip.point.packet_loss_pct.toFixed(1)}%`
                    : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 text-[11px] text-[#425466] dark:text-[#ADBDCC] pt-0.5">
                <span>Samples</span>
                <span>{tooltip.point.sample_count}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
