import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  Activity,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  Pencil,
  RefreshCw,
} from 'lucide-react'
import { ActionButton, Badge, Button } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import LatencyChart from '../components/LatencyChart'
import { FrontPanelTab } from '../components/FrontPanelTab'
import { HardwareHealthTab } from '../components/HardwareHealthTab'
import { DeviceDiagnosticsTab } from '../components/DeviceDiagnosticsTab'
import { SnmpSensorsTab } from '../components/SnmpSensorsTab'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/ToastProvider'
import VlanTabPanel from '../components/VlanTabPanel'
import { useAuth } from '../contexts/AuthContext'
import { parseUtcDate, useSettings } from '../contexts/SettingsContext'
import { getReturnUrl } from '../hooks/useListReturnState'
import {
  getDeviceChassis,
  getDeviceHistory,
  getDevicePingHistory,
  getDeviceRoutingVpn,
  getDeviceSnmpSensors,
  getDeviceTelemetry,
  getDeviceVlans,
  getSyntheticMonitors,
  pingDevice,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type {
  BgpPeer,
  DeviceHistoryPoint,
  DeviceHistoryResponse,
  HardwareSensor,
  HistoryRange,
  IpsecTunnel,
  PingHistoryPageResponse,
  SSEPingUpdate,
  SyntheticMonitor,
} from '../types'

type DeviceTabSlug = 'icmp' | 'snmp' | 'hardware' | 'front-panel' | 'vlans' | 'routing' | 'services' | 'diagnostics'

const VALID_TABS: DeviceTabSlug[] = ['icmp', 'snmp', 'hardware', 'front-panel', 'vlans', 'routing', 'services', 'diagnostics']

const RANGE_OPTIONS: { value: HistoryRange; label: string }[] = [
  { value: '1h', label: '1H' },
  { value: '6h', label: '6H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
]

function getLocalTodayStr(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export default function DeviceDetailPage({
  onPingTriggered,
  onSnmpChanged,
  lastSseUpdate,
}: {
  onPingTriggered?: () => void
  onSnmpChanged?: () => void
  lastSseUpdate?: SSEPingUpdate | null
}) {
  const { id, tab } = useParams<{ id: string; tab?: string }>()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { can } = useAuth()
  const { settings, formatDateTime } = useSettings()

  const deviceId = id ? Number(id) : NaN
  const isValidId = Number.isFinite(deviceId) && deviceId > 0
  const activeTab: DeviceTabSlug =
    tab && VALID_TABS.includes(tab as DeviceTabSlug) ? (tab as DeviceTabSlug) : 'icmp'

  const returnUrl = getReturnUrl('devices', '/devices')
  const canEdit = can('devices.edit')
  const canCreateMonitor = can('monitors.create')

  useEffect(() => {
    if (!isValidId) return
    if (!tab || !VALID_TABS.includes(tab as DeviceTabSlug)) {
      navigate(`/devices/${deviceId}/icmp`, { replace: true })
    }
  }, [isValidId, deviceId, tab, navigate])

  const [hardwareSensors, setHardwareSensors] = useState<HardwareSensor[]>([])
  const [bgpPeers, setBgpPeers] = useState<BgpPeer[]>([])
  const [ipsecTunnels, setIpsecTunnels] = useState<IpsecTunnel[]>([])
  const [linkedMonitors, setLinkedMonitors] = useState<SyntheticMonitor[]>([])
  const [snmpCount, setSnmpCount] = useState<number>(0)
  const [vlanCount, setVlanCount] = useState<number>(0)
  const [hasChassisConfig, setHasChassisConfig] = useState<boolean>(false)
  const [highlightedVlanId, setHighlightedVlanId] = useState<number | null>(null)
  const [selectedRange, setSelectedRange] = useState<HistoryRange>('1h')
  const [history, setHistory] = useState<DeviceHistoryResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const [pingHistoryPage, setPingHistoryPage] = useState<PingHistoryPageResponse | null>(null)
  const [historyPage, setHistoryPage] = useState<number>(1)
  const [selectedDate, setSelectedDate] = useState<string>('')
  const [pingHistoryLoading, setPingHistoryLoading] = useState<boolean>(false)
  const pingHistoryAbortRef = useRef<AbortController | null>(null)

  const fetchHistory = useCallback(async (targetId: number, rangeVal: HistoryRange) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setErrorMsg(null)
    try {
      const data = await getDeviceHistory(
        targetId,
        { range: rangeVal, limit: 200 },
        controller.signal,
      )
      if (!controller.signal.aborted) {
        setHistory(data)
      }
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      if (e instanceof Error && e.name === 'AbortError') return
      const msg = e instanceof Error ? e.message : 'Failed to load device history'
      setErrorMsg(msg)
    } finally {
      if (abortRef.current === controller) {
        setLoading(false)
      }
    }
  }, [])

  const fetchPingHistory = useCallback(
    async (targetId: number, pageNum: number, dateVal: string, silent = false) => {
      pingHistoryAbortRef.current?.abort()
      const controller = new AbortController()
      pingHistoryAbortRef.current = controller
      if (!silent) {
        setPingHistoryLoading(true)
      }
      try {
        const res = await getDevicePingHistory(
          targetId,
          {
            page: pageNum,
            page_size: 10,
            date: dateVal || undefined,
            tz_offset_min: new Date().getTimezoneOffset(),
          },
          controller.signal,
        )
        if (!controller.signal.aborted) {
          setPingHistoryPage(res)
        }
      } catch (e: unknown) {
        if (e instanceof DOMException && e.name === 'AbortError') return
        if (e instanceof Error && e.name === 'AbortError') return
      } finally {
        if (pingHistoryAbortRef.current === controller) {
          setPingHistoryLoading(false)
        }
      }
    },
    [],
  )

  useEffect(() => {
    if (!isValidId) return
    setHighlightedVlanId(null)
    setHistoryPage(1)
    setSelectedDate('')
    getDeviceTelemetry(deviceId)
      .then(tel => setHardwareSensors(tel.hardware_sensors))
      .catch(() => setHardwareSensors([]))
    getDeviceRoutingVpn(deviceId)
      .then(rv => {
        setBgpPeers(rv.bgp_peers)
        setIpsecTunnels(rv.ipsec_tunnels)
      })
      .catch(() => {
        setBgpPeers([])
        setIpsecTunnels([])
      })
    getDeviceSnmpSensors(deviceId)
      .then(list => setSnmpCount(list.length))
      .catch(() => setSnmpCount(0))
    getSyntheticMonitors({ device_id: deviceId })
      .then(res => setLinkedMonitors(res.items))
      .catch(() => setLinkedMonitors([]))
    getDeviceVlans(deviceId)
      .then(res => setVlanCount(res.vlans.length))
      .catch(() => setVlanCount(0))
    getDeviceChassis(deviceId)
      .then(res => setHasChassisConfig(Boolean(res.chassis_config)))
      .catch(() => setHasChassisConfig(false))
    setHistory(prev => (prev && prev.device.id === deviceId ? prev : null))
    void fetchHistory(deviceId, selectedRange)
    return () => {
      abortRef.current?.abort()
    }
  }, [isValidId, deviceId, selectedRange, fetchHistory])

  useEffect(() => {
    if (!isValidId) return
    void fetchPingHistory(deviceId, historyPage, selectedDate)
    return () => {
      pingHistoryAbortRef.current?.abort()
    }
  }, [isValidId, deviceId, historyPage, selectedDate, fetchPingHistory])

  // Live SSE append for the currently opened device
  useEffect(() => {
    if (!isValidId || !lastSseUpdate) return
    if (lastSseUpdate.device_id !== deviceId) return

    let crossedBucket = false
    setHistory(prev => {
      if (!prev) return prev
      const alreadyExists = prev.logs.some(l => l.checked_at === lastSseUpdate.last_checked_at)
      if (alreadyExists) return prev

      const nextStatus = (['UP', 'WARN', 'DOWN'].includes(lastSseUpdate.status)
        ? lastSseUpdate.status
        : 'UNKNOWN') as 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'

      const appendedLog = {
        id: Date.now(),
        checked_at: lastSseUpdate.last_checked_at,
        status: nextStatus,
        min_ms: lastSseUpdate.min_ms,
        avg_ms: lastSseUpdate.avg_ms,
        max_ms: lastSseUpdate.max_ms,
        packet_loss: lastSseUpdate.packet_loss,
        packets_sent: prev.device.ping_method === 'single' ? 1 : prev.device.ping_count,
        packets_recv:
          lastSseUpdate.packet_loss >= 100
            ? 0
            : Math.max(
                0,
                Math.round(
                  (prev.device.ping_method === 'single' ? 1 : prev.device.ping_count) *
                    (1 - lastSseUpdate.packet_loss / 100),
                ),
              ),
      }

      const nextLogs = [...prev.logs, appendedLog].slice(-200)
      const totalChecks = prev.summary.total_checks + 1
      const prevOnline = Math.round((prev.summary.uptime_percent / 100) * prev.summary.total_checks)
      const isOnline = nextStatus === 'UP' || nextStatus === 'WARN'
      const nextUptime = totalChecks > 0 ? ((prevOnline + (isOnline ? 1 : 0)) / totalChecks) * 100 : 0

      const validLatencyLogs = nextLogs.filter(l => l.status !== 'DOWN')
      const nextMinMs = validLatencyLogs.length
        ? Math.min(...validLatencyLogs.map(l => l.min_ms))
        : 0
      const nextAvgMs = validLatencyLogs.length
        ? validLatencyLogs.reduce((acc, l) => acc + l.avg_ms, 0) / validLatencyLogs.length
        : 0
      const nextMaxMs = validLatencyLogs.length
        ? Math.max(...validLatencyLogs.map(l => l.max_ms))
        : 0
      const nextAvgLoss = nextLogs.length
        ? nextLogs.reduce((acc, l) => acc + l.packet_loss, 0) / nextLogs.length
        : 0

      const isDown = nextStatus === 'DOWN'
      const sseMs = parseUtcDate(lastSseUpdate.last_checked_at)?.getTime() ?? Date.now()
      let nextPoints = prev.points

      if (selectedRange === '1h' && prev.bucket_sec === 0) {
        const cutoffMs = sseMs - 3600 * 1000
        const rawPt: DeviceHistoryPoint = {
          timestamp: lastSseUpdate.last_checked_at,
          bucket_end: lastSseUpdate.last_checked_at,
          latency_ms: isDown ? null : Number(lastSseUpdate.avg_ms.toFixed(2)),
          avg_latency_ms: isDown ? null : Number(lastSseUpdate.avg_ms.toFixed(2)),
          min_latency_ms: isDown ? null : Number(lastSseUpdate.min_ms.toFixed(2)),
          max_latency_ms: isDown ? null : Number(lastSseUpdate.max_ms.toFixed(2)),
          packet_loss_pct: isDown ? 100 : Number(lastSseUpdate.packet_loss.toFixed(2)),
          sample_count: 1,
          down_count: isDown || lastSseUpdate.packet_loss >= 100 ? 1 : 0,
        }
        nextPoints = [
          ...prev.points.filter(p => (parseUtcDate(p.timestamp)?.getTime() ?? 0) >= cutoffMs),
          rawPt,
        ]
      } else if (prev.points.length > 0 && prev.bucket_sec > 0) {
        const lastPt = prev.points[prev.points.length - 1]
        const lastEndMs = parseUtcDate(lastPt.bucket_end)?.getTime() ?? 0
        if (sseMs < lastEndMs && lastPt.sample_count > 0) {
          const n = lastPt.sample_count
          const nextCount = n + 1
          const nextLoss = Number(
            (((lastPt.packet_loss_pct ?? 0) * n + (isDown ? 100 : lastSseUpdate.packet_loss)) / nextCount).toFixed(2),
          )
          const validN = Math.max(0, n - lastPt.down_count)
          const nextAvg = isDown
            ? lastPt.avg_latency_ms
            : Number(
                (((lastPt.avg_latency_ms ?? 0) * validN + lastSseUpdate.avg_ms) / (validN + 1)).toFixed(2),
              )
          const nextMin = isDown
            ? lastPt.min_latency_ms
            : lastPt.min_latency_ms !== null
              ? Math.min(lastPt.min_latency_ms, lastSseUpdate.min_ms)
              : Number(lastSseUpdate.min_ms.toFixed(2))
          const nextMax = isDown
            ? lastPt.max_latency_ms
            : lastPt.max_latency_ms !== null
              ? Math.max(lastPt.max_latency_ms, lastSseUpdate.max_ms)
              : Number(lastSseUpdate.max_ms.toFixed(2))
          nextPoints = [
            ...prev.points.slice(0, -1),
            {
              ...lastPt,
              latency_ms: nextAvg,
              avg_latency_ms: nextAvg,
              min_latency_ms: nextMin,
              max_latency_ms: nextMax,
              packet_loss_pct: nextLoss,
              sample_count: nextCount,
              down_count: lastPt.down_count + (isDown || lastSseUpdate.packet_loss >= 100 ? 1 : 0),
            },
          ]
        } else {
          crossedBucket = true
        }
      }

      return {
        ...prev,
        device: {
          ...prev.device,
          last_status: nextStatus,
          last_avg_ms: lastSseUpdate.avg_ms,
          last_min_ms: lastSseUpdate.min_ms,
          last_max_ms: lastSseUpdate.max_ms,
          last_packet_loss: lastSseUpdate.packet_loss,
          last_checked_at: lastSseUpdate.last_checked_at,
        },
        summary: {
          min_ms: nextMinMs,
          avg_ms: nextAvgMs,
          max_ms: nextMaxMs,
          avg_packet_loss: nextAvgLoss,
          uptime_percent: Number(nextUptime.toFixed(2)),
          total_checks: totalChecks,
          min_latency_ms: nextMinMs,
          avg_latency_ms: nextAvgMs,
          max_latency_ms: nextMaxMs,
          avg_packet_loss_pct: nextAvgLoss,
          uptime_pct: Number(nextUptime.toFixed(2)),
          total_samples: totalChecks,
        },
        points: nextPoints,
        logs: nextLogs,
      }
    })

    if (crossedBucket) {
      void fetchHistory(deviceId, selectedRange)
    }

    const todayStr = getLocalTodayStr()
    if (historyPage === 1 && (!selectedDate || selectedDate === todayStr)) {
      void fetchPingHistory(deviceId, 1, selectedDate, true)
    }
  }, [isValidId, deviceId, lastSseUpdate, selectedRange, fetchHistory, historyPage, selectedDate, fetchPingHistory])

  useEffect(() => {
    if (!isValidId) return
    const unsubHw = subscribeSseEvent('hardware_update', rawData => {
      try {
        const parsed = JSON.parse(rawData) as { device_id?: number }
        if (parsed.device_id === deviceId) {
          void getDeviceTelemetry(deviceId).then(tel => setHardwareSensors(tel.hardware_sensors)).catch(() => {})
        }
      } catch {
        // ignore
      }
    })
    const unsubRv = subscribeSseEvent('bgp_vpn_update', rawData => {
      try {
        const parsed = JSON.parse(rawData) as { device_id?: number }
        if (parsed.device_id === deviceId) {
          void getDeviceRoutingVpn(deviceId)
            .then(rv => {
              setBgpPeers(rv.bgp_peers)
              setIpsecTunnels(rv.ipsec_tunnels)
            })
            .catch(() => {})
        }
      } catch {
        // ignore
      }
    })
    return () => {
      unsubHw()
      unsubRv()
    }
  }, [isValidId, deviceId])

  if (!isValidId) {
    return (
      <div className="space-y-4">
        <PageHeader
          breadcrumbs={[{ label: 'Devices', to: returnUrl }, { label: 'Invalid Device' }]}
          backTo={returnUrl}
          backLabel="Back to Devices"
          title="Device Not Found"
        />
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 text-sm text-[#DF1B41]">
          Invalid device ID in URL.
        </div>
      </div>
    )
  }

  const dev = history?.device
  const sum = history?.summary
  const chartPoints = history?.points ?? []

  const subtitle =
    loading && !history
      ? 'Loading ICMP telemetry & ping history...'
      : errorMsg
        ? 'Unable to load device telemetry'
        : dev
          ? `${dev.ip_address} · ${dev.group_path} · Timeout ${dev.timeout_sec}s · ${dev.packet_size_bytes}B · ${
              dev.ping_method === 'single' ? '1x' : `${dev.ping_count}x / ${dev.ping_delay_ms}ms`
            }`
          : 'No telemetry data available'

  const handleQuickPing = async () => {
    await pingDevice(deviceId)
    showToast(
      'Ping Triggered',
      'neutral',
      `Running ICMP check for ${dev?.name ?? `Device #${deviceId}`}.`,
    )
    onPingTriggered?.()
    window.setTimeout(() => {
      void fetchHistory(deviceId, selectedRange)
      if (historyPage === 1) {
        void fetchPingHistory(deviceId, 1, selectedDate, true)
      }
    }, 1800)
  }

  const highLatency = sum ? sum.avg_ms > settings.warn_latency_ms : false
  const lossColor =
    !sum || sum.avg_packet_loss <= 0
      ? '#16A34A'
      : sum.avg_packet_loss < 50
        ? '#D97706'
        : '#DF1B41'

  const tabItems: { slug: DeviceTabSlug; label: string; count?: number }[] = [
    ...(can('devices.view') ? [{ slug: 'icmp' as const, label: 'ICMP Ping' }] : []),
    ...(can('snmp.view')
      ? [
          { slug: 'snmp' as const, label: 'SNMP Sensors', count: snmpCount },
          { slug: 'hardware' as const, label: 'Hardware Health', count: hardwareSensors.length > 0 ? hardwareSensors.length : undefined },
          { slug: 'front-panel' as const, label: 'Front Panel' },
          { slug: 'vlans' as const, label: 'VLANs', count: vlanCount },
          { slug: 'routing' as const, label: 'Routing & VPN', count: bgpPeers.length + ipsecTunnels.length },
        ]
      : []),
    ...(can('monitors.view')
      ? [{ slug: 'services' as const, label: 'Services', count: linkedMonitors.length > 0 ? linkedMonitors.length : undefined }]
      : []),
    ...(can('diagnostics.view') ? [{ slug: 'diagnostics' as const, label: 'Diagnostics' }] : []),
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Devices', to: returnUrl },
          { label: dev ? dev.name : `Device #${deviceId}` },
        ]}
        backTo={returnUrl}
        backLabel="Back to Devices"
        title={dev ? dev.name : `Device #${deviceId}`}
        subtitle={subtitle}
        badge={
          dev ? (
            dev.is_active ? (
              <StatusBadge status={dev.last_status} />
            ) : (
              <Badge tone="neutral" size="sm" pill>
                PAUSED
              </Badge>
            )
          ) : undefined
        }
        actions={
          canEdit ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/devices/${deviceId}/edit`)}
            >
              <Pencil className="w-3.5 h-3.5 mr-1.5" />
              Edit Device
            </Button>
          ) : undefined
        }
      />

      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] shadow-xs overflow-hidden">
        <div className="px-4 md:px-5 min-h-[48px] flex items-center gap-6 border-b border-[#E3E8EE] dark:border-[#1D3B5E] overflow-x-auto overflow-y-hidden whitespace-nowrap">
          {tabItems.map(item => {
            const isActive = activeTab === item.slug
            return (
              <button
                key={item.slug}
                type="button"
                onClick={() => navigate(`/devices/${deviceId}/${item.slug}`)}
                className={`shrink-0 py-3 inline-flex items-center gap-2 whitespace-nowrap text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                  isActive
                    ? 'border-[#635BFF] text-[#635BFF] dark:text-[#7A73FF]'
                    : 'border-transparent text-[#425466] dark:text-[#ADBDCC] hover:text-[#111827] dark:hover:text-[#F9FAFB]'
                }`}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-[#EFF3F7] dark:bg-[#112B4A] tabular-nums">
                    {item.count}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        <div className="p-4 md:p-5">
          {activeTab === 'hardware' ? (
            <HardwareHealthTab
              deviceId={deviceId}
              open={true}
              sensors={hardwareSensors}
              onSensorsUpdated={setHardwareSensors}
            />
          ) : activeTab === 'routing' ? (
            <div className="space-y-5">
              {/* BGP Peers Table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    BGP Peers ({bgpPeers.length})
                  </h3>
                </div>
                {bgpPeers.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] py-6 text-center text-xs text-[#697386]">
                    No BGP peers detected on this device.
                  </div>
                ) : (
                  <>
                    <div className="md:hidden space-y-2">
                      {bgpPeers.map(peer => (
                        <div
                          key={peer.id}
                          className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3.5 space-y-1.5 min-h-[44px] text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                              {peer.peer_ip}
                            </span>
                            <Badge
                              tone={
                                peer.session_state === 'established'
                                  ? 'success'
                                  : peer.session_state === 'active' || peer.session_state === 'connect'
                                    ? 'warning'
                                    : 'danger'
                              }
                              size="sm"
                            >
                              {peer.session_state.toUpperCase()}
                            </Badge>
                          </div>
                          <div className="flex items-center justify-between text-[#697386] dark:text-[#ADBDCC]">
                            <span className="font-mono">{peer.remote_asn != null ? `AS${peer.remote_asn}` : '—'}</span>
                            <span className="font-mono">{peer.accepted_prefixes.toLocaleString()} prefixes</span>
                          </div>
                          {peer.peer_description && (
                            <div className="text-[#697386] dark:text-[#ADBDCC] truncate">
                              {peer.peer_description}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="hidden md:block overflow-x-auto rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E]">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-[#F6F9FC] dark:bg-[#061424]/70 text-[#697386] dark:text-[#ADBDCC]">
                          <tr>
                            <th className="py-2 px-3">Peer IP</th>
                            <th className="py-2 px-3">Remote AS</th>
                            <th className="py-2 px-3">Description</th>
                            <th className="py-2 px-3">State</th>
                            <th className="py-2 px-3 text-right">Accepted Prefixes</th>
                            <th className="py-2 px-3 text-right">Uptime</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                          {bgpPeers.map(peer => (
                            <tr key={peer.id}>
                              <td className="py-2 px-3 font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                                {peer.peer_ip}
                              </td>
                              <td className="py-2 px-3 font-mono">
                                {peer.remote_asn != null ? `AS${peer.remote_asn}` : '—'}
                              </td>
                              <td className="py-2 px-3 text-[#697386] dark:text-[#ADBDCC]">
                                {peer.peer_description || '—'}
                              </td>
                              <td className="py-2 px-3">
                                <Badge
                                  tone={
                                    peer.session_state === 'established'
                                      ? 'success'
                                      : peer.session_state === 'active' || peer.session_state === 'connect'
                                        ? 'warning'
                                        : 'danger'
                                  }
                                  size="sm"
                                >
                                  {peer.session_state.toUpperCase()}
                                </Badge>
                              </td>
                              <td className="py-2 px-3 text-right font-mono">
                                {peer.accepted_prefixes.toLocaleString()}
                              </td>
                              <td className="py-2 px-3 text-right font-mono text-[#697386] dark:text-[#ADBDCC]">
                                {Math.floor(peer.uptime_seconds / 3600)}h {Math.floor((peer.uptime_seconds % 3600) / 60)}m
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>

              {/* IPsec Tunnels Table */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  IPsec VPN Tunnels ({ipsecTunnels.length})
                </h3>
                {ipsecTunnels.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] py-6 text-center text-xs text-[#697386]">
                    No IPsec VPN tunnels detected on this device.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-[#F6F9FC] dark:bg-[#061424]/70 text-[#697386] dark:text-[#ADBDCC]">
                        <tr>
                          <th className="py-2 px-3">Tunnel Name</th>
                          <th className="py-2 px-3">Phase 2</th>
                          <th className="py-2 px-3">Remote Gateway</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3 text-right">Traffic (Rx / Tx)</th>
                          <th className="py-2 px-3 text-right">Uptime</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                        {ipsecTunnels.map(tun => (
                          <tr key={tun.id}>
                            <td className="py-2 px-3 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                              {tun.tunnel_name}
                            </td>
                            <td className="py-2 px-3 font-mono text-[#697386] dark:text-[#ADBDCC]">
                              {tun.phase2_name || '—'}
                            </td>
                            <td className="py-2 px-3 font-mono">{tun.remote_gateway || '—'}</td>
                            <td className="py-2 px-3">
                              <Badge tone={tun.status === 'up' ? 'success' : 'danger'} size="sm">
                                {tun.status.toUpperCase()}
                              </Badge>
                            </td>
                            <td className="py-2 px-3 text-right font-mono">
                              {(tun.rx_bytes / (1024 * 1024)).toFixed(1)} MB /{' '}
                              {(tun.tx_bytes / (1024 * 1024)).toFixed(1)} MB
                            </td>
                            <td className="py-2 px-3 text-right font-mono text-[#697386] dark:text-[#ADBDCC]">
                              {Math.floor(tun.uptime_seconds / 3600)}h {Math.floor((tun.uptime_seconds % 3600) / 60)}m
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === 'vlans' ? (
            <VlanTabPanel
              deviceId={deviceId}
              deviceName={dev?.name ?? `Device #${deviceId}`}
              groupPath={dev?.group_path}
              open={true}
              hasChassisConfig={hasChassisConfig}
              onVlansLoaded={setVlanCount}
              onHighlightVlanOnPanel={vid => {
                setHighlightedVlanId(vid)
                navigate(`/devices/${deviceId}/front-panel`)
              }}
            />
          ) : activeTab === 'front-panel' ? (
            <FrontPanelTab
              deviceId={deviceId}
              deviceName={dev?.name}
              groupPath={dev?.group_path}
              open={true}
              pingStatus={dev?.last_status ?? 'UNKNOWN'}
              isDeviceActive={dev?.is_active ?? true}
              initialHighlightedVlanId={highlightedVlanId}
              onOpenSensorChart={sensorId => {
                navigate(`/devices/${deviceId}/interfaces/${sensorId}`, {
                  state: { from: `/devices/${deviceId}/front-panel` },
                })
              }}
              onChassisChanged={onSnmpChanged}
            />
          ) : activeTab === 'diagnostics' ? (
            <DeviceDiagnosticsTab
              deviceId={deviceId}
              deviceIp={dev?.ip_address}
              gatewayIp={dev?.gateway_ip}
            />
          ) : activeTab === 'services' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Linked Synthetic Service Monitors
                  </h3>
                  <p className="text-xs text-[#697386] dark:text-[#ADBDCC]">
                    HTTP/HTTPS, TCP, SSL/TLS, and DNS checks associated with this device.
                  </p>
                </div>
                {canCreateMonitor && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => navigate(`/monitors/new?device_id=${deviceId}`)}
                  >
                    + Add Service Monitor
                  </Button>
                )}
              </div>
              {linkedMonitors.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] p-8 text-center text-xs text-[#697386] dark:text-[#ADBDCC]">
                  No service monitors linked to this device yet.
                </div>
              ) : (
                <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] overflow-hidden">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase text-[#697386]">
                        <th className="py-2.5 px-4 font-semibold">Monitor</th>
                        <th className="py-2.5 px-4 font-semibold">Target</th>
                        <th className="py-2.5 px-4 font-semibold">Status</th>
                        <th className="py-2.5 px-4 font-semibold">Latency</th>
                        <th className="py-2.5 px-4 font-semibold">Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                      {linkedMonitors.map(m => (
                        <tr
                          key={m.id}
                          onClick={() => navigate(`/monitors/${m.id}`)}
                          className="hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] cursor-pointer"
                        >
                          <td className="py-3 px-4 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            {m.name}{' '}
                            <Badge tone="neutral" size="sm">{m.monitor_type.toUpperCase()}</Badge>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#425466] dark:text-[#ADBDCC]">
                            {m.target}
                          </td>
                          <td className="py-3 px-4">
                            <Badge
                              tone={
                                m.last_status === 'up'
                                  ? 'success'
                                  : m.last_status === 'warning'
                                    ? 'warning'
                                    : m.last_status === 'down'
                                      ? 'danger'
                                      : 'neutral'
                              }
                              size="sm"
                              pill
                            >
                              {m.last_status.toUpperCase()}
                            </Badge>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs">
                            {m.last_latency_ms != null ? `${m.last_latency_ms} ms` : '—'}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#697386] truncate max-w-[260px]">
                            {m.last_message || 'Pending'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : activeTab === 'snmp' ? (
            <SnmpSensorsTab
              deviceId={deviceId}
              open={true}
              onSensorsLoaded={setSnmpCount}
              onSnmpChanged={onSnmpChanged}
            />
          ) : loading && !history ? (
            <div className="space-y-4 py-2">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[...Array(4)].map((_, i) => (
                  <div
                    key={i}
                    className="h-20 rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] animate-pulse"
                  />
                ))}
              </div>
              <div className="h-60 rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] animate-pulse" />
            </div>
          ) : errorMsg ? (
            <div className="p-6 rounded-xl bg-[#FEF2F2] dark:bg-[rgba(239,68,68,0.12)] border border-[#FECACA] dark:border-[#EF4444]/30 text-center space-y-3">
              <div className="font-heading font-semibold text-sm text-[#DF1B41] dark:text-[#EF4444]">
                Failed to load telemetry
              </div>
              <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] font-medium break-words">
                {errorMsg}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void fetchHistory(deviceId, selectedRange)}
              >
                <RefreshCw className="w-4 h-4" /> Retry
              </Button>
            </div>
          ) : dev && sum ? (
            <div className="space-y-5">
              {/* Top Status & Quick Ping Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {dev.is_active ? (
                    <StatusBadge status={dev.last_status} />
                  ) : (
                    <Badge tone="neutral" size="sm" pill>
                      PAUSED
                    </Badge>
                  )}
                  <span className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                    {dev.last_checked_at
                      ? `Last check: ${formatDateTime(dev.last_checked_at)}`
                      : 'Not checked yet'}
                  </span>
                  {dev.gateway_ip && (
                    <Badge
                      tone={
                        dev.gateway_status === 'up'
                          ? 'success'
                          : dev.gateway_status === 'down'
                            ? 'danger'
                            : dev.gateway_status === 'degraded'
                              ? 'warning'
                              : 'neutral'
                      }
                      size="sm"
                      pill
                    >
                      <span className="font-mono">
                        Gateway {dev.gateway_ip} · {(dev.gateway_status ?? 'unknown').toUpperCase()}
                        {dev.gateway_status !== 'down' && dev.gateway_latency_ms != null
                          ? ` ${dev.gateway_latency_ms.toFixed(1)} ms`
                          : ''}
                      </span>
                    </Badge>
                  )}
                  {dev.outage_cause === 'gateway_down' && dev.gateway_ip && (
                    <Badge tone="danger" size="sm" pill>
                      Upstream Gateway {dev.gateway_ip} is DOWN
                    </Badge>
                  )}
                </div>

                <ActionButton
                  label="Ping Now"
                  pendingLabel="Pinging..."
                  successLabel="Queued!"
                  variant="secondary"
                  onAction={handleQuickPing}
                  onActionError={err => {
                    showToast(
                      'Ping Failed',
                      'error',
                      err instanceof Error ? err.message : 'Unable to trigger ping.',
                    )
                  }}
                />
              </div>

              {/* 4 Mini Stat Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
                <div className="p-3.5 rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                    Uptime
                  </div>
                  <div className="font-heading font-bold text-xl mt-1 text-[#30B130] dark:text-[#38C938]">
                    {sum.uptime_percent.toFixed(1)}%
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">{sum.total_checks} checks</div>
                </div>

                <div className="p-3.5 rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                    Avg Latency
                  </div>
                  <div
                    className={`font-heading font-bold text-xl mt-1 ${
                      highLatency ? 'text-[#D97706] dark:text-[#F59E0B]' : 'text-[#30B130] dark:text-[#38C938]'
                    }`}
                  >
                    {sum.avg_ms.toFixed(1)} ms
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                    Warn &gt; {settings.warn_latency_ms} ms
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                    Min / Max
                  </div>
                  <div className="font-heading font-bold text-lg mt-1 text-[#2563EB] dark:text-[#3B82F6]">
                    {sum.min_ms.toFixed(1)} / {sum.max_ms.toFixed(1)} ms
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">RTT range</div>
                </div>

                <div className="p-3.5 rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                    Avg Packet Loss
                  </div>
                  <div className="font-heading font-bold text-xl mt-1" style={{ color: lossColor }}>
                    {sum.avg_packet_loss.toFixed(1)}%
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                    {sum.avg_packet_loss === 0 ? 'No packet loss' : 'Loss detected'}
                  </div>
                </div>
              </div>

              {/* Main 2-Column Split: Left = Latency & Packet Loss Chart, Right = Paginated & Date-Filtered Ping History */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
                {/* Left Column: Chart */}
                <div className="xl:col-span-7 min-w-0 flex flex-col">
                  <div className="flex flex-col h-full rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#161E2E] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
                      <div className="flex items-center gap-2">
                        <Activity className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
                        <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                          Latency &amp; Packet Loss
                        </h3>
                      </div>

                      <div
                        role="tablist"
                        aria-label="Timeframe filter"
                        className="inline-flex items-center gap-1 rounded-lg p-1 bg-[#F3F4F6] dark:bg-[#111827] border border-[#E3E8EE] dark:border-[#1D3B5E]"
                      >
                        {RANGE_OPTIONS.map(opt => {
                          const active = selectedRange === opt.value
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => setSelectedRange(opt.value)}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#635BFF] text-white font-semibold shadow-xs'
                                  : 'text-[#4B5563] dark:text-[#9CA3AF] hover:bg-white dark:hover:bg-[#1F2937]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <div className="relative w-full min-w-0 min-h-[320px] flex-1 flex flex-col">
                      <div
                        className={`flex-1 flex flex-col justify-center transition-opacity duration-150 ${
                          loading ? 'opacity-55 pointer-events-none' : 'opacity-100'
                        }`}
                      >
                        <LatencyChart
                          data={chartPoints}
                          range={history.range}
                          bucketSec={history.bucket_sec}
                          timezone={settings.timezone}
                          hour12={settings.time_format === '12h'}
                          warnThresholdMs={settings.warn_latency_ms}
                          height={320}
                        />
                      </div>
                      {loading && (
                        <div className="absolute top-2 right-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 dark:bg-[#0A2540]/95 border border-[#E3E8EE] dark:border-[#1D3B5E] text-[11px] font-medium text-[#4B5563] dark:text-[#D1D5DB] shadow-xs">
                          <Loader2 className="w-3 h-3 animate-spin text-[#635BFF]" />
                          Updating...
                        </div>
                      )}
                    </div>

                    <div className="shrink-0 flex flex-wrap items-center gap-4 text-[11px] text-[#425466] dark:text-[#ADBDCC] mt-2 pt-2 border-t border-[#F3F4F6] dark:border-[#1F2937]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-0.5 rounded bg-[#30B130] dark:bg-[#38C938]" /> Avg Latency
                      </span>
                      {history.bucket_sec > 0 && (
                        <>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2.5 h-0.5 rounded bg-[#635BFF] dark:bg-[#7A73FF]" /> Max Latency
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2.5 h-0.5 border-t border-dashed border-[#0284C7] dark:border-[#38BDF8]" /> Min Latency
                          </span>
                        </>
                      )}
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-0.5 border-t border-dashed border-[#D97706] dark:border-[#F59E0B]" /> Warn Threshold ({settings.warn_latency_ms} ms)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-[#DF1B41] dark:bg-[#EF4444]" /> Packet Loss (%)
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right Column: Recent Ping History (Date-Filtered + Paginated) */}
                <div className="xl:col-span-5 min-w-0 flex flex-col">
                  <div className="flex flex-col h-full min-h-[440px] xl:min-h-0 rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] overflow-hidden">
                    <div className="shrink-0 px-4 py-3 bg-white dark:bg-[#0A2540] border-b border-[#E3E8EE] dark:border-[#1D3B5E] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-heading text-xs font-bold uppercase tracking-wider text-[#0A2540] dark:text-[#F6F9FC]">
                          <Clock className="w-3.5 h-3.5 text-[#635BFF]" />
                          Recent Ping History
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[#EFF3F7] dark:bg-[#112B4A] text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                          {(pingHistoryPage?.total ?? 0).toLocaleString()}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative flex-1 min-w-[150px]">
                          <Calendar className="w-3.5 h-3.5 text-[#697386] dark:text-[#ADBDCC] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="date"
                            aria-label="Filter ping history by date"
                            value={selectedDate}
                            onChange={e => {
                              setSelectedDate(e.target.value)
                              setHistoryPage(1)
                            }}
                            className="w-full h-[34px] pl-8 pr-2.5 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-xs font-mono text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:border-[#635BFF]"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDate(getLocalTodayStr())
                            setHistoryPage(1)
                          }}
                          className="h-[34px] px-3 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] transition-colors cursor-pointer"
                        >
                          Today
                        </button>

                        {selectedDate && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDate('')
                              setHistoryPage(1)
                            }}
                            className="h-[34px] px-3 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] text-xs font-semibold text-[#697386] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-[#F6F9FC] transition-colors cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="relative flex-1 min-h-0 overflow-y-auto">
                      {pingHistoryLoading && (
                        <div className="absolute inset-0 z-20 bg-white/60 dark:bg-[#0F294A]/60 backdrop-blur-[1px] flex items-center justify-center">
                          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] shadow-sm">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#635BFF]" />
                            Loading history...
                          </div>
                        </div>
                      )}

                      {!pingHistoryPage || pingHistoryPage.items.length === 0 ? (
                        <div className="h-full min-h-[240px] flex flex-col items-center justify-center p-6 text-center space-y-2">
                          <Clock className="w-7 h-7 text-[#697386]/50 dark:text-[#ADBDCC]/50" />
                          <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            No ping records found
                          </div>
                          <p className="text-[11px] text-[#697386] dark:text-[#ADBDCC] max-w-[240px]">
                            {selectedDate
                              ? `No ICMP checks were recorded on ${selectedDate}.`
                              : 'No ICMP check history is available for this device yet.'}
                          </p>
                        </div>
                      ) : (
                        <table className="w-full text-xs">
                          <thead className="sticky top-0 z-10 bg-[#F6F9FC] dark:bg-[#081D36] border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
                            <tr>
                              <th className="px-3.5 py-2.5 text-left font-semibold uppercase tracking-wider text-[10px] text-[#697386] dark:text-[#ADBDCC]">
                                Timestamp
                              </th>
                              <th className="px-3.5 py-2.5 text-left font-semibold uppercase tracking-wider text-[10px] text-[#697386] dark:text-[#ADBDCC]">
                                Status
                              </th>
                              <th className="px-3.5 py-2.5 text-right font-semibold uppercase tracking-wider text-[10px] text-[#697386] dark:text-[#ADBDCC]">
                                Latency
                              </th>
                              <th className="px-3.5 py-2.5 text-right font-semibold uppercase tracking-wider text-[10px] text-[#697386] dark:text-[#ADBDCC]">
                                Loss
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#EFF3F7] dark:divide-[#1D3B5E]">
                            {pingHistoryPage.items.map(item => (
                              <tr
                                key={item.id}
                                className="hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A]/60 transition-colors"
                              >
                                <td className="px-3.5 py-2 font-mono text-[12px] text-[#425466] dark:text-[#ADBDCC] tabular-nums whitespace-nowrap">
                                  {formatDateTime(item.checked_at)}
                                </td>
                                <td className="px-3.5 py-2 whitespace-nowrap">
                                  <StatusBadge status={item.status} />
                                </td>
                                <td className="px-3.5 py-2 text-right font-mono text-[12.5px] font-semibold text-[#0A2540] dark:text-[#F6F9FC] tabular-nums whitespace-nowrap">
                                  {item.latency_ms !== null ? `${item.latency_ms.toFixed(1)} ms` : '—'}
                                </td>
                                <td
                                  className={`px-3.5 py-2 text-right font-mono text-[12.5px] tabular-nums whitespace-nowrap ${
                                    item.packet_loss > 0
                                      ? 'text-[#DF1B41] dark:text-[#EF4444] font-semibold'
                                      : 'text-[#425466] dark:text-[#ADBDCC]'
                                  }`}
                                >
                                  {item.packet_loss.toFixed(0)}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>

                    <div className="shrink-0 px-4 py-2.5 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC] tabular-nums">
                        Page {pingHistoryPage?.page ?? 1} of {pingHistoryPage?.total_pages ?? 1} (
                        {(pingHistoryPage?.total ?? 0).toLocaleString()} entries)
                      </span>

                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={!pingHistoryPage || pingHistoryPage.page <= 1 || pingHistoryLoading}
                          onClick={() => setHistoryPage(p => Math.max(1, p - 1))}
                          className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[6px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          Previous
                        </button>

                        {(() => {
                          const totalP = pingHistoryPage?.total_pages ?? 1
                          const curP = pingHistoryPage?.page ?? 1
                          const pages: (number | 'ellipsis')[] = []
                          if (totalP <= 5) {
                            for (let i = 1; i <= totalP; i += 1) pages.push(i)
                          } else {
                            pages.push(1)
                            if (curP > 3) pages.push('ellipsis')
                            for (let i = Math.max(2, curP - 1); i <= Math.min(totalP - 1, curP + 1); i += 1) {
                              pages.push(i)
                            }
                            if (curP < totalP - 2) pages.push('ellipsis')
                            pages.push(totalP)
                          }
                          return pages.map((p, idx) =>
                            p === 'ellipsis' ? (
                              <span
                                key={`el-${idx}`}
                                className="px-1 text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC] select-none"
                              >
                                …
                              </span>
                            ) : (
                              <button
                                key={p}
                                type="button"
                                disabled={pingHistoryLoading || p === curP}
                                onClick={() => setHistoryPage(p)}
                                className={`min-w-[28px] h-7 px-1.5 rounded-[6px] text-xs font-mono font-semibold border transition-colors tabular-nums ${
                                  p === curP
                                    ? 'bg-[#635BFF] border-[#635BFF] text-white cursor-default'
                                    : 'bg-white dark:bg-[#0A2540] border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] cursor-pointer'
                                }`}
                              >
                                {p}
                              </button>
                            ),
                          )
                        })()}

                        <button
                          type="button"
                          disabled={
                            !pingHistoryPage ||
                            pingHistoryPage.page >= pingHistoryPage.total_pages ||
                            pingHistoryLoading
                          }
                          onClick={() =>
                            setHistoryPage(p => Math.min(pingHistoryPage?.total_pages ?? p, p + 1))
                          }
                          className="inline-flex items-center gap-1 h-7 px-2.5 rounded-[6px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
                        >
                          Next
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
