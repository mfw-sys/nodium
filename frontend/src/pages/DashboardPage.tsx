import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { format, subDays } from 'date-fns'
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Eye,
  FolderKanban,
  Globe,
  MoreHorizontal,
  Radar,
  Share2,
  ShieldCheck,
  Zap,
} from 'lucide-react'
import {
  ActionButton,
  DateRangePicker,
  DropdownMenu,
  SearchField,
  Select,
  type DateRange,
} from '../components/arc'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useTheme } from '../contexts/ThemeContext'
import { KpiCard, GroupSummaryCard } from '../components/Logo'
import { getDashboardSummary, getNetworkRoutingVpnSummary, pingAll, pingDevice } from '../api'
import { subscribeSseEvent } from '../useSSE'
import type { DashboardSummary, RecentLog, RoutingVpnSummaryResponse, SSEPingUpdate } from '../types'

interface DashboardPageProps {
  sseTick: number
  lastSseUpdate?: SSEPingUpdate | null
  onShareGroup?: (groupId: number) => void
}

export default function DashboardPage({
  sseTick,
  onShareGroup,
}: DashboardPageProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { settings, formatTime } = useSettings()
  const { isDark } = useTheme()

  // Filters
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  const [dateRange, setDateRange] = useState<DateRange>(() => ({
    start: subDays(new Date(), 7),
    end: new Date(),
  }))

  // Data
  const [summary, setSummary] = useState<DashboardSummary | null>(null)
  const [routingVpnSummary, setRoutingVpnSummary] = useState<RoutingVpnSummaryResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const startDate = format(dateRange.start, 'yyyy-MM-dd')
  const endDate = format(dateRange.end, 'yyyy-MM-dd')

  const loadSummary = useCallback(async () => {
    try {
      const data = await getDashboardSummary({
        q: search,
        group_id: groupFilter ? Number(groupFilter) : undefined,
        start_date: startDate,
        end_date: endDate,
      })
      setSummary(data)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load summary'
      showToast('Load Failed', 'error', msg)
    } finally {
      setLoading(false)
    }
  }, [search, groupFilter, startDate, endDate, showToast])

  useEffect(() => {
    loadSummary()
  }, [loadSummary, sseTick])

  useEffect(() => {
    void getNetworkRoutingVpnSummary().then(setRoutingVpnSummary).catch(() => {})
    return subscribeSseEvent('bgp_vpn_update', () => {
      void getNetworkRoutingVpnSummary().then(setRoutingVpnSummary).catch(() => {})
    })
  }, [])

  const handlePingAll = async () => {
    await pingAll()
    showToast('Ping All Started', 'neutral', 'Manual ping check queued for all active devices.')
    setTimeout(loadSummary, 2000)
  }

  const groupOptions = [
    { value: '__all__', label: 'All Groups' },
    ...(summary
      ? summary.group_summaries.map(g => ({
          value: String(g.group_id),
          label:
            (g.parent_id ?? null) === null && g.group_name.toLowerCase() === 'root'
              ? 'root (Default)'
              : g.full_path || g.group_name,
        }))
      : []),
  ]

  const highLatency = summary ? summary.avg_latency_ms > settings.warn_latency_ms : false

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Page Title */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-extrabold text-[#0A2540] dark:text-[#F6F9FC] tracking-tight">
            Monitoring Overview
          </h1>
          <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-0.5">
            Real-time ICMP latency, packet loss, and host availability.
          </p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap gap-3 items-center">
        <div className="flex-1 min-w-[210px]">
          <SearchField
            label="Search devices"
            hideLabel
            shortcut="/"
            value={search}
            onValueChange={setSearch}
            placeholder="Search device / IP..."
          />
        </div>

        <div className="min-w-[170px]">
          <Select
            label="Filter by group"
            hideLabel
            value={groupFilter || '__all__'}
            onValueChange={v => setGroupFilter(v === '__all__' ? '' : v)}
            options={groupOptions}
          />
        </div>

        <DateRangePicker
          label="Log date range"
          value={dateRange}
          onChange={setDateRange}
        />

        <ActionButton
          label="Ping All Now"
          pendingLabel="Pinging..."
          successLabel="Done!"
          onAction={handlePingAll}
          onActionError={(err) => {
            showToast('Ping Failed', 'error', err instanceof Error ? err.message : 'Unable to trigger ping all.')
          }}
          variant="primary"
        />
      </div>

      {/* KPI Cards */}
      {loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="card p-4 sm:p-5 h-28 animate-pulse bg-white dark:bg-[#0A2540]" />
          ))}
        </div>
      ) : summary ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <KpiCard
            title="Total Devices"
            value={summary.total_devices}
            subtitle={`${summary.total_groups} Groups`}
            accentColor={isDark ? '#3B82F6' : '#2563EB'}
            iconBg={isDark ? 'rgba(59, 130, 246, 0.15)' : '#EFF6FF'}
            icon={<Globe className="w-5 h-5" />}
          />
          <KpiCard
            title="Online (UP)"
            value={summary.up}
            subtitle={`${summary.total_devices > 0 ? Math.round((summary.up / summary.total_devices) * 100) : 0}% uptime`}
            accentColor={isDark ? '#22C55E' : '#16A34A'}
            iconBg={isDark ? 'rgba(34, 197, 94, 0.15)' : '#F0FDF4'}
            icon={<CheckCircle2 className="w-5 h-5" />}
          />
          <KpiCard
            title="Offline (DOWN)"
            value={summary.down}
            subtitle={summary.warn > 0 ? `${summary.warn} WARN` : 'All clear'}
            accentColor={isDark ? '#EF4444' : '#DF1B41'}
            iconBg={isDark ? 'rgba(239, 68, 68, 0.15)' : '#FEF2F2'}
            icon={<AlertOctagon className="w-5 h-5" />}
          />
          <KpiCard
            title="Avg Latency"
            value={`${summary.avg_latency_ms.toFixed(1)}ms`}
            subtitle={`${summary.avg_packet_loss.toFixed(1)}% packet loss`}
            accentColor={highLatency ? (isDark ? '#F59E0B' : '#D97706') : (isDark ? '#38C938' : '#30B130')}
            iconBg={
              highLatency
                ? isDark
                  ? 'rgba(245, 158, 11, 0.15)'
                  : '#FFFBEB'
                : isDark
                  ? 'rgba(20, 184, 166, 0.14)'
                  : '#F0FDFA'
            }
            icon={<Activity className="w-5 h-5" />}
          />
        </div>
      ) : null}

      {/* Overview Content */}
      {summary && (
        <div className="space-y-5 mt-5">
          <div>
            <div className="section-title">
              <FolderKanban className="w-4 h-4 text-[#30B130]" />
              <span>Group Summaries</span>
            </div>
            {summary.group_summaries.length === 0 ? (
              <div className="card p-6 text-center text-[#6B7280] text-sm">
                No groups yet. Add a group in the Device tab.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {summary.group_summaries.map(g => {
                  const canShare =
                    Boolean(onShareGroup) &&
                    (user?.is_system_admin === true ||
                      (user?.allowed_status_groups ?? []).includes('*') ||
                      (user?.allowed_status_groups ?? []).includes(g.group_id))
                  return (
                    <div key={g.group_id} className="relative group">
                      <GroupSummaryCard
                        name={g.full_path || g.group_name}
                        total={g.total}
                        up={g.up}
                        warn={g.warn}
                        down={g.down}
                        avgMs={g.avg_ms}
                      />
                      {canShare && (
                        <button
                          type="button"
                          onClick={() => onShareGroup?.(g.group_id)}
                          title="Share Read-Only Status Page"
                          aria-label={`Share Read-Only Status Page for ${g.full_path || g.group_name}`}
                          className="absolute top-3 right-3 p-1.5 rounded-lg bg-white/95 dark:bg-[#0A2540]/95 border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#6B7280] hover:text-[#635BFF] dark:text-[#ADBDCC] dark:hover:text-[#635BFF] shadow-xs transition-colors cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <div>
            <div className="section-title">
              <Radar className="w-4 h-4 text-[#2563EB]" />
              <span>Device Status</span>
            </div>
            <DeviceStatusTable
              logs={summary.recent_logs}
              formatTime={formatTime}
              onPingDevice={async (id) => {
                try {
                  await pingDevice(id)
                  showToast('Ping Triggered', 'neutral', 'Running ICMP check for target device.')
                  setTimeout(loadSummary, 2000)
                } catch (e: unknown) {
                  showToast('Ping Failed', 'error', e instanceof Error ? e.message : 'Unable to trigger ping.')
                }
              }}
              onViewDetail={log => navigate(`/devices/${log.device_id}/icmp`)}
            />
          </div>

          {routingVpnSummary && (routingVpnSummary.bgp_total > 0 || routingVpnSummary.ipsec_total > 0) && (
            <div className="space-y-3">
              <div className="section-title">
                <ShieldCheck className="w-4 h-4 text-[#635BFF]" />
                <span>BGP &amp; IPSec VPN Status</span>
              </div>
              <div className="card-white p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[#697386] dark:text-[#ADBDCC]">BGP Peers</div>
                    <div className="text-lg font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC]">
                      <span className="text-[#30B130]">{routingVpnSummary.bgp_established}</span> / {routingVpnSummary.bgp_total} Established
                    </div>
                  </div>
                  {routingVpnSummary.bgp_down > 0 && (
                    <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#DF1B41]/15 text-[#DF1B41]">
                      {routingVpnSummary.bgp_down} Down
                    </span>
                  )}
                </div>
                <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[#697386] dark:text-[#ADBDCC]">IPSec VPN Tunnels</div>
                    <div className="text-lg font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC]">
                      <span className="text-[#30B130]">{routingVpnSummary.ipsec_up}</span> / {routingVpnSummary.ipsec_total} Up
                    </div>
                  </div>
                  {routingVpnSummary.ipsec_down > 0 && (
                    <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#DF1B41]/15 text-[#DF1B41]">
                      {routingVpnSummary.ipsec_down} Down
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ===== Device Status Table =====
function DeviceStatusTable({
  logs,
  formatTime,
  onPingDevice,
  onViewDetail,
}: {
  logs: RecentLog[]
  formatTime: (v: string | null | undefined) => string
  onPingDevice: (id: number) => void
  onViewDetail: (log: RecentLog) => void
}) {
  const latestByDevice = new Map<number, RecentLog>()
  for (const log of logs) {
    if (!latestByDevice.has(log.device_id)) {
      latestByDevice.set(log.device_id, log)
    }
  }
  const rows = Array.from(latestByDevice.values())

  if (rows.length === 0) {
    return <div className="card p-8 text-center text-[#425466] dark:text-[#ADBDCC] text-sm">No data yet. Run a ping!</div>
  }

  return (
    <div className="card-white overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-white dark:bg-[#0A2540]">
          <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
            {['Device', 'IP', 'Group', 'Status', 'Min', 'Avg', 'Max', 'Loss %', 'Last Check', 'Actions'].map(h => (
              <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <motion.tr
              key={row.device_id}
              className="border-b border-[#F3F4F6] dark:border-[#1F2937] last:border-b-0 hover:bg-[#F9FAFB] dark:hover:bg-[#1F2937] transition-colors"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
            >
              <td className="px-4 py-3 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{row.device_name || `Device #${row.device_id}`}</td>
              <td className="px-4 py-3 font-mono text-xs text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">{row.ip_address}</td>
              <td className="px-4 py-3 text-[#425466] dark:text-[#ADBDCC]">{row.group_name}</td>
              <td className="px-4 py-3"><StatusBadge status={row.status} /></td>
              <td className="px-4 py-3 text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">{row.min_ms.toFixed(1)}</td>
              <td className="px-4 py-3 text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">{row.avg_ms.toFixed(1)}</td>
              <td className="px-4 py-3 text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">{row.max_ms.toFixed(1)}</td>
              <td className="px-4 py-3 text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">{row.packet_loss.toFixed(0)}%</td>
              <td className="px-4 py-3 text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                {formatTime(row.checked_at)}
              </td>
              <td className="px-4 py-3">
                <DropdownMenu
                  ariaLabel={`Actions for ${row.device_name}`}
                  icon={<MoreHorizontal className="w-4 h-4" />}
                  items={[
                    {
                      label: 'Ping Now',
                      icon: <Zap className="w-4 h-4" />,
                      onSelect: () => onPingDevice(row.device_id),
                    },
                    {
                      label: 'View Detail',
                      icon: <Eye className="w-4 h-4" />,
                      onSelect: () => onViewDetail(row),
                    },
                  ]}
                />
              </td>
            </motion.tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
