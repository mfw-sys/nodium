import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Cpu,
  Loader2,
  RefreshCw,
  RotateCw,
  Server,
  Sliders,
  Wand2,
} from 'lucide-react'
import { Badge, Button, Input, Select, Switch } from './arc'
import { ChassisSpecsPopover } from './ChassisSpecsPopover'
import { DeviceFrontPanel, type PortVlanMembership, type SimulatedPortState } from './DeviceFrontPanel'
import { InterfaceQuickPopover } from './InterfaceQuickPopover'
import { formatBps } from './SnmpHistoryChart'
import { useToast } from './ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { getDeviceChassis, getDeviceTelemetry, getDeviceVlans, updateDeviceChassis } from '../api'
import { subscribeSseEvent } from '../useSSE'
import { getVlanColor } from '../utils/vlanColors'
import {
  CHASSIS_CATALOG,
  autoMatchPortsToSensors,
  isNonTrafficPortType,
  resolveChassisDefinition,
  resolveEffectivePortMappings,
  type PhysicalPortSpec,
} from '../data/chassisCatalog'
import type {
  ChassisConfig,
  ChassisHealthBrief,
  ChassisTrafficSensorBrief,
  ChassisVendor,
  DeviceVlanItem,
  OpticalDdmMetric,
  SnmpDiscoverySseEvent,
  SnmpSseUpdate,
  VlanUpdateSseEvent,
} from '../types'

interface FrontPanelTabProps {
  deviceId: number
  deviceName?: string
  groupPath?: string
  open: boolean
  pingStatus?: string
  isDeviceActive?: boolean
  initialHighlightedVlanId?: number | null
  onOpenSensorChart?: (sensorId: number) => void
  onChassisChanged?: () => void
}

