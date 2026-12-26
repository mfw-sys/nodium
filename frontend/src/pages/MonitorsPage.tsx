import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Eye,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Dialog, DialogContent } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useListReturnState } from '../hooks/useListReturnState'
import {
  checkSyntheticMonitorNow,
  deleteSyntheticMonitor,
  getGroups,
  getSyntheticMonitors,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type { Group, SyntheticMonitor } from '../types'

const CONTROL_CLS =
  'h-[40px] py-0 box-border px-3 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-[13px] text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40'

export default function MonitorsPage() {
  useListReturnState('monitors')
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { can } = useAuth()
  const { formatDateTime } = useSettings()
  const { showToast } = useToast()
  const canCreate = can('monitors.create')
  const canCheck = can('monitors.check')
  const canEdit = can('monitors.edit')
  const canDelete = can('monitors.delete')

  const typeFilter = searchParams.get('type') ?? ''
  const statusFilter = searchParams.get('status') ?? ''
  const groupFilter = searchParams.get('group') ?? ''
  const searchQuery = searchParams.get('search') ?? ''

  const [monitors, setMonitors] = useState<SyntheticMonitor[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [loading, setLoading] = useState(true)
  const [checkingId, setCheckingId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SyntheticMonitor | null>(null)
  const [deleting, setDeleting] = useState(false)

  const updateParam = (key: string, val: string) => {
    const next = new URLSearchParams(searchParams)
    if (val) next.set(key, val)
    else next.delete(key)
    setSearchParams(next, { replace: true })
  }

  useEffect(() => {
    void getGroups().then(setGroups).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getSyntheticMonitors({
        type: typeFilter,
        status: statusFilter,
        group: groupFilter,
        search: searchQuery,
      })
      setMonitors(res.items)
    } catch (err) {
      showToast(
        'Failed to Load Services',
        'error',
        err instanceof Error ? err.message : 'Unable to fetch synthetic monitors',
      )
    } finally {
      setLoading(false)
    }
  }, [typeFilter, statusFilter, groupFilter, searchQuery, showToast])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const unsub = subscribeSseEvent('monitor_update', raw => {
      try {
        const upd = JSON.parse(raw) as {
          monitor_id: number
          last_status: SyntheticMonitor['last_status']
          last_latency_ms: number | null
          last_http_status: number | null
          last_ssl_days_remaining: number | null
          last_message: string
          last_checked_at: string
        }
        setMonitors(prev =>
          prev.map(m =>
            m.id === upd.monitor_id
              ? {
                  ...m,
                  last_status: upd.last_status,
                  last_latency_ms: upd.last_latency_ms,
                  last_http_status: upd.last_http_status,
                  last_ssl_days_remaining: upd.last_ssl_days_remaining,
                  last_message: upd.last_message,
                  last_checked_at: upd.last_checked_at,
                }
              : m,
          ),
        )
      } catch {
        // ignore malformed SSE
      }
    })
    return () => unsub()
  }, [])

  const handleCheckNow = async (m: SyntheticMonitor) => {
    setCheckingId(m.id)
    try {
      const updated = await checkSyntheticMonitorNow(m.id)
      setMonitors(prev => prev.map(x => (x.id === m.id ? updated : x)))
      showToast('Check Completed', updated.last_status === 'down' ? 'error' : 'success', updated.last_message)
    } catch (err) {
      showToast('Check Failed', 'error', err instanceof Error ? err.message : 'Unable to run check')
    } finally {
      setCheckingId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteSyntheticMonitor(deleteTarget.id)
      showToast('Monitor Deleted', 'success', `${deleteTarget.name} has been removed.`)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      showToast('Delete Failed', 'error', err instanceof Error ? err.message : 'Unable to delete monitor')
    } finally {
      setDeleting(false)
    }
  }

  const renderStatus = (st: SyntheticMonitor['last_status']) => {
    if (st === 'up') return <Badge tone="success" size="sm" pill>UP</Badge>
    if (st === 'warning') return <Badge tone="warning" size="sm" pill>WARNING</Badge>
    if (st === 'down') return <Badge tone="danger" size="sm" pill>DOWN</Badge>
    return <Badge tone="neutral" size="sm" pill>UNKNOWN</Badge>
  }

  const renderSslBadge = (days: number | null) => {
    if (days === null || days === undefined) return <span className="text-[#9AA5B4]">—</span>
    const tone = days <= 7 ? 'danger' : days <= 30 ? 'warning' : 'success'
    return (
      <Badge tone={tone} size="sm" pill>
        <ShieldCheck className="w-3 h-3 mr-1 inline" />
        {days}d
      </Badge>
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[{ label: 'Services' }]}
        title="Synthetic Service Monitoring"
        subtitle="Monitor HTTP/HTTPS endpoints, TCP ports, TLS/SSL certificate expiry, and DNS resolution."
        actions={
          canCreate ? (
            <Button variant="primary" size="sm" onClick={() => navigate('/monitors/new')}>
              <Plus className="w-4 h-4 mr-1.5" />
              Add Monitor
            </Button>
          ) : null
        }
      />

      {/* Filter Bar */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-3 flex flex-wrap items-center gap-3">
        <div className="h-[40px] p-1 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] inline-flex items-center gap-0.5 shrink-0 box-border">
          {[
            { value: '', label: 'All' },
            { value: 'http', label: 'HTTP/S' },
            { value: 'tcp', label: 'TCP' },
            { value: 'ssl', label: 'SSL' },
            { value: 'dns', label: 'DNS' },
          ].map(opt => (
            <button
              key={opt.value}
              type="button"
              onClick={() => updateParam('type', opt.value)}
              className={`h-full px-3 rounded-[6px] inline-flex items-center justify-center text-[13px] font-medium leading-none cursor-pointer transition-colors ${
                typeFilter === opt.value
                  ? 'bg-[#635BFF] text-white'
                  : 'text-[#425466] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-[#697386] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => updateParam('search', e.target.value)}
            placeholder="Search service name or target..."
            className={`${CONTROL_CLS} w-full pl-8`}
          />
        </div>

        <select
          value={statusFilter}
          onChange={e => updateParam('status', e.target.value)}
          className={CONTROL_CLS}
        >
          <option value="">All Statuses</option>
          <option value="up">UP</option>
          <option value="warning">WARNING</option>
          <option value="down">DOWN</option>
        </select>

        <select
          value={groupFilter}
          onChange={e => updateParam('group', e.target.value)}
          className={CONTROL_CLS}
        >
          <option value="">All Groups</option>
          {groups.map(g => (
            <option key={g.id} value={g.name}>{g.name}</option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] overflow-hidden">
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-[#697386]">
            <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" />
            Loading service monitors...
          </div>
        ) : monitors.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <Globe className="w-8 h-8 text-[#635BFF]/40 mx-auto" />
            <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
              No synthetic service monitors found
            </div>
            <p className="text-xs text-[#697386] dark:text-[#ADBDCC]">
              Add an HTTP/HTTPS, TCP, SSL/TLS, or DNS check to track end-to-end service availability.
            </p>
            {canCreate && (
              <Button variant="primary" size="sm" onClick={() => navigate('/monitors/new')}>
                <Plus className="w-4 h-4 mr-1.5" />
                Add Monitor
              </Button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                  <th className="py-3 px-4 font-semibold">Service</th>
                  <th className="py-3 px-4 font-semibold">Target</th>
                  <th className="py-3 px-4 font-semibold">Linked Device</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Response Time</th>
                  <th className="py-3 px-4 font-semibold">SSL Expiry</th>
                  <th className="py-3 px-4 font-semibold">Last Check</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                {monitors.map(m => (
                  <tr
                    key={m.id}
                    onClick={() => navigate(`/monitors/${m.id}`)}
                    className="hover:bg-[#F6F9FC]/70 dark:hover:bg-[#112B4A]/60 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{m.name}</span>
                        <Badge tone="neutral" size="sm">{m.monitor_type.toUpperCase()}</Badge>
                        {!m.is_active && <Badge tone="neutral" size="sm">Paused</Badge>}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#425466] dark:text-[#ADBDCC] max-w-[260px] truncate">
                      {m.target}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#425466] dark:text-[#ADBDCC]">
                      {m.device_name ? m.device_name : <span className="text-[#9AA5B4]">—</span>}
                    </td>
                    <td className="py-3 px-4">{renderStatus(m.last_status)}</td>
                    <td className="py-3 px-4 font-mono text-xs text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                      {m.last_latency_ms != null ? `${m.last_latency_ms} ms` : '—'}
                    </td>
                    <td className="py-3 px-4">{renderSslBadge(m.last_ssl_days_remaining)}</td>
                    <td className="py-3 px-4 font-mono text-xs text-[#697386] dark:text-[#ADBDCC] whitespace-nowrap">
                      {m.last_checked_at ? formatDateTime(m.last_checked_at) : 'Pending'}
                    </td>
                    <td className="py-3 px-4" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => navigate(`/monitors/${m.id}`)}
                          title="View Details"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </Button>
                        {(canCheck || canEdit || canDelete) && (
                          <>
                            {canCheck && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={checkingId === m.id}
                                onClick={() => void handleCheckNow(m)}
                                title="Check Now"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${checkingId === m.id ? 'animate-spin' : ''}`} />
                              </Button>
                            )}
                            {canEdit && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => navigate(`/monitors/${m.id}/edit`)}
                                title="Edit Monitor"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                            )}
                            {canDelete && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setDeleteTarget(m)}
                                title="Delete Monitor"
                                className="!text-[#DF1B41] hover:!bg-[#DF1B41]/10"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent title="Delete Service Monitor" className="max-w-md">
          <div className="space-y-4">
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Delete <strong>{deleteTarget?.name}</strong>? All check history for this monitor will be removed.
            </p>
            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={deleting}
                onClick={() => void handleConfirmDelete()}
                className="!bg-[#DF1B41] hover:!bg-[#C41638]"
              >
                Delete Monitor
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
