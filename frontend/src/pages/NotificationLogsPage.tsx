import { Fragment, useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Loader2, Search, Settings2 } from 'lucide-react'
import { Badge, Button } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { useSettings } from '../contexts/SettingsContext'
import { getNotificationChannels, getNotificationLogs } from '../api'
import type { NotificationChannel, NotificationDeliveryLog } from '../types'

const CONTROL_CLS =
  'h-[38px] box-border px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40'

export default function NotificationLogsPage() {
  const navigate = useNavigate()
  const { formatDateTime } = useSettings()

  const [channels, setChannels] = useState<NotificationChannel[]>([])
  const [logs, setLogs] = useState<NotificationDeliveryLog[]>([])
  const [loading, setLoading] = useState(true)
  const [channelId, setChannelId] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [eventType, setEventType] = useState<string>('')
  const [search, setSearch] = useState<string>('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [expandedId, setExpandedId] = useState<number | null>(null)

  useEffect(() => {
    void getNotificationChannels()
      .then(res => setChannels(res.items))
      .catch(() => {})
  }, [])

  const loadLogs = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getNotificationLogs({
        channel_id: channelId ? Number(channelId) : null,
        status,
        event_type: eventType,
        search,
        page,
        page_size: 20,
      })
      setLogs(res.items)
      setTotal(res.total)
      setTotalPages(res.total_pages)
    } catch {
      setLogs([])
    } finally {
      setLoading(false)
    }
  }, [channelId, status, eventType, search, page])

  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const renderStatusBadge = (st: NotificationDeliveryLog['status']) => {
    if (st === 'success') return <Badge tone="success" size="sm" pill>SUCCESS</Badge>
    if (st === 'failed') return <Badge tone="danger" size="sm" pill>FAILED</Badge>
    if (st === 'retrying') return <Badge tone="warning" size="sm" pill>RETRYING</Badge>
    return <Badge tone="neutral" size="sm" pill>SUPPRESSED</Badge>
  }

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Notifications', to: '/notifications/channels' },
          { label: 'Delivery Logs' },
        ]}
        backTo="/notifications/channels"
        backLabel="Back to Channels"
        title="Notification Delivery Logs"
        subtitle="Audit outbound webhook and SMTP delivery attempts, latencies, and response payloads."
        actions={
          <Button variant="secondary" size="sm" onClick={() => navigate('/notifications/channels')}>
            <Settings2 className="w-4 h-4 mr-1.5" />
            Manage Channels
          </Button>
        }
      />

      {/* Filter Bar */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-[#697386] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={e => {
              setSearch(e.target.value)
              setPage(1)
            }}
            placeholder="Search target, channel, or error..."
            className={`${CONTROL_CLS} w-full pl-8`}
          />
        </div>

        <select
          value={channelId}
          onChange={e => {
            setChannelId(e.target.value)
            setPage(1)
          }}
          className={CONTROL_CLS}
        >
          <option value="">All Channels</option>
          {channels.map(c => (
            <option key={c.id} value={String(c.id)}>{c.name}</option>
          ))}
        </select>

        <select
          value={status}
          onChange={e => {
            setStatus(e.target.value)
            setPage(1)
          }}
          className={CONTROL_CLS}
        >
          <option value="">All Statuses</option>
          <option value="success">Success</option>
          <option value="failed">Failed</option>
          <option value="retrying">Retrying</option>
          <option value="suppressed_cooldown">Suppressed</option>
        </select>

        <select
          value={eventType}
          onChange={e => {
            setEventType(e.target.value)
            setPage(1)
          }}
          className={CONTROL_CLS}
        >
          <option value="">All Events</option>
          <option value="DOWN">DOWN</option>
          <option value="WARNING">WARNING</option>
          <option value="RECOVERED">RECOVERED</option>
          <option value="GATEWAY_DOWN">GATEWAY_DOWN</option>
          <option value="SNMP_ALERT">SNMP_ALERT</option>
          <option value="SERVICE_DOWN">SERVICE_DOWN</option>
          <option value="SERVICE_RECOVERED">SERVICE_RECOVERED</option>
          <option value="SSL_EXPIRING">SSL_EXPIRING</option>
        </select>
      </div>

      {/* Logs Table */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] overflow-hidden">
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-[#697386]">
            <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading delivery logs...
          </div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#697386] dark:text-[#ADBDCC]">
            No notification delivery logs match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                  <th className="py-3 px-4 font-semibold w-8"></th>
                  <th className="py-3 px-4 font-semibold">Timestamp</th>
                  <th className="py-3 px-4 font-semibold">Channel</th>
                  <th className="py-3 px-4 font-semibold">Event</th>
                  <th className="py-3 px-4 font-semibold">Target</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">HTTP / Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-xs">
                {logs.map(log => {
                  const isOpen = expandedId === log.id
                  return (
                    <Fragment key={log.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : log.id)}
                        className="hover:bg-[#F6F9FC]/70 dark:hover:bg-[#112B4A]/60 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 text-[#697386]">
                          {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </td>
                        <td className="py-3 px-4 font-mono text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap">
                          {formatDateTime(log.created_at)}
                        </td>
                        <td className="py-3 px-4 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                          {log.channel_name}{' '}
                          <span className="text-[11px] font-normal text-[#697386]">({log.channel_type})</span>
                        </td>
                        <td className="py-3 px-4 font-mono">{log.event_type}</td>
                        <td className="py-3 px-4 text-[#0A2540] dark:text-[#F6F9FC]">{log.target_name}</td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-1.5">
                            {renderStatusBadge(log.status)}
                            <span className="font-mono text-[11px] text-[#697386]">
                              ×{log.attempt_count}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                          {log.http_status != null ? `HTTP ${log.http_status}` : 'SMTP'}
                          {log.latency_ms != null ? ` · ${log.latency_ms} ms` : ''}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-[#F6F9FC] dark:bg-[#081D36]">
                          <td colSpan={7} className="p-4 space-y-3">
                            {log.error_message && (
                              <div className="text-xs font-mono text-[#DF1B41]">
                                Error: {log.error_message}
                              </div>
                            )}
                            {log.response_snippet && (
                              <div>
                                <div className="text-[11px] font-semibold text-[#697386] mb-1">Response Snippet</div>
                                <pre className="text-[11px] font-mono bg-white dark:bg-[#0D2137] border border-[#E3E8EE] dark:border-[#1D3B5E] rounded-lg p-2.5 overflow-x-auto max-h-40 text-[#0A2540] dark:text-[#F6F9FC]">
                                  {log.response_snippet}
                                </pre>
                              </div>
                            )}
                            {log.payload_preview && (
                              <div>
                                <div className="text-[11px] font-semibold text-[#697386] mb-1">Payload Preview</div>
                                <pre className="text-[11px] font-mono bg-white dark:bg-[#0D2137] border border-[#E3E8EE] dark:border-[#1D3B5E] rounded-lg p-2.5 overflow-x-auto max-h-48 text-[#0A2540] dark:text-[#F6F9FC]">
                                  {log.payload_preview}
                                </pre>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] flex items-center justify-between text-xs">
          <span className="font-mono text-[#697386] dark:text-[#ADBDCC]">
            Total: {total} log(s)
          </span>
          <div className="inline-flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage(p => Math.max(1, p - 1))}
            >
              <ChevronLeft className="w-3.5 h-3.5 mr-1" />
              Prev
            </Button>
            <span className="px-2 font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
              Page {page} / {totalPages}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            >
              Next
              <ChevronRight className="w-3.5 h-3.5 ml-1" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
