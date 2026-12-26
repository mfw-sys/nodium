import { useCallback, useMemo, useState, type CSSProperties } from 'react'
import { Cable, Check, Loader2, Plus, Radio, Trash2 } from 'lucide-react'
import { Badge, Button, Dialog, DialogContent, Input, Select } from './arc'
import { useToast } from './ToastProvider'
import { resolveChassisDefinition } from '../data/chassisCatalog'
import {
  createTopologyLink,
  deleteTopologyLink,
  discoverTopologyNeighbors,
} from '../api'
import type {
  CableType,
  PortLink,
  RackViewDeviceItem,
  TopologyNeighborCandidate,
} from '../types'

interface PatchMatrixModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  devices: RackViewDeviceItem[]
  links: PortLink[]
  canEdit: boolean
  onLinksChanged: () => void
}

const CABLE_TYPE_OPTIONS: { value: CableType; label: string }[] = [
  { value: 'fiber_sm', label: 'Fiber SM (Single-Mode)' },
  { value: 'fiber_mm', label: 'Fiber MM (Multi-Mode)' },
  { value: 'dac', label: 'DAC Twinax' },
  { value: 'cat6a', label: 'Cat6A Copper' },
  { value: 'wireless', label: 'Wireless PtP' },
  { value: 'virtual', label: 'Virtual / LAG' },
]

