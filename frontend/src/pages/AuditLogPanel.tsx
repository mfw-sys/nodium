import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw, ScrollText, ShieldAlert } from 'lucide-react'
import { getAuditLogs } from '../api'
import { Badge, Button, SearchField, Select } from '../components/arc'
import { useToast } from '../components/ToastProvider'
import { useSettings } from '../contexts/SettingsContext'
import type { AuditLogItem } from '../types'

const CATEGORY_OPTIONS = [
  { value: 'all', label: 'All Categories' },
  { value: 'auth', label: 'Auth' },
  { value: 'device', label: 'Device' },
  { value: 'group', label: 'Group' },
  { value: 'user', label: 'User' },
  { value: 'role', label: 'Role' },
  { value: 'settings', label: 'Settings' },
  { value: 'session', label: 'Session' },
  { value: 'system', label: 'System' },
]

const PAGE_SIZE_OPTIONS = [
  { value: '25', label: '25 / page' },
  { value: '50', label: '50 / page' },
  { value: '100', label: '100 / page' },
]

function actionBadgeTone(action: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  const lower = action.toLowerCase()
  if (
    lower.includes('delete') ||
    lower.includes('revoke') ||
    lower.includes('purge') ||
    lower.includes('failed')
  ) {
    return 'danger'
  }
  if (
    lower.includes('create') ||
    lower === 'auth.login' ||
    lower.includes('resume') ||
    lower.includes('backup')
  ) {
    return 'success'
  }
  if (lower.includes('pause') || lower.includes('reset_totp') || lower.includes('vacuum')) {
    return 'warning'
  }
  if (lower === 'auth.logout') {
    return 'neutral'
  }
  return 'info'
}

