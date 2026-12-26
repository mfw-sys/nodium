import { useEffect, useId, useMemo, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Wifi, X } from 'lucide-react'
import { formatBps, formatUptimeSec } from './SnmpHistoryChart'
import { getVlanColor } from '../utils/vlanColors'
import {
  isNonTrafficPortType,
  resolveChassisDefinition,
  resolveEffectivePortMappings,
  type ChassisSurfaceTheme,
  type PhysicalPortSpec,
} from '../data/chassisCatalog'
import type {
  ChassisConfig,
  ChassisHealthBrief,
  ChassisTrafficSensorBrief,
  OpticalDdmMetric,
} from '../types'

export interface SimulatedPortState {
  status: 'up_active' | 'up_idle' | 'warning' | 'down' | 'unmapped'
  loadPct: number
}

export interface PortVlanMembership {
  vlan_id: number
  vlan_name: string
  tagging_mode: 'tagged' | 'untagged'
}

interface DeviceFrontPanelProps {
  deviceId?: number
  chassisConfig: ChassisConfig
  trafficSensors: ChassisTrafficSensorBrief[]
  opticalMetrics?: OpticalDdmMetric[]
  systemHealth?: ChassisHealthBrief | null
  pingStatus?: string
  isDeviceActive?: boolean
  ipAddress?: string
  panelView?: 'rear' | 'front'
  selectedPortId?: string | null
  editMappingMode?: boolean
  simulationMode?: boolean
  simulatedPorts?: Record<string, SimulatedPortState>
  highlightedVlanId?: number | null
  vlanMembersMap?: Record<string, PortVlanMembership[]>
  onPortClick?: (
    port: PhysicalPortSpec,
    sensor: ChassisTrafficSensorBrief | null,
    rect: DOMRect,
  ) => void
}

type LedVisualState =
  | 'up_active_slow'
  | 'up_active_med'
  | 'up_active_fast'
  | 'up_idle'
  | 'warning'
  | 'down'
  | 'off'

function computeLedState(
  port: PhysicalPortSpec,
  sensor: ChassisTrafficSensorBrief | null,
  simState: SimulatedPortState | undefined,
  simulationMode: boolean,
): {
  led: LedVisualState
  statusLabel: string
  inBps: number
  outBps: number
  speedMbps: number
} {
  if (isNonTrafficPortType(port.type)) {
    return { led: 'off', statusLabel: port.label.toUpperCase(), inBps: 0, outBps: 0, speedMbps: 0 }
  }

  const fallbackSpeed = port.speedLabel === '100M' ? 100 : 1000

  if (simulationMode && simState) {
    if (simState.status === 'unmapped') {
      return { led: 'off', statusLabel: 'UNMAPPED', inBps: 0, outBps: 0, speedMbps: fallbackSpeed }
    }
    if (simState.status === 'down') {
      return { led: 'down', statusLabel: 'DOWN', inBps: 0, outBps: 0, speedMbps: fallbackSpeed }
    }
    if (simState.status === 'warning') {
      const bps = (simState.loadPct / 100) * fallbackSpeed * 1_000_000
      return { led: 'warning', statusLabel: 'WARNING', inBps: bps, outBps: bps * 0.6, speedMbps: fallbackSpeed }
    }
    if (simState.status === 'up_idle') {
      return { led: 'up_idle', statusLabel: 'UP (IDLE)', inBps: 0, outBps: 0, speedMbps: fallbackSpeed }
    }
    const pct = Math.max(1, simState.loadPct)
    const bps = (pct / 100) * fallbackSpeed * 1_000_000
    const led: LedVisualState =
      pct > 40 ? 'up_active_fast' : pct >= 5 ? 'up_active_med' : 'up_active_slow'
    return { led, statusLabel: 'UP', inBps: bps, outBps: bps * 0.65, speedMbps: fallbackSpeed }
  }

  if (!sensor) {
    return { led: 'off', statusLabel: 'UNMAPPED', inBps: 0, outBps: 0, speedMbps: 0 }
  }
  if (!sensor.is_active || sensor.last_status === 'paused') {
    return { led: 'off', statusLabel: 'PAUSED', inBps: 0, outBps: 0, speedMbps: sensor.if_speed_mbps }
  }
  if (sensor.last_status === 'down' || (sensor.oper_status !== null && sensor.oper_status !== 1)) {
    return { led: 'down', statusLabel: 'DOWN', inBps: 0, outBps: 0, speedMbps: sensor.if_speed_mbps }
  }
  if (sensor.last_status === 'warning') {
    return {
      led: 'warning',
      statusLabel: 'WARNING',
      inBps: sensor.in_bps,
      outBps: sensor.out_bps,
      speedMbps: sensor.if_speed_mbps,
    }
  }
  if (sensor.last_status === 'up') {
    const totalBps = sensor.in_bps + sensor.out_bps
    if (totalBps <= 0) {
      return {
        led: 'up_idle',
        statusLabel: 'UP (IDLE)',
        inBps: 0,
        outBps: 0,
        speedMbps: sensor.if_speed_mbps,
      }
    }
    const effectiveSpeed = sensor.if_speed_mbps > 0 ? sensor.if_speed_mbps : fallbackSpeed
    const peakMbps = Math.max(sensor.in_bps, sensor.out_bps) / 1_000_000
    const pct = effectiveSpeed > 0 ? (peakMbps / effectiveSpeed) * 100 : 0
    let led: LedVisualState = 'up_active_slow'
    if (pct > 40 || peakMbps > 50) {
      led = 'up_active_fast'
    } else if (pct >= 5 || peakMbps >= 5) {
      led = 'up_active_med'
    }
    return {
      led,
      statusLabel: 'UP',
      inBps: sensor.in_bps,
      outBps: sensor.out_bps,
      speedMbps: effectiveSpeed,
    }
  }

  return {
    led: 'off',
    statusLabel: String(sensor.last_status || 'UNKNOWN').toUpperCase(),
    inBps: sensor.in_bps,
    outBps: sensor.out_bps,
    speedMbps: sensor.if_speed_mbps,
  }
}

function ledVisualProps(led: LedVisualState): { fill: string; linkFill: string; className: string } {
  switch (led) {
    case 'up_active_slow':
      return { fill: '#4ADE80', linkFill: '#22C55E', className: 'led-blink-slow' }
    case 'up_active_med':
      return { fill: '#4ADE80', linkFill: '#22C55E', className: 'led-blink-medium' }
    case 'up_active_fast':
      return { fill: '#4ADE80', linkFill: '#22C55E', className: 'led-blink-fast' }
    case 'up_idle':
      return { fill: '#4ADE80', linkFill: '#22C55E', className: 'led-solid-green' }
    case 'warning':
      return { fill: '#FBBF24', linkFill: '#F59E0B', className: 'led-pulse-warn' }
    case 'down':
      return { fill: '#F87171', linkFill: '#EF4444', className: 'led-pulse-down' }
    default:
      return { fill: '#1F2937', linkFill: '#1F2937', className: '' }
  }
}

function Rj45PortSvg({
  gradId,
  led,
  flipped,
  isConsole,
  isMgmt,
  hideCornerLeds,
}: {
  gradId: string
  led: LedVisualState
  flipped: boolean
  isConsole: boolean
  isMgmt: boolean
  hideCornerLeds: boolean
}) {
  const { fill, linkFill, className: ledClass } = ledVisualProps(led)
  const shieldStroke = isConsole ? '#38BDF8' : isMgmt ? '#F59E0B' : '#475569'

  return (
    <svg width="28" height="24" viewBox="0 0 28 24" className="shrink-0 drop-shadow-sm">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isConsole ? '#0EA5E9' : '#94A3B8'} />
          <stop offset="45%" stopColor={isConsole ? '#0284C7' : '#64748B'} />
          <stop offset="100%" stopColor={isConsole ? '#0369A1' : '#334155'} />
        </linearGradient>
      </defs>
      {/* Metallic EMI Shield */}
      <rect x="0.5" y="0.5" width="27" height="23" rx="2.5" fill={`url(#${gradId})`} stroke={shieldStroke} strokeWidth="0.9" />
      <rect x="2" y="2" width="24" height="20" rx="1.5" fill="#0F172A" />

      {/* Inner Cavity + RJ45 Clip Notch + 8 Gold Pins */}
      {flipped ? (
        <>
          <rect x="4.5" y="3.5" width="19" height="12.5" rx="1" fill="#030712" stroke="#1E293B" strokeWidth="0.6" />
          <rect x="9.5" y="16" width="9" height="3.2" fill="#030712" />
          {[0, 1, 2, 3, 4, 5, 6, 7].map(i => (
            <line key={i} x1={6.8 + i * 2.05} y1="4.2" x2={6.8 + i * 2.05} y2="8.2" stroke="#D4AF37" strokeWidth="1" />
          ))}
        </>
      ) : (
        <>
          <rect x="4.5" y="8" width="19" height="12.5" rx="1" fill="#030712" stroke="#1E293B" strokeWidth="0.6" />
          <rect x="9.5" y="4.8" width="9" height="3.2" fill="#030712" />
          {[0, 1, 2, 3, 4, 5, 6, 7].map(i => (
            <line key={i} x1={6.8 + i * 2.05} y1="15.8" x2={6.8 + i * 2.05} y2="19.8" stroke="#D4AF37" strokeWidth="1" />
          ))}
        </>
      )}

      {/* Dual Corner Micro-LEDs */}
      {!hideCornerLeds && (
        <>
          <rect x="2.8" y={flipped ? 18 : 2.8} width="3.6" height="2.4" rx="0.6" fill={isConsole ? '#38BDF8' : linkFill} className={led === 'down' || led === 'warning' ? ledClass : ''} />
          <rect x="21.6" y={flipped ? 18 : 2.8} width="3.6" height="2.4" rx="0.6" fill={isConsole ? '#0284C7' : fill} className={ledClass} />
        </>
      )}
    </svg>
  )
}

function SfpCageSvg({
  gradId,
  led,
  is10G,
  hasTransceiver,
}: {
  gradId: string
  led: LedVisualState
  is10G: boolean
  hasTransceiver: boolean
}) {
  const { fill, className: ledClass } = ledVisualProps(led)
  const bailColor = is10G ? '#38BDF8' : '#2563EB'

  return (
    <svg width="32" height="24" viewBox="0 0 32 24" className="shrink-0 drop-shadow-sm">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#CBD5E1" />
          <stop offset="50%" stopColor="#64748B" />
          <stop offset="100%" stopColor="#334155" />
        </linearGradient>
      </defs>
      {/* Stainless Steel Cage */}
      <rect x="0.5" y="1" width="31" height="22" rx="2" fill={`url(#${gradId})`} stroke="#475569" strokeWidth="0.8" />
      <rect x="2.5" y="3" width="27" height="18" rx="1" fill="#030712" />
      {/* Cage Vent Holes */}
      <circle cx="4.5" cy="5.5" r="0.7" fill="#334155" />
      <circle cx="27.5" cy="5.5" r="0.7" fill="#334155" />

      {hasTransceiver ? (
        <>
          {/* Inserted Optical Transceiver + LC Duplex Ports + Bail Latch */}
          <rect x="3.5" y="5" width="25" height="14" rx="1" fill="#1E293B" stroke="#64748B" strokeWidth="0.6" />
          <rect x="6" y="7.5" width="8.5" height="9" rx="0.8" fill="#020617" />
          <rect x="17.5" y="7.5" width="8.5" height="9" rx="0.8" fill="#020617" />
          <path d="M5 17.5 L27 17.5" stroke={bailColor} strokeWidth="2.2" strokeLinecap="round" />
        </>
      ) : (
        <rect x="5" y="6" width="22" height="12" rx="0.8" fill="#020617" stroke="#1E293B" strokeWidth="0.6" />
      )}

      {/* Status Micro-LED */}
      <circle cx="27.5" cy="4.2" r="2.1" fill={fill} className={ledClass} />
    </svg>
  )
}

