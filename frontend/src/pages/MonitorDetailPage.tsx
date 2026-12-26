import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Pencil,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { Badge, Button } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { getReturnUrl } from '../hooks/useListReturnState'
import {
  checkSyntheticMonitorNow,
  getSyntheticMonitor,
  getSyntheticMonitorHistory,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type { SyntheticMonitor, SyntheticMonitorHistoryResponse } from '../types'

const RANGE_OPTIONS = [
  { value: '1h', label: '1H' },
  { value: '6h', label: '6H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
]

export default function MonitorDetailPage() {
  const { id } = useParams<{ id: string }>()
  const monitorId = Number(id)
  const navigate = useNavigate()
  const { can } = useAuth()
  const { formatDateTime } = useSettings()
  const { showToast } = useToast()
  const canCheck = can('monitors.check')
  const canEdit = can('monitors.edit')
  const returnUrl = getReturnUrl('monitors', '/monitors')

  const [monitor, setMonitor] = useState<SyntheticMonitor | null>(null)
  const [history, setHistory] = useState<SyntheticMonitorHistoryResponse | null>(null)
  const [range, setRange] = useState('24h')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)

  const loadAll = useCallback(async () => {
    if (!monitorId) return
    setLoading(true)
    try {
      const [m, h] = await Promise.all([
        getSyntheticMonitor(monitorId),
        getSyntheticMonitorHistory(monitorId, { range, page, page_size: 10 }),
      ])
      setMonitor(m)
      setHistory(h)
    } catch (err) {
      showToast('Load Failed', 'error', err instanceof Error ? err.message : 'Unable to load monitor')
    } finally {
      setLoading(false)
    }
  }, [monitorId, range, page, showToast])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    const unsub = subscribeSseEvent('monitor_update', raw => {
      try {
        const upd = JSON.parse(raw) as { monitor_id: number }
        if (upd.monitor_id === monitorId) {
          void loadAll()
        }
      } catch {
        // ignore
      }
    })
    return () => unsub()
  }, [monitorId, loadAll])

  const handleCheckNow = async () => {
    if (!monitor) return
    setChecking(true)
    try {
      await checkSyntheticMonitorNow(monitor.id)
      await loadAll()
      showToast('Check Completed', 'success', 'Probe finished.')
    } catch (err) {
      showToast('Check Failed', 'error', err instanceof Error ? err.message : 'Probe failed')
    } finally {
      setChecking(false)
    }
  }

  const renderStatusBadge = (st: string) => {
    if (st === 'up') return <Badge tone="success" size="sm" pill>UP</Badge>
    if (st === 'warning') return <Badge tone="warning" size="sm" pill>WARNING</Badge>
    if (st === 'down') return <Badge tone="danger" size="sm" pill>DOWN</Badge>
    return <Badge tone="neutral" size="sm" pill>UNKNOWN</Badge>
  }

  // Build simple responsive SVG sparkline/area chart for Response Time
  const renderLatencyChart = () => {
    const pts = (history?.points ?? []).filter(p => p.v !== null)
    if (pts.length === 0) {
      return (
        <div className="h-[260px] flex items-center justify-center text-xs text-[#697386] border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] rounded-lg">
          No latency samples recorded in this time range yet.
        </div>
      )
    }
    const vals = pts.map(p => Number(p.v))
    const minV = Math.min(...vals)
    const maxV = Math.max(...vals, minV + 1)
    const w = 600
    const h = 220
    const pad = 16
    const coords = pts.map((p, idx) => {
      const x = pad + (pts.length === 1 ? (w - 2 * pad) / 2 : (idx / (pts.length - 1)) * (w - 2 * pad))
      const y = h - pad - ((Number(p.v) - minV) / (maxV - minV || 1)) * (h - 2 * pad)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    const poly = coords.join(' ')
    const area = `${pad},${h - pad} ${poly} ${w - pad},${h - pad}`
    return (
      <div className="space-y-2">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[240px] overflow-visible">
          <defs>
            <linearGradient id="synthAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#635BFF" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#635BFF" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <polygon points={area} fill="url(#synthAreaGrad)" />
          <polyline
            fill="none"
            stroke="#635BFF"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={poly}
          />
        </svg>
        <div className="flex items-center justify-between text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC]">
          <span>Min: {minV.toFixed(1)} ms</span>
          <span>Avg: {history?.avg_latency_ms != null ? `${history.avg_latency_ms} ms` : '—'}</span>
          <span>Max: {maxV.toFixed(1)} ms</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Services', to: returnUrl },
          { label: monitor?.name || `Monitor #${monitorId}` },
        ]}
        backTo={returnUrl}
        backLabel="Back to Services"
        title={monitor?.name || 'Service Monitor'}
        subtitle={monitor ? `${monitor.monitor_type.toUpperCase()} · ${monitor.target}` : undefined}
        badge={monitor ? renderStatusBadge(monitor.last_status) : undefined}
        actions={
          (canCheck || canEdit) && monitor ? (
            <div className="flex items-center gap-2">
              {canCheck && (
                <Button variant="secondary" size="sm" disabled={checking} onClick={() => void handleCheckNow()}>
                  <RefreshCw className={`w-4 h-4 mr-1.5 ${checking ? 'animate-spin' : ''}`} />
                  Check Now
                </Button>
              )}
              {canEdit && (
                <Button variant="primary" size="sm" onClick={() => navigate(`/monitors/${monitor.id}/edit`)}>
                  <Pencil className="w-4 h-4 mr-1.5" />
                  Edit Monitor
                </Button>
              )}
            </div>
          ) : null
        }
      />

      {loading && !monitor ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 flex items-center gap-2 text-sm text-[#697386]">
          <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading monitor details...
        </div>
      ) : monitor ? (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
              <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Uptime ({range.toUpperCase()})</div>
              <div className="mt-1 text-2xl font-bold font-mono text-[#30B130] tabular-nums">
                {history?.uptime_pct != null ? `${history.uptime_pct}%` : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
              <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Avg Response Time</div>
              <div className="mt-1 text-2xl font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                {history?.avg_latency_ms != null ? `${history.avg_latency_ms} ms` : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
              <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Current Status</div>
              <div className="mt-2">{renderStatusBadge(monitor.last_status)}</div>
              <div className="mt-1 text-[11px] font-mono text-[#697386] truncate" title={monitor.last_message}>
                {monitor.last_message || 'Pending'}
              </div>
            </div>
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
              <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#635BFF]" />
                SSL Certificate
              </div>
              {monitor.last_ssl_days_remaining != null ? (
                <>
                  <div className="mt-1 text-2xl font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                    {monitor.last_ssl_days_remaining}d
                  </div>
                  <div className="text-[11px] font-mono text-[#697386] truncate">
                    {monitor.last_ssl_cn} · {monitor.last_ssl_issuer}
                  </div>
                </>
              ) : (
                <div className="mt-1 text-xl font-mono text-[#9AA5B4]">N/A</div>
              )}
            </div>
          </div>

          {/* 2-Column Split: Latency Chart (Left) + Check History (Right) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
            <div className="xl:col-span-6 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-5 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Response Time History
                </h3>
                <div className="inline-flex items-center gap-1 rounded-lg p-1 bg-[#F6F9FC] dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                  {RANGE_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setRange(opt.value)}
                      className={`px-2 py-1 rounded text-xs font-semibold cursor-pointer ${
                        range === opt.value
                          ? 'bg-[#635BFF] text-white'
                          : 'text-[#697386] hover:text-[#0A2540] dark:hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1">{renderLatencyChart()}</div>
            </div>

            <div className="xl:col-span-6 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-between">
                <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Recent Check History
                </h3>
                <span className="text-xs font-mono text-[#697386]">{history?.total_logs ?? 0} checks</span>
              </div>
              <div className="flex-1 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase text-[#697386]">
                      <th className="py-2.5 px-3 font-semibold">Time</th>
                      <th className="py-2.5 px-3 font-semibold">Status</th>
                      <th className="py-2.5 px-3 font-semibold">Latency</th>
                      <th className="py-2.5 px-3 font-semibold">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                    {(history?.logs ?? []).map(log => (
                      <tr key={log.id}>
                        <td className="py-2.5 px-3 font-mono whitespace-nowrap text-[#425466] dark:text-[#ADBDCC]">
                          {formatDateTime(log.checked_at)}
                        </td>
                        <td className="py-2.5 px-3">{renderStatusBadge(log.status)}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums">
                          {log.latency_ms != null ? `${log.latency_ms} ms` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-[#425466] dark:text-[#ADBDCC] max-w-[240px] truncate" title={log.message}>
                          {log.message}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="px-4 py-2.5 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] flex items-center justify-between text-xs mt-auto">
                <span className="font-mono text-[#697386]">
                  Page {history?.page ?? 1} / {history?.total_pages ?? 1}
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={page >= (history?.total_pages ?? 1)}
                    onClick={() => setPage(p => p + 1)}
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
