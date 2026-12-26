import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, Search, Trash2, XCircle } from 'lucide-react'
import { Badge, Button } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { DeleteConfirmDialog } from '../components/DeleteConfirmDialog'
import { clearTopologyLogs, getTopologyLogs } from '../api'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { getReturnUrl } from '../hooks/useListReturnState'
import { subscribeSseEvent } from '../useSSE'
import type { TopologyEventLogItem, TopologyEventLogsResponse, TopologyEventType } from '../types'

function formatDuration(sec: number | null): string {
  if (sec === null || sec < 0) return '—'
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m < 60) return `${m}m ${s}s`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

function EventTypeBadge({ type }: { type: TopologyEventType }) {
  if (type === 'down') {
    return (
      <Badge tone="danger" size="sm" pill>
        <XCircle className="w-3 h-3 mr-1" />
        DOWN
      </Badge>
    )
  }
  if (type === 'degraded') {
    return (
      <Badge tone="warning" size="sm" pill>
        <AlertTriangle className="w-3 h-3 mr-1" />
        DEGRADED
      </Badge>
    )
  }
  return (
    <Badge tone="success" size="sm" pill>
      <CheckCircle2 className="w-3 h-3 mr-1" />
      RECOVERED
    </Badge>
  )
}

export default function TopologyLogsPage() {
  const { hasPermission } = useAuth()
  const { formatDateTime } = useSettings()
  const canClear = hasPermission('device.actions')
  const returnUrl = getReturnUrl('topology', '/topology')

  const [eventType, setEventType] = useState<'all' | TopologyEventType>('all')
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<TopologyEventLogItem[]>([])
  const [counts, setCounts] = useState<TopologyEventLogsResponse['counts']>({
    all: 0,
    down: 0,
    degraded: 0,
    recovered: 0,
  })
  const [loading, setLoading] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)

  const loadLogs = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        const res = await getTopologyLogs({
          event_type: eventType,
          search: search.trim() || undefined,
          limit: 200,
        })
        setItems(res.items)
        setCounts(res.counts)
      } catch {
        // ignore transient errors
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [eventType, search],
  )

  useEffect(() => {
    void loadLogs(false)
  }, [loadLogs])

  useEffect(() => {
    return subscribeSseEvent('topology_update', () => {
      void loadLogs(true)
    })
  }, [loadLogs])

  const handleConfirmClear = async () => {
    await clearTopologyLogs()
    setClearOpen(false)
    await loadLogs(false)
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[{ label: 'Topology', to: returnUrl }, { label: 'Event Logs' }]}
        backTo={returnUrl}
        backLabel="Back to Topology"
        title="Topology Transition Logs"
        subtitle="Real-time history of node and gateway state transitions (Degraded, Down, Recovered)."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void loadLogs(false)} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canClear && counts.all > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setClearOpen(true)}>
                <Trash2 className="w-3.5 h-3.5 text-[#DF1B41]" />
                Clear Logs
              </Button>
            )}
          </div>
        }
      />

      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4 space-y-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 rounded-lg p-1 bg-[#F6F9FC] dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E]">
            {(
              [
                { key: 'all', label: `All (${counts.all})` },
                { key: 'down', label: `Down (${counts.down})` },
                { key: 'degraded', label: `Degraded (${counts.degraded})` },
                { key: 'recovered', label: `Recovered (${counts.recovered})` },
              ] as const
            ).map(tab => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setEventType(tab.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  eventType === tab.key
                    ? 'bg-[#635BFF] text-white'
                    : 'text-[#425466] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-[#F6F9FC]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[240px]">
            <Search className="w-3.5 h-3.5 text-[#697386] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search node, IP, gateway..."
              className="w-full h-[36px] pl-8 pr-3 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:border-[#635BFF]"
            />
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A]">
          {items.length === 0 ? (
            <div className="min-h-[260px] flex flex-col items-center justify-center p-8 text-center space-y-2">
              <Clock className="w-7 h-7 text-[#697386]/50" />
              <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                No Topology Transition Events
              </div>
              <p className="text-xs text-[#697386] dark:text-[#ADBDCC] max-w-sm">
                State transitions (Degraded, Down, Recovered) for monitored nodes and gateways will appear here automatically.
              </p>
            </div>
          ) : (
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F6F9FC] dark:bg-[#081D36] border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
                <tr>
                  <th className="px-3.5 py-2.5 font-semibold uppercase tracking-wider text-[10px] text-[#697386]">
                    Timestamp
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold uppercase tracking-wider text-[10px] text-[#697386]">
                    Event
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold uppercase tracking-wider text-[10px] text-[#697386]">
                    Node / IP
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold uppercase tracking-wider text-[10px] text-[#697386]">
                    Gateway
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold uppercase tracking-wider text-[10px] text-[#697386]">
                    Details
                  </th>
                  <th className="px-3.5 py-2.5 text-right font-semibold uppercase tracking-wider text-[10px] text-[#697386]">
                    Duration
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFF3F7] dark:divide-[#1D3B5E]">
                {items.map(item => (
                  <tr key={item.id} className="hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A]/60">
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap">
                      {formatDateTime(item.created_at)}
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <EventTypeBadge type={item.event_type} />
                    </td>
                    <td className="px-3.5 py-2.5">
                      <div className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                        {item.node_label}
                      </div>
                      <div className="font-mono text-[11px] text-[#697386] dark:text-[#ADBDCC]">
                        {item.ip_address}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap">
                      {item.gateway_ip || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 text-[#425466] dark:text-[#ADBDCC]">
                      {item.details || `${item.previous_state.toUpperCase()} → ${item.new_state.toUpperCase()}`}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC] whitespace-nowrap">
                      {formatDuration(item.duration_sec)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <DeleteConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="Clear Topology Logs"
        description="Are you sure you want to clear all topology transition logs? This action cannot be undone."
        confirmLabel="Clear Logs"
        onConfirm={handleConfirmClear}
      />
    </div>
  )
}