function Qsfp28CageSvg({
  gradId,
  led,
  hasTransceiver,
}: {
  gradId: string
  led: LedVisualState
  hasTransceiver: boolean
}) {
  const { fill, className: ledClass } = ledVisualProps(led)
  return (
    <svg width="40" height="24" viewBox="0 0 40 24" className="shrink-0 drop-shadow-sm">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#CBD5E1" />
          <stop offset="50%" stopColor="#64748B" />
          <stop offset="100%" stopColor="#334155" />
        </linearGradient>
      </defs>
      <rect x="0.5" y="1" width="39" height="22" rx="2" fill={`url(#${gradId})`} stroke="#475569" strokeWidth="0.8" />
      <rect x="2.5" y="3" width="35" height="18" rx="1" fill="#030712" />
      {hasTransceiver ? (
        <>
          <rect x="4" y="5" width="32" height="14" rx="1" fill="#1E293B" stroke="#64748B" strokeWidth="0.6" />
          <rect x="8" y="8" width="24" height="7" rx="0.8" fill="#020617" />
          <path d="M6 17.5 L34 17.5" stroke="#06B6D4" strokeWidth="2.4" strokeLinecap="round" />
        </>
      ) : (
        <rect x="6" y="6" width="28" height="12" rx="0.8" fill="#020617" stroke="#1E293B" strokeWidth="0.6" />
      )}
      <circle cx="35.5" cy="4.2" r="2.1" fill={fill} className={ledClass} />
    </svg>
  )
}

function PortSocket({
  port,
  led,
  mapped,
  hasTransceiver,
  isLightSurface,
  hideCornerLeds,
  isSelected,
  editMappingMode,
  vlanHighlight,
  vlanDimmed,
  portAnchor,
  opticalHealth,
  onEnter,
  onLeave,
  onClick,
}: {
  port: PhysicalPortSpec
  led: LedVisualState
  mapped: boolean
  hasTransceiver: boolean
  isLightSurface: boolean
  hideCornerLeds: boolean
  isSelected: boolean
  editMappingMode: boolean
  vlanHighlight?: { colorHex: string; ringRgba: string; taggingMode: 'tagged' | 'untagged' } | null
  vlanDimmed?: boolean
  portAnchor?: string
  opticalHealth?: 'normal' | 'warning' | 'critical' | 'los' | null
  onEnter: (e: MouseEvent<HTMLButtonElement>) => void
  onLeave: () => void
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
}) {
  const uid = useId()
  const { fill, className: ledClass } = ledVisualProps(led)
  const nonTraffic = isNonTrafficPortType(port.type)
  const labelColor = isLightSurface ? 'text-[#374151]' : 'text-[#D1D5DB]'
  const subLabelColor = isLightSurface ? 'text-[#4B5563]' : 'text-[#9CA3AF]'
  const opticalDegraded = opticalHealth === 'warning' || opticalHealth === 'critical' || opticalHealth === 'los'

  return (
    <button
      type="button"
      data-port-anchor={portAnchor}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onClick={onClick}
      style={
        vlanHighlight
          ? {
              boxShadow: `0 0 0 2px ${vlanHighlight.colorHex}, 0 0 10px ${vlanHighlight.ringRgba}`,
            }
          : undefined
      }
      className={`group relative flex flex-col items-center gap-0.5 rounded px-0.5 py-0.5 transition-all cursor-pointer focus:outline-none ${
        vlanDimmed ? 'opacity-30' : ''
      } ${
        isSelected
          ? 'ring-2 ring-[#635BFF] bg-[#635BFF]/15'
          : opticalDegraded
            ? 'ring-1 ring-[#FFBB00]/90 bg-[#FFBB00]/10'
            : editMappingMode && !nonTraffic
              ? 'ring-1 ring-dashed ring-[#635BFF]/70 hover:ring-[#635BFF] hover:bg-black/10'
              : 'hover:bg-black/10'
      }`}
    >
      {vlanHighlight && (
        <span
          title={vlanHighlight.taggingMode === 'tagged' ? 'Tagged (Trunk)' : 'Untagged (Access)'}
          style={{ backgroundColor: vlanHighlight.colorHex }}
          className={`absolute -top-1.5 -right-1 z-10 px-1 min-w-[14px] h-[14px] rounded-full text-[8px] font-mono font-extrabold leading-[14px] text-white shadow-sm ${
            vlanHighlight.taggingMode === 'untagged' ? 'ring-1 ring-dashed ring-white/90' : 'ring-1 ring-white/80'
          }`}
        >
          {vlanHighlight.taggingMode === 'tagged' ? 'T' : 'U'}
        </span>
      )}
      <span className={`text-[9px] font-mono font-semibold leading-none tracking-tight truncate max-w-[40px] ${labelColor}`}>
        {port.label}
      </span>

      {port.type === 'dc_jack' ? (
        <svg width="20" height="24" viewBox="0 0 20 24" className="shrink-0">
          <circle cx="10" cy="12" r="7.5" fill="#111827" stroke="#4B5563" strokeWidth="1.2" />
          <circle cx="10" cy="12" r="4" fill="#020617" />
          <circle cx="10" cy="12" r="1.5" fill="#CBD5E1" />
        </svg>
      ) : port.type === 'reset' ? (
        <svg width="14" height="24" viewBox="0 0 14 24" className="shrink-0">
          <circle cx="7" cy="12" r="4" fill="#374151" stroke="#6B7280" strokeWidth="0.8" />
          <circle cx="7" cy="12" r="1.6" fill="#030712" />
        </svg>
      ) : port.type === 'usb' ? (
        <svg width="18" height="24" viewBox="0 0 18 24" className="shrink-0">
          <rect x="2" y="3" width="14" height="18" rx="1.5" fill="#94A3B8" stroke="#475569" strokeWidth="0.9" />
          <rect x="4" y="5" width="10" height="14" rx="0.6" fill="#020617" />
          <rect x="5.5" y="6.5" width="2.5" height="11" fill={port.speedLabel.includes('3.0') ? '#2563EB' : '#334155'} />
        </svg>
      ) : port.type === 'microsd' ? (
        <svg width="18" height="24" viewBox="0 0 18 24" className="shrink-0">
          <rect x="1" y="9" width="16" height="6" rx="1" fill="#1E293B" stroke="#64748B" strokeWidth="0.8" />
          <rect x="3" y="11" width="12" height="2" fill="#020617" />
        </svg>
      ) : port.type === 'wireless' ? (
        <div
          className={`w-[30px] h-[24px] rounded border flex items-center justify-center relative bg-[#0F172A] shadow-inner ${
            mapped ? 'border-[#0D9488]' : 'border-[#475569]'
          }`}
        >
          <Wifi className="w-3.5 h-3.5 text-[#38BDF8]" />
          <span
            className={`absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full ${ledClass}`}
            style={{ backgroundColor: fill }}
          />
        </div>
      ) : port.type === 'qsfp28' ? (
        <Qsfp28CageSvg
          gradId={`qsfp-${uid}`}
          led={led}
          hasTransceiver={hasTransceiver}
        />
      ) : port.type === 'sfp' || port.type === 'sfp_plus' || port.type === 'sfp28' ? (
        <SfpCageSvg
          gradId={`sfp-${uid}`}
          led={led}
          is10G={port.type === 'sfp_plus' || port.type === 'sfp28'}
          hasTransceiver={hasTransceiver}
        />
      ) : port.type === 'combo' || port.type === 'shared_media' ? (
        <div className="relative flex items-center gap-0.5 px-1 py-0.5 rounded border border-[#64748B]/60 bg-[#0F172A]/40">
          <Rj45PortSvg
            gradId={`cmb-rj-${uid}`}
            led={led}
            flipped={port.row === 2}
            isConsole={false}
            isMgmt={false}
            hideCornerLeds={hideCornerLeds}
          />
          <SfpCageSvg
            gradId={`cmb-sfp-${uid}`}
            led={led}
            is10G={false}
            hasTransceiver={hasTransceiver}
          />
        </div>
      ) : (
        <Rj45PortSvg
          gradId={`rj-${uid}`}
          led={led}
          flipped={port.row === 2}
          isConsole={port.type === 'console'}
          isMgmt={port.type === 'mgmt'}
          hideCornerLeds={hideCornerLeds}
        />
      )}

      <span className={`text-[9px] font-mono leading-none min-h-[10px] ${subLabelColor}`}>
        {port.subLabel
          ? port.subLabel
          : port.poeIn
            ? 'PoE in'
            : port.type === 'wireless'
              ? '2.4G'
              : port.type === 'sfp_plus'
                ? '10G SFP+'
                : port.type === 'sfp'
                  ? 'SFP'
                : port.type === 'combo'
                  ? 'Combo'
                  : port.type === 'shared_media'
                    ? 'SHARED'
                    : ''}
      </span>
    </button>
  )
}

function RackEarSvg({ isLight }: { isLight: boolean }) {
  return (
    <div
      className={`w-6 flex flex-col justify-between items-center py-2.5 shrink-0 border-x ${
        isLight
          ? 'bg-gradient-to-b from-[#D1D5DB] to-[#9CA3AF] border-[#9CA3AF]'
          : 'bg-gradient-to-b from-[#1F2937] to-[#111827] border-[#374151]'
      }`}
    >
      {[0, 1].map(idx => (
        <div key={idx} className="w-3.5 h-4 rounded-full bg-[#111827]/70 border border-[#6B7280] flex items-center justify-center">
          <span className="w-2.5 h-2.5 rounded-full bg-gradient-to-br from-[#F3F4F6] to-[#6B7280] border border-[#374151]" />
        </div>
      ))}
    </div>
  )
}

function getBezelStyle(theme: ChassisSurfaceTheme): { container: string; isLight: boolean } {
  switch (theme) {
    case 'mt_white':
      return {
        container: 'bg-gradient-to-b from-[#F8FAFC] via-[#F1F5F9] to-[#E2E8F0] border-[#CBD5E1] text-[#1E293B]',
        isLight: true,
      }
    case 'mt_silver':
      return {
        container: 'bg-gradient-to-b from-[#E5E7EB] via-[#D1D5DB] to-[#CBD5E1] border-[#9CA3AF] text-[#111827]',
        isLight: true,
      }
    case 'mt_black':
      return {
        container: 'bg-gradient-to-b from-[#1C1F26] via-[#15171C] to-[#0F1115] border-[#374151] text-[#F9FAFB]',
        isLight: false,
      }
    case 'fg_silver':
      return {
        container: 'bg-gradient-to-b from-[#E2E8F0] via-[#CBD5E1] to-[#B6C2D1] border-[#94A3B8] text-[#1E293B]',
        isLight: true,
      }
    case 'cisco_charcoal':
      return {
        container: 'bg-gradient-to-b from-[#2A313B] via-[#1E242B] to-[#171C22] border-[#334155] text-[#F8FAFC]',
        isLight: false,
      }
    case 'huawei_silver':
      return {
        container: 'bg-gradient-to-b from-[#D6DCE5] via-[#C5CDD8] to-[#B4BECB] border-[#94A3B8] text-[#1E293B]',
        isLight: true,
      }
    case 'juniper_slate':
      return {
        container: 'bg-gradient-to-b from-[#1E2530] via-[#171D26] to-[#12171F] border-[#334155] text-[#F8FAFC]',
        isLight: false,
      }
    default:
      return {
        container: 'bg-gradient-to-b from-[#1F2937] to-[#111827] border-[#374151] text-[#F9FAFB]',
        isLight: false,
      }
  }
}