export default function AuditLogPanel() {
  const { showToast } = useToast()
  const { formatDateTime } = useSettings()

  const [items, setItems] = useState<AuditLogItem[]>([])
  const [actors, setActors] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState('25')

  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [actor, setActor] = useState('all')

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  const loadLogs = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (opts?.silent) {
        setRefreshing(true)
      } else {
        setLoading(true)
      }
      setError(null)
      try {
        const res = await getAuditLogs({
          q: debouncedQuery,
          category,
          actor,
          page,
          page_size: Number(pageSize) || 25,
        })
        setItems(res.items)
        setTotal(res.total)
        setTotalPages(Math.max(1, res.total_pages))
        if (res.page !== page) {
          setPage(res.page)
        }
        setActors(res.actors)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load audit logs'
        setError(msg)
        showToast(msg, 'error')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [actor, category, debouncedQuery, page, pageSize, showToast]
  )

  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const actorOptions = [
    { value: 'all', label: 'All Actors' },
    ...actors.map((name) => ({ value: name, label: name })),
  ]

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 border border-[#635BFF]/20 flex items-center justify-center text-[#635BFF]">
            <ScrollText size={20} />
          </div>
          <div>
            <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
              Audit Log
            </h1>
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Immutable security trail of authentication, RBAC, device, and system events.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="neutral" size="sm" pill>
            {total.toLocaleString()} {total === 1 ? 'event' : 'events'}
          </Badge>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadLogs({ silent: true })}
            loading={refreshing}
          >
            <RefreshCw size={14} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <SearchField
              label="Search audit events"
              hideLabel
              placeholder="Search actor, action, target, details, or IP..."
              value={searchInput}
              onValueChange={setSearchInput}
            />
          </div>
          <div className="md:col-span-3">
            <Select
              label="Category"
              value={category}
              onValueChange={(val) => {
                setCategory(val)
                setPage(1)
              }}
              options={CATEGORY_OPTIONS}
            />
          </div>
          <div className="md:col-span-2">
            <Select
              label="Actor"
              value={actor}
              onValueChange={(val) => {
                setActor(val)
                setPage(1)
              }}
              options={actorOptions}
            />
          </div>
          <div className="md:col-span-2">
            <Select
              label="Rows"
              value={pageSize}
              onValueChange={(val) => {
                setPageSize(val)
                setPage(1)
              }}
              options={PAGE_SIZE_OPTIONS}
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
        {error ? (
          <div className="p-8 text-center space-y-3">
            <div className="w-10 h-10 rounded-xl bg-[#DF1B41]/10 text-[#DF1B41] flex items-center justify-center mx-auto">
              <ShieldAlert size={20} />
            </div>
            <p className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">{error}</p>
            <Button variant="secondary" size="sm" onClick={() => void loadLogs()}>
              Retry
            </Button>
          </div>
        ) : (
          <>
            {/* Mobile 1-Column Stacked Cards */}
            <div className="md:hidden divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
              {loading ? (
                <div className="py-12 text-center text-sm text-[#425466] dark:text-[#ADBDCC]">
                  Loading audit trail...
                </div>
              ) : items.length === 0 ? (
                <div className="py-12 text-center text-sm text-[#425466] dark:text-[#ADBDCC]">
                  No audit events match your current filters.
                </div>
              ) : (
                items.map((item) => (
                  <div key={item.id} className="p-4 space-y-2 min-h-[44px]">
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone={actionBadgeTone(item.action)} size="sm" pill>
                        {item.action}
                      </Badge>
                      <span className="text-[11px] text-[#697386] dark:text-[#ADBDCC] tabular-nums">
                        {formatDateTime(item.timestamp)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                        {item.actor_username}
                      </span>
                      <span className="font-mono text-[#697386] dark:text-[#ADBDCC]">
                        {item.ip_address}
                      </span>
                      <Badge tone="neutral" size="sm" pill>
                        {item.category}
                      </Badge>
                    </div>
                    {item.target && (
                      <div className="text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] break-words">
                        Target: {item.target}
                      </div>
                    )}
                    {item.details && (
                      <div className="text-xs text-[#425466] dark:text-[#ADBDCC] break-words">
                        {item.details}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                  <th className="py-3 px-4 whitespace-nowrap">Timestamp</th>
                  <th className="py-3 px-4 whitespace-nowrap">Actor</th>
                  <th className="py-3 px-4 whitespace-nowrap">IP Address</th>
                  <th className="py-3 px-4 whitespace-nowrap">Category</th>
                  <th className="py-3 px-4 whitespace-nowrap">Action</th>
                  <th className="py-3 px-4 whitespace-nowrap">Target</th>
                  <th className="py-3 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                      Loading audit trail...
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                      No audit events match your current filters.
                    </td>
                  </tr>
                ) : (
                  items.map((item) => (
                    <tr
                      key={item.id}
                      className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E] transition-colors align-top"
                    >
                      <td className="py-3 px-4 text-xs text-[#4B5563] dark:text-[#D1D5DB] whitespace-nowrap tabular-nums">
                        {formatDateTime(item.timestamp)}
                      </td>
                      <td className="py-3 px-4 font-medium text-[#0A2540] dark:text-[#F6F9FC] whitespace-nowrap">
                        {item.actor_username}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap tabular-nums">
                        {item.ip_address}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <Badge tone="neutral" size="sm" pill>
                          {item.category}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <Badge tone={actionBadgeTone(item.action)} size="sm" pill>
                          {item.action}
                        </Badge>
                      </td>
                      <td
                        className="py-3 px-4 text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] whitespace-nowrap max-w-[220px] truncate"
                        title={item.target ?? ''}
                      >
                        {item.target || '-'}
                      </td>
                      <td className="py-3 px-4 text-xs text-[#4B5563] dark:text-[#D1D5DB] min-w-[240px]">
                        {item.details || '-'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-xs text-[#425466] dark:text-[#ADBDCC]">
          <div>
            Page <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{page}</span> of{' '}
            <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{totalPages}</span> ({total.toLocaleString()} total)
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft size={14} />
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
