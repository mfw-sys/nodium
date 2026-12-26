import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  Play,
  Route,
} from 'lucide-react'
import { Badge, Button } from './arc'
import { useToast } from './ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import {
  getDeviceMtrDiagnostics,
  getMtrPlainTextReport,
  runDeviceMtrDiagnostic,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type { MtrDiagnosticTrace } from '../types'

interface DeviceDiagnosticsTabProps {
  deviceId: number
  deviceIp?: string
  gatewayIp?: string | null
}

const PAGE_SIZE = 4

export function DeviceDiagnosticsTab({
  deviceId,
  deviceIp,
  gatewayIp,
}: DeviceDiagnosticsTabProps) {
  const { can } = useAuth()
  const { formatDateTime } = useSettings()
  const { showToast } = useToast()
  const canEdit = can('diagnostics.run')

  const [traces, setTraces] = useState<MtrDiagnosticTrace[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [copying, setCopying] = useState(false)
  const [protocol, setProtocol] = useState<'icmp' | 'tcp' | 'udp'>('icmp')
  const [targetMode, setTargetMode] = useState<'device' | 'gateway'>('device')
  const [page, setPage] = useState(1)

  const loadTraces = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getDeviceMtrDiagnostics(deviceId, 40, 0)
      setTraces(res.items)
      if (res.items.length > 0) {
        setSelectedId(prev =>
          prev && res.items.some(t => t.id === prev) ? prev : res.items[0].id,
        )
      } else {
        setSelectedId(null)
      }
    } catch (err) {
      showToast(
        'Load Diagnostics Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to load MTR traces',
      )
    } finally {
      setLoading(false)
    }
  }, [deviceId, showToast])

  useEffect(() => {
    void loadTraces()
  }, [loadTraces])

  useEffect(() => {
    const unsub = subscribeSseEvent('mtr_update', raw => {
      try {
        const upd = JSON.parse(raw) as { device_id?: number | null }
        if (upd.device_id === deviceId || upd.device_id == null) {
          void loadTraces()
        }
      } catch {
        // ignore
      }
    })
    return () => unsub()
  }, [deviceId, loadTraces])

  const handleRunMtr = async () => {
    setRunning(true)
    try {
      const rec = await runDeviceMtrDiagnostic(deviceId, {
        protocol,
        target: targetMode,
        count: 5,
      })
      setTraces(prev => [rec, ...prev])
      setSelectedId(rec.id)
      setPage(1)
      if (rec.status === 'failed') {
        showToast('MTR Diagnostic Failed', 'error', rec.error_message || 'MTR execution failed')
      } else {
        showToast('MTR Trace Completed', 'success', rec.problem_hop_summary || `${rec.hop_count} hops recorded`)
      }
    } catch (err) {
      showToast('MTR Run Failed', 'error', err instanceof Error ? err.message : 'Unable to run MTR')
    } finally {
      setRunning(false)
    }
  }

  const selectedTrace = traces.find(t => t.id === selectedId) ?? traces[0] ?? null

  const handleCopyReport = async () => {
    if (!selectedTrace) return
    setCopying(true)
    try {
      const txt = await getMtrPlainTextReport(selectedTrace.id)
      await navigator.clipboard.writeText(txt)
      showToast('Copied to Clipboard', 'success', 'Plain-text MTR NOC report copied.')
    } catch (err) {
      showToast('Copy Failed', 'error', err instanceof Error ? err.message : 'Clipboard unavailable')
    } finally {
      setCopying(false)
    }
  }

  const renderTriggerBadge = (reason: string) => {
    if (reason === 'down') return <Badge tone="danger" size="sm">Auto: Down</Badge>
    if (reason === 'gateway_down') return <Badge tone="danger" size="sm">Auto: Gateway Down</Badge>
    if (reason === 'packet_loss') return <Badge tone="warning" size="sm">Auto: Packet Loss</Badge>
    if (reason === 'high_latency') return <Badge tone="warning" size="sm">Auto: High Latency</Badge>
    return <Badge tone="info" size="sm">Manual</Badge>
  }

  const totalPages = Math.max(1, Math.ceil(traces.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const visibleTraces = traces.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  return (
    <div className="space-y-4">
      {/* Header Action Bar */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={targetMode}
            onChange={e => setTargetMode(e.target.value as 'device' | 'gateway')}
            className="h-[38px] px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs text-[#0A2540] dark:text-[#F6F9FC]"
          >
            <option value="device">Device IP ({deviceIp || 'Target'})</option>
            {gatewayIp && <option value="gateway">Gateway IP ({gatewayIp})</option>}
          </select>

          <select
            value={protocol}
            onChange={e => setProtocol(e.target.value as 'icmp' | 'tcp' | 'udp')}
            className="h-[38px] px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs font-mono text-[#0A2540] dark:text-[#F6F9FC]"
          >
            <option value="icmp">ICMP</option>
            <option value="tcp">TCP</option>
            <option value="udp">UDP</option>
          </select>

          {canEdit && (
            <Button variant="primary" size="sm" disabled={running} onClick={() => void handleRunMtr()}>
              {running ? (
                <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
              ) : (
                <Play className="w-4 h-4 mr-1.5" />
              )}
              Run MTR Now
            </Button>
          )}
        </div>

        <Button
          variant="secondary"
          size="sm"
          disabled={!selectedTrace || copying}
          onClick={() => void handleCopyReport()}
        >
          <Copy className="w-3.5 h-3.5 mr-1.5" />
          Copy Plain-Text Report
        </Button>
      </div>

      {/* 2-Column Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Left: Recent Trace Snapshots (4 per page) */}
        <div className="xl:col-span-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-between">
            <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
              Recent Trace Snapshots
            </h3>
            <span className="text-xs font-mono text-[#697386]">{traces.length}</span>
          </div>

          <div className="p-3 space-y-2.5 flex-1">
            {loading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#697386]">
                <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading traces...
              </div>
            ) : visibleTraces.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <Route className="w-7 h-7 text-[#635BFF]/40 mx-auto" />
                <div className="text-xs text-[#697386]">No MTR traces recorded yet.</div>
              </div>
            ) : (
              visibleTraces.map(t => {
                const active = selectedTrace?.id === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer space-y-1.5 ${
                      active
                        ? 'border-[#635BFF] bg-[#635BFF]/5'
                        : 'border-[#E3E8EE] dark:border-[#1D3B5E] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A]/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      {renderTriggerBadge(t.trigger_reason)}
                      <span className="text-[11px] font-mono text-[#697386]">
                        {t.protocol.toUpperCase()} · {t.hop_count} hops
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[#425466] dark:text-[#ADBDCC]">
                      {formatDateTime(t.created_at)} · {t.target_ip}
                    </div>
                    <div className="text-xs text-[#0A2540] dark:text-[#F6F9FC] line-clamp-2">
                      {t.error_message || t.problem_hop_summary || 'Completed'}
                    </div>
                  </button>
                )
              })
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] mt-auto flex items-center justify-between text-xs">
            <span className="font-mono text-[#697386]">
              Page {safePage} / {totalPages}
            </span>
            <div className="inline-flex items-center gap-1">
              <Button
                variant="secondary"
                size="sm"
                disabled={safePage <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={safePage >= totalPages}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </div>

        {/* Right: Hop-by-Hop Analysis Table */}
        <div className="xl:col-span-8 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4 flex flex-col space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
              Hop-by-Hop Path Analysis
            </h3>
            {selectedTrace && (
              <span className="text-xs font-mono text-[#697386]">
                Target: {selectedTrace.target_ip} · {selectedTrace.probe_count} probes
              </span>
            )}
          </div>

          {selectedTrace?.error_message && (
            <div className="rounded-lg border border-[#DF1B41]/30 bg-[#DF1B41]/8 px-3.5 py-2.5 text-xs text-[#DF1B41] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{selectedTrace.error_message}</span>
            </div>
          )}

          {selectedTrace?.problem_hop_summary && !selectedTrace.error_message && (
            <div className="rounded-lg border border-[#635BFF]/25 bg-[#635BFF]/6 px-3.5 py-2.5 text-xs text-[#0A2540] dark:text-[#F6F9FC] flex items-center gap-2">
              <Route className="w-4 h-4 text-[#635BFF] shrink-0" />
              <span className="font-mono">{selectedTrace.problem_hop_summary}</span>
            </div>
          )}

          {!selectedTrace ? (
            <div className="flex-1 min-h-[260px] flex items-center justify-center text-xs text-[#697386]">
              Select a trace snapshot or click Run MTR Now to inspect network hops.
            </div>
          ) : (
            <div className="overflow-x-auto flex-1">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase text-[#697386]">
                    <th className="py-2.5 px-3 font-semibold">Hop</th>
                    <th className="py-2.5 px-3 font-semibold">Host / IP &amp; rDNS</th>
                    <th className="py-2.5 px-3 font-semibold">ASN / ISP</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Loss %</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Avg</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Best / Worst</th>
                    <th className="py-2.5 px-3 font-semibold text-right">StDev</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
                  {selectedTrace.hops.map(h => {
                    const lossCls =
                      h.loss_pct >= 20
                        ? 'text-[#DF1B41] font-bold'
                        : h.loss_pct > 0
                          ? 'text-[#FFBB00] font-semibold'
                          : 'text-[#30B130]'
                    return (
                      <tr key={h.hop} className="hover:bg-[#F6F9FC]/60 dark:hover:bg-[#112B4A]/40">
                        <td className="py-2.5 px-3 font-mono font-semibold">{h.hop}</td>
                        <td className="py-2.5 px-3">
                          <div className="font-mono text-[#0A2540] dark:text-[#F6F9FC]">{h.ip}</div>
                          {h.rdns && (
                            <div className="text-[11px] font-mono text-[#697386] truncate max-w-[220px]">
                              {h.rdns}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-[#425466] dark:text-[#ADBDCC]">
                          {h.asn ? (
                            <span className="font-mono font-semibold text-[#635BFF] mr-1">{h.asn}</span>
                          ) : null}
                          <span>{h.isp_name || '—'}</span>
                        </td>
                        <td className={`py-2.5 px-3 font-mono text-right tabular-nums ${lossCls}`}>
                          {h.loss_pct.toFixed(1)}%
                        </td>
                        <td className="py-2.5 px-3 font-mono text-right tabular-nums">
                          {h.avg_ms.toFixed(1)} ms
                        </td>
                        <td className="py-2.5 px-3 font-mono text-right tabular-nums text-[#697386]">
                          {h.best_ms.toFixed(1)} / {h.worst_ms.toFixed(1)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-right tabular-nums text-[#697386]">
                          {h.stdev_ms.toFixed(1)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
