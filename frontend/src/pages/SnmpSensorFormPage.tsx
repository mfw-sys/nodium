import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Activity, Cpu, Loader2, Network, Search, Table2 } from 'lucide-react'
import { SnmpCustomTablePanel } from '../components/SnmpCustomTablePanel'
import { Badge, Button, Checkbox, Input, Select, Switch } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import { useToast } from '../components/ToastProvider'
import {
  createDeviceSnmpSensors,
  discoverDeviceSnmpInterfaces,
  getDevices,
  getDeviceSnmpSensors,
  updateSnmpSensor,
} from '../api'
import type {
  SnmpDiscoveredInterface,
  SnmpSensor,
  SnmpSensorCreateItem,
  SnmpSensorType,
} from '../types'

export default function SnmpSensorFormPage() {
  const { id, sensorId } = useParams<{ id: string; sensorId?: string }>()
  const navigate = useNavigate()
  const { showToast } = useToast()

  const deviceId = Number(id)
  const isEdit = Boolean(sensorId)
  const targetSensorId = sensorId ? Number(sensorId) : null
  const backUrl = `/devices/${deviceId}/snmp`

  const [deviceName, setDeviceName] = useState(`Device #${deviceId}`)
  const [editSensor, setEditSensor] = useState<SnmpSensor | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const [sensorType, setSensorType] = useState<SnmpSensorType>('traffic')
  const [pollInterval, setPollInterval] = useState('60')

  const [scanning, setScanning] = useState(false)
  const [interfaces, setInterfaces] = useState<SnmpDiscoveredInterface[]>([])
  const [selectedIfs, setSelectedIfs] = useState<Set<number>>(new Set())
  const [ifSearch, setIfSearch] = useState('')
  const [showUpOnly, setShowUpOnly] = useState(false)
  const [alertOperDown, setAlertOperDown] = useState(true)
  const [utilWarnPct, setUtilWarnPct] = useState('')
  const [utilCritPct, setUtilCritPct] = useState('')

  const [healthName, setHealthName] = useState('System Health')
  const [vendorPreset, setVendorPreset] = useState('auto')
  const [cpuWarn, setCpuWarn] = useState('80')
  const [cpuCrit, setCpuCrit] = useState('95')
  const [memWarn, setMemWarn] = useState('85')
  const [memCrit, setMemCrit] = useState('95')

  const [customName, setCustomName] = useState('')
  const [customOid, setCustomOid] = useState('')
  const [customMode, setCustomMode] = useState<'gauge' | 'counter'>('gauge')
  const [customUnit, setCustomUnit] = useState('')
  const [customMult, setCustomMult] = useState('1')
  const [customDiv, setCustomDiv] = useState('1')
  const [warnHigh, setWarnHigh] = useState('')
  const [critHigh, setCritHigh] = useState('')
  const [warnLow, setWarnLow] = useState('')
  const [critLow, setCritLow] = useState('')

  const [editTrafficName, setEditTrafficName] = useState('')

  useEffect(() => {
    if (!Number.isFinite(deviceId) || deviceId <= 0) {
      setLoadError('Invalid device ID.')
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    Promise.all([
      getDevices(),
      isEdit ? getDeviceSnmpSensors(deviceId) : Promise.resolve([] as SnmpSensor[]),
    ])
      .then(([devices, sensors]) => {
        if (cancelled) return
        const dev = devices.find(d => d.id === deviceId)
        if (dev) setDeviceName(dev.name)

        if (isEdit) {
          const found = sensors.find(s => s.id === targetSensorId)
          if (!found) {
            setLoadError('SNMP sensor not found.')
            return
          }
          setEditSensor(found)
          setSensorType(found.sensor_type)
          setPollInterval(String(found.poll_interval_sec || 60))
          const cfg = found.config || {}
          const thr = found.thresholds || {}
          if (found.sensor_type === 'traffic') {
            setEditTrafficName(found.name)
            setAlertOperDown(thr.alert_on_oper_down !== false)
            setUtilWarnPct(thr.utilization_warn_pct != null ? String(thr.utilization_warn_pct) : '')
            setUtilCritPct(thr.utilization_crit_pct != null ? String(thr.utilization_crit_pct) : '')
          } else if (found.sensor_type === 'system_health') {
            setHealthName(found.name)
            setVendorPreset(String(cfg.vendor_preset || 'auto'))
            setCpuWarn(String(thr.cpu_warn_pct ?? 80))
            setCpuCrit(String(thr.cpu_crit_pct ?? 95))
            setMemWarn(String(thr.mem_warn_pct ?? 85))
            setMemCrit(String(thr.mem_crit_pct ?? 95))
          } else {
            setCustomName(found.name)
            setCustomOid(String(cfg.oid || ''))
            setCustomMode((cfg.oid_mode as 'gauge' | 'counter') || 'gauge')
            setCustomUnit(String(cfg.unit || ''))
            setCustomMult(String(cfg.multiplier ?? 1))
            setCustomDiv(String(cfg.divider ?? 1))
            setWarnHigh(thr.warn_high != null ? String(thr.warn_high) : '')
            setCritHigh(thr.crit_high != null ? String(thr.crit_high) : '')
            setWarnLow(thr.warn_low != null ? String(thr.warn_low) : '')
            setCritLow(thr.crit_low != null ? String(thr.crit_low) : '')
          }
        }
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load SNMP sensor.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [deviceId, isEdit, targetSensorId])

  const filteredInterfaces = useMemo(() => {
    const q = ifSearch.trim().toLowerCase()
    return interfaces.filter(iface => {
      if (showUpOnly && iface.oper_status !== 'up') return false
      if (!q) return true
      return (
        iface.if_descr.toLowerCase().includes(q) ||
        iface.if_name.toLowerCase().includes(q) ||
        iface.if_alias.toLowerCase().includes(q) ||
        String(iface.if_index).includes(q)
      )
    })
  }, [interfaces, ifSearch, showUpOnly])

  const handleScan = async () => {
    setScanning(true)
    try {
      const res = await discoverDeviceSnmpInterfaces(deviceId)
      setInterfaces(res.interfaces)
      setSelectedIfs(new Set())
      showToast(
        'Interfaces Discovered',
        'success',
        `Found ${res.interfaces.length} interface(s) via IF-MIB.`,
      )
    } catch (err) {
      showToast(
        'Interface Scan Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to scan interfaces',
      )
    } finally {
      setScanning(false)
    }
  }

  const toggleIf = (idx: number) => {
    setSelectedIfs(prev => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx)
      else next.add(idx)
      return next
    })
  }

  const numOrUndef = (raw: string): number | undefined => {
    const t = raw.trim()
    if (!t) return undefined
    const n = Number(t)
    return Number.isFinite(n) ? n : undefined
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setSubmitError(null)

    try {
      const interval = Math.max(10, Math.min(3600, Number(pollInterval) || 60))

      if (isEdit && editSensor) {
        if (editSensor.sensor_type === 'traffic') {
          await updateSnmpSensor(editSensor.id, {
            name: editTrafficName.trim() || editSensor.name,
            poll_interval_sec: interval,
            thresholds: {
              ...editSensor.thresholds,
              alert_on_oper_down: alertOperDown,
              utilization_warn_pct: numOrUndef(utilWarnPct),
              utilization_crit_pct: numOrUndef(utilCritPct),
            },
          })
        } else if (editSensor.sensor_type === 'system_health') {
          await updateSnmpSensor(editSensor.id, {
            name: healthName.trim() || 'System Health',
            poll_interval_sec: interval,
            config: { vendor_preset: vendorPreset },
            thresholds: {
              cpu_warn_pct: Number(cpuWarn) || 80,
              cpu_crit_pct: Number(cpuCrit) || 95,
              mem_warn_pct: Number(memWarn) || 85,
              mem_crit_pct: Number(memCrit) || 95,
            },
          })
        } else {
          const div = Number(customDiv) || 1
          if (div === 0) throw new Error('Divider cannot be 0')
          await updateSnmpSensor(editSensor.id, {
            name: customName.trim() || 'Custom OID',
            poll_interval_sec: interval,
            config: {
              oid: customOid.trim(),
              oid_mode: customMode,
              unit: customUnit.trim(),
              multiplier: Number(customMult) || 1,
              divider: div,
            },
            thresholds: {
              warn_high: numOrUndef(warnHigh),
              crit_high: numOrUndef(critHigh),
              warn_low: numOrUndef(warnLow),
              crit_low: numOrUndef(critLow),
            },
          })
        }
        showToast('Sensor Updated', 'success', 'SNMP sensor configuration saved.')
        navigate(backUrl)
        return
      }

      const toCreate: SnmpSensorCreateItem[] = []
      if (sensorType === 'traffic') {
        if (selectedIfs.size === 0) {
          throw new Error('Select at least one interface to monitor')
        }
        const thr = {
          alert_on_oper_down: alertOperDown,
          utilization_warn_pct: numOrUndef(utilWarnPct),
          utilization_crit_pct: numOrUndef(utilCritPct),
        }
        for (const iface of interfaces) {
          if (!selectedIfs.has(iface.if_index)) continue
          const label = iface.if_alias
            ? `${iface.if_name || iface.if_descr} (${iface.if_alias})`
            : iface.if_name || iface.if_descr
          toCreate.push({
            name: `Traffic: ${label}`,
            sensor_type: 'traffic',
            poll_interval_sec: interval,
            config: {
              if_index: iface.if_index,
              if_descr: iface.if_descr,
              if_name: iface.if_name,
              if_alias: iface.if_alias,
              speed_mbps: iface.speed_mbps,
            },
            thresholds: thr,
          })
        }
      } else if (sensorType === 'system_health') {
        toCreate.push({
          name: healthName.trim() || 'System Health',
          sensor_type: 'system_health',
          poll_interval_sec: interval,
          config: { vendor_preset: vendorPreset },
          thresholds: {
            cpu_warn_pct: Number(cpuWarn) || 80,
            cpu_crit_pct: Number(cpuCrit) || 95,
            mem_warn_pct: Number(memWarn) || 85,
            mem_crit_pct: Number(memCrit) || 95,
          },
        })
      } else {
        if (!customName.trim() || !customOid.trim()) {
          throw new Error('Sensor Name and OID are required')
        }
        const div = Number(customDiv) || 1
        if (div === 0) throw new Error('Divider cannot be 0')
        toCreate.push({
          name: customName.trim(),
          sensor_type: 'custom_oid',
          poll_interval_sec: interval,
          config: {
            oid: customOid.trim(),
            oid_mode: customMode,
            unit: customUnit.trim(),
            multiplier: Number(customMult) || 1,
            divider: div,
          },
          thresholds: {
            warn_high: numOrUndef(warnHigh),
            crit_high: numOrUndef(critHigh),
            warn_low: numOrUndef(warnLow),
            crit_low: numOrUndef(critLow),
          },
        })
      }

      await createDeviceSnmpSensors(deviceId, toCreate)
      showToast(
        'SNMP Sensor Added',
        'success',
        `Added ${toCreate.length} SNMP sensor(s) to device.`,
      )
      navigate(backUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save SNMP sensor'
      setSubmitError(msg)
      showToast('Failed to Save Sensor', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Devices', to: '/devices' },
          { label: deviceName, to: `/devices/${deviceId}/icmp` },
          { label: 'SNMP Sensors', to: backUrl },
          { label: isEdit ? `Edit${editSensor ? `: ${editSensor.name}` : ''}` : 'Add Sensor' },
        ]}
        backTo={backUrl}
        backLabel="Back to SNMP Sensors"
        title={isEdit ? `Edit Sensor${editSensor ? `: ${editSensor.name}` : ''}` : 'Add SNMP Sensor'}
        subtitle={
          isEdit
            ? 'Update polling interval, vendor preset, or alert thresholds.'
            : 'Choose an SNMP sensor type and configure monitoring.'
        }
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading SNMP sensor configuration...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(backUrl)}>
            Return to SNMP Sensors
          </Button>
        </div>
      ) : sensorType === 'custom_table' ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-5 md:p-6 shadow-xs space-y-4">
          {!isEdit && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {[
                { key: 'traffic' as const, label: 'SNMP Traffic', desc: 'IF-MIB Interface Discovery', icon: Network },
                { key: 'system_health' as const, label: 'System Health', desc: 'CPU, Memory & Uptime', icon: Cpu },
                { key: 'custom_oid' as const, label: 'Custom OID', desc: 'Gauge or Counter OID', icon: Activity },
                { key: 'custom_table' as const, label: 'SNMP Custom Table', desc: 'Multi-Channel Table Rows', icon: Table2 },
              ].map(tab => {
                const Icon = tab.icon
                const active = sensorType === tab.key
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setSensorType(tab.key)}
                    className={`flex items-start gap-2.5 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      active
                        ? 'border-[#635BFF] bg-[#635BFF]/15 dark:bg-[#635BFF]/14 dark:border-[#635BFF]'
                        : 'border-[#E3E8EE] dark:border-[#1D3B5E] hover:border-[#D1D5DB] dark:hover:border-[#374151]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-[#635BFF]' : 'text-[#30B130]'}`} />
                    <div>
                      <div className="text-xs font-semibold">{tab.label}</div>
                      <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">{tab.desc}</div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
          <SnmpCustomTablePanel
            deviceId={deviceId}
            open={true}
            editSensor={editSensor}
            onCancel={() => navigate(backUrl)}
            onSaved={() => navigate(backUrl)}
          />
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(backUrl)}
          saveLabel={
            isEdit
              ? 'Save Sensor'
              : sensorType === 'traffic'
                ? `Add Selected Sensors (${selectedIfs.size})`
                : 'Add Sensor'
          }
          saving={saving}
          error={submitError}
        >
          <div className="space-y-5">
            {!isEdit && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {[
                  { key: 'traffic' as const, label: 'SNMP Traffic', desc: 'IF-MIB Interface Discovery', icon: Network },
                  { key: 'system_health' as const, label: 'System Health', desc: 'CPU, Memory & Uptime', icon: Cpu },
                  { key: 'custom_oid' as const, label: 'Custom OID', desc: 'Gauge or Counter OID', icon: Activity },
                  { key: 'custom_table' as const, label: 'SNMP Custom Table', desc: 'Multi-Channel Table Rows', icon: Table2 },
                ].map(tab => {
                  const Icon = tab.icon
                  const active = sensorType === tab.key
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setSensorType(tab.key)}
                      className={`flex items-start gap-2.5 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? 'border-[#635BFF] bg-[#635BFF]/15 dark:bg-[#635BFF]/14 dark:border-[#635BFF]'
                          : 'border-[#E3E8EE] dark:border-[#1D3B5E] hover:border-[#D1D5DB] dark:hover:border-[#374151]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-[#635BFF]' : 'text-[#30B130]'}`} />
                      <div>
                        <div className="text-xs font-semibold">{tab.label}</div>
                        <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">{tab.desc}</div>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {sensorType === 'traffic' && (
              <div className="space-y-4">
                {isEdit ? (
                  <Input
                    label="Sensor Name"
                    value={editTrafficName}
                    onChange={e => setEditTrafficName(e.target.value)}
                    className="h-[40px] box-border w-full"
                  />
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={handleScan}
                        disabled={scanning}
                      >
                        {scanning ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                        ) : (
                          <Search className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        {scanning ? 'Scanning Interfaces...' : 'Scan Interfaces'}
                      </Button>
                      <Switch
                        checked={showUpOnly}
                        onCheckedChange={setShowUpOnly}
                        label="Show UP Interfaces Only"
                      />
                    </div>

                    {interfaces.length > 0 && (
                      <div className="space-y-2">
                        <Input
                          label=""
                          placeholder="Filter by interface name, alias, or index..."
                          value={ifSearch}
                          onChange={e => setIfSearch(e.target.value)}
                        />
                        <div className="max-h-72 overflow-y-auto rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E]">
                          <table className="w-full text-xs">
                            <thead className="bg-[#F6F9FC] dark:bg-[#061424] sticky top-0 text-left text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                              <tr>
                                <th className="p-2 w-8"></th>
                                <th className="p-2">Idx</th>
                                <th className="p-2">Interface</th>
                                <th className="p-2">Description (Alias)</th>
                                <th className="p-2">Speed</th>
                                <th className="p-2">Oper</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                              {filteredInterfaces.map(iface => (
                                <tr
                                  key={iface.if_index}
                                  onClick={() => !iface.already_added && toggleIf(iface.if_index)}
                                  className={`hover:bg-[#F9FAFB] dark:hover:bg-[#1F2937]/50 ${
                                    iface.already_added ? 'opacity-50' : 'cursor-pointer'
                                  }`}
                                >
                                  <td className="p-2" onClick={ev => ev.stopPropagation()}>
                                    <Checkbox
                                      checked={iface.already_added || selectedIfs.has(iface.if_index)}
                                      disabled={iface.already_added}
                                      onCheckedChange={() => toggleIf(iface.if_index)}
                                    />
                                  </td>
                                  <td className="p-2 tabular-nums">{iface.if_index}</td>
                                  <td className="p-2 font-medium">
                                    {iface.if_name || iface.if_descr}
                                    {iface.already_added && (
                                      <span className="ml-1.5 text-[10px] text-[#30B130]">(Added)</span>
                                    )}
                                  </td>
                                  <td className="p-2 text-[#425466] dark:text-[#ADBDCC] truncate max-w-[240px]">
                                    {iface.if_alias || '—'}
                                  </td>
                                  <td className="p-2 tabular-nums">
                                    {iface.speed_mbps >= 1000
                                      ? `${(iface.speed_mbps / 1000).toFixed(1)} Gbps`
                                      : iface.speed_mbps > 0
                                        ? `${iface.speed_mbps} Mbps`
                                        : '—'}
                                  </td>
                                  <td className="p-2">
                                    <Badge
                                      tone={iface.oper_status === 'up' ? 'success' : 'danger'}
                                      size="sm"
                                      pill
                                    >
                                      {iface.oper_status.toUpperCase()}
                                    </Badge>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <Input
                    label="Poll Interval (s)"
                    type="number"
                    min={10}
                    max={3600}
                    value={pollInterval}
                    onChange={e => setPollInterval(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Util Warning (%)"
                    type="number"
                    min={1}
                    max={100}
                    placeholder="Optional"
                    value={utilWarnPct}
                    onChange={e => setUtilWarnPct(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Util Critical (%)"
                    type="number"
                    min={1}
                    max={100}
                    placeholder="Optional"
                    value={utilCritPct}
                    onChange={e => setUtilCritPct(e.target.value)}
                    className="h-[40px] box-border"
                  />
                </div>
                <Switch
                  checked={alertOperDown}
                  onCheckedChange={setAlertOperDown}
                  label="Alert when interface operStatus is DOWN"
                />
              </div>
            )}

            {sensorType === 'system_health' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Input
                    label="Sensor Name"
                    value={healthName}
                    onChange={e => setHealthName(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Select
                    label="Vendor Preset"
                    value={vendorPreset}
                    onValueChange={setVendorPreset}
                    options={[
                      { value: 'auto', label: 'Auto-Detect (sysObjectID)' },
                      { value: 'mikrotik', label: 'MikroTik' },
                      { value: 'fortigate', label: 'FortiGate' },
                      { value: 'huawei', label: 'Huawei' },
                      { value: 'cisco', label: 'Cisco' },
                      { value: 'standard', label: 'Standard / Linux HOST-RESOURCES' },
                    ]}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Poll Interval (s)"
                    type="number"
                    min={10}
                    max={3600}
                    value={pollInterval}
                    onChange={e => setPollInterval(e.target.value)}
                    className="h-[40px] box-border"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <Input
                    label="CPU Warn (%)"
                    type="number"
                    value={cpuWarn}
                    onChange={e => setCpuWarn(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="CPU Crit (%)"
                    type="number"
                    value={cpuCrit}
                    onChange={e => setCpuCrit(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Memory Warn (%)"
                    type="number"
                    value={memWarn}
                    onChange={e => setMemWarn(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Memory Crit (%)"
                    type="number"
                    value={memCrit}
                    onChange={e => setMemCrit(e.target.value)}
                    className="h-[40px] box-border"
                  />
                </div>
              </div>
            )}

            {sensorType === 'custom_oid' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="Sensor Name"
                    placeholder="e.g. Active Firewall Sessions"
                    value={customName}
                    onChange={e => setCustomName(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="OID"
                    placeholder="1.3.6.1.4.1.12356.101.4.1.8.0"
                    value={customOid}
                    onChange={e => setCustomOid(e.target.value)}
                    className="font-mono h-[40px] box-border"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div className="sm:col-span-2">
                    <Select
                      label="Value Mode"
                      value={customMode}
                      onValueChange={v => setCustomMode(v as 'gauge' | 'counter')}
                      options={[
                        { value: 'gauge', label: 'Gauge / Absolute' },
                        { value: 'counter', label: 'Counter / Rate per sec' },
                      ]}
                      className="h-[40px] box-border"
                    />
                  </div>
                  <Input
                    label="Unit"
                    placeholder="°C / dBm"
                    value={customUnit}
                    onChange={e => setCustomUnit(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Multiplier"
                    type="number"
                    step="any"
                    value={customMult}
                    onChange={e => setCustomMult(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Divider"
                    type="number"
                    step="any"
                    value={customDiv}
                    onChange={e => setCustomDiv(e.target.value)}
                    className="h-[40px] box-border"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <Input
                    label="Poll Interval (s)"
                    type="number"
                    min={10}
                    max={3600}
                    value={pollInterval}
                    onChange={e => setPollInterval(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Warn High"
                    type="number"
                    step="any"
                    placeholder="Optional"
                    value={warnHigh}
                    onChange={e => setWarnHigh(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Crit High"
                    type="number"
                    step="any"
                    placeholder="Optional"
                    value={critHigh}
                    onChange={e => setCritHigh(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Warn Low"
                    type="number"
                    step="any"
                    placeholder="Optional"
                    value={warnLow}
                    onChange={e => setWarnLow(e.target.value)}
                    className="h-[40px] box-border"
                  />
                  <Input
                    label="Crit Low"
                    type="number"
                    step="any"
                    placeholder="Optional"
                    value={critLow}
                    onChange={e => setCritLow(e.target.value)}
                    className="h-[40px] box-border"
                  />
                </div>
              </div>
            )}
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
