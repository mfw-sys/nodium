import { useMemo } from 'react'

export type GaugeTone = 'normal' | 'warning' | 'critical' | 'neutral'

export interface GaugeProps {
  value: number
  min?: number
  max?: number
  size?: number
  strokeWidth?: number
  unit?: string
  label?: string
  tone?: GaugeTone
  showValue?: boolean
  formatValue?: (val: number) => string
  className?: string
}

const TONE_COLORS: Record<GaugeTone, { stroke: string; track: string; text: string }> = {
  normal: {
    stroke: '#30B130',
    track: 'rgba(48, 177, 48, 0.14)',
    text: '#30B130',
  },
  warning: {
    stroke: '#FFBB00',
    track: 'rgba(255, 187, 0, 0.18)',
    text: '#D97706',
  },
  critical: {
    stroke: '#DF1B41',
    track: 'rgba(223, 27, 65, 0.16)',
    text: '#DF1B41',
  },
  neutral: {
    stroke: '#697386',
    track: 'rgba(105, 115, 134, 0.16)',
    text: '#697386',
  },
}

/**
 * Arc UI-style SVG circular arc gauge with smooth stroke-dashoffset animation.
 */
export function Gauge({
  value,
  min = 0,
  max = 100,
  size = 112,
  strokeWidth = 10,
  unit = '',
  label,
  tone = 'normal',
  showValue = true,
  formatValue,
  className = '',
}: GaugeProps) {
  const { pct, radius, circumference, arcLength, dashOffset } = useMemo(() => {
    const safeSpan = Math.max(1e-6, max - min)
    const clamped = Math.min(Math.max(value, min), max)
    const ratio = (clamped - min) / safeSpan
    const r = (size - strokeWidth) / 2
    const circ = 2 * Math.PI * r
    // 270-degree open arc (starts at 135deg, sweeps 270deg clockwise)
    const arc = circ * 0.75
    const offset = arc * (1 - ratio)
    return {
      pct: Math.round(ratio * 100),
      radius: r,
      circumference: circ,
      arcLength: arc,
      dashOffset: offset,
    }
  }, [value, min, max, size, strokeWidth])

  const palette = TONE_COLORS[tone] ?? TONE_COLORS.normal
  const center = size / 2
  const displayValue = formatValue
    ? formatValue(value)
    : Number.isInteger(value)
      ? String(value)
      : value.toFixed(1)

  return (
    <div
      className={`inline-flex flex-col items-center justify-center select-none ${className}`}
      role="meter"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-label={label ?? 'Gauge'}
    >
      <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="overflow-visible"
        >
          {/* Background track arc */}
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={palette.track}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            transform={`rotate(135 ${center} ${center})`}
          />
          {/* Active progress arc */}
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={palette.stroke}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeDashoffset={dashOffset}
            transform={`rotate(135 ${center} ${center})`}
            style={{
              transition: 'stroke-dashoffset 550ms cubic-bezier(0.22, 1, 0.36, 1), stroke 250ms ease',
            }}
          />
        </svg>

        {showValue && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none pt-1">
            <span
              className="font-mono font-bold leading-none tabular-nums text-[#0A2540] dark:text-[#F6F9FC]"
              style={{ fontSize: size >= 110 ? '1.15rem' : '0.95rem' }}
            >
              {displayValue}
            </span>
            {unit && (
              <span className="mt-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                {unit}
              </span>
            )}
          </div>
        )}
      </div>

      {label && (
        <span className="mt-1 text-[11px] font-medium text-[#697386] dark:text-[#ADBDCC] text-center">
          {label} ({pct}%)
        </span>
      )}
    </div>
  )
}