export function FrontPanelTab({
  deviceId,
  open,
  pingStatus = 'UP',
  isDeviceActive = true,
  initialHighlightedVlanId = null,
  onOpenSensorChart,
  onChassisChanged,
}: FrontPanelTabProps) {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { hasPermission } = useAuth()
  const canEdit = hasPermission('device.actions')

  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [chassisConfig, setChassisConfig] = useState<ChassisConfig | null>(null)
  const [trafficSensors, setTrafficSensors] = useState<ChassisTrafficSensorBrief[]>([])
  const [systemHealth, setSystemHealth] = useState<ChassisHealthBrief | null>(null)

  // Setup / Change Model Wizard state
  const [wizardOpen, setWizardOpen] = useState(false)
  const [wizVendor, setWizVendor] = useState<ChassisVendor>('mikrotik')
  const [wizModel, setWizModel] = useState('mikrotik_rb4011igs')
  const [wizRj45, setWizRj45] = useState('8')
  const [wizSfp, setWizSfp] = useState('2')
  const [wizShowInRack, setWizShowInRack] = useState(true)
  const [wizSlotModules, setWizSlotModules] = useState<Record<string, string>>({})

  // Interactive Modes
  const [editMappingMode, setEditMappingMode] = useState(false)
  const [activePortForMap, setActivePortForMap] = useState<PhysicalPortSpec | null>(null)
  const [simulationMode, setSimulationMode] = useState(false)
  const [simulatedPorts, setSimulatedPorts] = useState<Record<string, SimulatedPortState>>({})
  const [activePortForSim, setActivePortForSim] = useState<PhysicalPortSpec | null>(null)
  const [mappedTableOpen, setMappedTableOpen] = useState(false)
  const [panelView, setPanelView] = useState<'rear' | 'front'>('rear')

  // Quick Popover
  const [popoverState, setPopoverState] = useState<{
    port: PhysicalPortSpec
    sensor: ChassisTrafficSensorBrief | null
    rect: DOMRect
  } | null>(null)
  const [vlans, setVlans] = useState<DeviceVlanItem[]>([])
  const [opticalMetrics, setOpticalMetrics] = useState<OpticalDdmMetric[]>([])
  const [highlightedVlanId, setHighlightedVlanId] = useState<number | null>(initialHighlightedVlanId)

  useEffect(() => {
    setHighlightedVlanId(initialHighlightedVlanId ?? null)
  }, [initialHighlightedVlanId])

  const loadChassis = useCallback(async () => {
    setLoading(true)
    try {
      const [res, vlanRes, telRes] = await Promise.all([
        getDeviceChassis(deviceId),
        getDeviceVlans(deviceId).catch(() => null),
        getDeviceTelemetry(deviceId).catch(() => null),
      ])
      setChassisConfig(res.chassis_config)
      setTrafficSensors(res.traffic_sensors)
      setSystemHealth(res.system_health)
      if (vlanRes) {
        setVlans(vlanRes.vlans)
      }
      if (telRes) {
        setOpticalMetrics(telRes.optical_ddm)
      }
      if (!res.chassis_config) {
        setWizardOpen(true)
      } else {
        setWizardOpen(false)
        setWizVendor(res.chassis_config.vendor)
        setWizModel(res.chassis_config.model)
        setWizRj45(String(res.chassis_config.custom_rj45_count))
        setWizSfp(String(res.chassis_config.custom_sfp_count))
        setWizShowInRack(res.chassis_config.show_in_rack)
        setWizSlotModules(res.chassis_config.slot_modules ?? {})
      }
    } catch (err) {
      showToast(
        'Failed to Load Front Panel',
        'error',
        err instanceof Error ? err.message : 'Unable to load chassis configuration',
      )
    } finally {
      setLoading(false)
    }
  }, [deviceId, showToast])

  useEffect(() => {
    if (open) {
      setEditMappingMode(false)
      setActivePortForMap(null)
      setActivePortForSim(null)
      void loadChassis()
    }
  }, [open, loadChassis])

  // Live SSE sync for snmp_update via shared EventSource hub
  useEffect(() => {
    if (!open) return
    const unsubSnmp = subscribeSseEvent('snmp_update', rawData => {
      try {
        const upd = JSON.parse(rawData) as SnmpSseUpdate
        if (upd.device_id !== deviceId) return
        setTrafficSensors(prev =>
          prev.map(s =>
            s.id === upd.sensor_id
              ? {
                  ...s,
                  last_status: upd.last_status,
                  in_bps:
                    typeof upd.last_value?.in_bps === 'number'
                      ? upd.last_value.in_bps
                      : s.in_bps,
                  out_bps:
                    typeof upd.last_value?.out_bps === 'number'
                      ? upd.last_value.out_bps
                      : s.out_bps,
                  oper_status:
                    typeof upd.last_value?.oper_status === 'number'
                      ? upd.last_value.oper_status
                      : s.oper_status,
                  last_error: upd.last_error,
                  last_polled_at: upd.last_polled_at,
                }
              : s,
          ),
        )
        if (upd.last_value && typeof upd.last_value.cpu_pct === 'number') {
          setSystemHealth({
            cpu_pct: upd.last_value.cpu_pct as number,
            mem_pct:
              typeof upd.last_value.mem_pct === 'number'
                ? (upd.last_value.mem_pct as number)
                : null,
            uptime_sec:
              typeof upd.last_value.uptime_sec === 'number'
                ? (upd.last_value.uptime_sec as number)
                : null,
          })
        }
      } catch {
        // ignore malformed SSE
      }
    })
    const unsubDisc = subscribeSseEvent('snmp_discovery', rawData => {
      try {
        const disc = JSON.parse(rawData) as SnmpDiscoverySseEvent
        if (disc.device_id !== deviceId) return
        void loadChassis()
      } catch {
        // ignore malformed SSE
      }
    })
    const unsubVlan = subscribeSseEvent('vlan_update', rawData => {
      try {
        const vupd = JSON.parse(rawData) as VlanUpdateSseEvent
        if (vupd.device_id !== deviceId) return
        void getDeviceVlans(deviceId).then(r => setVlans(r.vlans)).catch(() => {})
      } catch {
        // ignore
      }
    })
    return () => {
      unsubSnmp()
      unsubDisc()
      unsubVlan()
    }
  }, [open, deviceId, loadChassis])

  const vlanMembersMap = useMemo(() => {
    const map: Record<string, PortVlanMembership[]> = {}
    for (const v of vlans) {
      for (const m of v.members) {
        if (!m.physical_port_id) continue
        if (!map[m.physical_port_id]) map[m.physical_port_id] = []
        if (!map[m.physical_port_id].some(x => x.vlan_id === v.vlan_id)) {
          map[m.physical_port_id].push({
            vlan_id: v.vlan_id,
            vlan_name: v.vlan_name,
            tagging_mode: m.tagging_mode,
          })
        }
      }
    }
    return map
  }, [vlans])

  const vendorModels = useMemo(
    () => CHASSIS_CATALOG.filter(m => m.vendor === wizVendor),
    [wizVendor],
  )

  const handleVendorChange = (v: ChassisVendor) => {
    setWizVendor(v)
    if (v === 'generic') {
      setWizModel('generic_custom')
      setWizSlotModules({})
    } else {
      const first = CHASSIS_CATALOG.find(m => m.vendor === v)
      if (first) {
        setWizModel(first.id)
        setWizSlotModules(first.defaultSlotModules ?? {})
      }
    }
  }

  const handleModelChange = (modelId: string) => {
    setWizModel(modelId)
    const found = CHASSIS_CATALOG.find(m => m.id === modelId)
    setWizSlotModules(found?.defaultSlotModules ?? {})
  }

  const handleApplyWizard = async () => {
    setSaving(true)
    try {
      const rj45 = Math.max(0, Math.min(48, Number(wizRj45) || 0))
      const sfp = Math.max(0, Math.min(16, Number(wizSfp) || 0))
      const wizSpecBase = CHASSIS_CATALOG.find(m => m.id === wizModel)
      const effectiveSlots = wizSpecBase?.modularSlots
        ? { ...(wizSpecBase.defaultSlotModules ?? {}), ...wizSlotModules }
        : undefined
      const spec = resolveChassisDefinition(wizVendor, wizModel, rj45, sfp, effectiveSlots)
      const autoMapped = autoMatchPortsToSensors(spec.ports, trafficSensors)
      const nextCfg: ChassisConfig = {
        vendor: wizVendor,
        model: wizVendor === 'generic' ? 'generic_custom' : wizModel,
        custom_rj45_count: rj45,
        custom_sfp_count: sfp,
        show_in_rack: wizShowInRack,
        rack_order: chassisConfig?.rack_order ?? 0,
        port_mappings: autoMapped,
        ...(effectiveSlots ? { slot_modules: effectiveSlots } : {}),
      }
      const res = await updateDeviceChassis(deviceId, nextCfg)
      setChassisConfig(res.chassis_config)
      setWizardOpen(false)
      const mappedCount = Object.values(autoMapped).filter(Boolean).length
      showToast(
        'Front Panel Configured',
        'success',
        `Applied ${spec.name} (${mappedCount} port(s) auto-matched).`,
      )
      onChassisChanged?.()
    } catch (err) {
      showToast(
        'Save Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to save chassis config',
      )
    } finally {
      setSaving(false)
    }
  }

  const handleAutoMatchExisting = async () => {
    if (!chassisConfig) return
    setSaving(true)
    try {
      const spec = resolveChassisDefinition(
        chassisConfig.vendor,
        chassisConfig.model,
        chassisConfig.custom_rj45_count,
        chassisConfig.custom_sfp_count,
        chassisConfig.slot_modules,
      )
      const autoMapped = autoMatchPortsToSensors(spec.ports, trafficSensors)
      const nextCfg: ChassisConfig = { ...chassisConfig, port_mappings: autoMapped }
      const res = await updateDeviceChassis(deviceId, nextCfg)
      setChassisConfig(res.chassis_config)
      const mappedCount = Object.values(autoMapped).filter(Boolean).length
      showToast('Auto-Match Complete', 'success', `Matched ${mappedCount} physical port(s) to SNMP Traffic sensors.`)
      onChassisChanged?.()
    } catch (err) {
      showToast('Auto-Match Failed', 'error', err instanceof Error ? err.message : 'Error')
    } finally {
      setSaving(false)
    }
  }

  const handleSavePortMapping = async (portId: string, sensorId: number | null) => {
    if (!chassisConfig) return
    setSaving(true)
    try {
      const nextMappings = { ...chassisConfig.port_mappings, [portId]: sensorId }
      const nextCfg: ChassisConfig = { ...chassisConfig, port_mappings: nextMappings }
      const res = await updateDeviceChassis(deviceId, nextCfg)
      setChassisConfig(res.chassis_config)
      setActivePortForMap(null)
      showToast('Port Mapping Saved', 'success', `Updated mapping for port ${portId}.`)
      onChassisChanged?.()
    } catch (err) {
      showToast('Mapping Failed', 'error', err instanceof Error ? err.message : 'Error')
    } finally {
      setSaving(false)
    }
  }

  const activeSpec = useMemo(() => {
    if (!chassisConfig) return null
    return resolveChassisDefinition(
      chassisConfig.vendor,
      chassisConfig.model,
      chassisConfig.custom_rj45_count,
      chassisConfig.custom_sfp_count,
      chassisConfig.slot_modules,
    )
  }, [chassisConfig])

  // Simulation helpers
  const runSimScenario = (kind: 'all_up' | 'random' | 'failure') => {
    if (!activeSpec) return
    const next: Record<string, SimulatedPortState> = {}
    activeSpec.ports.forEach((p, idx) => {
      if (p.type === 'console' || p.type === 'usb') return
      if (kind === 'all_up') {
        next[p.id] = { status: 'up_idle', loadPct: 0 }
      } else if (kind === 'random') {
        const loads = [3, 18, 55, 82, 0]
        const load = loads[idx % loads.length]
        next[p.id] = { status: load === 0 ? 'up_idle' : 'up_active', loadPct: load }
      } else {
        if (idx % 4 === 0) next[p.id] = { status: 'down', loadPct: 0 }
        else if (idx % 5 === 0) next[p.id] = { status: 'warning', loadPct: 75 }
        else next[p.id] = { status: 'up_active', loadPct: 24 }
      }
    })
    setSimulatedPorts(next)
  }

  const handlePortClick = (
    port: PhysicalPortSpec,
    sensor: ChassisTrafficSensorBrief | null,
    rect: DOMRect,
  ) => {
    if (isNonTrafficPortType(port.type)) return
    if (simulationMode) {
      setActivePortForSim(port)
      setActivePortForMap(null)
      setPopoverState(null)
      return
    }
    if (editMappingMode && canEdit) {
      setActivePortForMap(port)
      setPopoverState(null)
      return
    }
    setPopoverState({ port, sensor, rect })
  }

  if (loading && !chassisConfig && !wizardOpen) {
    return (
      <div className="py-12 flex items-center justify-center text-xs text-[#6B7280] gap-2">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading hardware front panel...
      </div>
    )
  }

  if (wizardOpen || !chassisConfig) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-heading font-semibold">
                Configure Hardware Front Panel
              </h3>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                Select the hardware vendor and model to visualize live SNMP Traffic ports.
              </p>
            </div>
            {chassisConfig && (
              <Button variant="ghost" size="sm" onClick={() => setWizardOpen(false)}>
                Cancel
              </Button>
            )}
          </div>

          {/* Vendor Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {(
              [
                { key: 'mikrotik', label: 'MikroTik', desc: 'RouterBOARD / CCR / CRS' },
                { key: 'fortigate', label: 'FortiGate', desc: 'Fortinet NGFW Series' },
                { key: 'cisco', label: 'Cisco', desc: 'ISR & Catalyst Series' },
                { key: 'huawei', label: 'Huawei', desc: 'NetEngine 8000 Series' },
                { key: 'juniper', label: 'Juniper', desc: 'MX Series Routers' },
                { key: 'generic', label: 'Generic Custom', desc: 'Custom RJ45 + SFP+' },
              ] as const
            ).map(v => {
              const active = wizVendor === v.key
              return (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => handleVendorChange(v.key)}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    active
                      ? 'border-[#635BFF] bg-[#635BFF]/15 dark:bg-[#635BFF]/14 dark:border-[#635BFF]'
                      : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540]'
                  }`}
                >
                  <div className="text-xs font-semibold flex items-center gap-1.5">
                    <Server className={`w-3.5 h-3.5 ${active ? 'text-[#635BFF]' : 'text-[#30B130]'}`} />
                    {v.label}
                  </div>
                  <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                    {v.desc}
                  </div>
                </button>
              )
            })}
          </div>

          {wizVendor !== 'generic' ? (
            <div className="space-y-3">
              <Select
                label="Device Model"
                value={wizModel}
                onValueChange={handleModelChange}
                options={vendorModels.map(m => ({
                  value: m.id,
                  label: `${m.name} — ${m.shortSummary}`,
                }))}
              />
              {(() => {
                const selectedSpec = CHASSIS_CATALOG.find(m => m.id === wizModel)
                if (!selectedSpec?.modularSlots || selectedSpec.modularSlots.length === 0) return null
                return (
                  <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3 space-y-2.5">
                    <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Modular Line Card / MIC Slots
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {selectedSpec.modularSlots.map(slot => (
                        <Select
                          key={slot.slotKey}
                          label={slot.label}
                          value={
                            wizSlotModules[slot.slotKey] ??
                            selectedSpec.defaultSlotModules?.[slot.slotKey] ??
                            'blank'
                          }
                          onValueChange={val =>
                            setWizSlotModules(prev => ({ ...prev, [slot.slotKey]: val }))
                          }
                          options={slot.options.map(opt => ({
                            value: opt.id,
                            label: opt.label,
                          }))}
                        />
                      ))}
                    </div>
                  </div>
                )
              })()}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="RJ45 Ports (0–48)"
                type="number"
                min={0}
                max={48}
                value={wizRj45}
                onChange={e => setWizRj45(e.target.value)}
              />
              <Input
                label="SFP / SFP+ Ports (0–16)"
                type="number"
                min={0}
                max={16}
                value={wizSfp}
                onChange={e => setWizSfp(e.target.value)}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <Switch
              checked={wizShowInRack}
              onCheckedChange={setWizShowInRack}
              label="Show in Rack View"
            />
            {canEdit ? (
              <Button
                variant="primary"
                onClick={handleApplyWizard}
                disabled={saving}
              >
                {saving ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
                ) : (
                  <Wand2 className="w-4 h-4 mr-1.5" />
                )}
                Apply Model &amp; Auto-Match SNMP
              </Button>
            ) : (
              <span className="text-xs text-[#6B7280]">Read-only permission</span>
            )}
          </div>
        </div>
      </div>
    )
  }

  const mappedRows = activeSpec
    ? activeSpec.ports
        .filter(p => !isNonTrafficPortType(p.type))
        .map(p => {
          const eff = resolveEffectivePortMappings(activeSpec, chassisConfig.port_mappings)
          const sid = eff[p.id] ?? null
          const sensor = sid != null ? trafficSensors.find(s => s.id === sid) ?? null : null
          return { port: p, sensor }
        })
        .filter(item => item.sensor !== null)
    : []

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-3 py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Cpu className="w-4 h-4 text-[#30B130]" />
          <span className="text-xs font-heading font-semibold">
            {activeSpec?.name}
          </span>
          {activeSpec && <ChassisSpecsPopover spec={activeSpec} compact />}
          {activeSpec?.hasFrontRearViews && (
            <button
              type="button"
              onClick={() => setPanelView(v => (v === 'rear' ? 'front' : 'rear'))}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-[#0A2540] dark:text-[#F6F9FC] hover:border-[#30B130] transition-colors cursor-pointer"
              title="Toggle Desktop Rear I/O (Ports) vs Front (LEDs)"
            >
              <RotateCw className="w-3 h-3 text-[#30B130]" />
              {panelView === 'rear' ? 'Rear I/O (Ports)' : 'Front (LEDs)'}
            </button>
          )}
          {chassisConfig.show_in_rack && (
            <Badge color="teal" size="sm">In Rack View</Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && !simulationMode && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWizardOpen(true)}
              >
                Change Model
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleAutoMatchExisting}
                disabled={saving}
              >
                <Wand2 className="w-3.5 h-3.5 mr-1" />
                Auto-Match SNMP
              </Button>
              <Button
                variant={editMappingMode ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => {
                  setEditMappingMode(v => !v)
                  setActivePortForMap(null)
                }}
              >
                <Sliders className="w-3.5 h-3.5 mr-1" />
                {editMappingMode ? 'Done Mapping' : 'Edit Port Mapping'}
              </Button>
            </>
          )}
          <Switch
            checked={simulationMode}
            onCheckedChange={next => {
              setSimulationMode(next)
              setEditMappingMode(false)
              setActivePortForMap(null)
              setActivePortForSim(null)
            }}
            label="Test Simulation Mode"
          />
        </div>
      </div>

      {/* Simulation Mode Banner */}
      {simulationMode && (
        <div className="rounded-xl border border-[#F59E0B]/40 bg-[#FFFBEB] dark:bg-[#F59E0B]/10 px-3.5 py-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
              Simulation Mode Active — Visual sandbox only (no database changes or Telegram alerts). Click any port to customize.
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="secondary" size="sm" onClick={() => runSimScenario('all_up')}>
                Simulate All UP
              </Button>
              <Button variant="secondary" size="sm" onClick={() => runSimScenario('random')}>
                Simulate Random Traffic
              </Button>
              <Button variant="secondary" size="sm" onClick={() => runSimScenario('failure')}>
                Simulate Link Failure
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSimulatedPorts({})
                  setActivePortForSim(null)
                  setSimulationMode(false)
                }}
              >
                <RefreshCw className="w-3 h-3 mr-1" />
                Reset to Live SNMP
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* VLAN Overlay Bar */}
      {vlans.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] px-3 py-2">
          <span className="text-[11px] font-semibold text-[#425466] dark:text-[#ADBDCC] mr-1">
            VLAN Overlay:
          </span>
          <button
            type="button"
            onClick={() => setHighlightedVlanId(null)}
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
              highlightedVlanId === null
                ? 'bg-[#111827] text-white border-[#111827] dark:bg-[#F9FAFB] dark:text-[#111827] dark:border-[#F9FAFB]'
                : 'bg-[#EFF3F7] dark:bg-[#112B4A] text-[#425466] dark:text-[#ADBDCC] border-transparent hover:border-[#D1D5DB]'
            }`}
          >
            Off
          </button>
          {vlans.map(v => {
            const c = getVlanColor(v.vlan_id)
            const active = highlightedVlanId === v.vlan_id
            return (
              <button
                key={v.vlan_id}
                type="button"
                onClick={() => setHighlightedVlanId(active ? null : v.vlan_id)}
                style={active ? { backgroundColor: c.hex, borderColor: c.hex } : undefined}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-all cursor-pointer tabular-nums ${
                  active
                    ? 'text-white shadow-sm'
                    : `${c.badgeClass} hover:opacity-85`
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={active ? { backgroundColor: '#FFFFFF' } : c.dotStyle}
                />
                <span>VLAN {v.vlan_id}</span>
                {v.vlan_name && v.vlan_name !== `VLAN ${v.vlan_id}` && (
                  <span className="opacity-80 font-normal truncate max-w-[90px]">
                    {v.vlan_name}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {/* Interactive Hardware Front Panel */}
      <DeviceFrontPanel
        deviceId={deviceId}
        chassisConfig={chassisConfig}
        trafficSensors={trafficSensors}
        opticalMetrics={opticalMetrics}
        systemHealth={systemHealth}
        pingStatus={pingStatus}
        isDeviceActive={isDeviceActive}
        panelView={panelView}
        selectedPortId={popoverState?.port.id ?? null}
        editMappingMode={editMappingMode}
        simulationMode={simulationMode}
        simulatedPorts={simulatedPorts}
        highlightedVlanId={highlightedVlanId}
        vlanMembersMap={vlanMembersMap}
        onPortClick={handlePortClick}
      />

      {/* LED Legend Bar */}
      <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#425466] dark:text-[#ADBDCC] px-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E] led-blink-medium" />
          Green Blinking: UP + Traffic
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E]" />
          Green Solid: UP Idle
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#F59E0B] led-pulse-warn" />
          Amber: Warning
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#EF4444] led-pulse-down" />
          Red: Link Down
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#374151]" />
          Off: Unmapped / Paused
        </span>
      </div>

      {/* Inline Port Mapping Editor */}
      {editMappingMode && activePortForMap && (
        <div className="rounded-xl border border-[#635BFF]/40 bg-[#635BFF]/15 dark:bg-[#635BFF]/14 p-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex-1 min-w-[240px]">
            <Select
              label={`Map Physical Port: ${activePortForMap.label} (${activePortForMap.speedLabel})`}
              value={
                chassisConfig.port_mappings?.[activePortForMap.id] != null
                  ? String(chassisConfig.port_mappings[activePortForMap.id])
                  : '__none__'
              }
              onValueChange={val =>
                void handleSavePortMapping(
                  activePortForMap.id,
                  val === '__none__' ? null : Number(val),
                )
              }
              options={[
                { value: '__none__', label: 'Unassigned (Clear Mapping)' },
                ...trafficSensors.map(s => ({
                  value: String(s.id),
                  label: `${s.name}${s.if_alias ? ` — ${s.if_alias}` : ''}`,
                })),
              ]}
            />
          </div>
          <Button variant="ghost" size="sm" onClick={() => setActivePortForMap(null)}>
            Close
          </Button>
        </div>
      )}

      {/* Inline Port Simulation Control */}
      {simulationMode && activePortForSim && (
        <div className="rounded-xl border border-[#F59E0B]/40 bg-[#FFFBEB]/80 dark:bg-[#F59E0B]/10 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">
              Simulate Port: <code className="font-mono">{activePortForSim.label}</code>
            </span>
            <Button variant="ghost" size="sm" onClick={() => setActivePortForSim(null)}>
              Close
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <Select
              label="Simulated Link State"
              value={simulatedPorts[activePortForSim.id]?.status || 'up_active'}
              onValueChange={val =>
                setSimulatedPorts(prev => ({
                  ...prev,
                  [activePortForSim.id]: {
                    status: val as SimulatedPortState['status'],
                    loadPct: prev[activePortForSim.id]?.loadPct ?? 25,
                  },
                }))
              }
              options={[
                { value: 'up_active', label: 'UP (Active Traffic — Blinking)' },
                { value: 'up_idle', label: 'UP (Idle 0 bps — Solid Green)' },
                { value: 'warning', label: 'WARNING (Amber)' },
                { value: 'down', label: 'DOWN (Red)' },
                { value: 'unmapped', label: 'Unmapped (Off)' },
              ]}
            />
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">Simulated Traffic Load</span>
                <span className="font-mono tabular-nums">
                  {simulatedPorts[activePortForSim.id]?.loadPct ?? 25}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={simulatedPorts[activePortForSim.id]?.loadPct ?? 25}
                onChange={e => {
                  const pct = Number(e.target.value)
                  setSimulatedPorts(prev => ({
                    ...prev,
                    [activePortForSim.id]: {
                      status: pct === 0 ? 'up_idle' : 'up_active',
                      loadPct: pct,
                    },
                  }))
                }}
                className="w-full accent-[#30B130]"
              />
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Mapped Ports Summary Table */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
        <button
          type="button"
          onClick={() => setMappedTableOpen(v => !v)}
          className="w-full flex items-center justify-between px-3.5 py-2.5 bg-[#F6F9FC] dark:bg-[#061424]/60 text-xs font-semibold cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Activity className="w-3.5 h-3.5 text-[#30B130]" />
            Mapped Ports Summary ({mappedRows.length})
          </span>
          {mappedTableOpen ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
        </button>

        {mappedTableOpen && (
          <div className="overflow-x-auto">
            {mappedRows.length === 0 ? (
              <div className="p-4 text-xs text-[#6B7280] text-center">
                No ports mapped to SNMP Traffic sensors yet.
              </div>
            ) : (
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-[#F6F9FC] dark:bg-[#061424] text-left text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                  <tr>
                    <th className="px-3 py-2">Port</th>
                    <th className="px-3 py-2">Mapped Sensor</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">In</th>
                    <th className="px-3 py-2 text-right">Out</th>
                    <th className="px-3 py-2 text-right">Chart</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                  {mappedRows.map(({ port, sensor }) => (
                    <tr key={port.id}>
                      <td className="px-3 py-2 font-mono font-semibold">{port.label}</td>
                      <td className="px-3 py-2">{sensor!.name}</td>
                      <td className="px-3 py-2 uppercase font-semibold">
                        <span
                          className={
                            sensor!.last_status === 'up'
                              ? 'text-[#30B130]'
                              : sensor!.last_status === 'warning'
                                ? 'text-[#D97706]'
                                : sensor!.last_status === 'down'
                                  ? 'text-[#DF1B41]'
                                  : 'text-[#6B7280]'
                          }
                        >
                          {sensor!.last_status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">{formatBps(sensor!.in_bps)}</td>
                      <td className="px-3 py-2 text-right">{formatBps(sensor!.out_bps)}</td>
                      <td className="px-3 py-2 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onOpenSensorChart?.(sensor!.id)}
                        >
                          <BarChart3 className="w-3.5 h-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      <InterfaceQuickPopover
        open={popoverState !== null}
        anchorRect={popoverState?.rect ?? null}
        port={popoverState?.port ?? null}
        sensor={popoverState?.sensor ?? null}
        canConfigureMapping={canEdit}
        onClose={() => setPopoverState(null)}
        onViewDetails={sensor => {
          const pLabel = popoverState?.port.label || sensor.name
          setPopoverState(null)
          navigate(`/devices/${deviceId}/interfaces/${sensor.id}`, {
            state: { from: `/devices/${deviceId}/front-panel`, portLabel: pLabel },
          })
        }}
        onConfigureMapping={() => {
          if (popoverState?.port) {
            setEditMappingMode(true)
            setActivePortForMap(popoverState.port)
          }
          setPopoverState(null)
        }}
      />
    </div>
  )
}
