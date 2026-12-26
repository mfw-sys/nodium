import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BarChart3,
  GitBranch,
  Layers,
  Loader2,
  Network,
  Plus,
  Radar,
  Table2,
} from 'lucide-react'
import { Badge, Button, SearchField } from './arc'
import { formatBps } from './SnmpHistoryChart'
import { useToast } from './ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { getDeviceVlans, monitorVlanTraffic, scanDeviceVlans } from '../api'
import { subscribeSseEvent } from '../useSSE'
import { getVlanColor } from '../utils/vlanColors'
import type {
  DeviceVlanItem,
  DeviceVlansResponse,
  SnmpSseUpdate,
  VlanTrafficSensorBrief,
  VlanUpdateSseEvent,
} from '../types'

interface VlanTabPanelProps {
  deviceId: number
  deviceName: string
  groupPath?: string
  open: boolean
  hasChassisConfig: boolean
  onHighlightVlanOnPanel?: (vlanId: number) => void
  onVlansLoaded?: (count: number) => void
}

function sourceMibLabel(src: string): string {
  if (src === 'q-bridge') return '802.1Q'
  if (src === 'cisco-vtp') return 'Cisco VTP'
  if (src === 'mixed') return 'Mixed MIB'
  return 'L2VLAN'
}

function vlanStatusBadge(status: string) {
  if (status === 'up') return <Badge color="teal" size="sm" pill>UP</Badge>
  if (status === 'down') return <Badge tone="danger" size="sm" pill>DOWN</Badge>
  return <Badge tone="neutral" size="sm" pill>L2</Badge>
}