export function DeviceFrontPanel({
  deviceId,
  chassisConfig,
  trafficSensors,
  opticalMetrics = [],
  systemHealth,
  pingStatus = 'UP',
  isDeviceActive = true,
  ipAddress = '',
  panelView = 'rear',
  selectedPortId = null,
  editMappingMode = false,
  simulationMode = false,
  simulatedPorts = {},
  highlightedVlanId = null,
  vlanMembersMap,
  onPortClick,
}: DeviceFrontPanelProps) {
  const [hoverState, setHoverState] = useState<{ portId: string; rect: DOMRect } | null>(null)
  const [touchInspected, setTouchInspected] = useState<{ portId: string; rect: DOMRect } | null>(null)

  const isCoarsePointer = () =>
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches)

  useEffect(() => {
    setHoverState(null)
    setTouchInspected(null)
  }, [deviceId, panelView, selectedPortId])

  const handleSocketEnter = (pid: string, rect: DOMRect) => {
    if (!isCoarsePointer()) {
      setHoverState({ portId: pid, rect })
    }
  }

  const handleSocketClick = (
    pid: string,
    port: PhysicalPortSpec,
    sensor: ChassisTrafficSensorBrief | null,
    rect: DOMRect,
  ) => {
    if (isCoarsePointer() && touchInspected?.portId !== pid) {
      setHoverState(null)
      setTouchInspected({ portId: pid, rect })
      return
    }
    setTouchInspected(null)
    setHoverState(null)
    onPortClick?.(port, sensor, rect)
  }

  useEffect(() => {
    if (!hoverState) return
    const clearHover = () => setHoverState(null)
    window.addEventListener('scroll', clearHover, true)
    return () => window.removeEventListener('scroll', clearHover, true)
  }, [hoverState])

  const spec = useMemo(
    () =>
      resolveChassisDefinition(
        chassisConfig.vendor,
        chassisConfig.model,
        chassisConfig.custom_rj45_count,
        chassisConfig.custom_sfp_count,
        chassisConfig.slot_modules,
      ),
    [chassisConfig],
  )

  const sensorById = useMemo(() => {
    const m = new Map<number, ChassisTrafficSensorBrief>()
    for (const s of trafficSensors) m.set(s.id, s)
    return m
  }, [trafficSensors])

  const effectiveMappings = useMemo(
    () => resolveEffectivePortMappings(spec, chassisConfig.port_mappings),
    [spec, chassisConfig.port_mappings],
  )

  const portEvaluations = useMemo(() => {
    return spec.ports.map(port => {
      const sid = effectiveMappings[port.id] ?? null
      const sensor = sid != null ? sensorById.get(sid) ?? null : null
      const evalRes = computeLedState(port, sensor, simulatedPorts[port.id], simulationMode)
      const hasTransceiver =
        simulationMode
          ? simulatedPorts[port.id]?.status !== undefined && simulatedPorts[port.id]?.status !== 'unmapped'
          : Boolean(sensor && sensor.is_active && sensor.last_status !== 'paused')
      return { port, sensor, hasTransceiver, ...evalRes }
    })
  }, [spec.ports, effectiveMappings, sensorById, simulatedPorts, simulationMode])

  const hasAnyDown = portEvaluations.some(p => p.led === 'down')
  const hasAnyWarn = portEvaluations.some(p => p.led === 'warning')
  const hasAnyActive = portEvaluations.some(p => p.led.startsWith('up_active'))

  const { container: bezelClass, isLight } = getBezelStyle(spec.surfaceTheme)
  const isFortiRack = spec.vendor === 'fortigate' && spec.formFactor === 'rack_1u'
  const isCatalyst = Boolean(spec.hasModeButton)

  const columns = useMemo(() => {
    const cols: {
      key: string
      groupLabel?: string
      top?: (typeof portEvaluations)[number]
      bottom?: (typeof portEvaluations)[number]
    }[] = []
    let i = 0
    while (i < portEvaluations.length) {
      const curr = portEvaluations[i]
      const next = portEvaluations[i + 1]
      if (curr.port.row === 1 && next && next.port.row === 2) {
        cols.push({
          key: `${curr.port.id}-${next.port.id}`,
          groupLabel: curr.port.groupLabel,
          top: curr,
          bottom: next,
        })
        i += 2
      } else {
        cols.push({
          key: curr.port.id,
          groupLabel: curr.port.groupLabel,
          top: curr,
        })
        i += 1
      }
    }
    return cols
  }, [portEvaluations])

  const hoveredItem = hoverState
    ? portEvaluations.find(p => p.port.id === hoverState.portId) ?? null
    : null

  const opticalByPort = useMemo(() => {
    const map = new Map<string, OpticalDdmMetric>()
    for (const m of opticalMetrics) {
      map.set(m.port_key.toLowerCase(), m)
      if (m.interface_name) {
        map.set(m.interface_name.toLowerCase(), m)
      }
    }
    return map
  }, [opticalMetrics])

  const hoveredOptical = useMemo(() => {
    if (!hoveredItem) return null
    return (
      opticalByPort.get(hoveredItem.port.id.toLowerCase()) ??
      opticalByPort.get(hoveredItem.port.label.toLowerCase()) ??
      (hoveredItem.sensor?.name ? opticalByPort.get(hoveredItem.sensor.name.toLowerCase()) : undefined) ??
      null
    )
  }, [hoveredItem, opticalByPort])

  const floatingTooltip =
    hoveredItem && hoverState && typeof document !== 'undefined'
      ? (() => {
          const r = hoverState.rect
          const flipBelow = r.top < 95
          const centerX = r.left + r.width / 2
          const clampedX = Math.max(165, Math.min(window.innerWidth - 165, centerX))
          const topPx = flipBelow ? r.bottom + 10 : r.top - 10
          const utilPct =
            hoveredItem.speedMbps > 0
              ? Math.min(
                  100,
                  (Math.max(hoveredItem.inBps, hoveredItem.outBps) /
                    (hoveredItem.speedMbps * 1_000_000)) *
                    100,
                )
              : null

          return createPortal(
            <div
              style={{
                position: 'fixed',
                left: clampedX,
                top: topPx,
                transform: flipBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
                zIndex: 9999,
              }}
              className="pointer-events-none w-max max-w-[320px] rounded-[8px] bg-[#0A2540]/95 text-white border border-[#1D3B5E] px-3 py-2 text-[13px] shadow-[var(--shadow-level-3)] space-y-1 tabular-nums backdrop-blur-sm"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-mono font-bold text-[#2DD4BF]">
                    {hoveredItem.port.label}
                  </span>
                  <span className="text-[10px] text-[#9CA3AF]">
                    {hoveredItem.port.type.toUpperCase()} {hoveredItem.port.speedLabel}
                  </span>
                </div>
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                    hoveredItem.statusLabel.startsWith('UP')
                      ? 'bg-[#22C55E]/20 text-[#4ADE80]'
                      : hoveredItem.statusLabel === 'WARNING'
                        ? 'bg-[#F59E0B]/20 text-[#FBBF24]'
                        : hoveredItem.statusLabel === 'DOWN'
                          ? 'bg-[#EF4444]/20 text-[#F87171]'
                          : 'bg-[#374151] text-[#9CA3AF]'
                  }`}
                >
                  {hoveredItem.statusLabel}
                </span>
              </div>

              {hoveredItem.sensor ? (
                <div className="text-[11px] text-[#D1D5DB] truncate">
                  {hoveredItem.sensor.name}
                  {hoveredItem.sensor.if_alias ? ` (${hoveredItem.sensor.if_alias})` : ''}
                </div>
              ) : isNonTrafficPortType(hoveredItem.port.type) ? (
                <div className="text-[11px] text-[#9CA3AF]">
                  Hardware Interface ({hoveredItem.port.speedLabel})
                </div>
              ) : !simulationMode ? (
                <div className="text-[11px] text-[#9CA3AF]">
                  Unmapped — Click port for mapping options
                </div>
              ) : null}

              {vlanMembersMap &&
                vlanMembersMap[hoveredItem.port.id] &&
                vlanMembersMap[hoveredItem.port.id].length > 0 && (
                  <div className="text-[10px] text-[#E5E7EB] border-t border-white/10 pt-1">
                    <span className="text-[#9CA3AF] mr-1">VLANs:</span>
                    {vlanMembersMap[hoveredItem.port.id]
                      .slice(0, 6)
                      .map(v => `VLAN ${v.vlan_id} (${v.tagging_mode === 'tagged' ? 'Trunk' : 'Access'})`)
                      .join(' · ')}
                    {vlanMembersMap[hoveredItem.port.id].length > 6
                      ? ` +${vlanMembersMap[hoveredItem.port.id].length - 6} more`
                      : ''}
                  </div>
                )}

              {(hoveredItem.sensor || simulationMode) &&
                !isNonTrafficPortType(hoveredItem.port.type) && (
                  <div className="flex items-center gap-3 text-[11px] pt-0.5 border-t border-white/10">
                    <span>
                      In: <strong className="text-[#2DD4BF]">{formatBps(hoveredItem.inBps)}</strong>
                    </span>
                    <span>
                      Out: <strong className="font-mono text-[#7A73FF]">{formatBps(hoveredItem.outBps)}</strong>
                    </span>
                    {utilPct !== null && (
                      <span className="text-[#9CA3AF]">
                        Util: <strong className="text-[#F9FAFB]">{utilPct.toFixed(1)}%</strong>
                      </span>
                    )}
                  </div>
                )}

              {hoveredOptical && (
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono pt-0.5 border-t border-white/10">
                  <span
                    className={
                      hoveredOptical.health_status === 'normal'
                        ? 'text-[#30B130]'
                        : hoveredOptical.health_status === 'warning'
                          ? 'text-[#FFBB00]'
                          : 'text-[#DF1B41]'
                    }
                  >
                    Optical Rx: {hoveredOptical.rx_power_dbm != null ? `${hoveredOptical.rx_power_dbm.toFixed(2)} dBm` : 'N/A'}
                  </span>
                  <span className="text-[#9CA3AF]">|</span>
                  <span className="text-[#E5E7EB]">
                    Tx: {hoveredOptical.tx_power_dbm != null ? `${hoveredOptical.tx_power_dbm.toFixed(2)} dBm` : 'N/A'}
                  </span>
                  {hoveredOptical.temperature_c != null && (
                    <>
                      <span className="text-[#9CA3AF]">|</span>
                      <span
                        className={
                          hoveredOptical.temperature_c > 75
                            ? 'text-[#DF1B41]'
                            : hoveredOptical.temperature_c > 65
                              ? 'text-[#FFBB00]'
                              : 'text-[#30B130]'
                        }
                      >
                        Temp: {hoveredOptical.temperature_c.toFixed(1)}°C
                      </span>
                    </>
                  )}
                </div>
              )}

              {!isNonTrafficPortType(hoveredItem.port.type) && (
                <div className="text-[10px] text-[#9CA3AF] pt-0.5">
                  Click port for details
                </div>
              )}
            </div>,
            document.body,
          )
        })()
      : null

  const renderEvalPort = (ev: (typeof portEvaluations)[number], lightSurface: boolean) => {
    const pid = ev.port.id
    const vList = highlightedVlanId != null ? vlanMembersMap?.[pid] ?? [] : []
    const vMatch = highlightedVlanId != null ? vList.find(v => v.vlan_id === highlightedVlanId) ?? null : null
    const vColor = highlightedVlanId != null && vMatch ? getVlanColor(highlightedVlanId) : null
    const optMetric =
      opticalByPort.get(pid.toLowerCase()) ??
      opticalByPort.get(ev.port.label.toLowerCase()) ??
      (ev.sensor?.name ? opticalByPort.get(ev.sensor.name.toLowerCase()) : undefined) ??
      null
    return (
      <PortSocket
        key={pid}
        port={ev.port}
        led={ev.led}
        mapped={Boolean(ev.sensor) || simulationMode}
        hasTransceiver={ev.hasTransceiver}
        isLightSurface={lightSurface}
        hideCornerLeds={false}
        isSelected={selectedPortId === pid}
        editMappingMode={editMappingMode}
        portAnchor={deviceId ? `${deviceId}:${pid}` : undefined}
        opticalHealth={optMetric?.health_status ?? null}
        vlanHighlight={
          vColor && vMatch
            ? { colorHex: vColor.hex, ringRgba: vColor.ringRgba, taggingMode: vMatch.tagging_mode }
            : null
        }
        vlanDimmed={highlightedVlanId != null && !vMatch}
        onEnter={e => {
          if (!isCoarsePointer()) {
            setHoverState({ portId: pid, rect: e.currentTarget.getBoundingClientRect() })
          }
        }}
        onLeave={() => setHoverState(null)}
        onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          if (isCoarsePointer() && touchInspected?.portId !== pid) {
            setHoverState(null)
            setTouchInspected({ portId: pid, rect })
            return
          }
          setTouchInspected(null)
          setHoverState(null)
          onPortClick?.(ev.port, ev.sensor, rect)
        }}
      />
    )
  }

  const touchInspectedItem = touchInspected
    ? portEvaluations.find(p => p.port.id === touchInspected.portId) ?? null
    : null
  const touchInspectedOptical = touchInspectedItem
    ? opticalByPort.get(touchInspectedItem.port.id.toLowerCase()) ??
      opticalByPort.get(touchInspectedItem.port.label.toLowerCase()) ??
      (touchInspectedItem.sensor?.name
        ? opticalByPort.get(touchInspectedItem.sensor.name.toLowerCase())
        : undefined) ??
      null
    : null

  return (
    <div className="relative">
      {floatingTooltip}

      {/* Mobile Touch Hint */}
      <div className="md:hidden mb-1.5 text-[11px] text-[#697386] dark:text-[#ADBDCC] text-center">
        Swipe horizontally or pinch to inspect chassis ports
      </div>

      {/* Authentic Hardware Chassis */}
      <div className="overflow-x-auto overscroll-x-contain touch-pan-x touch-pinch-zoom pb-1">
        <div
          className={`flex flex-col border shadow-lg overflow-hidden ${
            spec.formFactor === 'desktop' ? 'w-fit max-w-full rounded-xl' : 'min-w-max w-full rounded-lg'
          } ${bezelClass}`}
        >
          {/* MikroTik RB951Ui-2HnD Top-Bezel Synchronized Status LED Strip */}
          {spec.hasTopLedStrip && (
            <div className="flex items-center justify-between px-4 py-1.5 bg-[#E2E8F0]/80 border-b border-[#CBD5E1]">
              <div className="flex items-center gap-3 text-[9px] font-mono font-bold text-[#475569]">
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#22C55E] led-solid-green" />
                  PWR
                </span>
                <span className="flex items-center gap-1">
                  <span className={`w-2 h-2 rounded-full ${hasAnyActive ? 'bg-[#4ADE80] led-blink-medium' : 'bg-[#94A3B8]'}`} />
                  ACT
                </span>
                {['ether1', 'ether2', 'ether3', 'ether4', 'ether5', 'wlan1'].map((pid, i) => {
                  const ev = portEvaluations.find(p => p.port.id === pid)
                  const props = ledVisualProps(ev?.led ?? 'off')
                  return (
                    <span key={pid} className="flex items-center gap-1">
                      <span
                        className={`w-2 h-2 rounded-full ${props.className}`}
                        style={{ backgroundColor: ev?.led === 'off' ? '#94A3B8' : props.fill }}
                      />
                      {i < 5 ? i + 1 : 'WLAN'}
                    </span>
                  )
                })}
              </div>
              <span className="text-[10px] font-heading font-bold text-[#475569] tracking-tight">
                MikroTik <span className="font-normal">RB951Ui-2HnD</span>
              </span>
            </div>
          )}

          {/* Desktop Front View (LED-Only Faceplate) */}
          {spec.hasFrontRearViews && panelView === 'front' ? (
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 min-h-[82px]">
              <div className="flex items-center gap-3">
                {spec.vendor === 'fortigate' ? (
                  <div className="flex flex-col">
                    <div className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#EE3124]" />
                      <span className="font-heading text-xs font-extrabold tracking-widest uppercase text-[#1E293B]">
                        FORTINET
                      </span>
                    </div>
                    <span className="text-[11px] font-bold text-[#334155]">
                      {spec.name}
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-col">
                    <span className="font-heading text-sm font-extrabold tracking-tight text-[#1E293B]">
                      MikroTik
                    </span>
                    <span className="text-[11px] font-medium text-[#475569]">
                      {spec.name.replace(/^MikroTik\s+/i, '')}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 bg-[#0F172A]/90 border border-[#334155] rounded-xl px-4 py-2.5 shadow-inner">
                {(spec.frontLeds ?? []).map(ledItem => {
                  const linkedEval = ledItem.linkedPortId
                    ? portEvaluations.find(p => p.port.id === ledItem.linkedPortId) ?? null
                    : null

                  let ledState: LedVisualState = 'off'
                  if (ledItem.kind === 'pwr') ledState = 'up_idle'
                  else if (ledItem.kind === 'sys') {
                    ledState = !isDeviceActive
                      ? 'off'
                      : pingStatus === 'DOWN'
                        ? 'down'
                        : 'up_idle'
                  } else if (ledItem.kind === 'alm') {
                    ledState = hasAnyDown ? 'down' : hasAnyWarn ? 'warning' : 'off'
                  } else if (ledItem.kind === 'ha') {
                    ledState = isDeviceActive ? 'up_idle' : 'off'
                  } else if (ledItem.kind === 'act') {
                    ledState = hasAnyActive ? 'up_active_med' : 'off'
                  } else if (linkedEval) {
                    ledState = linkedEval.led
                  }

                  const lProps = ledVisualProps(ledState)
                  const vlanList = linkedEval && highlightedVlanId != null
                    ? vlanMembersMap?.[linkedEval.port.id] ?? []
                    : []
                  const vlanMatch = highlightedVlanId != null
                    ? vlanList.find(v => v.vlan_id === highlightedVlanId) ?? null
                    : null
                  const vlanColor = highlightedVlanId != null && vlanMatch ? getVlanColor(highlightedVlanId) : null
                  const dimmed = highlightedVlanId != null && linkedEval && !vlanMatch

                  if (!linkedEval) {
                    return (
                      <div key={ledItem.id} className="flex flex-col items-center gap-1 px-1">
                        <span
                          className={`w-2.5 h-2.5 rounded-full ${lProps.className}`}
                          style={{ backgroundColor: ledState === 'off' ? '#475569' : lProps.fill }}
                        />
                        <span className="text-[9px] font-mono font-semibold text-[#CBD5E1]">
                          {ledItem.label}
                        </span>
                      </div>
                    )
                  }

                  return (
                    <button
                      key={ledItem.id}
                      type="button"
                      onMouseEnter={e => {
                        if (!isCoarsePointer()) {
                          setHoverState({
                            portId: linkedEval.port.id,
                            rect: e.currentTarget.getBoundingClientRect(),
                          })
                        }
                      }}
                      onMouseLeave={() => setHoverState(null)}
                      onClick={e => {
                        const rect = e.currentTarget.getBoundingClientRect()
                        if (isCoarsePointer() && touchInspected?.portId !== linkedEval.port.id) {
                          setHoverState(null)
                          setTouchInspected({ portId: linkedEval.port.id, rect })
                          return
                        }
                        setTouchInspected(null)
                        setHoverState(null)
                        onPortClick?.(linkedEval.port, linkedEval.sensor, rect)
                      }}
                      style={
                        vlanColor
                          ? { boxShadow: `0 0 0 2px ${vlanColor.hex}, 0 0 8px ${vlanColor.ringRgba}` }
                          : undefined
                      }
                      className={`relative flex flex-col items-center gap-1 px-1.5 py-1 rounded-md transition-all cursor-pointer hover:bg-white/10 ${
                        dimmed ? 'opacity-30' : ''
                      } ${selectedPortId === linkedEval.port.id ? 'ring-2 ring-[#635BFF]' : ''}`}
                    >
                      {vlanColor && vlanMatch && (
                        <span
                          style={{ backgroundColor: vlanColor.hex }}
                          className="absolute -top-1.5 -right-1 px-1 h-[13px] rounded-full text-[7px] font-mono font-bold leading-[13px] text-white"
                        >
                          {vlanMatch.tagging_mode === 'tagged' ? 'T' : 'U'}
                        </span>
                      )}
                      <span
                        className={`w-2.5 h-2.5 rounded-full ${lProps.className}`}
                        style={{ backgroundColor: ledState === 'off' ? '#475569' : lProps.fill }}
                      />
                      <span className="text-[9px] font-mono font-semibold text-[#F8FAFC]">
                        {ledItem.label}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : spec.id === 'mikrotik_ccr1036_12g_4s' ? (
            /* MikroTik CCR1036-12G-4S Official Datasheet r2 1U Faceplate */
            <div className="flex items-stretch">
              <RackEarSvg isLight />

              {/* Left 2x2 Stacked 1.25G SFP Bay (sfp1-sfp4) */}
              <div className="px-2.5 py-2 flex flex-col justify-center items-center border-r border-[#CBD5E1] shrink-0">
                <div className="text-[8px] font-mono font-bold tracking-wider text-[#475569] mb-1">
                  SFP 1–4
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {(['sfp1', 'sfp2', 'sfp3', 'sfp4'] as const).map(pid => {
                    const ev = portEvaluations.find(p => p.port.id === pid)
                    if (!ev) return null
                    const vList = highlightedVlanId != null ? vlanMembersMap?.[pid] ?? [] : []
                    const vMatch = highlightedVlanId != null ? vList.find(v => v.vlan_id === highlightedVlanId) ?? null : null
                    const vColor = highlightedVlanId != null && vMatch ? getVlanColor(highlightedVlanId) : null
                    return (
                      <PortSocket
                        key={pid}
                        port={ev.port}
                        led={ev.led}
                        mapped={Boolean(ev.sensor) || simulationMode}
                        hasTransceiver={ev.hasTransceiver}
                        isLightSurface
                        hideCornerLeds={false}
                        isSelected={selectedPortId === pid}
                        editMappingMode={editMappingMode}
                        vlanHighlight={
                          vColor && vMatch
                            ? { colorHex: vColor.hex, ringRgba: vColor.ringRgba, taggingMode: vMatch.tagging_mode }
                            : null
                        }
                        vlanDimmed={highlightedVlanId != null && !vMatch}
                        onEnter={e => handleSocketEnter(pid, e.currentTarget.getBoundingClientRect())}
                        onLeave={() => setHoverState(null)}
                        onClick={e =>
                          handleSocketClick(pid, ev.port, ev.sensor, e.currentTarget.getBoundingClientRect())
                        }
                      />
                    )
                  })}
                </div>
              </div>

              {/* Center: Chevron Ventilation Strip + 12x GE RJ45 (3x4 Horizontal) */}
              <div className="px-3 py-1.5 flex flex-col justify-between flex-1 min-w-0">
                {/* Chevron Ventilation Grille */}
                <div className="h-3.5 w-full rounded bg-[#1E293B]/90 border border-[#475569]/60 flex items-center justify-around px-2 overflow-hidden">
                  {Array.from({ length: 22 }).map((_, idx) => (
                    <span key={idx} className="text-[7px] leading-none text-[#0F172A] select-none">
                      {idx % 2 === 0 ? '▲' : '▼'}
                    </span>
                  ))}
                </div>

                {/* 3 Groups x 4 GE RJ45 Ports */}
                <div className="flex items-end justify-center gap-2 pt-1">
                  {[
                    { label: 'ETH 1–4', ids: ['ether1', 'ether2', 'ether3', 'ether4'] },
                    { label: 'ETH 5–8', ids: ['ether5', 'ether6', 'ether7', 'ether8'] },
                    { label: 'ETH 9–12', ids: ['ether9', 'ether10', 'ether11', 'ether12'] },
                  ].map((grp, gIdx) => (
                    <div key={grp.label} className="flex items-center">
                      {gIdx > 0 && <div className="h-10 w-px bg-[#CBD5E1] mx-1.5 shrink-0" />}
                      <div className="flex flex-col items-center">
                        <div className="flex items-center gap-0.5">
                          {grp.ids.map(pid => {
                            const ev = portEvaluations.find(p => p.port.id === pid)
                            if (!ev) return null
                            const vList = highlightedVlanId != null ? vlanMembersMap?.[pid] ?? [] : []
                            const vMatch = highlightedVlanId != null ? vList.find(v => v.vlan_id === highlightedVlanId) ?? null : null
                            const vColor = highlightedVlanId != null && vMatch ? getVlanColor(highlightedVlanId) : null
                            return (
                              <PortSocket
                                key={pid}
                                port={ev.port}
                                led={ev.led}
                                mapped={Boolean(ev.sensor) || simulationMode}
                                hasTransceiver={ev.hasTransceiver}
                                isLightSurface
                                hideCornerLeds={false}
                                isSelected={selectedPortId === pid}
                                editMappingMode={editMappingMode}
                                vlanHighlight={
                                  vColor && vMatch
                                    ? { colorHex: vColor.hex, ringRgba: vColor.ringRgba, taggingMode: vMatch.tagging_mode }
                                    : null
                                }
                                vlanDimmed={highlightedVlanId != null && !vMatch}
                                onEnter={e => handleSocketEnter(pid, e.currentTarget.getBoundingClientRect())}
                                onLeave={() => setHoverState(null)}
                                onClick={e =>
                                  handleSocketClick(
                                    pid,
                                    ev.port,
                                    ev.sensor,
                                    e.currentTarget.getBoundingClientRect(),
                                  )
                                }
                              />
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Console, Vertical USB, RES/MODE & Dual-PSU LED Column */}
              <div className="px-2.5 py-2 border-l border-[#CBD5E1] flex items-center gap-2.5 shrink-0">
                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[7px] font-mono font-bold text-[#475569]">CONSOLE</span>
                  <div className="w-6 h-5 rounded bg-[#0F172A] border border-[#64748B] flex items-center justify-center">
                    <span className="w-3.5 h-2.5 rounded-[1px] bg-[#0284C7]/30 border border-[#38BDF8]/60" />
                  </div>
                </div>

                <div className="flex flex-col items-center gap-0.5">
                  <span className="text-[7px] font-mono font-bold text-[#475569]">USB</span>
                  <div className="w-3 h-6 rounded-[2px] bg-[#94A3B8] border border-[#475569] flex items-center justify-center">
                    <span className="w-1.5 h-4 bg-[#020617]" />
                  </div>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <div className="flex flex-col items-center gap-0.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#374151] border border-[#6B7280]" />
                    <span className="text-[6px] font-mono text-[#475569]">RES</span>
                  </div>
                  <div className="flex flex-col items-center gap-0.5">
                    <span className="w-3 h-2 rounded-sm bg-[#475569] border border-[#334155]" />
                    <span className="text-[6px] font-mono text-[#475569]">MODE</span>
                  </div>
                </div>

                {/* Vertical 4-LED Column (PWR1, PWR2, FAULT, USR) */}
                <div className="flex flex-col gap-1 pl-1 border-l border-[#CBD5E1] text-[7px] font-mono font-semibold text-[#334155]">
                  <span className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                    PWR1
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                    PWR2
                  </span>
                  <span className="flex items-center gap-1">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        hasAnyDown || pingStatus === 'DOWN'
                          ? 'bg-[#EF4444] led-pulse-down'
                          : 'bg-[#94A3B8]'
                      }`}
                    />
                    FAULT
                  </span>
                  <span className="flex items-center gap-1">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isDeviceActive && pingStatus !== 'DOWN'
                          ? 'bg-[#22C55E] led-solid-green'
                          : 'bg-[#94A3B8]'
                      }`}
                    />
                    USR
                  </span>
                </div>
              </div>

              {/* Color Touchscreen LCD */}
              <div className="flex items-center px-2.5 py-2 border-l border-[#CBD5E1] shrink-0">
                <div className="w-28 h-14 rounded bg-gradient-to-br from-[#0284C7] via-[#0369A1] to-[#0C4A6E] border-2 border-[#334155] p-1.5 shadow-inner flex flex-col justify-between text-[#E0F2FE] font-mono">
                  <div className="flex items-center justify-between text-[7px] font-bold">
                    <span>RouterOS</span>
                    <span className="truncate max-w-[60px]">{ipAddress || 'CCR1036'}</span>
                  </div>
                  {systemHealth ? (
                    <>
                      <div className="text-[8px] tabular-nums flex items-center justify-between">
                        <span>CPU {systemHealth.cpu_pct != null ? `${systemHealth.cpu_pct.toFixed(0)}%` : '—'}</span>
                        <span>RAM {systemHealth.mem_pct != null ? `${systemHealth.mem_pct.toFixed(0)}%` : '—'}</span>
                      </div>
                      <div className="text-[7px] text-[#7DD3FC] tabular-nums truncate">
                        Up: {systemHealth.uptime_sec != null ? formatUptimeSec(systemHealth.uptime_sec) : 'Live'}
                      </div>
                    </>
                  ) : (
                    <div className="flex items-end gap-0.5 h-5 pt-1">
                      {[45, 70, 55, 85, 60, 75, 50, 65].map((h, bIdx) => (
                        <span
                          key={bIdx}
                          style={{ height: `${h}%` }}
                          className="flex-1 rounded-t-[1px] bg-[#38BDF8]/80"
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Branding */}
              <div className="px-3 py-2 border-l border-[#CBD5E1] flex flex-col justify-center items-end shrink-0">
                <span className="text-[8px] font-mono uppercase tracking-wider text-[#64748B]">
                  Cloud Core Router
                </span>
                <span className="text-[10px] font-heading font-bold text-[#1E293B]">
                  CCR1036-12G-4S
                </span>
                <span className="text-[11px] font-heading font-extrabold text-[#0F172A] tracking-tight mt-0.5">
                  MikroTik
                </span>
              </div>

              <RackEarSvg isLight />
            </div>
          ) : spec.id === 'huawei_ne8000_m1d' ? (
            /* Huawei NetEngine 8000 M1D 1U Faceplate */
            <div className="flex items-stretch">
              <RackEarSvg isLight />

              {/* Left Dual Hot-Swappable PSU Modules (PWR1 / PWR2) */}
              <div className="px-2 py-2 border-r border-[#94A3B8] flex flex-col justify-center gap-1 bg-[#B8C2CF] shrink-0">
                {['PWR1', 'PWR2'].map(pwr => (
                  <div
                    key={pwr}
                    className="w-16 h-6 rounded bg-[#1E293B] border border-[#475569] px-1.5 flex items-center justify-between text-[7px] font-mono text-[#E2E8F0]"
                  >
                    <span className="font-bold">{pwr}</span>
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                  </div>
                ))}
              </div>

              {/* Management & Timing Block */}
              <div className="px-2.5 py-2 border-r border-[#94A3B8] flex flex-col justify-between shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <span className="w-2 h-2 bg-[#CF0A2C] rounded-[1px]" />
                    <span className="text-[9px] font-heading font-extrabold text-[#1E293B] tracking-wide">
                      HUAWEI
                    </span>
                  </div>
                  <span className="text-[8px] font-mono font-bold text-[#475569]">NE8000 M1D</span>
                </div>
                <div className="flex items-center gap-2 text-[7px] font-mono text-[#334155]">
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${isDeviceActive && pingStatus !== 'DOWN' ? 'bg-[#22C55E] led-solid-green' : 'bg-[#64748B]'}`} />
                    RUN
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${hasAnyDown || pingStatus === 'DOWN' ? 'bg-[#EF4444] led-pulse-down' : 'bg-[#64748B]'}`} />
                    ALM
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${hasAnyActive ? 'bg-[#4ADE80] led-blink-medium' : 'bg-[#22C55E]'}`} />
                    STAT
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {portEvaluations
                    .filter(p => ['console', 'meth0/0/0', 'usb'].includes(p.port.id))
                    .map(ev => renderEvalPort(ev, true))}
                </div>
                <div className="flex items-center gap-1 text-[6px] font-mono text-[#475569]">
                  <span className="px-1 py-0.5 rounded bg-[#94A3B8]/40">1PPS/TOD</span>
                  <span className="px-1 py-0.5 rounded bg-[#94A3B8]/40">CLK</span>
                  <span className="px-1 py-0.5 rounded bg-[#94A3B8]/40">ALM</span>
                </div>
              </div>

              {/* Dark Recessed Fixed Port Bay: 8x GE RJ45 + 16x GE SFP + 4x 10GE SFP+ */}
              <div className="flex-1 my-1.5 mx-2 rounded-md bg-[#1A2029] border border-[#334155] px-2.5 py-1.5 flex items-center gap-2 overflow-x-auto">
                {/* 8x GE RJ45 (2x4) */}
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#94A3B8] mb-0.5">GE 0/2/0–7 (RJ45)</span>
                  <div className="grid grid-cols-4 gap-0.5">
                    {Array.from({ length: 8 }, (_, i) => portEvaluations.find(p => p.port.id === `ge0/2/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
                <div className="h-12 w-px bg-white/15 shrink-0" />
                {/* 16x GE SFP (2x8) */}
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#94A3B8] mb-0.5">GE 0/1/0–15 (SFP)</span>
                  <div className="grid grid-cols-8 gap-0.5">
                    {Array.from({ length: 16 }, (_, i) => portEvaluations.find(p => p.port.id === `ge0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
                <div className="h-12 w-px bg-white/15 shrink-0" />
                {/* 4x 10GE SFP+ (2x2) */}
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#38BDF8] mb-0.5">10GE 0/1/0–3</span>
                  <div className="grid grid-cols-2 gap-0.5">
                    {Array.from({ length: 4 }, (_, i) => portEvaluations.find(p => p.port.id === `10ge0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
              </div>

              {/* Right Hot-Swappable FAN Module */}
              <div className="px-2 py-2 border-l border-[#94A3B8] bg-[#B8C2CF] flex flex-col justify-between items-center w-16 shrink-0">
                <div className="flex items-center gap-1 text-[7px] font-mono font-bold text-[#1E293B]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                  FAN
                </div>
                <div className="w-full h-10 rounded bg-[#1E293B] border border-[#475569] grid grid-cols-4 gap-0.5 p-1">
                  {Array.from({ length: 12 }).map((_, fIdx) => (
                    <span key={fIdx} className="rounded-full bg-[#020617]" />
                  ))}
                </div>
              </div>

              <RackEarSvg isLight />
            </div>
          ) : spec.id === 'huawei_ne8000_m4' ? (
            /* Huawei NetEngine 8000 M4 2U Modular Faceplate */
            <div className="flex items-stretch min-h-[112px]">
              <RackEarSvg isLight />

              {/* Left Dual Hot-Swappable PSU Modules (PWR1 / PWR2) */}
              <div className="px-2 py-2 border-r border-[#94A3B8] flex flex-col justify-center gap-1.5 bg-[#B8C2CF] shrink-0">
                {['PWR1', 'PWR2'].map(pwr => (
                  <div
                    key={pwr}
                    className="w-16 h-8 rounded bg-[#1E293B] border border-[#475569] px-1.5 flex items-center justify-between text-[7px] font-mono text-[#E2E8F0]"
                  >
                    <span className="font-bold">{pwr}</span>
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                  </div>
                ))}
              </div>

              {/* IPU Control & Management Block */}
              <div className="px-2.5 py-2 border-r border-[#94A3B8] flex flex-col justify-between shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <span className="w-2 h-2 bg-[#CF0A2C] rounded-[1px]" />
                    <span className="text-[9px] font-heading font-extrabold text-[#1E293B] tracking-wide">
                      HUAWEI
                    </span>
                  </div>
                  <span className="text-[8px] font-mono font-bold text-[#475569]">NE8000 M4</span>
                </div>
                <div className="flex items-center gap-2 text-[7px] font-mono text-[#334155]">
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${isDeviceActive && pingStatus !== 'DOWN' ? 'bg-[#22C55E] led-solid-green' : 'bg-[#64748B]'}`} />
                    RUN
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${hasAnyDown || pingStatus === 'DOWN' ? 'bg-[#EF4444] led-pulse-down' : 'bg-[#64748B]'}`} />
                    ALM
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${hasAnyActive ? 'bg-[#4ADE80] led-blink-medium' : 'bg-[#22C55E]'}`} />
                    STAT
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {portEvaluations
                    .filter(p => ['console', 'meth0/0/0', 'usb'].includes(p.port.id))
                    .map(ev => renderEvalPort(ev, true))}
                </div>
                <div className="flex items-center gap-1 text-[6px] font-mono text-[#475569]">
                  <span className="px-1 py-0.5 rounded bg-[#94A3B8]/40">IPU1/2</span>
                  <span className="px-1 py-0.5 rounded bg-[#94A3B8]/40">1PPS/TOD</span>
                  <span className="px-1 py-0.5 rounded bg-[#94A3B8]/40">CLK</span>
                </div>
              </div>

              {/* 4 PIC Service Slots */}
              <div className="flex-1 my-1.5 mx-2 rounded-md bg-[#1A2029] border border-[#334155] px-2.5 py-2 flex items-center gap-2 overflow-x-auto">
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#94A3B8] mb-0.5">PIC 0 · GE 0/1/0–7</span>
                  <div className="grid grid-cols-4 gap-0.5">
                    {Array.from({ length: 8 }, (_, i) => portEvaluations.find(p => p.port.id === `ge0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
                <div className="h-14 w-px bg-white/15 shrink-0" />
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#38BDF8] mb-0.5">PIC 1 · 10GE 0/1/0–7</span>
                  <div className="grid grid-cols-4 gap-0.5">
                    {Array.from({ length: 8 }, (_, i) => portEvaluations.find(p => p.port.id === `10ge0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
                <div className="h-14 w-px bg-white/15 shrink-0" />
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#A78BFA] mb-0.5">PIC 2 · 25GE 0/1/0–3</span>
                  <div className="grid grid-cols-2 gap-0.5">
                    {Array.from({ length: 4 }, (_, i) => portEvaluations.find(p => p.port.id === `25ge0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
                <div className="h-14 w-px bg-white/15 shrink-0" />
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#34D399] mb-0.5">PIC 3 · 100GE 0/1/0–1</span>
                  <div className="flex items-center gap-1">
                    {Array.from({ length: 2 }, (_, i) => portEvaluations.find(p => p.port.id === `100ge0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>
              </div>

              {/* Right Hot-Swappable FAN Module */}
              <div className="px-2 py-2 border-l border-[#94A3B8] bg-[#B8C2CF] flex flex-col justify-between items-center w-16 shrink-0">
                <div className="flex items-center gap-1 text-[7px] font-mono font-bold text-[#1E293B]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                  FAN
                </div>
                <div className="w-full h-14 rounded bg-[#1E293B] border border-[#475569] grid grid-cols-4 gap-0.5 p-1">
                  {Array.from({ length: 16 }).map((_, fIdx) => (
                    <span key={fIdx} className="rounded-full bg-[#020617]" />
                  ))}
                </div>
              </div>

              <RackEarSvg isLight />
            </div>
          ) : spec.id === 'juniper_mx204' ? (
            /* Juniper MX204 1U 400G Faceplate */
            <div className="flex items-stretch">
              <RackEarSvg isLight={false} />

              {/* Left Control & Timing Block */}
              <div className="px-3 py-2 border-r border-white/10 flex flex-col justify-between shrink-0 min-w-[175px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-heading font-extrabold tracking-wider text-[#0099CC]">
                    JUNIPER
                  </span>
                  <span className="text-[10px] font-mono font-bold text-[#F8FAFC]">MX204</span>
                </div>
                <div className="flex items-center gap-2 text-[7px] font-mono text-[#CBD5E1]">
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${isDeviceActive && pingStatus !== 'DOWN' ? 'bg-[#22C55E] led-solid-green' : 'bg-[#EF4444] led-pulse-down'}`} />
                    OK
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                    SYS
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full ${hasAnyDown ? 'bg-[#EF4444] led-pulse-down' : hasAnyWarn ? 'bg-[#F59E0B]' : 'bg-[#475569]'}`} />
                    ALM
                  </span>
                  <span className="flex items-center gap-0.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                    PWR
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {portEvaluations
                    .filter(p => ['console', 'fxp0', 'usb'].includes(p.port.id))
                    .map(ev => renderEvalPort(ev, false))}
                </div>
                <div className="flex items-center gap-1 text-[6px] font-mono text-[#94A3B8]">
                  <span className="px-1 py-0.5 rounded bg-[#0F172A] border border-[#334155]">1PPS</span>
                  <span className="px-1 py-0.5 rounded bg-[#0F172A] border border-[#334155]">10MHz</span>
                  <span className="px-1 py-0.5 rounded bg-[#0F172A] border border-[#334155]">TOD</span>
                </div>
              </div>

              {/* Center-Right: PIC 0 (4x 100G QSFP28) + PIC 1 (8x 10G SFP+) */}
              <div className="flex-1 px-3 py-2 flex items-center gap-3">
                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#0099CC] mb-1">PIC 0 · 4× 100G QSFP28</span>
                  <div className="flex items-center gap-1">
                    {Array.from({ length: 4 }, (_, i) => portEvaluations.find(p => p.port.id === `et-0/0/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>

                <div className="h-12 w-px bg-white/15 shrink-0" />

                <div className="flex flex-col items-center">
                  <span className="text-[7px] font-mono text-[#94A3B8] mb-1">PIC 1 · 8× 10G SFP+</span>
                  <div className="grid grid-cols-4 gap-0.5">
                    {Array.from({ length: 8 }, (_, i) => portEvaluations.find(p => p.port.id === `xe-0/1/${i}`))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                </div>

                {/* Front Airflow Grille */}
                <div className="flex-1 h-14 rounded bg-[#0B0F17] border border-[#334155] p-1.5 grid grid-cols-6 gap-1 min-w-[60px]">
                  {Array.from({ length: 18 }).map((_, gIdx) => (
                    <span key={gIdx} className="rounded-sm bg-[#1E293B]" />
                  ))}
                </div>
              </div>

              <RackEarSvg isLight={false} />
            </div>
          ) : spec.id === 'juniper_mx104' ? (
            /* Juniper MX104 4U Modular Metro Router Faceplate */
            <div className="flex items-stretch">
              <RackEarSvg isLight={false} />

              {/* Left Vertical Bay: Stacked PEM0 & PEM1 */}
              <div className="w-24 px-2 py-2.5 border-r border-white/10 bg-[#12171F] flex flex-col justify-between gap-2 shrink-0">
                <div className="text-[10px] font-heading font-extrabold tracking-wider text-[#0099CC] text-center">
                  JUNIPER MX104
                </div>
                {['PEM0', 'PEM1'].map(pem => (
                  <div
                    key={pem}
                    className="flex-1 rounded bg-[#1E2530] border border-[#475569] p-1.5 flex flex-col justify-between"
                  >
                    <div className="flex items-center justify-between text-[8px] font-mono font-bold text-[#E2E8F0]">
                      <span>{pem}</span>
                      <span className="w-2 h-2 rounded-full bg-[#22C55E] led-solid-green" />
                    </div>
                    <div className="h-3 rounded bg-[#0B0F17] border border-[#334155] flex items-center justify-center text-[6px] font-mono text-[#94A3B8]">
                      AC / DC INPUT
                    </div>
                  </div>
                ))}
              </div>

              {/* Center Bay: 2x2 MIC Slots + Lower Dual RE & Fixed 4x 10G SFP+ */}
              <div className="flex-1 p-2.5 flex flex-col gap-2 min-w-0">
                {/* 2x2 Modular MIC Grid */}
                <div className="grid grid-cols-2 gap-2">
                  {(['mic_0_0', 'mic_0_1', 'mic_1_0', 'mic_1_1'] as const).map(slotKey => {
                    const modId = chassisConfig.slot_modules?.[slotKey] ?? spec.defaultSlotModules?.[slotKey] ?? 'blank'
                    const slotPorts = portEvaluations.filter(p => p.port.groupLabel === slotKey)
                    return (
                      <div
                        key={slotKey}
                        className="rounded-lg border border-[#475569] bg-[#0F172A]/85 px-2.5 py-1.5 flex flex-col justify-between min-h-[78px]"
                      >
                        <div className="flex items-center justify-between text-[8px] font-mono mb-1">
                          <span className="font-bold text-[#0099CC] uppercase">
                            {slotKey.replace('mic_', 'MIC ').replace('_', '/')}
                          </span>
                          <span className="text-[#94A3B8]">
                            {modId === 'blank' ? 'EMPTY FILLER' : modId.replace('mic_', '').toUpperCase()}
                          </span>
                        </div>
                        {slotPorts.length === 0 ? (
                          <div className="flex-1 rounded bg-[#1E293B]/60 border border-dashed border-[#334155] flex items-center justify-center text-[8px] font-mono text-[#64748B]">
                            MIC BLANK PANEL
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-0.5">
                            {slotPorts.map(ev => renderEvalPort(ev, false))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                {/* Lower Bay: RE0/RE1 + Fixed 4x 10G SFP+ + Alarm Panel */}
                <div className="rounded-lg border border-[#334155] bg-[#161D28] px-3 py-1.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <div className="text-[8px] font-mono font-bold text-[#CBD5E1]">
                      <div>RE0 / RE1</div>
                      <div className="flex items-center gap-1 text-[7px] text-[#22C55E] mt-0.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                        MASTER
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {portEvaluations
                        .filter(p => ['fxp0', 'console', 'usb'].includes(p.port.id))
                        .map(ev => renderEvalPort(ev, false))}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-[8px] font-mono text-[#0099CC]">FIXED 10G:</span>
                    {portEvaluations
                      .filter(p => p.port.groupLabel === 'FIXED 10G')
                      .map(ev => renderEvalPort(ev, false))}
                  </div>

                  <div className="flex items-center gap-2 text-[7px] font-mono text-[#CBD5E1]">
                    <span className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${hasAnyDown || pingStatus === 'DOWN' ? 'bg-[#EF4444] led-pulse-down' : 'bg-[#475569]'}`} />
                      MAJOR
                    </span>
                    <span className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${hasAnyWarn ? 'bg-[#F59E0B] led-pulse-warn' : 'bg-[#475569]'}`} />
                      MINOR
                    </span>
                    <span className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${isDeviceActive && pingStatus !== 'DOWN' ? 'bg-[#22C55E] led-solid-green' : 'bg-[#475569]'}`} />
                      OK
                    </span>
                  </div>
                </div>
              </div>

              {/* Right Vertical Full-Height FAN TRAY */}
              <div className="w-20 px-2 py-2.5 border-l border-white/10 bg-[#12171F] flex flex-col justify-between items-center shrink-0">
                <div className="flex items-center gap-1 text-[7px] font-mono font-bold text-[#E2E8F0]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                  FAN TRAY
                </div>
                <div className="w-full flex-1 my-1.5 rounded bg-[#0B0F17] border border-[#334155] grid grid-cols-3 gap-1 p-1.5">
                  {Array.from({ length: 24 }).map((_, fIdx) => (
                    <span key={fIdx} className="rounded-full bg-[#1E293B]" />
                  ))}
                </div>
                <span className="text-[6px] font-mono text-[#94A3B8]">HOT-SWAP</span>
              </div>

              <RackEarSvg isLight={false} />
            </div>
          ) : spec.id === 'juniper_mx240' ? (
            /* Juniper MX240 5U Modular Universal Router Faceplate */
            <div className="flex items-stretch">
              <RackEarSvg isLight={false} />

              <div className="flex-1 p-2.5 flex flex-col gap-2 min-w-0">
                {/* Top Strip: Craft Interface (Alarm LEDs + PEM/FAN/RE Matrix + Backlit Craft LCD) */}
                <div className="rounded-lg border border-[#475569] bg-[#141A24] px-3 py-1.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-heading font-extrabold tracking-wider text-[#0099CC]">
                      JUNIPER MX240
                    </span>
                    <div className="flex items-center gap-2 text-[7px] font-mono text-[#E2E8F0]">
                      <span className="flex items-center gap-1">
                        <span className={`w-2 h-2 rounded-full ${pingStatus === 'DOWN' ? 'bg-[#EF4444] led-pulse-down' : 'bg-[#475569]'}`} />
                        CRITICAL
                      </span>
                      <span className="flex items-center gap-1">
                        <span className={`w-2 h-2 rounded-full ${hasAnyDown ? 'bg-[#F59E0B] led-pulse-warn' : 'bg-[#475569]'}`} />
                        MAJOR
                      </span>
                      <span className="flex items-center gap-1">
                        <span className={`w-2 h-2 rounded-full ${hasAnyWarn ? 'bg-[#FACC15]' : 'bg-[#475569]'}`} />
                        MINOR
                      </span>
                    </div>
                  </div>

                  {/* Craft Interface Backlit LCD */}
                  <div className="w-56 h-10 rounded bg-gradient-to-br from-[#064E3B] to-[#022C22] border border-[#10B981]/50 px-2 py-1 flex flex-col justify-between font-mono text-[#A7F3D0] shadow-inner">
                    <div className="flex items-center justify-between text-[7px] font-bold">
                      <span>JUNOS CRAFT</span>
                      <span>{ipAddress || 'MX240-RE0'}</span>
                    </div>
                    <div className="text-[8px] tabular-nums flex items-center justify-between">
                      <span>CPU {systemHealth?.cpu_pct != null ? `${systemHealth.cpu_pct.toFixed(0)}%` : '—'}</span>
                      <span>RAM {systemHealth?.mem_pct != null ? `${systemHealth.mem_pct.toFixed(0)}%` : '—'}</span>
                      <span>{systemHealth?.uptime_sec != null ? formatUptimeSec(systemHealth.uptime_sec) : 'ONLINE'}</span>
                    </div>
                  </div>
                </div>

                {/* SCB0 / RE0 Horizontal Carrier */}
                <div className="rounded-lg border border-[#334155] bg-[#1A212D] px-3 py-1.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-7 rounded bg-[#64748B]" />
                    <div>
                      <div className="text-[8px] font-mono font-bold text-[#F8FAFC]">SCB0 / RE0</div>
                      <div className="flex items-center gap-1.5 text-[7px] font-mono text-[#22C55E]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] led-solid-green" />
                        MASTER · ONLINE
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {portEvaluations
                      .filter(p => ['fxp0', 'console', 'usb'].includes(p.port.id))
                      .map(ev => renderEvalPort(ev, false))}
                  </div>
                  <div className="flex items-center gap-1.5 text-[7px] font-mono text-[#94A3B8]">
                    <span className="px-1.5 py-0.5 rounded bg-[#0F172A] border border-[#334155]">BITS / CLK</span>
                    <span className="w-1.5 h-7 rounded bg-[#64748B]" />
                  </div>
                </div>

                {/* FPC 1 & FPC 2 Horizontal MPC Line Card Slots */}
                {(['fpc1', 'fpc2'] as const).map((slotKey, sIdx) => {
                  const modId = chassisConfig.slot_modules?.[slotKey] ?? spec.defaultSlotModules?.[slotKey] ?? 'blank'
                  const slotPorts = portEvaluations.filter(p => p.port.groupLabel === slotKey)
                  return (
                    <div
                      key={slotKey}
                      className="rounded-lg border border-[#475569] bg-[#0F172A]/90 px-3 py-2 flex items-center justify-between gap-2 min-h-[64px]"
                    >
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="w-1.5 h-9 rounded bg-[#94A3B8]" />
                        <div>
                          <div className="text-[8px] font-mono font-bold text-[#0099CC]">
                            SLOT {sIdx + 1} (FPC {sIdx + 1})
                          </div>
                          <div className="flex items-center gap-1 text-[7px] font-mono text-[#CBD5E1]">
                            <span className={`w-1.5 h-1.5 rounded-full ${modId === 'blank' ? 'bg-[#475569]' : 'bg-[#22C55E] led-solid-green'}`} />
                            {modId === 'blank' ? 'BLANK' : modId.replace('mpc_', '').toUpperCase()}
                          </div>
                        </div>
                      </div>

                      {slotPorts.length === 0 ? (
                        <div className="flex-1 h-9 rounded bg-[#1E293B]/60 border border-dashed border-[#334155] flex items-center justify-center text-[8px] font-mono text-[#64748B]">
                          MPC BLANK FILLER PANEL
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-0.5 flex-1 justify-center">
                          {slotPorts.map(ev => renderEvalPort(ev, false))}
                        </div>
                      )}

                      <span className="w-1.5 h-9 rounded bg-[#94A3B8] shrink-0" />
                    </div>
                  )
                })}

                {/* Bottom Air Intake Bezel */}
                <div className="h-4 rounded bg-[#0B0F17] border border-[#334155] px-3 flex items-center justify-between text-[7px] font-mono text-[#64748B]">
                  <span>JUNIPER MX240 · UNIVERSAL ROUTING PLATFORM</span>
                  <span>AIR INTAKE PLENUM</span>
                </div>
              </div>

              <RackEarSvg isLight={false} />
            </div>
          ) : (
            /* Main Faceplate Row (1U Front or Desktop Rear I/O) */
            <div className="flex items-stretch">
            {spec.formFactor === 'rack_1u' && <RackEarSvg isLight={isLight} />}

            {/* Left Branding, Ventilation, & System LEDs */}
            <div
              className={`px-3 py-2.5 flex flex-col justify-between min-w-[148px] shrink-0 border-r ${
                isLight ? 'border-[#CBD5E1]' : 'border-white/10'
              }`}
            >
              <div>
                {spec.vendor === 'fortigate' && (
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className="grid grid-cols-3 gap-0.5">
                      {[0, 1, 2, 3, 4, 5].map(b => (
                        <span key={b} className="w-1 h-1 bg-[#EE3124] rounded-[0.5px]" />
                      ))}
                    </span>
                    <span className="text-[11px] font-heading font-extrabold tracking-wider text-[#1E293B]">
                      FORTIGATE
                    </span>
                  </div>
                )}
                {spec.vendor === 'cisco' && (
                  <div className="flex items-center gap-2 mb-1">
                    <div className="flex items-end gap-[1.5px] h-3">
                      {[4, 7, 11, 7, 4, 7, 11, 7, 4].map((h, idx) => (
                        <span key={idx} className="w-[1.8px] bg-[#049FD9] rounded-full" style={{ height: `${h}px` }} />
                      ))}
                    </div>
                    <span className="text-[11px] font-heading font-bold tracking-widest text-[#F8FAFC]">
                      CISCO
                    </span>
                  </div>
                )}
                {spec.vendor === 'mikrotik' && !spec.hasTopLedStrip && (
                  <div className={`text-[11px] font-heading font-extrabold tracking-wide ${isLight ? 'text-[#1E293B]' : 'text-[#F9FAFB]'}`}>
                    MikroTik
                  </div>
                )}
                {spec.vendor === 'generic' && (
                  <div className="text-[11px] font-heading font-bold tracking-wider uppercase text-[#9CA3AF]">
                    GENERIC 1U
                  </div>
                )}

                <div className={`text-[10px] font-medium truncate max-w-[140px] ${isLight ? 'text-[#475569]' : 'text-[#CBD5E1]'}`}>
                  {spec.name.replace(/^(MikroTik|FortiGate|Cisco)\s+/i, '')}
                </div>
              </div>

              {/* Cisco Catalyst MODE Button + Status Column */}
              {isCatalyst ? (
                <div className="flex items-center gap-2.5 mt-2">
                  <div className="w-5 h-5 rounded-full bg-[#334155] border border-[#64748B] flex items-center justify-center text-[6px] font-mono text-[#E2E8F0] shadow-inner">
                    MODE
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[7px] font-mono text-[#CBD5E1]">
                    <span className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${!isDeviceActive ? 'bg-[#475569]' : pingStatus === 'DOWN' ? 'bg-[#EF4444] led-pulse-down' : 'bg-[#22C55E] led-solid-green'}`} />
                      SYST
                    </span>
                    <span className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${hasAnyActive ? 'bg-[#4ADE80] led-blink-medium' : 'bg-[#22C55E]'}`} />
                      ACTV
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                      STAT
                    </span>
                    <span className="flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${hasAnyDown ? 'bg-[#EF4444] led-pulse-down' : hasAnyWarn ? 'bg-[#F59E0B]' : 'bg-[#334155]'}`} />
                      PoE
                    </span>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 mt-2">
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-[#22C55E] led-solid-green" />
                    <span className={`text-[9px] font-mono ${isLight ? 'text-[#475569]' : 'text-[#9CA3AF]'}`}>PWR</span>
                  </span>
                  <span className="flex items-center gap-1">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        !isDeviceActive
                          ? 'bg-[#6B7280]'
                          : pingStatus === 'DOWN'
                            ? 'bg-[#EF4444] led-pulse-down'
                            : 'bg-[#22C55E] led-solid-green'
                      }`}
                    />
                    <span className={`text-[9px] font-mono ${isLight ? 'text-[#475569]' : 'text-[#9CA3AF]'}`}>
                      {spec.vendor === 'fortigate' ? 'STA' : 'SYS'}
                    </span>
                  </span>
                  <span className="flex items-center gap-1">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        hasAnyDown
                          ? 'bg-[#EF4444] led-pulse-down'
                          : hasAnyWarn
                            ? 'bg-[#F59E0B] led-pulse-warn'
                            : 'bg-[#475569]'
                      }`}
                    />
                    <span className={`text-[9px] font-mono ${isLight ? 'text-[#475569]' : 'text-[#9CA3AF]'}`}>ALM</span>
                  </span>
                </div>
              )}

              {systemHealth && !spec.hasLcd && (
                <div className="mt-1.5 px-1.5 py-0.5 rounded bg-[#0F172A]/85 border border-white/10 text-[9px] font-mono text-[#2DD4BF] tabular-nums">
                  CPU {systemHealth.cpu_pct != null ? `${systemHealth.cpu_pct.toFixed(0)}%` : '—'} · RAM{' '}
                  {systemHealth.mem_pct != null ? `${systemHealth.mem_pct.toFixed(0)}%` : '—'}
                </div>
              )}
            </div>

            {/* Physical Ports Bay */}
            <div
              className={`flex items-center gap-1 px-3 py-2 flex-1 ${
                isFortiRack
                  ? 'bg-[#1F2937] my-1 mx-2 rounded-md border border-[#374151]'
                  : spec.hasTopLedStrip
                    ? 'bg-[#CBD5E1]/50 my-1 mx-2 rounded-md border border-[#CBD5E1]'
                    : ''
              }`}
            >
              {columns.map((col, idx) => {
                const prevGroup = idx > 0 ? columns[idx - 1].groupLabel : undefined
                const showDivider = idx > 0 && col.groupLabel && col.groupLabel !== prevGroup
                const topProps = col.top ? ledVisualProps(col.top.led) : null
                const botProps = col.bottom ? ledVisualProps(col.bottom.led) : null

                const getVlanProps = (portId: string) => {
                  if (highlightedVlanId == null) {
                    return { vlanHighlight: null, vlanDimmed: false }
                  }
                  const list = vlanMembersMap?.[portId] ?? []
                  const match = list.find(v => v.vlan_id === highlightedVlanId)
                  if (match) {
                    const c = getVlanColor(highlightedVlanId)
                    return {
                      vlanHighlight: {
                        colorHex: c.hex,
                        ringRgba: c.ringRgba,
                        taggingMode: match.tagging_mode,
                      },
                      vlanDimmed: false,
                    }
                  }
                  return { vlanHighlight: null, vlanDimmed: true }
                }

                const topVlanProps = col.top ? getVlanProps(col.top.port.id) : { vlanHighlight: null, vlanDimmed: false }
                const botVlanProps = col.bottom ? getVlanProps(col.bottom.port.id) : { vlanHighlight: null, vlanDimmed: false }

                return (
                  <div key={col.key} className="flex items-center">
                    {showDivider && (
                      <div className={`h-14 w-px mx-1.5 shrink-0 ${isLight && !isFortiRack ? 'bg-[#CBD5E1]' : 'bg-white/15'}`} />
                    )}
                    <div className="flex flex-col items-center gap-0.5">
                      {col.top && (
                        <PortSocket
                          port={col.top.port}
                          led={col.top.led}
                          mapped={Boolean(col.top.sensor) || simulationMode}
                          hasTransceiver={col.top.hasTransceiver}
                          isLightSurface={isLight && !isFortiRack}
                          hideCornerLeds={isCatalyst}
                          isSelected={selectedPortId === col.top.port.id}
                          editMappingMode={editMappingMode}
                          vlanHighlight={topVlanProps.vlanHighlight}
                          vlanDimmed={topVlanProps.vlanDimmed}
                          onEnter={e =>
                            handleSocketEnter(col.top!.port.id, e.currentTarget.getBoundingClientRect())
                          }
                          onLeave={() => setHoverState(null)}
                          onClick={e =>
                            handleSocketClick(
                              col.top!.port.id,
                              col.top!.port,
                              col.top!.sensor,
                              e.currentTarget.getBoundingClientRect(),
                            )
                          }
                        />
                      )}

                      {/* Cisco Catalyst Center Strip Triangle LEDs (▲ / ▼) */}
                      {isCatalyst && col.bottom && topProps && botProps && (
                        <div className="flex items-center gap-2 py-0.5">
                          <span
                            className={`text-[7px] leading-none ${topProps.className}`}
                            style={{ color: col.top?.led === 'off' ? '#475569' : topProps.fill }}
                          >
                            ▲
                          </span>
                          <span
                            className={`text-[7px] leading-none ${botProps.className}`}
                            style={{ color: col.bottom?.led === 'off' ? '#475569' : botProps.fill }}
                          >
                            ▼
                          </span>
                        </div>
                      )}

                      {col.bottom && (
                        <PortSocket
                          port={col.bottom.port}
                          led={col.bottom.led}
                          mapped={Boolean(col.bottom.sensor) || simulationMode}
                          hasTransceiver={col.bottom.hasTransceiver}
                          isLightSurface={isLight && !isFortiRack}
                          hideCornerLeds={isCatalyst}
                          isSelected={selectedPortId === col.bottom.port.id}
                          editMappingMode={editMappingMode}
                          vlanHighlight={botVlanProps.vlanHighlight}
                          vlanDimmed={botVlanProps.vlanDimmed}
                          onEnter={e =>
                            handleSocketEnter(col.bottom!.port.id, e.currentTarget.getBoundingClientRect())
                          }
                          onLeave={() => setHoverState(null)}
                          onClick={e =>
                            handleSocketClick(
                              col.bottom!.port.id,
                              col.bottom!.port,
                              col.bottom!.sensor,
                              e.currentTarget.getBoundingClientRect(),
                            )
                          }
                        />
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* MikroTik CCR1009 Glowing Blue Mini Touchscreen LCD */}
            {spec.hasLcd && (
              <div className="flex items-center px-3 py-2 border-l border-[#9CA3AF]">
                <div className="w-36 h-12 rounded bg-gradient-to-br from-[#0284C7] to-[#0C4A6E] border-2 border-[#334155] p-1.5 shadow-inner flex flex-col justify-between text-[#E0F2FE] font-mono">
                  <div className="flex items-center justify-between text-[8px] font-bold">
                    <span>RouterOS</span>
                    <span>{ipAddress || 'CCR1009'}</span>
                  </div>
                  <div className="text-[9px] tabular-nums flex items-center justify-between">
                    <span>CPU {systemHealth?.cpu_pct != null ? `${systemHealth.cpu_pct.toFixed(0)}%` : '—'}</span>
                    <span>RAM {systemHealth?.mem_pct != null ? `${systemHealth.mem_pct.toFixed(0)}%` : '—'}</span>
                  </div>
                  <div className="text-[8px] text-[#7DD3FC] tabular-nums truncate">
                    Up: {systemHealth?.uptime_sec != null ? formatUptimeSec(systemHealth.uptime_sec) : 'Live'}
                  </div>
                </div>
              </div>
            )}

            {/* Cisco ISR 4000 NIM / SM-X Expansion Bays */}
            {(spec.expansionBays && spec.expansionBays.length > 0) ? (
              <div className="flex items-center gap-1.5 px-3 py-2 border-l border-white/10">
                {spec.expansionBays.map(bay => (
                  <div
                    key={bay.label}
                    style={{ width: `${Math.round(bay.widthUnits * 76)}px` }}
                    className="h-14 rounded bg-[#11161D] border border-[#334155] px-2 py-1 flex flex-col justify-between shrink-0"
                  >
                    <div className="flex items-center justify-between">
                      <span className="w-2 h-2 rounded-full bg-[#64748B] border border-[#CBD5E1]" />
                      <span className="text-[8px] font-mono font-bold text-[#94A3B8]">{bay.label}</span>
                      <span className="w-2 h-2 rounded-full bg-[#64748B] border border-[#CBD5E1]" />
                    </div>
                    <div className="h-5 rounded bg-[#0B0F14] border border-[#1E293B] flex items-center justify-center text-[7px] font-mono text-[#64748B]">
                      EXPANSION SLOT
                    </div>
                  </div>
                ))}
              </div>
            ) : spec.hasNimBay ? (
              <div className="flex items-center px-3 py-2 border-l border-white/10">
                <div className="w-32 h-14 rounded bg-[#11161D] border border-[#334155] px-2 py-1 flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="w-2 h-2 rounded-full bg-[#475569] border border-[#94A3B8]" />
                    <span className="text-[8px] font-mono text-[#94A3B8]">NIM-0</span>
                    <span className="w-2 h-2 rounded-full bg-[#475569] border border-[#94A3B8]" />
                  </div>
                  <div className="h-5 rounded bg-[#0B0F14] border border-[#1E293B] flex items-center justify-center text-[8px] font-mono text-[#64748B]">
                    EXPANSION BAY
                  </div>
                </div>
              </div>
            ) : null}

            {spec.formFactor === 'rack_1u' && <RackEarSvg isLight={isLight} />}
          </div>
          )}

          {/* Fortinet Red Bottom Accent Line */}
          {spec.vendor === 'fortigate' && (
            <div className="h-1 w-full bg-[#EE3124]" />
          )}
        </div>
      </div>

      {/* Mobile Tap-to-Inspect Compact Port Inspector Card */}
      {touchInspectedItem && touchInspected && (
        <div className="mt-2.5 rounded-xl border border-[#635BFF]/40 bg-[#0A2540] text-white p-3.5 shadow-lg space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono font-bold truncate">{touchInspectedItem.port.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                  touchInspectedItem.led === 'down'
                    ? 'bg-[#DF1B41]/25 text-[#FF6B8A]'
                    : touchInspectedItem.led === 'warning'
                      ? 'bg-[#FFBB00]/25 text-[#FFD666]'
                      : touchInspectedItem.led === 'off'
                        ? 'bg-white/10 text-[#ADBDCC]'
                        : 'bg-[#30B130]/25 text-[#4ADE80]'
                }`}
              >
                {touchInspectedItem.sensor?.last_status?.toUpperCase() ||
                  (touchInspectedItem.led === 'off' ? 'OFF' : 'UP')}
              </span>
              <span className="text-[11px] text-[#ADBDCC] font-mono">
                {touchInspectedItem.port.speedLabel}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setTouchInspected(null)}
              className="px-2 py-1 rounded text-[11px] text-[#ADBDCC] hover:text-white cursor-pointer"
              aria-label="Dismiss port inspector"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {touchInspectedItem.sensor && (
            <div className="text-[11px] text-[#D1D5DB] truncate">
              {touchInspectedItem.sensor.name}
              {touchInspectedItem.sensor.if_alias ? ` (${touchInspectedItem.sensor.if_alias})` : ''}
            </div>
          )}

          {vlanMembersMap &&
            vlanMembersMap[touchInspectedItem.port.id] &&
            vlanMembersMap[touchInspectedItem.port.id].length > 0 && (
              <div className="text-[11px] text-[#E5E7EB]">
                VLANs:{' '}
                {vlanMembersMap[touchInspectedItem.port.id]
                  .slice(0, 4)
                  .map(v => `${v.vlan_id}${v.tagging_mode === 'tagged' ? 'T' : 'U'}`)
                  .join(', ')}
              </div>
            )}

          {touchInspectedOptical && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#E5E7EB]">
              <span>
                Rx: {touchInspectedOptical.rx_power_dbm != null ? `${touchInspectedOptical.rx_power_dbm.toFixed(2)} dBm` : 'N/A'}
              </span>
              <span>·</span>
              <span>
                Tx: {touchInspectedOptical.tx_power_dbm != null ? `${touchInspectedOptical.tx_power_dbm.toFixed(2)} dBm` : 'N/A'}
              </span>
            </div>
          )}

          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={() => {
                const { port, sensor } = touchInspectedItem
                const { rect } = touchInspected
                setTouchInspected(null)
                onPortClick?.(port, sensor, rect)
              }}
              className="px-3 py-1.5 min-h-[36px] rounded-lg bg-[#635BFF] hover:bg-[#7A73FF] text-white font-semibold text-xs cursor-pointer transition-colors"
            >
              View Port Metrics
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
