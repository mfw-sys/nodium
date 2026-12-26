import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { BarChart3, Sliders, X } from 'lucide-react'
import { Badge, Button, Progress } from './arc'
import { formatBps } from './SnmpHistoryChart'
import type { PhysicalPortSpec } from '../data/chassisCatalog'
import type { ChassisTrafficSensorBrief } from '../types'

interface InterfaceQuickPopoverProps {
  open: boolean
  anchorRect: DOMRect | null
  port: PhysicalPortSpec | null
  sensor: ChassisTrafficSensorBrief | null
  canConfigureMapping: boolean
  onClose: () => void
  onViewDetails: (sensor: ChassisTrafficSensorBrief) => void
  onConfigureMapping?: () => void
}

function formatSpeed(mbps: number): string {
  if (!mbps || mbps <= 0) return 'Unknown'
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps % 1000 === 0 ? 0 : 1)} Gbps`
  return `${mbps} Mbps`
}

function utilTone(pct: number): 'teal' | 'warning' | 'danger' {
  if (pct >= 90) return 'danger'
  if (pct >= 70) return 'warning'
  return 'teal'
}

export function InterfaceQuickPopover({
  open,
  anchorRect,
  port,
  sensor,
  canConfigureMapping,
  onClose,
  onViewDetails,
  onConfigureMapping,
}: InterfaceQuickPopoverProps) {
  const popRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const onMouseDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [open, onClose])

  if (!open || !anchorRect || !port || typeof document === 'undefined') {
    return null
  }

  const flipBelow = anchorRect.top < 240
  const centerX = anchorRect.left + anchorRect.width / 2
  const clampedX = Math.max(175, Math.min(window.innerWidth - 175, centerX))
  const topPx = flipBelow ? anchorRect.bottom + 10 : anchorRect.top - 10

  const speedMbps =
    sensor && sensor.if_speed_mbps > 0
      ? sensor.if_speed_mbps
      : port.speedLabel === '100M'
        ? 100
        : port.speedLabel === '10G' || port.speedLabel === '10G SFP+'
          ? 10000
          : 1000
  const speedBps = speedMbps > 0 ? speedMbps * 1_000_000 : 0
  const inUtil = sensor && speedBps > 0 ? Math.min(100, (sensor.in_bps / speedBps) * 100) : null
  const outUtil = sensor && speedBps > 0 ? Math.min(100, (sensor.out_bps / speedBps) * 100) : null

  return createPortal(
    <div
      ref={popRef}
      style={{
        position: 'fixed',
        left: clampedX,
        top: topPx,
        transform: flipBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
        zIndex: 9998,
      }}
      className="w-[min(330px,calc(100vw-24px))] rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-[#0A2540] dark:text-[#F6F9FC] shadow-2xl p-3.5 space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono font-bold text-sm">{port.label}</span>
            <Badge tone="neutral" size="sm">
              {port.type.toUpperCase()} {port.speedLabel}
            </Badge>
            {sensor ? (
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
            ) : (
              <Badge tone="neutral" size="sm" pill>
                UNMAPPED
              </Badge>
            )}
          </div>
          {sensor && (
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC] truncate mt-0.5">
              {sensor.name}
              {sensor.if_alias ? ` · ${sensor.if_alias}` : ''}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close popover"
          className="p-1 rounded-md text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F9FAFB] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {sensor ? (
        <>
          <div className="space-y-2 text-xs tabular-nums">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[#425466] dark:text-[#ADBDCC]">Inbound</span>
                <span className="font-semibold text-[#30B130]">
                  {formatBps(sensor.in_bps)}
                  {inUtil !== null ? ` (${inUtil.toFixed(1)}%)` : ''}
                </span>
              </div>
              <Progress value={inUtil ?? 0} tone={utilTone(inUtil ?? 0)} />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[#425466] dark:text-[#ADBDCC]">Outbound</span>
                <span className="font-semibold text-[#635BFF]">
                  {formatBps(sensor.out_bps)}
                  {outUtil !== null ? ` (${outUtil.toFixed(1)}%)` : ''}
                </span>
              </div>
              <Progress value={outUtil ?? 0} tone={utilTone(outUtil ?? 0)} />
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-[#E3E8EE] dark:border-[#1D3B5E] text-[11px]">
              <span className="text-[#425466] dark:text-[#ADBDCC]">Link Speed</span>
              <span className="font-mono font-semibold">{formatSpeed(speedMbps)}</span>
            </div>
          </div>

          <Button
            variant="primary"
            size="sm"
            className="w-full"
            onClick={() => onViewDetails(sensor)}
          >
            <BarChart3 className="w-3.5 h-3.5 mr-1.5" />
            View Interface Details
          </Button>
        </>
      ) : (
        <div className="space-y-2.5">
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
            No SNMP Traffic sensor is linked to this physical port.
          </p>
          {canConfigureMapping && onConfigureMapping && (
            <Button
              variant="secondary"
              size="sm"
              className="w-full"
              onClick={onConfigureMapping}
            >
              <Sliders className="w-3.5 h-3.5 mr-1.5" />
              Configure Port Mapping
            </Button>
          )}
        </div>
      )}
    </div>,
    document.body,
  )
}
