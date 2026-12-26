import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Checkbox, Dialog, DialogContent, Switch } from './arc'
import CustomTableHistoryChart from './CustomTableHistoryChart'
import SnmpHistoryChart, { formatBps, formatUptimeSec } from './SnmpHistoryChart'
import { useToast } from './ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import {
  deleteSnmpSensor,
  getCustomTableChannelsHistory,
  getDeviceSnmpConfig,
  getDeviceSnmpSensorsWithMeta,
  getSnmpSensorHistory,
  pollSnmpSensorNow,
  testDeviceSnmp,
  triggerDeviceSnmpAutoDiscoverNow,
  updateDeviceSnmpAutoDiscovery,
  updateSnmpSensor,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type {
  CustomTableChannelsHistoryResponse,
  DeviceSnmpConfigResponse,
  HistoryRange,
  SnmpDiscoverySseEvent,
  SnmpHistoryResponse,
  SnmpSensor,
  SnmpSseUpdate,
} from '../types'

const RANGE_OPTIONS: { value: HistoryRange; label: string }[] = [
  { value: '1h', label: '1H' },
  { value: '6h', label: '6H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
]

interface SnmpSensorsTabProps {
  deviceId: number
  open: boolean
  initialSensorId?: number | null
  onSensorsLoaded?: (count: number) => void
  onSnmpChanged?: () => void
}

function sensorStatusBadge(status: SnmpSensor['last_status']) {
  if (status === 'up') return <Badge color="teal" size="sm" pill>UP</Badge>
  if (status === 'warning') return <Badge tone="warning" size="sm" pill>WARNING</Badge>
  if (status === 'down') return <Badge tone="danger" size="sm" pill>DOWN</Badge>
  if (status === 'paused') return <Badge tone="neutral" size="sm" pill>PAUSED</Badge>
  return <Badge tone="neutral" size="sm" pill>UNKNOWN</Badge>
}

function formatLiveValue(sensor: SnmpSensor): string {
  const v = sensor.last_value
  if (!v) return sensor.last_error ? sensor.last_error : 'Awaiting first poll'
  if (sensor.sensor_type === 'traffic') {
    const inBps = typeof v.in_bps === 'number' ? v.in_bps : null
    const outBps = typeof v.out_bps === 'number' ? v.out_bps : null
    return `In: ${formatBps(inBps)} · Out: ${formatBps(outBps)}`
  }
  if (sensor.sensor_type === 'system_health') {
    const cpu = typeof v.cpu_pct === 'number' ? `${v.cpu_pct.toFixed(1)}%` : '—'
    const mem = typeof v.mem_pct === 'number' ? `${v.mem_pct.toFixed(1)}%` : '—'
    const up = formatUptimeSec(typeof v.uptime_sec === 'number' ? v.uptime_sec : null)
    return `CPU: ${cpu} · RAM: ${mem} · Uptime: ${up}`
  }
  if (sensor.sensor_type === 'custom_table') {
    const chs = Array.isArray(v.channels)
      ? (v.channels as {
          name?: string
          value?: unknown
          display_value?: string
          raw_value?: string
          unit?: string
          mode?: string
          status?: string
        }[])
      : []
    if (chs.length === 0) return sensor.last_error || 'Awaiting first poll'
    const parts = chs.slice(0, 3).map(c => {
      const disp = c.display_value
        ? c.display_value
        : c.mode === 'status'
          ? (c.status === 'up' ? 'OK' : c.raw_value || String(c.value ?? '—'))
          : `${c.value ?? '—'}${c.unit ? ` ${c.unit}` : ''}`
      return `${c.name || 'Ch'}: ${disp}`
    })
    return parts.join(' · ')
  }
  const val = v.value != null ? String(v.value) : '—'
  const unit = v.unit ? ` ${String(v.unit)}` : ''
  return `${val}${unit}`
}

export function SnmpSensorsTab({
  deviceId,
  open,
  initialSensorId = null,
  onSensorsLoaded,
  onSnmpChanged,
}: SnmpSensorsTabProps) {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { hasPermission } = useAuth()
  const { settings, formatDateTime } = useSettings()
  const canEdit = hasPermission('device.actions')

  const [credInfo, setCredInfo] = useState<DeviceSnmpConfigResponse | null>(null)
  const [sensors, setSensors] = useState<SnmpSensor[]>([])
  const [loading, setLoading] = useState(false)
  const [testing, setTesting] = useState(false)
  const [pollingId, setPollingId] = useState<number | null>(null)

  const [selectedSensorId, setSelectedSensorId] = useState<number | null>(null)
  const [chartRange, setChartRange] = useState<HistoryRange>('1h')
  const [chartData, setChartData] = useState<SnmpHistoryResponse | null>(null)
  const [customTableHistory, setCustomTableHistory] = useState<CustomTableChannelsHistoryResponse | null>(null)
  const [chartLoading, setChartLoading] = useState(false)

  const [autoDiscoveryEnabled, setAutoDiscoveryEnabled] = useState(true)
  const [lastDiscoveryAt, setLastDiscoveryAt] = useState<string | null>(null)
  const [ignoredCount, setIgnoredCount] = useState(0)
  const [discoveringNow, setDiscoveringNow] = useState(false)
  const [togglingDiscovery, setTogglingDiscovery] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<SnmpSensor | null>(null)
  const [ignoreOnDelete, setIgnoreOnDelete] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const PAGE_SIZE = 4

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [cfg, meta] = await Promise.all([
        getDeviceSnmpConfig(deviceId),
        getDeviceSnmpSensorsWithMeta(deviceId),
      ])
      const list = meta.sensors
      setCredInfo(cfg)
      setSensors(list)
      setAutoDiscoveryEnabled(meta.snmp_auto_discovery)
      setLastDiscoveryAt(meta.snmp_last_discovery_at)
      setIgnoredCount(meta.snmp_ignored_count)
      onSensorsLoaded?.(list.length)
      if (list.length > 0) {
        const defaultSensor = list.find(s => s.sensor_type === 'system_health') ?? list[0]
        setSelectedSensorId(prev => {
          if (initialSensorId && list.some(s => s.id === initialSensorId)) {
            return initialSensorId
          }
          return prev && list.some(s => s.id === prev) ? prev : defaultSensor.id
        })
      } else {
        setSelectedSensorId(null)
        setChartData(null)
        setCustomTableHistory(null)
      }
    } catch (err) {
      showToast(
        'Failed to Load SNMP Sensors',
        'error',
        err instanceof Error ? err.message : 'Unable to load SNMP sensors',
      )
    } finally {
      setLoading(false)
    }
  }, [deviceId, onSensorsLoaded, showToast])

  useEffect(() => {
    if (open) {
      void loadAll()
    }
  }, [open, loadAll])

  const loadChart = useCallback(async (sid: number, range: HistoryRange, isCustomTable?: boolean) => {
    setChartLoading(true)
    try {
      if (isCustomTable) {
        const res = await getCustomTableChannelsHistory(sid, range)
        if (res.channels && res.channels.length > 0) {
          setCustomTableHistory(res)
          setChartData(null)
          return
        }
      }
      setCustomTableHistory(null)
      const res = await getSnmpSensorHistory(sid, range)
      setChartData(res)
    } catch {
      setChartData(null)
      setCustomTableHistory(null)
    } finally {
      setChartLoading(false)
    }
  }, [])

  const activeSelectedSensor = sensors.find(s => s.id === selectedSensorId) ?? null
  const activeSelectedIsCustomTable = activeSelectedSensor?.sensor_type === 'custom_table'

  useEffect(() => {
    if (open && selectedSensorId !== null) {
      void loadChart(selectedSensorId, chartRange, activeSelectedIsCustomTable)
    }
  }, [open, selectedSensorId, chartRange, activeSelectedIsCustomTable, loadChart])

  // Live SSE listener for snmp_update via shared EventSource hub
  useEffect(() => {
    if (!open) return
    const unsubSnmp = subscribeSseEvent('snmp_update', rawData => {
      try {
        const upd = JSON.parse(rawData) as SnmpSseUpdate
        if (upd.device_id !== deviceId) return
        setSensors(prev =>
          prev.map(s =>
            s.id === upd.sensor_id
              ? {
                  ...s,
                  last_status: upd.last_status,
                  last_value: upd.last_value,
                  last_error: upd.last_error,
                  last_polled_at: upd.last_polled_at,
                }
              : s,
          ),
        )
        if (selectedSensorId === upd.sensor_id) {
          const isCustom =
            activeSelectedIsCustomTable ||
            Boolean(upd.last_value && Array.isArray((upd.last_value as Record<string, unknown>).channels))
          void loadChart(upd.sensor_id, chartRange, isCustom)
        }
      } catch {
        // ignore malformed SSE event
      }
    })
    const unsubDisc = subscribeSseEvent('snmp_discovery', rawData => {
      try {
        const disc = JSON.parse(rawData) as SnmpDiscoverySseEvent
        if (disc.device_id !== deviceId) return
        void loadAll()
        onSnmpChanged?.()
      } catch {
        // ignore malformed SSE event
      }
    })
    return () => {
      unsubSnmp()
      unsubDisc()
    }
  }, [open, deviceId, selectedSensorId, activeSelectedIsCustomTable, chartRange, loadChart, loadAll, onSnmpChanged])

  const handleTestSnmp = async () => {
    setTesting(true)
    try {
      const res = await testDeviceSnmp(deviceId)
      if (res.ok) {
        showToast(
          'SNMP Connection OK',
          'success',
          [res.sys_name, res.sys_descr].filter(Boolean).join(' — ') || 'Connected',
        )
      } else {
        showToast('SNMP Test Failed', 'error', res.error || 'Connection failed')
      }
    } catch (err) {
      showToast('SNMP Test Failed', 'error', err instanceof Error ? err.message : 'Error')
    } finally {
      setTesting(false)
    }
  }

  const handlePollNow = async (sensor: SnmpSensor) => {
    setPollingId(sensor.id)
    try {
      await pollSnmpSensorNow(sensor.id)
      await loadAll()
      if (selectedSensorId === sensor.id) {
        await loadChart(sensor.id, chartRange)
      }
      onSnmpChanged?.()
    } catch (err) {
      showToast('Poll Failed', 'error', err instanceof Error ? err.message : 'Unable to poll sensor')
    } finally {
      setPollingId(null)
    }
  }

  const handleTogglePause = async (sensor: SnmpSensor) => {
    try {
      await updateSnmpSensor(sensor.id, { is_active: !sensor.is_active })
      await loadAll()
      onSnmpChanged?.()
    } catch (err) {
      showToast('Update Failed', 'error', err instanceof Error ? err.message : 'Unable to update sensor')
    }
  }

  const handleToggleDeviceAutoDiscovery = async (next: boolean) => {
    if (!canEdit) return
    setTogglingDiscovery(true)
    try {
      const res = await updateDeviceSnmpAutoDiscovery(deviceId, { snmp_auto_discovery: next })
      setAutoDiscoveryEnabled(res.snmp_auto_discovery)
      setIgnoredCount(res.snmp_ignored_count)
      showToast(
        'Auto-Discovery Updated',
        'success',
        `Interface auto-discovery ${next ? 'enabled' : 'disabled'} for this device.`,
      )
    } catch (err) {
      showToast('Update Failed', 'error', err instanceof Error ? err.message : 'Unable to update auto-discovery')
    } finally {
      setTogglingDiscovery(false)
    }
  }

  const handleAutoDiscoverNow = async () => {
    if (!canEdit) return
    setDiscoveringNow(true)
    try {
      const res = await triggerDeviceSnmpAutoDiscoverNow(deviceId)
      setLastDiscoveryAt(res.last_discovery_at)
      await loadAll()
      onSnmpChanged?.()
      if (res.added_count > 0) {
        showToast(
          'Auto-Discovery Complete',
          'success',
          `Discovered & added ${res.added_count} new UP interface${res.added_count > 1 ? 's' : ''}.`,
        )
      } else {
        showToast('Auto-Discovery Complete', 'neutral', 'No new UP interfaces found.')
      }
    } catch (err) {
      showToast('Auto-Discovery Failed', 'error', err instanceof Error ? err.message : 'Unable to scan interfaces')
    } finally {
      setDiscoveringNow(false)
    }
  }

  const handleClearIgnored = async () => {
    if (!canEdit) return
    try {
      const res = await updateDeviceSnmpAutoDiscovery(deviceId, { clear_ignored: true })
      setIgnoredCount(res.snmp_ignored_count)
      showToast('Ignored List Cleared', 'success', 'Previously deleted interfaces can now be auto-discovered again.')
    } catch (err) {
      showToast('Reset Failed', 'error', err instanceof Error ? err.message : 'Unable to clear ignored list')
    }
  }

  const confirmDeleteSensor = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const shouldIgnore = deleteTarget.sensor_type === 'traffic' ? ignoreOnDelete : false
      await deleteSnmpSensor(deleteTarget.id, shouldIgnore)
      showToast('Sensor Deleted', 'success', `Removed "${deleteTarget.name}".`)
      setDeleteTarget(null)
      await loadAll()
      onSnmpChanged?.()
    } catch (err) {
      showToast('Delete Failed', 'error', err instanceof Error ? err.message : 'Unable to delete sensor')
    } finally {
      setDeleting(false)
    }
  }

  const credLabel =
    credInfo?.effective_source === 'device'
      ? `Custom Override (SNMP v${credInfo.effective_config?.version})`
      : credInfo?.effective_source === 'group'
        ? `Inherited from ${credInfo.effective_source_name || 'Group'} (SNMP v${credInfo.effective_config?.version})`
        : 'No SNMP Credentials Configured'

  const selectedSensor = sensors.find(s => s.id === selectedSensorId) ?? null
  const totalPages = Math.max(1, Math.ceil(sensors.length / PAGE_SIZE))
  const safePage = Math.min(currentPage, totalPages)
  const pagedSensors = sensors.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)
  const rangeStart = sensors.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1
  const rangeEnd = Math.min(sensors.length, safePage * PAGE_SIZE)

  useEffect(() => {
    setCurrentPage(prev => Math.min(prev, totalPages))
  }, [totalPages])

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-3 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <Activity className="w-4 h-4 text-[#30B130]" />
          <span className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">{credLabel}</span>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleTestSnmp}
              disabled={testing}
            >
              {testing ? 'Testing...' : 'Test SNMP'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => navigate(`/devices/${deviceId}/snmp/new`)}
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              Add Sensor
            </Button>
          </div>
        )}
      </div>

      {/* 2-Column Split Layout: Left = Sensors & Interfaces, Right = History Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Left Column: SNMP Sensors & Interface List */}
        <div className="xl:col-span-5 min-w-0 flex flex-col">
          <div className="rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] flex flex-col overflow-hidden h-full">
            {/* Header Kolom Kiri: Compact 1-Row Auto-Discover Controls */}
            <div className="shrink-0 px-4 py-3 border-b border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-between gap-2 bg-[#F6F9FC] dark:bg-[#081D36]">
              <div className="min-w-0 space-y-0.5">
                <Switch
                  label="Auto-Discover UP Interfaces"
                  checked={autoDiscoveryEnabled}
                  onCheckedChange={handleToggleDeviceAutoDiscovery}
                  disabled={!canEdit || togglingDiscovery}
                />
                <div className="flex items-center gap-2 text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC] tabular-nums pl-0.5">
                  <span>
                    Last scan:{' '}
                    {lastDiscoveryAt
                      ? new Date(lastDiscoveryAt).toLocaleString('en-US', {
                          timeZone: settings.timezone,
                          hour12: settings.time_format === '12h',
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Never'}
                  </span>
                  {ignoredCount > 0 && canEdit && (
                    <button
                      type="button"
                      onClick={handleClearIgnored}
                      className="font-sans text-[11px] font-medium text-[#30B130] dark:text-[#38C938] hover:underline cursor-pointer"
                    >
                      Reset Ignored ({ignoredCount})
                    </button>
                  )}
                </div>
              </div>
              {canEdit && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleAutoDiscoverNow}
                  disabled={discoveringNow}
                  className="shrink-0 whitespace-nowrap"
                >
                  <Radar className={`w-3.5 h-3.5 mr-1.5 ${discoveringNow ? 'animate-spin' : ''}`} />
                  {discoveringNow ? 'Scanning...' : 'Auto-Discover Now'}
                </Button>
              )}
            </div>

            {/* Paginated Sensor & Interface List (4 items per page, no scroll) */}
            <div className="flex-1 p-3 space-y-2.5">
              {loading && sensors.length === 0 ? (
                <div className="py-12 flex items-center justify-center text-xs text-[#6B7280] gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading SNMP sensors...
                </div>
              ) : sensors.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] p-8 text-center space-y-2">
                  <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    No SNMP Sensors Configured
                  </div>
                  <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Add Traffic (IF-MIB Discovery), System Health (CPU/RAM/Uptime), or Custom OID sensors.
                  </p>
                </div>
              ) : (
                pagedSensors.map(sensor => {
                  const isSelected = sensor.id === selectedSensorId
                  return (
                    <div
                      key={sensor.id}
                      onClick={() => setSelectedSensorId(sensor.id)}
                      className={`rounded-xl border p-3 transition-all cursor-pointer space-y-2 ${
                        isSelected
                          ? 'border-[#635BFF] bg-[#635BFF]/5 dark:bg-[#635BFF]/14 dark:border-[#635BFF]'
                          : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] hover:border-[#CBD5E1] dark:hover:border-[#2E4F77]'
                      }`}
                    >
                      {/* Row 1: Status, Name, Category, Interval */}
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        {sensorStatusBadge(sensor.last_status)}
                        <span
                          title={sensor.name}
                          className="font-heading font-semibold text-xs text-[#0A2540] dark:text-[#F6F9FC] truncate flex-1 min-w-[100px]"
                        >
                          {sensor.name}
                        </span>
                        <Badge tone="neutral" size="sm">
                          {sensor.sensor_type === 'traffic'
                            ? 'Traffic'
                            : sensor.sensor_type === 'system_health'
                              ? 'System Health'
                              : sensor.sensor_type === 'custom_table'
                                ? 'Custom Table'
                                : 'Custom OID'}
                        </Badge>
                        {sensor.sensor_type === 'traffic' &&
                          Boolean(sensor.config?.auto_discovered) && (
                            <Badge color="teal" size="sm">
                              Auto
                            </Badge>
                          )}
                        {sensor.sensor_type === 'custom_table' &&
                          String(sensor.config?.index_mode || 'static') === 'auto_match' && (
                            <Badge color="teal" size="sm">
                              Auto-Match
                            </Badge>
                          )}
                        <span className="text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC] tabular-nums shrink-0">
                          {sensor.poll_interval_sec}s
                        </span>
                      </div>

                      {sensor.sensor_type === 'custom_table' && (
                        <div className="text-[11px] font-mono text-[#425466] dark:text-[#ADBDCC] tabular-nums truncate">
                          Index #{String(sensor.config?.row_index || '')} ·{' '}
                          {String(sensor.config?.row_identifier || '')}
                        </div>
                      )}

                      {/* Row 2: Metric summary (left) + Compact Actions (right) */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-[11.5px] font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums flex items-center gap-1.5 flex-wrap">
                            <span className="truncate">{formatLiveValue(sensor)}</span>
                            {sensor.sensor_type === 'custom_table' &&
                              Array.isArray(sensor.last_value?.channels) &&
                              sensor.last_value.channels.length > 3 && (
                                <Badge tone="neutral" size="sm">
                                  +{sensor.last_value.channels.length - 3} more
                                </Badge>
                              )}
                          </div>
                          {sensor.last_polled_at && (
                            <div className="text-[10.5px] font-mono text-[#697386] dark:text-[#ADBDCC] tabular-nums">
                              {formatDateTime(sensor.last_polled_at)}
                            </div>
                          )}
                        </div>

                        <div
                          className="flex items-center gap-0.5 shrink-0"
                          onClick={e => e.stopPropagation()}
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setSelectedSensorId(sensor.id)}
                            title="View Chart"
                            className="!px-1.5 !h-7 !min-w-0"
                          >
                            <BarChart3 className="w-3.5 h-3.5" />
                          </Button>
                          {canEdit && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handlePollNow(sensor)}
                                disabled={pollingId === sensor.id}
                                title="Poll Now"
                                className="!px-1.5 !h-7 !min-w-0"
                              >
                                <RefreshCw
                                  className={`w-3.5 h-3.5 ${
                                    pollingId === sensor.id ? 'animate-spin' : ''
                                  }`}
                                />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleTogglePause(sensor)}
                                title={sensor.is_active ? 'Pause Sensor' : 'Resume Sensor'}
                                className="!px-1.5 !h-7 !min-w-0"
                              >
                                {sensor.is_active ? (
                                  <Pause className="w-3.5 h-3.5" />
                                ) : (
                                  <Play className="w-3.5 h-3.5" />
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => navigate(`/devices/${deviceId}/snmp/${sensor.id}/edit`)}
                                title="Edit Sensor"
                                className="!px-1.5 !h-7 !min-w-0"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setDeleteTarget(sensor)
                                  setIgnoreOnDelete(true)
                                }}
                                title="Delete Sensor"
                                className="!px-1.5 !h-7 !min-w-0"
                              >
                                <Trash2 className="w-3.5 h-3.5 text-[#DF1B41]" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>

                      {(sensor.last_status === 'down' || sensor.last_status === 'warning') &&
                        sensor.last_error && (
                          <div
                            className={`text-[11px] font-medium truncate ${
                              sensor.last_status === 'down'
                                ? 'text-[#DF1B41] dark:text-[#EF4444]'
                                : 'text-[#D97706] dark:text-[#F59E0B]'
                            }`}
                          >
                            {sensor.last_error}
                          </div>
                        )}
                    </div>
                  )
                })
              )}
            </div>

            {/* Pagination Footer */}
            <div className="shrink-0 px-4 py-2.5 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] mt-auto flex items-center justify-between gap-2 text-[12px]">
              <span className="font-mono text-[#697386] dark:text-[#ADBDCC] tabular-nums">
                {sensors.length === 0 ? '0 of 0' : `${rangeStart}–${rangeEnd} of ${sensors.length}`}
              </span>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[6px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev
                </button>
                <span className="px-2 font-mono text-[11.5px] font-semibold text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[6px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Graph History */}
        <div className="xl:col-span-7 min-w-0 flex flex-col">
          <div className="rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] p-4 flex flex-col h-full">
            {/* Graph Header */}
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 mb-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                  {selectedSensor ? `History: ${selectedSensor.name}` : 'History: Select a Sensor'}
                </h3>
                {selectedSensor?.sensor_type === 'traffic' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      navigate(`/devices/${deviceId}/interfaces/${selectedSensor.id}`, {
                        state: { from: `/devices/${deviceId}/snmp` },
                      })
                    }
                    className="!h-7 !px-2.5 !text-[11px]"
                  >
                    <ExternalLink className="w-3 h-3 mr-1" />
                    Open Full Interface Detail
                  </Button>
                )}
              </div>

              <div className="inline-flex items-center gap-1 rounded-lg p-1 bg-[#F3F4F6] dark:bg-[#111827] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                {RANGE_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setChartRange(opt.value)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      chartRange === opt.value
                        ? 'bg-[#635BFF] text-white font-semibold shadow-xs'
                        : 'text-[#4B5563] dark:text-[#9CA3AF] hover:bg-white dark:hover:bg-[#1F2937]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Plot Area */}
            <div className="flex-1 min-h-[340px] w-full flex flex-col">
              {!selectedSensor ? (
                <div className="flex-1 min-h-[340px] flex flex-col items-center justify-center rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] p-6 text-center space-y-2">
                  <BarChart3 className="w-8 h-8 text-[#697386]/50 dark:text-[#ADBDCC]/50" />
                  <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    No Sensor Selected
                  </div>
                  <p className="text-[11px] text-[#697386] dark:text-[#ADBDCC] max-w-xs">
                    Select an SNMP sensor or interface from the list on the left to view its historical telemetry chart.
                  </p>
                </div>
              ) : chartLoading && !chartData && !customTableHistory ? (
                <div className="flex-1 min-h-[340px] flex items-center justify-center text-xs text-[#6B7280] gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading chart...
                </div>
              ) : selectedSensor.sensor_type === 'custom_table' &&
                customTableHistory &&
                customTableHistory.channels.length > 0 ? (
                <CustomTableHistoryChart
                  sensorId={selectedSensor.id}
                  channels={customTableHistory.channels}
                  range={chartRange}
                  timezone={settings.timezone}
                  hour12={settings.time_format === '12h'}
                />
              ) : chartData ? (
                <SnmpHistoryChart
                  sensor={selectedSensor}
                  points={chartData.points}
                  summary={chartData.summary}
                  channels={chartData.channels}
                  range={chartRange}
                  timezone={settings.timezone}
                  hour12={settings.time_format === '12h'}
                  height={340}
                  fillHeight
                />
              ) : (
                <div className="flex-1 min-h-[340px] flex items-center justify-center rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] text-xs text-[#697386] dark:text-[#ADBDCC]">
                  No SNMP telemetry samples available for this sensor yet.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={isOpen => {
          if (!isOpen && !deleting) setDeleteTarget(null)
        }}
      >
        <DialogContent
          title="Delete SNMP Sensor"
          description={
            deleteTarget
              ? `Are you sure you want to remove "${deleteTarget.name}"? Historical SNMP logs for this sensor will also be deleted.`
              : undefined
          }
          className="max-w-md"
        >
          <div className="space-y-4">
            {deleteTarget?.sensor_type === 'traffic' && (
              <div className="py-1">
                <Checkbox
                  label="Ignore this interface in future auto-discovery"
                  checked={ignoreOnDelete}
                  onCheckedChange={checked => setIgnoreOnDelete(checked === true)}
                  disabled={deleting}
                />
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={confirmDeleteSensor}
                disabled={deleting}
              >
                {deleting ? 'Deleting...' : 'Delete Sensor'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