export function PatchMatrixModal({
  open,
  onOpenChange,
  devices,
  links,
  canEdit,
  onLinksChanged,
}: PatchMatrixModalProps) {
  const { showToast } = useToast()
  const [srcDevId, setSrcDevId] = useState<string>(() =>
    devices[0] ? String(devices[0].device_id) : '',
  )
  const [srcPort, setSrcPort] = useState<string>('')
  const [tgtDevId, setTgtDevId] = useState<string>(() =>
    devices[1] ? String(devices[1].device_id) : devices[0] ? String(devices[0].device_id) : '',
  )
  const [tgtPort, setTgtPort] = useState<string>('')
  const [cableType, setCableType] = useState<CableType>('fiber_sm')
  const [linkSpeed, setLinkSpeed] = useState<string>('10G')
  const [submitting, setSubmitting] = useState(false)

  const [discovering, setDiscovering] = useState(false)
  const [candidates, setCandidates] = useState<TopologyNeighborCandidate[]>([])
  const [approvingIdx, setApprovingIdx] = useState<number | null>(null)

  const getDevicePorts = useCallback(
    (deviceIdStr: string): { value: string; label: string }[] => {
      const dev = devices.find(d => String(d.device_id) === deviceIdStr)
      if (!dev) return []
      const spec = resolveChassisDefinition(
        dev.chassis_config.vendor,
        dev.chassis_config.model,
        dev.chassis_config.custom_rj45_count,
        dev.chassis_config.custom_sfp_count,
        dev.chassis_config.slot_modules,
      )
      const seen = new Set<string>()
      const opts: { value: string; label: string }[] = []
      const sensorById = new Map(dev.traffic_sensors.map(s => [s.id, s]))
      const portMappings = dev.chassis_config.port_mappings || {}
      for (const p of spec.ports) {
        if (!seen.has(p.id)) {
          seen.add(p.id)
          const mappedSid = portMappings[p.id]
          const mappedSensor = mappedSid != null ? sensorById.get(mappedSid) : undefined
          const aliasText = mappedSensor?.if_alias ? ` — ${mappedSensor.if_alias}` : ''
          opts.push({ value: p.id, label: `${p.label}${aliasText} (${p.speedLabel})` })
        }
      }
      for (const s of dev.traffic_sensors) {
        if (!seen.has(s.name)) {
          seen.add(s.name)
          const aliasText = s.if_alias ? ` — ${s.if_alias}` : ''
          opts.push({ value: s.name, label: `${s.name}${aliasText}` })
        }
      }
      return opts
    },
    [devices],
  )

  const srcPortOptions = useMemo(() => getDevicePorts(srcDevId), [getDevicePorts, srcDevId])
  const tgtPortOptions = useMemo(() => getDevicePorts(tgtDevId), [getDevicePorts, tgtDevId])

  const effectiveSrcPort = srcPort || srcPortOptions[0]?.value || ''
  const effectiveTgtPort = tgtPort || tgtPortOptions[0]?.value || ''

  const handleCreate = async () => {
    if (!srcDevId || !tgtDevId || !effectiveSrcPort || !effectiveTgtPort) {
      showToast('Validation Error', 'error', 'Please select both source and target devices and ports.')
      return
    }
    setSubmitting(true)
    try {
      await createTopologyLink({
        source_device_id: Number(srcDevId),
        source_port_key: effectiveSrcPort,
        target_device_id: Number(tgtDevId),
        target_port_key: effectiveTgtPort,
        cable_type: cableType,
        link_speed: linkSpeed.trim(),
        discovery_source: 'manual',
      })
      showToast('Patch Link Added', 'success', 'Connection added to the patch cable matrix.')
      onLinksChanged()
    } catch (err) {
      showToast(
        'Failed to Create Link',
        'error',
        err instanceof Error ? err.message : 'Unable to create patch link',
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (linkId: number) => {
    try {
      await deleteTopologyLink(linkId)
      showToast('Patch Link Removed', 'neutral', 'Connection removed from patch matrix.')
      onLinksChanged()
    } catch (err) {
      showToast(
        'Failed to Remove Link',
        'error',
        err instanceof Error ? err.message : 'Unable to delete patch link',
      )
    }
  }

  const handleDiscover = async () => {
    setDiscovering(true)
    try {
      const devIds = devices.map(d => d.device_id)
      const res = await discoverTopologyNeighbors(devIds.length > 0 ? devIds : undefined, false)
      setCandidates(res.candidates)
      showToast(
        'LLDP/CDP Scan Complete',
        'success',
        `Scanned ${res.scanned_devices} device(s), found ${res.candidates.length} neighbor(s).`,
      )
    } catch (err) {
      showToast(
        'Discovery Failed',
        'error',
        err instanceof Error ? err.message : 'LLDP/CDP discovery failed',
      )
    } finally {
      setDiscovering(false)
    }
  }

  const handleApproveCandidate = async (c: TopologyNeighborCandidate, idx: number) => {
    if (!c.target_device_id) return
    setApprovingIdx(idx)
    try {
      await createTopologyLink({
        source_device_id: c.source_device_id,
        source_port_key: c.source_port_key,
        target_device_id: c.target_device_id,
        target_port_key: c.target_port_key,
        cable_type: 'fiber_sm',
        link_speed: '',
        discovery_source: c.discovery_source,
      })
      setCandidates(prev =>
        prev.map((item, i) => (i === idx ? { ...item, already_linked: true, can_link: false } : item)),
      )
      showToast('Neighbor Linked', 'success', `${c.source_device_name} ↔ ${c.target_device_name}`)
      onLinksChanged()
    } catch (err) {
      showToast(
        'Link Conflict',
        'error',
        err instanceof Error ? err.message : 'Unable to approve neighbor link',
      )
    } finally {
      setApprovingIdx(null)
    }
  }

  const deviceOptions = useMemo(
    () => devices.map(d => ({ value: String(d.device_id), label: `${d.name} (${d.ip_address})` })),
    [devices],
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Patch Cable Matrix & LLDP/CDP Discovery"
        style={{ '--dialog-max-width': '780px' } as CSSProperties}
        className="w-full max-w-[calc(100vw-24px)] md:max-w-3xl max-h-[88vh] overflow-y-auto bg-white dark:bg-[#0A2540] border-[#E3E8EE] dark:border-[#1D3B5E]"
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E3E8EE] dark:border-[#1D3B5E] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#635BFF]/10 text-[#635BFF] flex items-center justify-center">
                <Cable className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Patch Cable Matrix &amp; LLDP/CDP Discovery
                </h2>
                <p className="text-xs text-[#697386] dark:text-[#ADBDCC]">
                  Manage physical &amp; logical L2/L3 links between chassis ports.
                </p>
              </div>
            </div>
            {canEdit && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleDiscover()}
                disabled={discovering}
              >
                {discovering ? (
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                ) : (
                  <Radio className="w-3.5 h-3.5 mr-1.5 text-[#635BFF]" />
                )}
                Run LLDP/CDP Discovery
              </Button>
            )}
          </div>

          {/* Manual Link Builder */}
          {canEdit && (
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/70 p-4 space-y-3">
              <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                Add Manual Patch Connection
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Row 1: Source Device | Source Port */}
                <div className="min-w-0">
                  <Select
                    label="Source Device"
                    placeholder="Select device..."
                    value={srcDevId}
                    onValueChange={val => {
                      setSrcDevId(val)
                      setSrcPort('')
                    }}
                    className="w-full min-w-0 h-[40px] px-3 text-[13.5px]"
                    options={deviceOptions}
                  />
                </div>
                <div className="min-w-0">
                  <Select
                    label="Source Port"
                    placeholder="Select port..."
                    value={effectiveSrcPort}
                    onValueChange={setSrcPort}
                    className="w-full min-w-0 h-[40px] px-3 text-[13.5px]"
                    options={srcPortOptions}
                  />
                </div>

                {/* Row 2: Target Device | Target Port */}
                <div className="min-w-0">
                  <Select
                    label="Target Device"
                    placeholder="Select device..."
                    value={tgtDevId}
                    onValueChange={val => {
                      setTgtDevId(val)
                      setTgtPort('')
                    }}
                    className="w-full min-w-0 h-[40px] px-3 text-[13.5px]"
                    options={deviceOptions}
                  />
                </div>
                <div className="min-w-0">
                  <Select
                    label="Target Port"
                    placeholder="Select port..."
                    value={effectiveTgtPort}
                    onValueChange={setTgtPort}
                    className="w-full min-w-0 h-[40px] px-3 text-[13.5px]"
                    options={tgtPortOptions}
                  />
                </div>

                {/* Row 3: Cable Type | Speed */}
                <div className="min-w-0">
                  <Select
                    label="Cable Type"
                    value={cableType}
                    onValueChange={v => setCableType(v as CableType)}
                    className="w-full min-w-0 h-[40px] px-3 text-[13.5px]"
                    options={CABLE_TYPE_OPTIONS}
                  />
                </div>
                <div className="min-w-0">
                  <Input
                    label="Speed"
                    value={linkSpeed}
                    onChange={e => setLinkSpeed(e.target.value)}
                    placeholder="10G"
                    className="h-[40px] text-[13.5px]"
                  />
                </div>

                {/* Row 4: Full-width Submit Row */}
                <div className="sm:col-span-2 flex justify-end pt-1">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleCreate()}
                    disabled={submitting}
                    className="h-[40px] px-5 rounded-[8px] whitespace-nowrap bg-[#635BFF] hover:bg-[#7A73FF] text-white font-semibold"
                  >
                    <Plus className="w-4 h-4 mr-1.5" />
                    Add Link
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* LLDP/CDP Discovery Candidates */}
          {candidates.length > 0 && (
            <div className="rounded-xl border border-[#635BFF]/30 bg-[#635BFF]/5 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                  Discovered LLDP/CDP Neighbors ({candidates.length})
                </span>
                <Button variant="ghost" size="sm" onClick={() => setCandidates([])}>
                  Dismiss
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] text-[#697386] dark:text-[#ADBDCC]">
                      <th className="py-1.5 pr-3">Local Device &amp; Port</th>
                      <th className="py-1.5 pr-3">Neighbor</th>
                      <th className="py-1.5 pr-3">Remote Port</th>
                      <th className="py-1.5 pr-3">Protocol</th>
                      <th className="py-1.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3E8EE]/60 dark:divide-[#1D3B5E]/60">
                    {candidates.map((c, idx) => (
                      <tr key={`${c.source_device_id}-${c.source_port_key}-${idx}`}>
                        <td className="py-2 pr-3 font-medium">
                          {c.source_device_name}{' '}
                          <span className="font-mono text-[#635BFF]">[{c.source_port_key}]</span>
                        </td>
                        <td className="py-2 pr-3">
                          {c.target_device_name || c.remote_sys_name}{' '}
                          {c.remote_mgmt_ip && (
                            <span className="font-mono text-[11px] text-[#697386]">
                              ({c.remote_mgmt_ip})
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 font-mono">{c.target_port_key}</td>
                        <td className="py-2 pr-3">
                          <Badge tone="neutral" size="sm">
                            {c.discovery_source.toUpperCase()}
                          </Badge>
                        </td>
                        <td className="py-2 text-right">
                          {c.already_linked ? (
                            <Badge tone="success" size="sm">
                              Linked
                            </Badge>
                          ) : c.can_link ? (
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={approvingIdx === idx}
                              onClick={() => void handleApproveCandidate(c, idx)}
                            >
                              <Check className="w-3 h-3 mr-1" />
                              Approve &amp; Link
                            </Button>
                          ) : (
                            <span className="text-[11px] text-[#697386]">Unmanaged Device</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Active Patch Links Table */}
          <div className="mt-6 space-y-2">
            <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
              Active Connections ({links.length})
            </div>
            {links.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] py-8 text-center text-xs text-[#697386]">
                No patch connections configured yet. Add a manual link or run LLDP/CDP discovery.
              </div>
            ) : (
              <div className="w-full overflow-x-auto rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E]">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F6F9FC] dark:bg-[#061424]/70 text-[#697386] dark:text-[#ADBDCC]">
                    <tr>
                      <th className="py-2 px-3">Source</th>
                      <th className="py-2 px-3">Target</th>
                      <th className="py-2 px-3">Media / Speed</th>
                      <th className="py-2 px-3">Source</th>
                      <th className="py-2 px-3">Status</th>
                      {canEdit && <th className="py-2 px-3 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                    {links.map(lk => (
                      <tr key={lk.id}>
                        <td className="py-2 px-3 font-medium">
                          {lk.source_device_name}{' '}
                          <span className="font-mono text-[#635BFF]">[{lk.source_port_key}]</span>
                        </td>
                        <td className="py-2 px-3 font-medium">
                          {lk.target_device_name}{' '}
                          <span className="font-mono text-[#635BFF]">[{lk.target_port_key}]</span>
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {lk.cable_type.toUpperCase()}
                          {lk.link_speed ? ` · ${lk.link_speed}` : ''}
                        </td>
                        <td className="py-2 px-3 uppercase text-[11px] text-[#697386]">
                          {lk.discovery_source}
                        </td>
                        <td className="py-2 px-3">
                          <Badge
                            tone={
                              lk.link_status === 'up'
                                ? 'success'
                                : lk.link_status === 'warning'
                                  ? 'warning'
                                  : 'danger'
                            }
                            size="sm"
                          >
                            {lk.link_status.toUpperCase()}
                          </Badge>
                        </td>
                        {canEdit && (
                          <td className="py-2 px-3 text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleDelete(lk.id)}
                              title="Delete patch link"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-[#DF1B41]" />
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
