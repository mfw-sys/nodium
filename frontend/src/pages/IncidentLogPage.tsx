import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Clock,
  Download,
  Pencil,
  RefreshCw,
  Repeat,
  X,
} from 'lucide-react'
import { getIncidents, getIncidentsExportUrl, updateIncidentNote } from '../api'
import { useToast } from '../components/ToastProvider'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  Input,
  Pagination,
  SearchField,
  Select,
  Textarea,
} from '../components/arc'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import type {
  IncidentGroupOption,
  IncidentItem,
  IncidentRange,
  IncidentSummary,
  SSEPingUpdate,
} from '../types'

interface IncidentLogPageProps {
  incidentTick?: number
  lastSseUpdate?: SSEPingUpdate | null
}

type StatusFilter = 'all' | 'ongoing' | 'resolved'
type SortField = 'started_at' | 'duration_sec'
type SortDir = 'desc' | 'asc'

const RANGE_OPTIONS: { value: IncidentRange; label: string }[] = [
  { value: '24h', label: 'Last 24 Hours' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
  { value: '90d', label: 'Last 90 Days' },
  { value: 'all', label: 'All Time' },
]

const ROWS_PER_PAGE_OPTIONS = [
  { value: '10', label: '10' },
  { value: '20', label: '20' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
]

const ROOT_CAUSE_PRESETS = [
  'FO Cut',
  'Power Outage / PLN',
  'Router / CPE Issue',
  'ISP / Backbone',
  'Starlink / Weather',
  'Planned Maintenance',
]

function formatDurationHuman(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(secs / 86400)
  const hours = Math.floor((secs % 86400) / 3600)
  const minutes = Math.floor((secs % 3600) / 60)
  const seconds = secs % 60

  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0) parts.push(`${minutes}m`)
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`)
  return parts.join(' ')
}

export default function IncidentLogPage({
  incidentTick = 0,
}: IncidentLogPageProps) {
  const { hasPermission } = useAuth()
  const { formatDateTime } = useSettings()
  const navigate = useNavigate()
  const { showToast } = useToast()

  const canEditNotes = hasPermission('device.actions')

  // Filters & Pagination
  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [rangeFilter, setRangeFilter] = useState<IncidentRange>('30d')
  const [groupFilter, setGroupFilter] = useState<string>('ALL')
  const [deviceIdFilter, setDeviceIdFilter] = useState<{ id: number; name: string } | null>(null)
  const [sortBy, setSortBy] = useState<SortField>('started_at')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  // Data
  const [items, setItems] = useState<IncidentItem[]>([])
  const [summary, setSummary] = useState<IncidentSummary>({
    total_incidents: 0,
    ongoing_count: 0,
    resolved_count: 0,
    total_downtime_sec: 0,
    avg_duration_sec: 0,
    top_recurring_device: null,
  })
  const [groups, setGroups] = useState<IncidentGroupOption[]>([])
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(true)
  const [nowMs, setNowMs] = useState(() => Date.now())

  // Edit Note Dialog
  const [editTarget, setEditTarget] = useState<IncidentItem | null>(null)
  const [rootCauseInput, setRootCauseInput] = useState('')
  const [notesInput, setNotesInput] = useState('')
  const [savingNote, setSavingNote] = useState(false)

  // Debounce search (~300ms)
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput)
      setPage(1)
    }, 300)
    return () => window.clearTimeout(t)
  }, [searchInput])

  // Live 1s clock for ongoing outage durations
  useEffect(() => {
    const hasOngoing = items.some(i => i.status === 'ongoing') || summary.ongoing_count > 0
    if (!hasOngoing) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [items, summary.ongoing_count])

  const loadData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true)
      try {
        const res = await getIncidents({
          page,
          page_size: pageSize,
          status: statusFilter,
          range: rangeFilter,
          group_id: groupFilter !== 'ALL' ? Number(groupFilter) : null,
          device_id: deviceIdFilter ? deviceIdFilter.id : null,
          search: debouncedSearch,
          sort_by: sortBy,
          sort_dir: sortDir,
        })
        setItems(res.items)
        setSummary(res.summary)
        setGroups(res.groups)
        setTotal(res.total)
        setTotalPages(res.total_pages)
        if (res.page !== page) setPage(res.page)
      } catch (err) {
        if (!opts?.silent) {
          showToast(
            'Failed to Load Incidents',
            'error',
            err instanceof Error ? err.message : 'Unable to fetch incident logs',
          )
        }
      } finally {
        setLoading(false)
      }
    },
    [
      page,
      pageSize,
      statusFilter,
      rangeFilter,
      groupFilter,
      deviceIdFilter,
      debouncedSearch,
      sortBy,
      sortDir,
      showToast,
    ],
  )

  useEffect(() => {
    void loadData()
  }, [loadData])

  // Smooth SSE refresh on incident_update
  useEffect(() => {
    if (incidentTick === 0) return
    void loadData({ silent: true })
  }, [incidentTick, loadData])

  const groupOptions = useMemo(
    () => [
      { value: 'ALL', label: 'All Groups' },
      ...groups.map(g => ({
        value: String(g.id),
        label: g.full_path || g.name,
      })),
    ],
    [groups],
  )

  const handleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortDir(prev => (prev === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortBy(field)
      setSortDir('desc')
    }
    setPage(1)
  }

  const getLiveDurationSec = (item: IncidentItem): number => {
    if (item.status === 'resolved') return item.duration_sec
    const startedMs = Date.parse(item.started_at)
    if (Number.isNaN(startedMs)) return item.duration_sec
    return Math.max(0, Math.floor((nowMs - startedMs) / 1000))
  }

  const openEditModal = (item: IncidentItem) => {
    setEditTarget(item)
    setRootCauseInput(item.root_cause ?? '')
    setNotesInput(item.notes ?? '')
  }

  const handleSaveNote = async () => {
    if (!editTarget || !canEditNotes) return
    setSavingNote(true)
    try {
      const updated = await updateIncidentNote(editTarget.id, {
        root_cause: rootCauseInput.trim() || null,
        notes: notesInput.trim() || null,
      })
      setItems(prev => prev.map(it => (it.id === updated.id ? updated : it)))
      setEditTarget(null)
      showToast('Incident note saved', 'success')
    } catch (err) {
      showToast(
        'Save Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to save incident note',
      )
    } finally {
      setSavingNote(false)
    }
  }

  const handleExportCsv = () => {
    const url = getIncidentsExportUrl({
      status: statusFilter,
      range: rangeFilter,
      group_id: groupFilter !== 'ALL' ? Number(groupFilter) : null,
      device_id: deviceIdFilter ? deviceIdFilter.id : null,
      search: debouncedSearch,
      sort_by: sortBy,
      sort_dir: sortDir,
    })
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1
  const rangeEnd = Math.min(page * pageSize, total)

  const renderSortIcon = (field: SortField) => {
    if (sortBy !== field) return <ArrowUpDown className="w-3.5 h-3.5 opacity-50" />
    return sortDir === 'desc' ? (
      <ArrowDown className="w-3.5 h-3.5 text-[#635BFF]" />
    ) : (
      <ArrowUp className="w-3.5 h-3.5 text-[#635BFF]" />
    )
  }

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 border border-[#635BFF]/20 flex items-center justify-center text-[#635BFF] shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-heading text-2xl font-extrabold text-[#0A2540] dark:text-[#F6F9FC] tracking-tight">
              Incident &amp; Downtime Log
            </h1>
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-0.5">
              Chronological summary of device outages, downtime duration, recurring disruptions, and root cause notes.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button variant="secondary" size="md" onClick={handleExportCsv} disabled={total === 0}>
            <Download className="w-4 h-4" />
            Export CSV
          </Button>
          <Button
            variant="ghost"
            size="md"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Section 1: Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: Active / Ongoing Outages */}
        <div className="card p-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
              Active / Ongoing Outages
            </div>
            <div
              className={`text-2xl font-heading font-bold tabular-nums mt-1 ${
                summary.ongoing_count > 0
                  ? 'text-[#DF1B41]'
                  : 'text-[#30B130]'
              }`}
            >
              {summary.ongoing_count}
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
              {summary.ongoing_count > 0 ? 'Requires attention' : 'All Clear'}
            </div>
          </div>
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              summary.ongoing_count > 0
                ? 'bg-[#FEF2F2] text-[#DF1B41] dark:bg-[#DF1B41]/15'
                : 'bg-[#F0FDFA] text-[#30B130] dark:bg-[#30B130]/15'
            }`}
          >
            {summary.ongoing_count > 0 ? (
              <span className="relative flex h-3 w-3">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#DF1B41] opacity-75" />
                <span className="relative inline-flex rounded-full h-3 w-3 bg-[#DF1B41]" />
              </span>
            ) : (
              <CheckCircle2 className="w-5 h-5" />
            )}
          </div>
        </div>

        {/* Card 2: Total Incidents */}
        <div className="card p-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
              Total Incidents
            </div>
            <div className="text-2xl font-heading font-bold tabular-nums text-[#0A2540] dark:text-[#F6F9FC] mt-1">
              {summary.total_incidents}
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums mt-0.5">
              {summary.ongoing_count} ongoing · {summary.resolved_count} resolved
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 text-[#635BFF] flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
        </div>

        {/* Card 3: Total & Avg Downtime */}
        <div className="card p-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
              Total &amp; Avg Downtime
            </div>
            <div className="text-2xl font-heading font-bold tabular-nums text-[#0A2540] dark:text-[#F6F9FC] mt-1">
              {formatDurationHuman(summary.total_downtime_sec)}
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums mt-0.5">
              Avg {formatDurationHuman(summary.avg_duration_sec)} / incident
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#EFF3F7] dark:bg-[#112B4A] text-[#4B5563] dark:text-[#D1D5DB] flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
        </div>

        {/* Card 4: Most Recurring Device */}
        <div className="card p-4 flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
              Most Recurring Device
            </div>
            {summary.top_recurring_device ? (
              <button
                type="button"
                onClick={() => {
                  const top = summary.top_recurring_device
                  if (!top || top.device_id == null) return
                  setDeviceIdFilter({ id: top.device_id, name: top.device_name })
                  setPage(1)
                }}
                disabled={summary.top_recurring_device.device_id == null}
                title="Click to filter incidents for this device"
                className="text-left w-full group cursor-pointer disabled:cursor-default mt-1"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-heading font-bold text-base text-[#0A2540] dark:text-[#F6F9FC] truncate group-hover:text-[#635BFF] transition-colors">
                    {summary.top_recurring_device.device_name}
                  </span>
                  <Badge tone="warning" size="sm" pill>
                    {summary.top_recurring_device.count}x outages
                  </Badge>
                </div>
                <div className="text-xs text-[#425466] dark:text-[#ADBDCC] truncate mt-0.5">
                  {summary.top_recurring_device.group_path}
                </div>
              </button>
            ) : (
              <div className="text-sm font-medium text-[#9CA3AF] dark:text-[#6B7280] mt-2">
                No outages recorded
              </div>
            )}
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#FFFBEB] dark:bg-[#D97706]/15 text-[#D97706] flex items-center justify-center shrink-0">
            <Repeat className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Section 2: Compact Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-[220px]">
          <SearchField
            label="Search incidents"
            hideLabel
            placeholder="Search device, IP, group, root cause, or notes..."
            value={searchInput}
            onValueChange={setSearchInput}
          />
        </div>

        <div className="min-w-[195px]">
          <Select
            label="Filter group"
            hideLabel
            value={groupFilter}
            onValueChange={val => {
              setGroupFilter(val)
              setPage(1)
            }}
            options={groupOptions}
          />
        </div>

        <div className="min-w-[165px]">
          <Select
            label="Time range"
            hideLabel
            value={rangeFilter}
            onValueChange={val => {
              setRangeFilter(val as IncidentRange)
              setPage(1)
            }}
            options={RANGE_OPTIONS}
          />
        </div>

        {/* Status Segmented Control (exact Button size="md" height & radius) */}
        <div
          role="group"
          aria-label="Filter by incident status"
          className="inline-flex items-center h-[var(--control-height-md)] rounded-[var(--radius-control)] border border-[var(--border-input)] bg-[var(--surface-input)] p-0.5 gap-0.5"
        >
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'ongoing', label: 'Ongoing' },
              { key: 'resolved', label: 'Resolved' },
            ] as const
          ).map(opt => {
            const active = statusFilter === opt.key
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setStatusFilter(opt.key)
                  setPage(1)
                }}
                className={`inline-flex items-center justify-center h-full px-3 rounded-[calc(var(--radius-control)-2px)] text-sm leading-[var(--leading-body)] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#635BFF] text-white font-semibold shadow-xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
                }`}
              >
                {opt.label}
              </button>
            )
          })}
        </div>

        {deviceIdFilter && (
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              setDeviceIdFilter(null)
              setPage(1)
            }}
          >
            <X className="w-3.5 h-3.5" />
            Device: {deviceIdFilter.name}
          </Button>
        )}
      </div>

      {/* Section 3: Incident & Downtime Table */}
      <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F9FAFB] dark:bg-[#161E2E] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Device</th>
                <th className="py-3 px-4">Group</th>
                <th className="py-3 px-4 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('started_at')}
                    title="Sort by Down Since"
                    className="inline-flex items-center gap-1 hover:text-[#111827] dark:hover:text-[#F9FAFB] cursor-pointer uppercase"
                  >
                    <span>Down Since</span>
                    {renderSortIcon('started_at')}
                  </button>
                </th>
                <th className="py-3 px-4 whitespace-nowrap">Resolved At</th>
                <th className="py-3 px-4 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('duration_sec')}
                    title="Sort by Duration"
                    className="inline-flex items-center gap-1 hover:text-[#111827] dark:hover:text-[#F9FAFB] cursor-pointer uppercase"
                  >
                    <span>Duration</span>
                    {renderSortIcon('duration_sec')}
                  </button>
                </th>
                <th className="py-3 px-4">Root Cause / Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                    Loading incident &amp; downtime logs...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center">
                    <div className="flex flex-col items-center gap-2 text-[#425466] dark:text-[#ADBDCC]">
                      <CheckCircle2 className="w-8 h-8 text-[#30B130] opacity-60" />
                      <p className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                        No incidents match the current filters.
                      </p>
                      <p className="text-xs">
                        Try widening the time range or clearing your search/status filter.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                items.map(item => {
                  const isOngoing = item.status === 'ongoing'
                  const liveDuration = getLiveDurationSec(item)
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E] transition-colors align-top"
                    >
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {isOngoing ? (
                          <Badge tone="danger" size="sm" pill dot>
                            Ongoing
                          </Badge>
                        ) : (
                          <Badge color="teal" size="sm" pill>
                            Resolved
                          </Badge>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            {item.device_name}
                          </span>
                          {item.sensor_type && item.sensor_type !== 'ping' && item.sensor_name && (
                            <Badge color="teal" size="sm">
                              SNMP: {item.sensor_name}
                            </Badge>
                          )}
                          {item.repeat_count >= 2 && (
                            <Badge tone="warning" size="sm" pill>
                              Recurring ({item.repeat_count}x)
                            </Badge>
                          )}
                          {item.device_exists && item.device_id != null && (
                            <button
                              type="button"
                              onClick={() => navigate(`/devices/${item.device_id}/icmp`)}
                              title="View Latency Chart"
                              aria-label={`View Latency Chart for ${item.device_name}`}
                              className="inline-flex items-center justify-center p-1 rounded-md text-[#6B7280] hover:text-[#635BFF] hover:bg-[#635BFF]/10 dark:text-[#9CA3AF] dark:hover:text-[#7A73FF] transition-colors cursor-pointer"
                            >
                              <Activity className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        {item.ip_address && (
                          <div className="text-xs font-mono text-[#425466] dark:text-[#ADBDCC] tabular-nums mt-0.5">
                            {item.ip_address}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-xs text-[#4B5563] dark:text-[#D1D5DB]">
                        {item.group_path || 'root'}
                      </td>

                      <td className="py-3.5 px-4 text-xs text-[#4B5563] dark:text-[#D1D5DB] tabular-nums whitespace-nowrap">
                        {formatDateTime(item.started_at)}
                      </td>

                      <td className="py-3.5 px-4 text-xs tabular-nums whitespace-nowrap">
                        {isOngoing ? (
                          <span className="font-semibold text-[#DF1B41]">Still Down</span>
                        ) : (
                          <span className="text-[#4B5563] dark:text-[#D1D5DB]">
                            {formatDateTime(item.resolved_at)}
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-xs font-semibold tabular-nums whitespace-nowrap text-[#0A2540] dark:text-[#F6F9FC]">
                        {formatDurationHuman(liveDuration)}
                      </td>

                      <td className="py-3.5 px-4 min-w-[220px] max-w-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            {item.root_cause ? (
                              <Badge tone="neutral" size="sm" pill>
                                {item.root_cause}
                              </Badge>
                            ) : null}
                            {item.notes ? (
                              <p
                                title={item.notes}
                                className="text-xs text-[#4B5563] dark:text-[#D1D5DB] line-clamp-2 break-words"
                              >
                                {item.notes}
                              </p>
                            ) : !item.root_cause ? (
                              <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">
                                —
                              </span>
                            ) : null}
                          </div>

                          {canEditNotes && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => openEditModal(item)}
                              title="Edit Root Cause / Notes"
                              aria-label={`Edit Root Cause / Notes for ${item.device_name}`}
                              className="!px-2 !min-w-0 shrink-0"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Section 4: Pagination Footer */}
        <div className="border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F9FAFB]/70 dark:bg-[#161E2E]/60 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
            {total === 0
              ? 'Showing 0 of 0 incidents'
              : `Showing ${rangeStart}–${rangeEnd} of ${total} incidents`}
          </div>

          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap">
                Rows per page
              </span>
              <div className="w-20">
                <Select
                  label=""
                  value={String(pageSize)}
                  onValueChange={val => {
                    setPageSize(Number(val) || 20)
                    setPage(1)
                  }}
                  options={ROWS_PER_PAGE_OPTIONS}
                />
              </div>
            </div>

            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        </div>
      </div>

      {/* Modal Edit Root Cause & Notes */}
      <Dialog
        open={editTarget !== null}
        onOpenChange={open => {
          if (!open && !savingNote) setEditTarget(null)
        }}
      >
        <DialogContent
          title="Edit Incident Note"
          description={
            editTarget
              ? `${editTarget.device_name} · Started ${formatDateTime(editTarget.started_at)} · Duration ${formatDurationHuman(getLiveDurationSec(editTarget))}`
              : ''
          }
          className="max-w-lg"
        >
          <form
            onSubmit={e => {
              e.preventDefault()
              void handleSaveNote()
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#425466] dark:text-[#ADBDCC]">
                Quick Root Cause Presets
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ROOT_CAUSE_PRESETS.map(preset => {
                  const selected = rootCauseInput.trim() === preset
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setRootCauseInput(preset)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#635BFF] border-[#635BFF] text-white font-semibold'
                          : 'bg-[#F9FAFB] dark:bg-[#161E2E] border-[#E3E8EE] dark:border-[#1D3B5E] text-[#374151] dark:text-[#D1D5DB] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
                      }`}
                    >
                      {preset}
                    </button>
                  )
                })}
              </div>
            </div>

            <Input
              label="Root Cause"
              value={rootCauseInput}
              onChange={e => setRootCauseInput(e.target.value)}
              placeholder="e.g. FO Cut, Power Outage / PLN"
              maxLength={200}
            />

            <Textarea
              label="Notes / Ticket No."
              value={notesInput}
              onChange={e => setNotesInput(e.target.value)}
              placeholder="Ticket number, PIC, or brief chronology..."
              rows={3}
            />

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setEditTarget(null)}
                disabled={savingNote}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={savingNote}>
                Save Note
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
