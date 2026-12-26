import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Cpu,
  Radio,
  RefreshCw,
  Timer,
} from 'lucide-react'
import { getServerHealth } from '../api'
import { Badge, Button, Progress } from '../components/arc'
import { useToast } from '../components/ToastProvider'
import { useSettings } from '../contexts/SettingsContext'
import type { ServerHealthResponse } from '../types'

const AUTO_REFRESH_MS = 5000

function getUsageTone(pct: number): 'teal' | 'warning' | 'danger' {
  if (pct >= 90) return 'danger'
  if (pct >= 75) return 'warning'
  return 'teal'
}

function formatDurationMs(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`
  }
  return `${ms.toFixed(1)} ms`
}

function formatMemoryMb(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`
  }
  return `${Math.round(mb)} MB`
}

function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const mins = Math.floor((totalSeconds % 3600) / 60)
  const secs = totalSeconds % 60
  if (days > 0) return `${days}d ${hours}h ${mins}m`
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

export default function ServerHealthPanel() {
  const { formatDateTime, formatTime } = useSettings()
  const { showToast } = useToast()

  const [health, setHealth] = useState<ServerHealthResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const fetchHealth = useCallback(
    async (backgroundPoll: boolean) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      if (!backgroundPoll) {
        setRefreshing(true)
      }
      try {
        const res = await getServerHealth({
          backgroundPoll,
          signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          setHealth(res)
          setErrorMsg(null)
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        if (err instanceof Error && err.name === 'AbortError') return
        const msg = err instanceof Error ? err.message : 'Unable to fetch server health'
        setErrorMsg(msg)
        if (!backgroundPoll) {
          showToast('Refresh Failed', 'error', msg)
        }
      } finally {
        if (abortRef.current === controller) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [showToast],
  )

  useEffect(() => {
    void fetchHealth(false)

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchHealth(true)
      }
    }, AUTO_REFRESH_MS)

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchHealth(true)
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
      abortRef.current?.abort()
    }
  }, [fetchHealth])

  const cpuPct = health?.cpu.percent ?? 0
  const memPct = health?.memory.percent ?? 0
  const sseCount = health?.sse.active_connections ?? 0
  const lastCycleMs = health?.polling_worker.last_cycle_duration_ms ?? 0
  const intervalMs = (health?.polling_worker.polling_interval_seconds ?? 15) * 1000
  const cycleWarning = intervalMs > 0 && lastCycleMs >= intervalMs * 0.8

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Compact Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
            Server Health Panel
          </h1>
          <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-1">
            Real-time nodium container diagnostics &amp; engine telemetry.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {health?.collected_at && (
            <span className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
              Last updated: {formatDateTime(health.collected_at)}
            </span>
          )}
          <Badge color="teal" size="sm" pill dot>
            Auto-refresh 5s
          </Badge>
          <Button
            variant="secondary"
            size="sm"
            loading={refreshing}
            onClick={() => void fetchHealth(false)}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {errorMsg && !health && (
        <div
          role="alert"
          className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#B91C1C] dark:border-[#EF4444]/30 dark:bg-[rgba(239,68,68,0.12)] dark:text-red-400"
        >
          {errorMsg}
        </div>
      )}

      {/* 4 Compact Diagnostic Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: VPS CPU & RAM */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              VPS CPU &amp; RAM
            </span>
            <Cpu className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
          </div>

          {loading && !health ? (
            <div className="space-y-3 animate-pulse">
              <div className="h-6 bg-gray-100 dark:bg-gray-800 rounded" />
              <div className="h-6 bg-gray-100 dark:bg-gray-800 rounded" />
            </div>
          ) : (
            <div className="space-y-3 tabular-nums">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    CPU ({health?.cpu.cores ?? 1} vCPU)
                  </span>
                  <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    {cpuPct.toFixed(1)}%
                  </span>
                </div>
                <Progress value={cpuPct} tone={getUsageTone(cpuPct)} />
                {health?.cpu.load_avg_1m !== null && health?.cpu.load_avg_1m !== undefined && (
                  <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                    Load avg (1m): {health.cpu.load_avg_1m.toFixed(2)}
                  </div>
                )}
              </div>

              <div className="space-y-1.5 pt-1 border-t border-gray-100 dark:border-gray-800">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    RAM ({formatMemoryMb(health?.memory.used_mb ?? 0)} / {formatMemoryMb(health?.memory.total_mb ?? 0)})
                  </span>
                  <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    {memPct.toFixed(1)}%
                  </span>
                </div>
                <Progress value={memPct} tone={getUsageTone(memPct)} />
                <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                  App RSS: {(health?.memory.process_rss_mb ?? 0).toFixed(1)} MB
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Card 2: Active SSE Connections */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              Active SSE Connections
            </span>
            <Radio className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
          </div>

          <div className="space-y-1.5 tabular-nums">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className={`inline-flex h-2.5 w-2.5 rounded-full shrink-0 ${
                  sseCount >= 1
                    ? 'bg-[#30B130] dark:bg-[#38C938]'
                    : 'bg-gray-300 dark:bg-gray-600'
                }`}
              />
              <span className="font-heading font-bold text-3xl text-[#0A2540] dark:text-[#F6F9FC]">
                {loading && !health ? '—' : sseCount}
              </span>
            </div>
            <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
              Active client streams
            </p>
          </div>

          <div className="pt-2 border-t border-gray-100 dark:border-gray-800 text-[11px] text-[#425466] dark:text-[#ADBDCC]">
            Real-time push channel (`/api/events`)
          </div>
        </div>

        {/* Card 3: Polling Worker Cycle */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              Polling Worker Cycle
            </span>
            <Timer className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
          </div>

          <div className="space-y-1.5 tabular-nums">
            <div className="flex items-center gap-2">
              <span
                className={`font-heading font-bold text-3xl ${
                  cycleWarning
                    ? 'text-[#D97706] dark:text-[#F59E0B]'
                    : 'text-[#0A2540] dark:text-[#F6F9FC]'
                }`}
              >
                {loading && !health ? '—' : formatDurationMs(lastCycleMs)}
              </span>
              {cycleWarning && (
                <AlertTriangle
                  className="w-4 h-4 text-[#D97706] dark:text-[#F59E0B]"
                  aria-label="Cycle approaching polling interval"
                />
              )}
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
              Avg: {formatDurationMs(health?.polling_worker.avg_cycle_duration_ms ?? 0)} ·{' '}
              {health?.polling_worker.devices_polled_last_cycle ?? 0} devices
            </div>
          </div>

          <div className="pt-2 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between text-[11px] text-[#425466] dark:text-[#ADBDCC] tabular-nums">
            <span>Interval: {health?.polling_worker.polling_interval_seconds ?? 15}s</span>
            {cycleWarning && (
              <span className="font-semibold text-[#D97706] dark:text-[#F59E0B]">
                &ge; 80% interval
              </span>
            )}
          </div>
        </div>

        {/* Card 4: Scheduler Status */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              Scheduler Status
            </span>
            <Activity className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
          </div>

          <div className="space-y-2">
            {health?.scheduler.status === 'running' ? (
              <Badge color="teal" size="md" dot>
                Running
              </Badge>
            ) : health?.scheduler.status === 'degraded' ? (
              <Badge tone="warning" size="md" dot>
                Degraded
              </Badge>
            ) : (
              <Badge tone="danger" size="md" dot>
                Stopped
              </Badge>
            )}

            {health?.scheduler.last_error && (
              <p className="text-xs text-[#DF1B41] dark:text-red-400 break-words">
                {health.scheduler.last_error}
              </p>
            )}
          </div>

          <div className="pt-2 border-t border-gray-100 dark:border-gray-800 space-y-1 text-[11px] text-[#425466] dark:text-[#ADBDCC] tabular-nums">
            <div className="flex items-center justify-between">
              <span>Container Uptime</span>
              <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                {formatUptime(health?.uptime_seconds ?? 0)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Last Tick</span>
              <span>
                {health?.polling_worker.last_cycle_at
                  ? formatTime(health.polling_worker.last_cycle_at)
                  : 'Waiting...'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
