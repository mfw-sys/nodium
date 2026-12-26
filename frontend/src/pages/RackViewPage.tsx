import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowRight,
  Cable,
  HardDrive,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCw,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import { Badge, Button, Dialog, DialogContent, SearchField, Select } from '../components/arc'
import { ChassisSpecsPopover } from '../components/ChassisSpecsPopover'
import { DeviceFrontPanel, type PortVlanMembership } from '../components/DeviceFrontPanel'
import { InterfaceQuickPopover } from '../components/InterfaceQuickPopover'
import { PatchMatrixModal } from '../components/PatchMatrixModal'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import {
  deleteTopologyLink,
  getDeviceTelemetry,
  getRackView,
  getTopologyLinks,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import { resolveChassisDefinition, type PhysicalPortSpec } from '../data/chassisCatalog'
import { getVlanColor } from '../utils/vlanColors'
import type {
  ChassisTrafficSensorBrief,
  OpticalDdmMetric,
  PortLink,
  RackViewDeviceItem,
  SSEPingUpdate,
  SnmpSseUpdate,
} from '../types'

interface RackViewPageProps {
  lastSseUpdate?: SSEPingUpdate | null
  onNavigateToDevices?: () => void
}

type DirectoryStatusFilter = 'all' | 'alerts' | 'healthy'
type CabinetStatusFilter = 'all' | 'down_ports' | 'healthy'

interface GroupRackSummary {
  groupId: number
  groupName: string
  groupPath: string
  devices: RackViewDeviceItem[]
  upDevices: number
  downDevices: number
  mappedPortsTotal: number
  mappedPortsUp: number
  mappedPortsWarn: number
  mappedPortsDown: number
  modelNames: string[]
  severity: 'healthy' | 'warning' | 'down'
}

export default function RackViewPage({
  lastSseUpdate,
  onNavigateToDevices,
}: RackViewPageProps) {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { hasPermission } = useAuth()
  const canEdit = hasPermission('device.actions')
  const rackContainerRef = useRef<HTMLDivElement>(null)
  const rackStackRef = useRef<HTMLDivElement>(null)

  const [loading, setLoading] = useState(true)
  const [devices, setDevices] = useState<RackViewDeviceItem[]>([])
  const [topologyLinks, setTopologyLinks] = useState<PortLink[]>([])
  const [opticalByDevice, setOpticalByDevice] = useState<Record<number, OpticalDdmMetric[]>>({})
  const [showPatchCables, setShowPatchCables] = useState(false)
  const [patchMatrixOpen, setPatchMatrixOpen] = useState(false)
  const [selectedPatchLink, setSelectedPatchLink] = useState<PortLink | null>(null)
  const [hoveredPatchLink, setHoveredPatchLink] = useState<{
    link: PortLink
    x: number
    y: number
  } | null>(null)
  const [cableCoords, setCableCoords] = useState<
    { link: PortLink; x1: number; y1: number; x2: number; y2: number }[]
  >([])

  // 2-Level DCIM Navigation: null = Level 1 Directory, number = Level 2 Cabinet
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null)

  // Level 1 Directory filters
  const [dirSearch, setDirSearch] = useState('')
  const [dirStatusFilter, setDirStatusFilter] = useState<DirectoryStatusFilter>('all')

  // Level 2 Cabinet filters
  const [cabSearch, setCabSearch] = useState('')
  const [cabVendor, setCabVendor] = useState<string>('all')
  const [cabStatusFilter, setCabStatusFilter] = useState<CabinetStatusFilter>('all')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [highlightedVlanId, setHighlightedVlanId] = useState<number | null>(null)
  const [panelViewByDevice, setPanelViewByDevice] = useState<Record<number, 'rear' | 'front'>>({})

  // Interface Quick Popover
  const [popoverState, setPopoverState] = useState<{
    device: RackViewDeviceItem
    port: PhysicalPortSpec
    sensor: ChassisTrafficSensorBrief | null
    rect: DOMRect
  } | null>(null)

  const loadRack = useCallback(async () => {
    setLoading(true)
    try {
      const [res, links] = await Promise.all([
        getRackView(),
        getTopologyLinks().catch(() => [] as PortLink[]),
      ])
      setDevices(res.devices)
      setTopologyLinks(links)
      // Fetch optical DDM metrics in background for devices
      const optEntries = await Promise.all(
        res.devices.map(async d => {
          try {
            const tel = await getDeviceTelemetry(d.device_id)
            return [d.device_id, tel.optical_ddm] as const
          } catch {
            return [d.device_id, [] as OpticalDdmMetric[]] as const
          }
        }),
      )
      setOpticalByDevice(Object.fromEntries(optEntries))
    } catch (err) {
      showToast(
        'Failed to Load Rack View',
        'error',
        err instanceof Error ? err.message : 'Unable to load virtual rack view',
      )
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadRack()
  }, [loadRack])

  // Sync ping_update SSE
  useEffect(() => {
    if (!lastSseUpdate) return
    setDevices(prev =>
      prev.map(d =>
        d.device_id === lastSseUpdate.device_id
          ? {
              ...d,
              ping_status: lastSseUpdate.status,
              ping_latency_ms: lastSseUpdate.avg_ms,
            }
          : d,
      ),
    )
  }, [lastSseUpdate])

  // Live snmp_update SSE across all rack units via shared EventSource hub
  useEffect(() => {
    const unsubSnmp = subscribeSseEvent('snmp_update', rawData => {
      try {
        const upd = JSON.parse(rawData) as SnmpSseUpdate
        setDevices(prev =>
          prev.map(d => {
            if (d.device_id !== upd.device_id) return d
            const nextSensors = d.traffic_sensors.map(s =>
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
            )
            const nextHealth =
              upd.last_value && typeof upd.last_value.cpu_pct === 'number'
                ? {
                    cpu_pct: upd.last_value.cpu_pct as number,
                    mem_pct:
                      typeof upd.last_value.mem_pct === 'number'
                        ? (upd.last_value.mem_pct as number)
                        : null,
                    uptime_sec:
                      typeof upd.last_value.uptime_sec === 'number'
                        ? (upd.last_value.uptime_sec as number)
                        : null,
                  }
                : d.system_health
            return { ...d, traffic_sensors: nextSensors, system_health: nextHealth }
          }),
        )
      } catch {
        // ignore
      }
    })
    const unsubDisc = subscribeSseEvent('snmp_discovery', () => {
      void loadRack()
    })
    const unsubVlan = subscribeSseEvent('vlan_update', () => {
      void loadRack()
    })
    const unsubTopo = subscribeSseEvent('topology_update', () => {
      void getTopologyLinks().then(setTopologyLinks).catch(() => {})
    })
    const unsubOpt = subscribeSseEvent('optical_update', rawData => {
      try {
        const parsed = JSON.parse(rawData) as { device_id?: number }
        if (parsed.device_id) {
          void getDeviceTelemetry(parsed.device_id)
            .then(tel => {
              setOpticalByDevice(prev => ({ ...prev, [parsed.device_id!]: tel.optical_ddm }))
            })
            .catch(() => {})
        }
      } catch {
        // ignore
      }
    })
    return () => {
      unsubSnmp()
      unsubDisc()
      unsubVlan()
      unsubTopo()
      unsubOpt()
    }
  }, [loadRack])

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  useEffect(() => {
    if (!showPatchCables || selectedGroupId === null) {
      setCableCoords([])
      return
    }
    const compute = () => {
      const container = rackStackRef.current
      if (!container) return
      const cRect = container.getBoundingClientRect()
      const next: { link: PortLink; x1: number; y1: number; x2: number; y2: number }[] = []
      for (const link of topologyLinks) {
        const el1 = container.querySelector(
          `[data-port-anchor="${link.source_device_id}:${CSS.escape(link.source_port_key)}"]`,
        )
        const el2 = container.querySelector(
          `[data-port-anchor="${link.target_device_id}:${CSS.escape(link.target_port_key)}"]`,
        )
        if (!el1 || !el2) continue
        const r1 = el1.getBoundingClientRect()
        const r2 = el2.getBoundingClientRect()
        next.push({
          link,
          x1: r1.left - cRect.left + r1.width / 2 + container.scrollLeft,
          y1: r1.top - cRect.top + r1.height / 2 + container.scrollTop,
          x2: r2.left - cRect.left + r2.width / 2 + container.scrollLeft,
          y2: r2.top - cRect.top + r2.height / 2 + container.scrollTop,
        })
      }
      setCableCoords(next)
    }
    const raf = requestAnimationFrame(compute)
    window.addEventListener('resize', compute)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', compute)
    }
  }, [showPatchCables, selectedGroupId, topologyLinks, devices, panelViewByDevice])

  const toggleFullscreen = async () => {
    if (!document.fullscreenElement && rackContainerRef.current) {
      await rackContainerRef.current.requestFullscreen().catch(() => {})
    } else if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {})
    }
  }

  // Group devices strictly by group_id for Level 1 Directory & Level 2 Cabinet
  const groupRacks = useMemo<GroupRackSummary[]>(() => {
    const byGroup = new Map<number, RackViewDeviceItem[]>()
    for (const d of devices) {
      const arr = byGroup.get(d.group_id) ?? []
      arr.push(d)
      byGroup.set(d.group_id, arr)
    }

    const out: GroupRackSummary[] = []
    for (const [gid, devs] of byGroup.entries()) {
      const first = devs[0]
      let upDevices = 0
      let downDevices = 0
      let mappedPortsTotal = 0
      let mappedPortsUp = 0
      let mappedPortsWarn = 0
      let mappedPortsDown = 0
      const modelSet = new Set<string>()

      for (const dev of devs) {
        if (dev.is_active && dev.ping_status === 'DOWN') downDevices += 1
        else if (dev.is_active) upDevices += 1

        const spec = resolveChassisDefinition(
          dev.chassis_config.vendor,
          dev.chassis_config.model,
          dev.chassis_config.custom_rj45_count,
          dev.chassis_config.custom_sfp_count,
        )
        modelSet.add(spec.name.replace(/^(MikroTik|FortiGate|Cisco)\s+/i, ''))

        const mappedIds = new Set(
          Object.values(dev.chassis_config.port_mappings || {}).filter(
            (v): v is number => v != null,
          ),
        )
        for (const s of dev.traffic_sensors) {
          if (!mappedIds.has(s.id)) continue
          mappedPortsTotal += 1
          if (!s.is_active || s.last_status === 'paused') continue
          if (s.last_status === 'down' || (s.oper_status !== null && s.oper_status !== 1)) {
            mappedPortsDown += 1
          } else if (s.last_status === 'warning') {
            mappedPortsWarn += 1
          } else if (s.last_status === 'up') {
            mappedPortsUp += 1
          }
        }
      }

      const severity: 'healthy' | 'warning' | 'down' =
        downDevices > 0 || mappedPortsDown > 0
          ? 'down'
          : mappedPortsWarn > 0
            ? 'warning'
            : 'healthy'

      out.push({
        groupId: gid,
        groupName: first.group_name || first.group_path.split('/').pop()?.trim() || 'Rack',
        groupPath: first.group_path,
        devices: devs,
        upDevices,
        downDevices,
        mappedPortsTotal,
        mappedPortsUp,
        mappedPortsWarn,
        mappedPortsDown,
        modelNames: Array.from(modelSet),
        severity,
      })
    }

    out.sort((a, b) => a.groupPath.localeCompare(b.groupPath))
    return out
  }, [devices])

  const dcimTotals = useMemo(() => {
    let mountedDevices = 0
    let activePortsUp = 0
    let mappedPortsTotal = 0
    let racksWithAlerts = 0
    for (const r of groupRacks) {
      mountedDevices += r.devices.length
      activePortsUp += r.mappedPortsUp
      mappedPortsTotal += r.mappedPortsTotal
      if (r.severity !== 'healthy') racksWithAlerts += 1
    }
    return {
      totalRacks: groupRacks.length,
      mountedDevices,
      activePortsUp,
      mappedPortsTotal,
      racksWithAlerts,
    }
  }, [groupRacks])

  const filteredDirectoryRacks = useMemo(() => {
    const q = dirSearch.trim().toLowerCase()
    return groupRacks.filter(r => {
      if (dirStatusFilter === 'alerts' && r.severity === 'healthy') return false
      if (dirStatusFilter === 'healthy' && r.severity !== 'healthy') return false
      if (!q) return true
      if (r.groupName.toLowerCase().includes(q) || r.groupPath.toLowerCase().includes(q)) {
        return true
      }
      return r.devices.some(
        d =>
          d.name.toLowerCase().includes(q) ||
          d.ip_address.toLowerCase().includes(q) ||
          d.chassis_config.model.toLowerCase().includes(q),
      )
    })
  }, [groupRacks, dirSearch, dirStatusFilter])

  const activeRack = useMemo(
    () => groupRacks.find(r => r.groupId === selectedGroupId) ?? null,
    [groupRacks, selectedGroupId],
  )

  const { availableCabinetVlans, vlanMembersMapByDevice } = useMemo(() => {
    const byVid = new Map<
      number,
      { vlanId: number; names: string[]; devices: Set<number>; portCount: number }
    >()
    const membersByDev: Record<number, Record<string, PortVlanMembership[]>> = {}

    if (activeRack) {
      for (const dev of activeRack.devices) {
        const devMap: Record<string, PortVlanMembership[]> = {}
        for (const v of dev.vlans ?? []) {
          let agg = byVid.get(v.vlan_id)
          if (!agg) {
            agg = { vlanId: v.vlan_id, names: [], devices: new Set(), portCount: 0 }
            byVid.set(v.vlan_id, agg)
          }
          if (v.vlan_name && !agg.names.includes(v.vlan_name)) {
            agg.names.push(v.vlan_name)
          }
          agg.devices.add(dev.device_id)
          agg.portCount += v.members.length

          for (const m of v.members) {
            if (!m.physical_port_id) continue
            if (!devMap[m.physical_port_id]) devMap[m.physical_port_id] = []
            if (!devMap[m.physical_port_id].some(x => x.vlan_id === v.vlan_id)) {
              devMap[m.physical_port_id].push({
                vlan_id: v.vlan_id,
                vlan_name: v.vlan_name,
                tagging_mode: m.tagging_mode,
              })
            }
          }
        }
        membersByDev[dev.device_id] = devMap
      }
    }

    const list = Array.from(byVid.values())
      .map(x => ({
        vlanId: x.vlanId,
        labelName: x.names.find(n => n !== `VLAN ${x.vlanId}`) ?? x.names[0] ?? `VLAN ${x.vlanId}`,
        deviceCount: x.devices.size,
        portCount: x.portCount,
      }))
      .sort((a, b) => a.vlanId - b.vlanId)

    return { availableCabinetVlans: list, vlanMembersMapByDevice: membersByDev }
  }, [activeRack])

  const cabinetDevices = useMemo(() => {
    if (!activeRack) return []
    const q = cabSearch.trim().toLowerCase()
    return activeRack.devices.filter(d => {
      if (cabVendor !== 'all' && d.chassis_config.vendor !== cabVendor) return false
      if (cabStatusFilter !== 'all') {
        const mappedIds = new Set(
          Object.values(d.chassis_config.port_mappings || {}).filter(
            (v): v is number => v != null,
          ),
        )
        const hasDown =
          d.ping_status === 'DOWN' ||
          d.traffic_sensors.some(
            s =>
              mappedIds.has(s.id) &&
              (s.last_status === 'down' || (s.oper_status !== null && s.oper_status !== 1)),
          )
        if (cabStatusFilter === 'down_ports' && !hasDown) return false
        if (cabStatusFilter === 'healthy' && hasDown) return false
      }
      if (!q) return true
      return (
        d.name.toLowerCase().includes(q) ||
        d.ip_address.toLowerCase().includes(q) ||
        d.chassis_config.model.toLowerCase().includes(q)
      )
    })
  }, [activeRack, cabSearch, cabVendor, cabStatusFilter])

  return (
    <div
      ref={rackContainerRef}
      className={`space-y-5 ${
        isFullscreen
          ? 'p-6 bg-[#F6F9FC] dark:bg-[#061424] min-h-screen overflow-y-auto'
          : ''
      }`}
    >
      {selectedGroupId === null || !activeRack ? (
        /* ==================== LEVEL 1: DCIM RACK DIRECTORY ==================== */
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC] flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-[#635BFF]" />
                Data Center Rack Management
              </h1>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                Select a site or device group below to inspect its dedicated 19&quot; equipment rack and live interface status.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-60">
                <SearchField
                  label=""
                  value={dirSearch}
                  onValueChange={setDirSearch}
                  placeholder="Search group or device..."
                  className="h-[40px]"
                />
              </div>
              <div className="h-[40px] p-1 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] inline-flex items-center gap-0.5 shrink-0 box-border">
                {(
                  [
                    { key: 'all', label: 'All Racks' },
                    { key: 'alerts', label: 'Has Alerts' },
                    { key: 'healthy', label: 'All Healthy' },
                  ] as const
                ).map(btn => (
                  <button
                    key={btn.key}
                    type="button"
                    onClick={() => setDirStatusFilter(btn.key)}
                    className={`h-full px-3 rounded-[6px] inline-flex items-center justify-center text-[13px] font-medium leading-none transition-colors cursor-pointer ${
                      dirStatusFilter === btn.key
                        ? 'bg-[#635BFF] text-white'
                        : 'text-[#425466] dark:text-[#ADBDCC] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
                    }`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void loadRack()}
                disabled={loading}
                className="!h-[40px] !px-3.5 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium leading-none shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>
          </div>

          {/* Top DCIM Summary Strip (4 Cards) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Total Racks (Groups)
              </div>
              <div className="text-2xl font-heading font-bold mt-1">{dcimTotals.totalRacks}</div>
            </div>
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Mounted Devices
              </div>
              <div className="text-2xl font-heading font-bold mt-1">{dcimTotals.mountedDevices}</div>
            </div>
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Active Mapped Ports
              </div>
              <div className="text-2xl font-heading font-bold text-[#30B130] mt-1">
                {dcimTotals.activePortsUp}{' '}
                <span className="text-sm font-normal text-[#6B7280]">
                  / {dcimTotals.mappedPortsTotal}
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Racks with Alerts
              </div>
              <div
                className={`text-2xl font-heading font-bold mt-1 ${
                  dcimTotals.racksWithAlerts > 0 ? 'text-[#DF1B41]' : 'text-[#30B130]'
                }`}
              >
                {dcimTotals.racksWithAlerts > 0 ? dcimTotals.racksWithAlerts : 'All Clear'}
              </div>
            </div>
          </div>

          {loading && groupRacks.length === 0 ? (
            <div className="py-16 flex items-center justify-center text-xs text-[#6B7280] gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading data center racks...
            </div>
          ) : filteredDirectoryRacks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#D1D5DB] dark:border-[#374151] bg-white dark:bg-[#0A2540] p-10 text-center space-y-3">
              <Server className="w-8 h-8 text-[#30B130] mx-auto" />
              <div className="text-sm font-heading font-semibold">
                {groupRacks.length === 0
                  ? 'No Devices Configured for Virtual Rack View'
                  : 'No Racks Match Your Filter'}
              </div>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC] max-w-md mx-auto">
                Open any device via <strong>Device Management &rarr; View Detail &rarr; Front Panel</strong> to select a hardware model and enable <strong>Show in Rack View</strong>.
              </p>
              {onNavigateToDevices && groupRacks.length === 0 && (
                <Button variant="primary" size="sm" onClick={onNavigateToDevices}>
                  Go to Device Management
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
              {filteredDirectoryRacks.map(rack => {
                const stripColor =
                  rack.severity === 'down'
                    ? 'bg-[#DF1B41]'
                    : rack.severity === 'warning'
                      ? 'bg-[#D97706]'
                      : 'bg-[#30B130]'

                return (
                  <button
                    key={rack.groupId}
                    type="button"
                    onClick={() => {
                      setSelectedGroupId(rack.groupId)
                      setCabSearch('')
                      setCabVendor('all')
                      setCabStatusFilter('all')
                    }}
                    className="group relative text-left rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] hover:border-[#635BFF] dark:hover:border-[#635BFF] shadow-sm hover:shadow-md transition-all overflow-hidden flex cursor-pointer"
                  >
                    <div className={`w-1.5 shrink-0 ${stripColor}`} />
                    <div className="flex-1 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Server className="w-4 h-4 text-[#30B130] shrink-0" />
                            <span className="font-heading font-bold text-sm truncate">
                              {rack.groupName}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC] truncate mt-0.5">
                            {rack.groupPath}
                          </div>
                        </div>
                        <Badge color="teal" size="sm" pill>
                          {rack.devices.length}U Mounted
                        </Badge>
                      </div>

                      <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#F6F9FC] dark:bg-[#061424]/60 px-3 py-2 text-xs tabular-nums">
                        <div>
                          <div className="text-[10px] text-[#6B7280] uppercase">Devices</div>
                          <div>
                            <strong className="text-[#30B130]">{rack.upDevices} UP</strong>
                            {rack.downDevices > 0 && (
                              <>
                                {' · '}
                                <strong className="text-[#DF1B41]">{rack.downDevices} DOWN</strong>
                              </>
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-[#6B7280] uppercase">Mapped Ports</div>
                          <div>
                            <strong className="text-[#30B130]">{rack.mappedPortsUp} UP</strong>
                            {rack.mappedPortsWarn > 0 && (
                              <> · <strong className="text-[#D97706]">{rack.mappedPortsWarn} WARN</strong></>
                            )}
                            {rack.mappedPortsDown > 0 && (
                              <> · <strong className="text-[#DF1B41]">{rack.mappedPortsDown} DOWN</strong></>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {rack.modelNames.slice(0, 3).map(m => (
                          <Badge key={m} tone="neutral" size="sm">
                            {m}
                          </Badge>
                        ))}
                        {rack.modelNames.length > 3 && (
                          <Badge tone="neutral" size="sm">
                            +{rack.modelNames.length - 3} more
                          </Badge>
                        )}
                      </div>

                      <div className="pt-2 border-t border-[#F3F4F6] dark:border-[#1F2937] flex items-center justify-between text-xs font-semibold text-[#635BFF]">
                        <span>Open Rack Cabinet</span>
                        <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-1" />
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </>
      ) : (
        /* ==================== LEVEL 2: DEDICATED 19" RACK CABINET ==================== */
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSelectedGroupId(null)
                  setPopoverState(null)
                }}
              >
                <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
                Back to Rack Directory
              </Button>
              <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                Data Center / <strong className="text-[#0A2540] dark:text-[#F6F9FC]">{activeRack.groupPath}</strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="w-52">
                <Select
                  label=""
                  value={String(activeRack.groupId)}
                  onValueChange={val => {
                    setSelectedGroupId(Number(val))
                setHighlightedVlanId(null)
                    setPopoverState(null)
                  }}
                  options={groupRacks.map(r => ({
                    value: String(r.groupId),
                    label: `${r.groupPath} (${r.devices.length}U)`,
                  }))}
                />
              </div>
              <Button
                variant={showPatchCables ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setShowPatchCables(prev => !prev)}
              >
                <Cable className="w-3.5 h-3.5 mr-1.5" />
                Patch Cables
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setPatchMatrixOpen(true)}>
                Manage Patch Matrix
              </Button>
              <Button variant="secondary" size="sm" onClick={toggleFullscreen}>
                {isFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5 mr-1.5" />
                    Exit Full Screen
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5 mr-1.5" />
                    Full Screen
                  </>
                )}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void loadRack()} disabled={loading}>
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>
          </div>

          {/* Cabinet Filter Bar */}
          <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3 flex flex-wrap items-center gap-3">
            <div className="w-full sm:w-60">
              <SearchField
                label=""
                value={cabSearch}
                onValueChange={setCabSearch}
                placeholder="Search device, IP, model..."
              />
            </div>

            <div className="w-full sm:w-44">
              <Select
                label=""
                value={cabVendor}
                onValueChange={setCabVendor}
                options={[
                  { value: 'all', label: 'All Vendors' },
                  { value: 'mikrotik', label: 'MikroTik' },
                  { value: 'fortigate', label: 'FortiGate' },
                  { value: 'cisco', label: 'Cisco' },
                  { value: 'huawei', label: 'Huawei' },
                  { value: 'juniper', label: 'Juniper' },
                  { value: 'generic', label: 'Generic' },
                ]}
              />
            </div>

            <div className="inline-flex rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-0.5 bg-[#F6F9FC] dark:bg-[#061424]">
              {(
                [
                  { key: 'all', label: 'All' },
                  { key: 'down_ports', label: 'Has Down Ports' },
                  { key: 'healthy', label: 'All Healthy' },
                ] as const
              ).map(btn => (
                <button
                  key={btn.key}
                  type="button"
                  onClick={() => setCabStatusFilter(btn.key)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    cabStatusFilter === btn.key
                      ? 'bg-[#635BFF] text-white font-semibold'
                      : 'text-[#425466] dark:text-[#ADBDCC] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
                  }`}
                >
                  {btn.label}
                </button>
              ))}
            </div>

            {availableCabinetVlans.length > 0 && (
              <div className="w-full sm:w-72">
                <Select
                  label=""
                  value={highlightedVlanId != null ? String(highlightedVlanId) : '__off__'}
                  onValueChange={val =>
                    setHighlightedVlanId(val === '__off__' ? null : Number(val))
                  }
                  options={[
                    { value: '__off__', label: 'Highlight VLAN: Off (Live Status Only)' },
                    ...availableCabinetVlans.map(v => ({
                      value: String(v.vlanId),
                      label: `VLAN ${v.vlanId}${v.labelName && v.labelName !== `VLAN ${v.vlanId}` ? ` — ${v.labelName}` : ''} (${v.deviceCount}d · ${v.portCount}p)`,
                    })),
                  ]}
                />
              </div>
            )}
          </div>

          {/* Active Rack-Wide VLAN Highlighter Legend */}
          {highlightedVlanId != null && (() => {
            const activeVlanMeta = availableCabinetVlans.find(v => v.vlanId === highlightedVlanId)
            const c = getVlanColor(highlightedVlanId)
            return (
              <div
                style={{ borderColor: c.hex, backgroundColor: `${c.hex}14` }}
                className="rounded-xl border px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Layers className="w-4 h-4 shrink-0" style={{ color: c.hex }} />
                  <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                    Highlighting VLAN {highlightedVlanId}
                    {activeVlanMeta?.labelName && activeVlanMeta.labelName !== `VLAN ${highlightedVlanId}`
                      ? ` (${activeVlanMeta.labelName})`
                      : ''}
                  </span>
                  <span className="text-[#425466] dark:text-[#ADBDCC]">
                    — [T] Tagged (Trunk) · [U] Untagged (Access) ·{' '}
                    {activeVlanMeta?.portCount ?? 0} ports across {activeVlanMeta?.deviceCount ?? 0} devices
                  </span>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setHighlightedVlanId(null)}>
                  <X className="w-3.5 h-3.5 mr-1" />
                  Clear
                </Button>
              </div>
            )
          })()}

          {/* 19" Steel Rack Frame */}
          <div className="rounded-2xl border-2 border-[#334155] bg-[#0B0F17] shadow-2xl overflow-hidden">
            {/* DCIM Cabinet Telemetry Header Bar */}
            <div className="px-4 py-2.5 bg-[#111827] border-b border-[#334155] flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="font-mono font-bold text-[#F9FAFB] tracking-wider uppercase">
                  CABINET: {activeRack.groupName}
                </span>
                <Badge color="teal" size="sm">
                  {activeRack.devices.length}U Occupied
                </Badge>
                <span className="text-[#94A3B8]">
                  Devices: <strong className="text-[#4ADE80]">{activeRack.upDevices} UP</strong>
                  {activeRack.downDevices > 0 && (
                    <> · <strong className="text-[#F2385A]">{activeRack.downDevices} DOWN</strong></>
                  )}
                </span>
                <span className="text-[#94A3B8]">
                  Ports: <strong className="text-[#4ADE80]">{activeRack.mappedPortsUp} UP</strong>
                  {activeRack.mappedPortsWarn > 0 && (
                    <> · <strong className="text-[#FBBF24]">{activeRack.mappedPortsWarn} WARN</strong></>
                  )}
                  {activeRack.mappedPortsDown > 0 && (
                    <> · <strong className="text-[#F2385A]">{activeRack.mappedPortsDown} DOWN</strong></>
                  )}
                </span>
                <span className="text-[#94A3B8]">
                  •{' '}
                  <strong className="text-[#F8FAFC]">
                    {cabinetDevices.reduce((acc, d) => {
                      const sp = resolveChassisDefinition(
                        d.chassis_config.vendor,
                        d.chassis_config.model,
                        d.chassis_config.custom_rj45_count,
                        d.chassis_config.custom_sfp_count,
                        d.chassis_config.slot_modules,
                      )
                      return acc + Math.max(1, sp.rackUnits || 1)
                    }, 0)}
                    U Occupied
                  </strong>
                </span>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[#4ADE80] font-semibold">
                <span className="w-2 h-2 rounded-full bg-[#22C55E] led-solid-green" />
                Live SSE
              </span>
            </div>

            {/* Mobile Touch Hint */}
            <div className="md:hidden px-4 py-1.5 bg-[#0F172A] border-b border-[#1E293B] text-[11px] text-[#94A3B8] text-center">
              Swipe horizontally or pinch to inspect chassis ports
            </div>

            <div className="flex">
              {/* Left 19" Steel Rack Rail */}
              <div className="w-7 bg-gradient-to-r from-[#1E293B] to-[#0F172A] border-r border-[#334155] flex flex-col items-center py-4 gap-3 shrink-0">
                {Array.from({
                  length: Math.max(
                    12,
                    cabinetDevices.reduce((acc, d) => {
                      const sp = resolveChassisDefinition(
                        d.chassis_config.vendor,
                        d.chassis_config.model,
                        d.chassis_config.custom_rj45_count,
                        d.chassis_config.custom_sfp_count,
                        d.chassis_config.slot_modules,
                      )
                      return acc + Math.max(1, sp.rackUnits || 1)
                    }, 0) * 4,
                  ),
                }).map((_, idx) => (
                  <div
                    key={idx}
                    className="w-3 h-3 rounded-[2px] bg-[#020617] border border-[#475569] flex items-center justify-center"
                  >
                    {idx % 4 === 1 && (
                      <span className="w-2 h-2 rounded-full bg-gradient-to-br from-[#F1F5F9] to-[#64748B] border border-[#334155]" />
                    )}
                  </div>
                ))}
              </div>

              {/* Rack Units Stack (Multi-U U1..Un for this group only) */}
              <div ref={rackStackRef} className="relative flex-1 p-4 space-y-4 overflow-x-auto overscroll-x-contain touch-pan-x touch-pinch-zoom">
                {showPatchCables && cableCoords.length > 0 && (
                  <svg
                    className="absolute inset-0 w-full h-full pointer-events-none z-20"
                    style={{ overflow: 'visible' }}
                  >
                    {cableCoords.map(({ link, x1, y1, x2, y2 }) => {
                      const strokeColor =
                        link.link_status === 'up'
                          ? '#30B130'
                          : link.link_status === 'warning'
                            ? '#FFBB00'
                            : '#DF1B41'
                      const dy = Math.max(40, Math.abs(y2 - y1) * 0.45)
                      const c1x = x1 + (x1 <= x2 ? -24 : 24)
                      const c2x = x2 + (x2 <= x1 ? -24 : 24)
                      const pathD = `M ${x1} ${y1} C ${c1x} ${y1 + dy * 0.5}, ${c2x} ${y2 - dy * 0.5}, ${x2} ${y2}`
                      return (
                        <g key={link.id} className="pointer-events-auto cursor-pointer">
                          <path
                            d={pathD}
                            fill="none"
                            stroke="transparent"
                            strokeWidth={12}
                            onMouseEnter={e => {
                              if (!window.matchMedia?.('(pointer: coarse)').matches) {
                                setHoveredPatchLink({ link, x: e.clientX, y: e.clientY })
                              }
                            }}
                            onMouseMove={e => {
                              if (!window.matchMedia?.('(pointer: coarse)').matches) {
                                setHoveredPatchLink({ link, x: e.clientX, y: e.clientY })
                              }
                            }}
                            onMouseLeave={() => setHoveredPatchLink(null)}
                            onClick={() => {
                              setHoveredPatchLink(null)
                              setSelectedPatchLink(link)
                            }}
                          />
                          <path
                            d={pathD}
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={2.25}
                            strokeLinecap="round"
                            strokeOpacity={0.9}
                          />
                          <circle cx={x1} cy={y1} r={3.5} fill={strokeColor} />
                          <circle cx={x2} cy={y2} r={3.5} fill={strokeColor} />
                        </g>
                      )
                    })}
                  </svg>
                )}
                {cabinetDevices.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#94A3B8]">
                    No devices in this cabinet match your current filters.
                  </div>
                ) : (
                  (() => {
                    let cursorU = 1
                    return cabinetDevices.map(item => {
                      const spec = resolveChassisDefinition(
                        item.chassis_config.vendor,
                        item.chassis_config.model,
                        item.chassis_config.custom_rj45_count,
                        item.chassis_config.custom_sfp_count,
                        item.chassis_config.slot_modules,
                      )
                      const units = Math.max(1, spec.rackUnits || 1)
                      const startU = cursorU
                      const endU = startU + units - 1
                      cursorU = endU + 1
                      const uLabel = units > 1 ? `U${startU}–U${endU} (${units}U)` : `U${startU}`
                      const isDesktop = spec.formFactor === 'desktop'

                      return (
                        <div
                          key={item.device_id}
                          className="rounded-xl border border-[#334155] bg-[#111827]/90 p-3 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge tone="neutral" size="sm">
                                {uLabel}
                              </Badge>
                            <span className="font-heading font-bold text-[#F9FAFB]">
                              {item.name}
                            </span>
                            <span className="font-mono text-[11px] text-[#94A3B8]">
                              {item.ip_address}
                            </span>
                            {isDesktop && (
                              <Badge tone="neutral" size="sm">
                                1U Vented Shelf
                              </Badge>
                            )}
                            <ChassisSpecsPopover spec={spec} compact />
                            {spec.hasFrontRearViews && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPanelViewByDevice(prev => ({
                                    ...prev,
                                    [item.device_id]: prev[item.device_id] === 'front' ? 'rear' : 'front',
                                  }))
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[#475569] bg-[#1E293B] text-[#E2E8F0] hover:border-[#30B130] transition-colors cursor-pointer"
                                title="Toggle Desktop Rear I/O (Ports) vs Front (LEDs)"
                              >
                                <RotateCw className="w-3 h-3 text-[#2DD4BF]" />
                                {(panelViewByDevice[item.device_id] ?? 'rear') === 'rear'
                                  ? 'Rear I/O'
                                  : 'Front (LEDs)'}
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-2.5">
                            <StatusBadge status={item.ping_status as 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'} />
                            <span className="font-mono text-[11px] text-[#CBD5E1] tabular-nums">
                              {item.is_active ? `${item.ping_latency_ms.toFixed(1)} ms` : 'PAUSED'}
                            </span>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => navigate(`/devices/${item.device_id}/icmp`)}
                            >
                              Open Device Detail
                            </Button>
                          </div>
                        </div>

                        {isDesktop ? (
                          <div className="rounded-lg border border-[#334155] bg-gradient-to-b from-[#1E242D] to-[#11161D] px-3 pt-2.5 pb-1.5 shadow-inner flex flex-col items-center gap-1.5">
                            <div className="w-full flex justify-center">
                              <DeviceFrontPanel
                                deviceId={item.device_id}
                                chassisConfig={item.chassis_config}
                                trafficSensors={item.traffic_sensors}
                                opticalMetrics={opticalByDevice[item.device_id] ?? []}
                                systemHealth={item.system_health}
                                pingStatus={item.ping_status}
                                isDeviceActive={item.is_active}
                                ipAddress={item.ip_address}
                                panelView={panelViewByDevice[item.device_id] ?? 'rear'}
                                selectedPortId={
                                  popoverState?.device.device_id === item.device_id
                                    ? popoverState.port.id
                                    : null
                                }
                                highlightedVlanId={highlightedVlanId}
                                vlanMembersMap={vlanMembersMapByDevice[item.device_id]}
                                onPortClick={(port, sensor, rect) =>
                                  setPopoverState({ device: item, port, sensor, rect })
                                }
                              />
                            </div>
                            <div className="w-full h-2.5 rounded-sm bg-[#0B0F17] border border-[#334155] flex items-center justify-center gap-2 px-4">
                              {Array.from({ length: 16 }).map((_, vIdx) => (
                                <span key={vIdx} className="w-3 h-1 rounded-full bg-[#1E293B]" />
                              ))}
                            </div>
                          </div>
                        ) : (
                          <DeviceFrontPanel
                            deviceId={item.device_id}
                            chassisConfig={item.chassis_config}
                            trafficSensors={item.traffic_sensors}
                            opticalMetrics={opticalByDevice[item.device_id] ?? []}
                            systemHealth={item.system_health}
                            pingStatus={item.ping_status}
                            isDeviceActive={item.is_active}
                            ipAddress={item.ip_address}
                            panelView={panelViewByDevice[item.device_id] ?? 'rear'}
                            selectedPortId={
                              popoverState?.device.device_id === item.device_id
                                ? popoverState.port.id
                                : null
                            }
                            highlightedVlanId={highlightedVlanId}
                            vlanMembersMap={vlanMembersMapByDevice[item.device_id]}
                            onPortClick={(port, sensor, rect) =>
                              setPopoverState({ device: item, port, sensor, rect })
                            }
                          />
                        )}
                      </div>
                    )
                  })
                  })()
                )}
              </div>

              {/* Right 19" Steel Rack Rail */}
              <div className="w-7 bg-gradient-to-l from-[#1E293B] to-[#0F172A] border-l border-[#334155] flex flex-col items-center py-4 gap-3 shrink-0">
                {Array.from({
                  length: Math.max(
                    12,
                    cabinetDevices.reduce((acc, d) => {
                      const sp = resolveChassisDefinition(
                        d.chassis_config.vendor,
                        d.chassis_config.model,
                        d.chassis_config.custom_rj45_count,
                        d.chassis_config.custom_sfp_count,
                        d.chassis_config.slot_modules,
                      )
                      return acc + Math.max(1, sp.rackUnits || 1)
                    }, 0) * 4,
                  ),
                }).map((_, idx) => (
                  <div
                    key={idx}
                    className="w-3 h-3 rounded-[2px] bg-[#020617] border border-[#475569] flex items-center justify-center"
                  >
                    {idx % 5 === 1 && (
                      <span className="w-2 h-2 rounded-full bg-gradient-to-br from-[#F1F5F9] to-[#64748B] border border-[#334155]" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Interface Quick Popover (Portal, Zero Layout Shift) */}
      <InterfaceQuickPopover
        open={popoverState !== null}
        anchorRect={popoverState?.rect ?? null}
        port={popoverState?.port ?? null}
        sensor={popoverState?.sensor ?? null}
        canConfigureMapping={canEdit}
        onClose={() => setPopoverState(null)}
        onViewDetails={sensor => {
          if (!popoverState) return
          const dev = popoverState.device
          const pLabel = popoverState.port.label
          setPopoverState(null)
          navigate(`/devices/${dev.device_id}/interfaces/${sensor.id}`, {
            state: { from: '/rack-view', portLabel: pLabel },
          })
        }}
        onConfigureMapping={() => {
          if (popoverState) {
            navigate(`/devices/${popoverState.device.device_id}/front-panel`)
          }
          setPopoverState(null)
        }}
      />

      <PatchMatrixModal
        open={patchMatrixOpen}
        onOpenChange={setPatchMatrixOpen}
        devices={devices}
        links={topologyLinks}
        canEdit={canEdit}
        onLinksChanged={() => {
          void getTopologyLinks().then(setTopologyLinks).catch(() => {})
        }}
      />

      {hoveredPatchLink && (
        <div
          className="fixed z-50 pointer-events-none rounded-lg border border-[#334155] bg-[#0A2540]/95 text-[#F6F9FC] px-3 py-1.5 text-[11px] shadow-xl font-mono"
          style={{
            left: hoveredPatchLink.x + 12,
            top: hoveredPatchLink.y + 12,
          }}
        >
          {hoveredPatchLink.link.source_device_name} [{hoveredPatchLink.link.source_port_key}] ↔{' '}
          {hoveredPatchLink.link.target_device_name} [{hoveredPatchLink.link.target_port_key}] •{' '}
          {hoveredPatchLink.link.cable_type.toUpperCase()}
          {hoveredPatchLink.link.link_speed ? ` • ${hoveredPatchLink.link.link_speed}` : ''}
        </div>
      )}

      <Dialog
        open={selectedPatchLink !== null}
        onOpenChange={open => {
          if (!open) setSelectedPatchLink(null)
        }}
      >
        <DialogContent
          title="Patch Connection Details"
          className="max-w-md bg-white dark:bg-[#0A2540] border-[#E3E8EE] dark:border-[#1D3B5E]"
        >
          {selectedPatchLink && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#697386] dark:text-[#ADBDCC]">
                  Link Status
                </span>
                <Badge
                  tone={
                    selectedPatchLink.link_status === 'up'
                      ? 'success'
                      : selectedPatchLink.link_status === 'warning'
                        ? 'warning'
                        : 'danger'
                  }
                  size="sm"
                >
                  {selectedPatchLink.link_status.toUpperCase()}
                </Badge>
              </div>
              <div className="rounded-lg bg-[#F6F9FC] dark:bg-[#061424]/70 p-3 text-xs space-y-1.5 font-mono">
                <div>
                  <span className="text-[#697386]">Source:</span>{' '}
                  <strong>{selectedPatchLink.source_device_name}</strong> [{selectedPatchLink.source_port_key}]
                </div>
                <div>
                  <span className="text-[#697386]">Target:</span>{' '}
                  <strong>{selectedPatchLink.target_device_name}</strong> [{selectedPatchLink.target_port_key}]
                </div>
                <div>
                  <span className="text-[#697386]">Cable:</span>{' '}
                  {selectedPatchLink.cable_type.toUpperCase()}
                  {selectedPatchLink.link_speed ? ` · ${selectedPatchLink.link_speed}` : ''}
                </div>
                <div>
                  <span className="text-[#697386]">Discovery:</span>{' '}
                  {selectedPatchLink.discovery_source.toUpperCase()}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                {canEdit && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      await deleteTopologyLink(selectedPatchLink.id)
                      setSelectedPatchLink(null)
                      void getTopologyLinks().then(setTopologyLinks).catch(() => {})
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5 mr-1 text-[#DF1B41]" />
                    Remove Link
                  </Button>
                )}
                <Button variant="primary" size="sm" onClick={() => setSelectedPatchLink(null)}>
                  Close
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