export default function VlanTabPanel({
  deviceId,
  deviceName,
  open,
  hasChassisConfig,
  onHighlightVlanOnPanel,
  onVlansLoaded,
}: VlanTabPanelProps) {
  const { hasPermission } = useAuth()
  const { settings } = useSettings()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const canEdit = hasPermission('device.actions')

  const [data, setData] = useState<DeviceVlansResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [monitoringIfIdx, setMonitoringIfIdx] = useState<number | null>(null)
  const [viewMode, setViewMode] = useState<'table' | 'tree'>('table')
  const [search, setSearch] = useState('')

  const loadVlans = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getDeviceVlans(deviceId)
      setData(res)
      onVlansLoaded?.(res.vlans.length)
    } catch (err) {
      showToast(
        'Failed to Load VLANs',
        'error',
        err instanceof Error ? err.message : 'Unable to fetch VLAN data',
      )
    } finally {
      setLoading(false)
    }
  }, [deviceId, onVlansLoaded, showToast])

  useEffect(() => {
    if (open) {
      void loadVlans()
    }
  }, [open, loadVlans])

  // Live SSE sync for vlan_update and snmp_update via shared EventSource hub
  useEffect(() => {
    if (!open) return

    const unsubVlan = subscribeSseEvent('vlan_update', rawData => {
      try {
        const parsed = JSON.parse(rawData) as VlanUpdateSseEvent
        if (parsed.device_id === deviceId) {
          void loadVlans()
        }
      } catch {
        // ignore malformed SSE
      }
    })

    const unsubSnmp = subscribeSseEvent('snmp_update', rawData => {
      try {
        const upd = JSON.parse(rawData) as SnmpSseUpdate
        if (upd.device_id !== deviceId) return
        setData(prev => {
          if (!prev) return prev
          const patchSensor = (ts: VlanTrafficSensorBrief | null): VlanTrafficSensorBrief | null => {
            if (!ts || ts.id !== upd.sensor_id) return ts
            return {
              ...ts,
              last_status: upd.last_status,
              in_bps: typeof upd.last_value?.in_bps === 'number' ? upd.last_value.in_bps : ts.in_bps,
              out_bps: typeof upd.last_value?.out_bps === 'number' ? upd.last_value.out_bps : ts.out_bps,
              last_polled_at: upd.last_polled_at,
            }
          }
          return {
            ...prev,
            vlans: prev.vlans.map(v => ({ ...v, traffic_sensor: patchSensor(v.traffic_sensor) })),
            port_tree: prev.port_tree.map(node => ({
              ...node,
              vlans: node.vlans.map(pv => ({ ...pv, traffic_sensor: patchSensor(pv.traffic_sensor) })),
            })),
          }
        })
      } catch {
        // ignore
      }
    })

    return () => {
      unsubVlan()
      unsubSnmp()
    }
  }, [open, deviceId, loadVlans])

  const handleScanNow = async () => {
    if (!canEdit) return
    setScanning(true)
    try {
      const res = await scanDeviceVlans(deviceId)
      setData(res)
      onVlansLoaded?.(res.vlans.length)
      showToast(
        'VLAN Scan Complete',
        'success',
        `Discovered ${res.vlans.length} VLAN(s) on ${deviceName}.`,
      )
    } catch (err) {
      showToast(
        'VLAN Scan Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to scan VLANs via SNMP',
      )
    } finally {
      setScanning(false)
    }
  }

  const handleMonitorTraffic = async (vlanIfIndex: number, label: string) => {
    if (!canEdit) return
    setMonitoringIfIdx(vlanIfIndex)
    try {
      await monitorVlanTraffic(deviceId, vlanIfIndex)
      await loadVlans()
      showToast(
        'Traffic Monitor Added',
        'success',
        `Started SNMP Traffic monitoring for "${label}".`,
      )
    } catch (err) {
      showToast(
        'Failed to Monitor Traffic',
        'error',
        err instanceof Error ? err.message : 'Unable to create traffic sensor',
      )
    } finally {
      setMonitoringIfIdx(null)
    }
  }

  const vlans = useMemo(() => data?.vlans ?? [], [data])
  const portTree = useMemo(() => data?.port_tree ?? [], [data])

  const { trunkCount, accessCount } = useMemo(() => {
    let trunk = 0
    let access = 0
    for (const v of vlans) {
      for (const m of v.members) {
        if (m.tagging_mode === 'tagged') trunk += 1
        else access += 1
      }
    }
    return { trunkCount: trunk, accessCount: access }
  }, [vlans])

  const q = search.trim().toLowerCase()

  const filteredVlans = useMemo(() => {
    if (!q) return vlans
    return vlans.filter(v => {
      const hay = [
        String(v.vlan_id),
        `vlan ${v.vlan_id}`,
        v.vlan_name,
        v.vlan_if_name || '',
        ...v.subnets,
        ...v.members.map(m => `${m.member_if_name} ${m.physical_port_id || ''}`),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [vlans, q])

  const filteredTree = useMemo(() => {
    if (!q) return portTree
    return portTree
      .map(node => {
        const portMatch = `${node.member_if_name} ${node.physical_port_id || ''}`.toLowerCase().includes(q)
        if (portMatch) return node
        const matchingVlans = node.vlans.filter(v => {
          const hay = [String(v.vlan_id), `vlan ${v.vlan_id}`, v.vlan_name, v.vlan_if_name || '', ...v.subnets]
            .join(' ')
            .toLowerCase()
          return hay.includes(q)
        })
        if (matchingVlans.length === 0) return null
        return { ...node, vlans: matchingVlans }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
  }, [portTree, q])

  const openSensorDetail = (v: Pick<DeviceVlanItem, 'vlan_id' | 'vlan_name' | 'vlan_if_index' | 'vlan_if_name' | 'traffic_sensor'>) => {
    if (!v.traffic_sensor) return
    navigate(`/devices/${deviceId}/interfaces/${v.traffic_sensor.id}`, {
      state: {
        from: `/devices/${deviceId}/vlans`,
        portLabel: `VLAN ${v.vlan_id}${v.vlan_name ? ` (${v.vlan_name})` : ''}`,
      },
    })
  }

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
            <Network className="w-4 h-4 text-[#30B130]" />
            <span>{vlans.length} VLANs</span>
          </div>
          <span className="text-[#9CA3AF]">•</span>
          <span className="text-[#425466] dark:text-[#ADBDCC] tabular-nums">
            {trunkCount} Trunk · {accessCount} Access assignments
          </span>
          <span className="text-[#9CA3AF]">•</span>
          <span className="text-[#425466] dark:text-[#ADBDCC] tabular-nums">
            Last scanned:{' '}
            {data?.last_discovered_at
              ? new Date(data.last_discovered_at).toLocaleString('en-US', {
                  timeZone: settings.timezone,
                  hour12: settings.time_format === '12h',
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : 'Never'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                viewMode === 'table'
                  ? 'bg-[#635BFF] text-white font-semibold'
                  : 'text-[#425466] dark:text-[#ADBDCC] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              VLAN Table
            </button>
            <button
              type="button"
              onClick={() => setViewMode('tree')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                viewMode === 'tree'
                  ? 'bg-[#635BFF] text-white font-semibold'
                  : 'text-[#425466] dark:text-[#ADBDCC] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Port-to-VLAN Tree
            </button>
          </div>

          {canEdit && (
            <Button
              variant="primary"
              size="sm"
              onClick={handleScanNow}
              disabled={scanning}
            >
              <Radar className={`w-3.5 h-3.5 mr-1.5 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? 'Scanning...' : 'Scan VLANs Now'}
            </Button>
          )}
        </div>
      </div>

      {/* Search Bar */}
      <div className="max-w-md">
        <SearchField
          label=""
          placeholder="Filter by VLAN ID, name, subnet, or port..."
          value={search}
          onValueChange={setSearch}
        />
      </div>

      {/* Body */}
      {loading && !data ? (
        <div className="py-12 flex items-center justify-center text-xs text-[#6B7280] gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading VLAN topology...
        </div>
      ) : vlans.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] p-8 text-center space-y-2">
          <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
            No VLANs Discovered Yet
          </div>
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC] max-w-md mx-auto">
            Click <strong>Scan VLANs Now</strong> to query IF-MIB, IP-MIB, Q-BRIDGE-MIB, and Cisco VTP/VM tables on this device.
          </p>
        </div>
      ) : viewMode === 'table' ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden bg-white dark:bg-[#0A2540]">
          <div className="overflow-x-auto max-h-[380px]">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-[#F6F9FC] dark:bg-[#061424] border-b border-[#E3E8EE] dark:border-[#1D3B5E] text-[11px] uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">VLAN ID</th>
                  <th className="py-2.5 px-3 font-semibold">Name / Interface</th>
                  <th className="py-2.5 px-3 font-semibold">Subnet / IP</th>
                  <th className="py-2.5 px-3 font-semibold">Member Ports</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Traffic &amp; Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                {filteredVlans.map(v => {
                  const color = getVlanColor(v.vlan_id)
                  const showIfSub = v.vlan_if_name && v.vlan_if_name !== v.vlan_name
                  return (
                    <tr
                      key={`${v.vlan_id}-${v.vlan_if_index ?? 'l2'}`}
                      className="hover:bg-[#F9FAFB] dark:hover:bg-[#1F2937]/40 transition-colors"
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-bold tabular-nums ${color.badgeClass}`}
                        >
                          <span className="w-2 h-2 rounded-full shrink-0" style={color.dotStyle} />
                          VLAN {v.vlan_id}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            {v.vlan_name || `VLAN ${v.vlan_id}`}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#EFF3F7] dark:bg-[#112B4A] text-[10px] font-medium text-[#425466] dark:text-[#ADBDCC]">
                            {sourceMibLabel(v.source_mib)}
                          </span>
                        </div>
                        {showIfSub && (
                          <div className="text-[11px] font-mono text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                            {v.vlan_if_name}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {v.subnets.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {v.subnets.map(cidr => (
                              <span
                                key={cidr}
                                className="px-1.5 py-0.5 rounded bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] font-mono text-[11px] text-[#111827] dark:text-[#E5E7EB] tabular-nums"
                              >
                                {cidr}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[#9CA3AF]">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {v.members.length > 0 ? (
                          <div className="flex flex-wrap gap-1 max-w-[260px]">
                            {v.members.map(m => (
                              <span
                                key={`${m.member_if_index}-${m.tagging_mode}`}
                                title={`${m.member_if_name} — ${m.tagging_mode === 'tagged' ? 'Tagged (Trunk)' : 'Untagged (Access)'}`}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                  m.tagging_mode === 'tagged'
                                    ? 'bg-[#30B130]/10 text-[#30B130] dark:text-[#2DD4BF] border-[#30B130]/30'
                                    : 'bg-[#EFF3F7] dark:bg-[#112B4A] text-[#0A2540] dark:text-[#F6F9FC] border-[#D1D5DB] dark:border-[#374151] border-dashed'
                                }`}
                              >
                                <span>{m.member_if_name}</span>
                                <span className="font-bold">
                                  [{m.tagging_mode === 'tagged' ? 'T' : 'U'}]
                                </span>
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[#9CA3AF]">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {vlanStatusBadge(v.oper_status)}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {v.traffic_sensor ? (
                            <>
                              <span className="text-[11px] font-mono tabular-nums text-[#0A2540] dark:text-[#F6F9FC] mr-1">
                                <span className="text-[#30B130]">{formatBps(v.traffic_sensor.in_bps)}</span>
                                {' / '}
                                <span className="text-[#635BFF]">{formatBps(v.traffic_sensor.out_bps)}</span>
                              </span>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openSensorDetail(v)}
                                title="View Interface Utilization & 1H–30D Chart"
                              >
                                <BarChart3 className="w-3.5 h-3.5 mr-1" />
                                View Details
                              </Button>
                            </>
                          ) : v.vlan_if_index != null && canEdit ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() =>
                                handleMonitorTraffic(
                                  v.vlan_if_index!,
                                  v.vlan_if_name || v.vlan_name || `VLAN ${v.vlan_id}`,
                                )
                              }
                              disabled={monitoringIfIdx === v.vlan_if_index}
                            >
                              <Plus className="w-3.5 h-3.5 mr-1" />
                              {monitoringIfIdx === v.vlan_if_index ? 'Adding...' : 'Monitor Traffic'}
                            </Button>
                          ) : null}

                          {hasChassisConfig && onHighlightVlanOnPanel && v.members.length > 0 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onHighlightVlanOnPanel(v.vlan_id)}
                              title="Highlight on Front Panel"
                            >
                              <Layers className="w-3.5 h-3.5 text-[#30B130]" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
                {filteredVlans.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-xs text-[#6B7280]">
                      No VLANs match "{search}".
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Mode 2: Port-to-VLAN Hierarchy Tree */
        <div className="space-y-3 max-h-[400px] overflow-y-auto pr-1">
          {filteredTree.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] p-8 text-center text-xs text-[#6B7280]">
              No physical port VLAN bindings match "{search}".
            </div>
          ) : (
            filteredTree.map(node => (
              <div
                key={node.member_if_index}
                className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                      {node.member_if_name}
                    </span>
                    {node.oper_status === 'up' ? (
                      <Badge color="teal" size="sm" pill>UP</Badge>
                    ) : node.oper_status === 'down' ? (
                      <Badge tone="danger" size="sm" pill>DOWN</Badge>
                    ) : (
                      <Badge tone="neutral" size="sm" pill>UNKNOWN</Badge>
                    )}
                    <span className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                      {node.vlans.length} VLAN{node.vlans.length !== 1 ? 's' : ''}
                    </span>
                  </div>
                </div>

                {/* Tree Connector Lines */}
                <div className="ml-2.5 pl-4 border-l-2 border-[#E3E8EE] dark:border-[#1D3B5E] space-y-2">
                  {node.vlans.map(pv => {
                    const color = getVlanColor(pv.vlan_id)
                    return (
                      <div
                        key={`${node.member_if_index}-${pv.vlan_id}`}
                        className="relative flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-3 py-2"
                      >
                        <span
                          aria-hidden
                          className="absolute -left-4 top-1/2 w-3.5 h-px bg-[#E5E7EB] dark:bg-[#374151]"
                        />
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-bold tabular-nums ${color.badgeClass}`}
                          >
                            <span className="w-2 h-2 rounded-full shrink-0" style={color.dotStyle} />
                            VLAN {pv.vlan_id}
                          </span>
                          <span className="text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] truncate">
                            {pv.vlan_name || `VLAN ${pv.vlan_id}`}
                          </span>
                          <Badge
                            color={pv.tagging_mode === 'tagged' ? 'teal' : undefined}
                            tone={pv.tagging_mode === 'tagged' ? undefined : 'neutral'}
                            size="sm"
                          >
                            {pv.tagging_mode === 'tagged' ? 'Tagged (Trunk)' : 'Untagged (Access)'}
                          </Badge>
                          {pv.subnets.map(cidr => (
                            <span
                              key={cidr}
                              className="px-1.5 py-0.5 rounded bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] font-mono text-[10px] text-[#0A2540] dark:text-[#F6F9FC] tabular-nums"
                            >
                              {cidr}
                            </span>
                          ))}
                          {vlanStatusBadge(pv.oper_status)}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {pv.traffic_sensor ? (
                            <>
                              <span className="text-[11px] font-mono tabular-nums text-[#0A2540] dark:text-[#F6F9FC]">
                                <span className="text-[#30B130]">{formatBps(pv.traffic_sensor.in_bps)}</span>
                                {' / '}
                                <span className="text-[#635BFF]">{formatBps(pv.traffic_sensor.out_bps)}</span>
                              </span>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openSensorDetail(pv)}
                              >
                                <BarChart3 className="w-3.5 h-3.5 mr-1" />
                                View Details
                              </Button>
                            </>
                          ) : pv.vlan_if_index != null && canEdit ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() =>
                                handleMonitorTraffic(
                                  pv.vlan_if_index!,
                                  pv.vlan_if_name || pv.vlan_name || `VLAN ${pv.vlan_id}`,
                                )
                              }
                              disabled={monitoringIfIdx === pv.vlan_if_index}
                            >
                              <Plus className="w-3.5 h-3.5 mr-1" />
                              {monitoringIfIdx === pv.vlan_if_index ? 'Adding...' : 'Monitor Traffic'}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
