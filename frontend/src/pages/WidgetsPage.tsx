import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Activity,
  ArrowUpDown,
  BarChart3,
  Cpu,
  Maximize,
  Minimize,
  Moon,
  Plus,
  Sun,
} from 'lucide-react'
import { Button, Switch } from '../components/arc'
import WidgetsGrid from '../components/WidgetsGrid'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../contexts/ThemeContext'
import { useToast } from '../components/ToastProvider'
import {
  createWidget,
  deleteWidget,
  getSingleWidgetData,
  getWidgets,
  getWidgetsCatalog,
  getWidgetsData,
  reorderWidgets,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type {
  CustomWidgetItem,
  WidgetResolvedData,
  WidgetScope,
  WidgetTimeRange,
} from '../types'

export default function WidgetsPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user, hasPermission } = useAuth()
  const { isDark } = useTheme()
  const { showToast } = useToast()

  const canManageShared =
    user?.is_system_admin === true ||
    hasPermission('device.actions') ||
    hasPermission('device.edit')

  const scopeParam = searchParams.get('scope')
  const scope: WidgetScope = scopeParam === 'personal' ? 'personal' : 'shared'
  const setScope = useCallback(
    (nextScope: WidgetScope) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev)
          next.set('scope', nextScope)
          return next
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )
  const [widgetsMeta, setWidgetsMeta] = useState<CustomWidgetItem[]>([])
  const [widgetsData, setWidgetsData] = useState<WidgetResolvedData[]>([])
  const [loading, setLoading] = useState(true)
  const [reorderMode, setReorderMode] = useState(false)
  const [wallboard, setWallboard] = useState(false)
  const [wallboardTheme, setWallboardTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('pinger_wallboard_theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      // ignore
    }
    return 'dark'
  })
  const [nowClock, setNowClock] = useState(() =>
    new Date().toLocaleTimeString('en-GB', { hour12: false }),
  )

  const [presetBusy, setPresetBusy] = useState(false)

  const sseTimerRef = useRef<number | null>(null)

  const loadAll = useCallback(
    async (targetScope: WidgetScope = scope, silent = false) => {
      if (!silent) setLoading(true)
      try {
        const [metaRes, dataRes] = await Promise.all([
          getWidgets(targetScope),
          getWidgetsData(targetScope),
        ])
        setWidgetsMeta(metaRes.items)
        setWidgetsData(dataRes.items)
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : 'Failed to load widgets', 'error')
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [scope, showToast],
  )

  useEffect(() => {
    void loadAll(scope)
  }, [scope, loadAll])

  // Debounced SSE live refresh (single EventSource hub)
  useEffect(() => {
    const triggerDebounced = () => {
      if (sseTimerRef.current !== null) return
      sseTimerRef.current = window.setTimeout(() => {
        sseTimerRef.current = null
        void loadAll(scope, true)
      }, 2000)
    }

    const unsubs = [
      subscribeSseEvent('ping_update', triggerDebounced),
      subscribeSseEvent('snmp_update', triggerDebounced),
      subscribeSseEvent('optical_update', triggerDebounced),
      subscribeSseEvent('hardware_update', triggerDebounced),
    ]
    return () => {
      unsubs.forEach((u) => u())
      if (sseTimerRef.current !== null) {
        window.clearTimeout(sseTimerRef.current)
        sseTimerRef.current = null
      }
    }
  }, [scope, loadAll])

  useEffect(() => {
    if (!wallboard) return
    const timer = window.setInterval(() => {
      setNowClock(new Date().toLocaleTimeString('en-GB', { hour12: false }))
    }, 1000)
    const onFsChange = () => {
      if (!document.fullscreenElement) setWallboard(false)
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('fullscreenchange', onFsChange)
    }
  }, [wallboard])

  const toggleWallboardTheme = () => {
    setWallboardTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark'
      try {
        localStorage.setItem('pinger_wallboard_theme', next)
      } catch {
        // ignore
      }
      return next
    })
  }

  const enterWallboard = () => {
    setReorderMode(false)
    setWallboard(true)
    if (document.documentElement.requestFullscreen) {
      void document.documentElement.requestFullscreen().catch(() => undefined)
    }
  }

  const exitWallboard = () => {
    setWallboard(false)
    if (document.fullscreenElement && document.exitFullscreen) {
      void document.exitFullscreen().catch(() => undefined)
    }
  }

  const canManageCurrentScope = scope === 'personal' || canManageShared

  const handleTimeRangeChange = async (widgetId: number, range: WidgetTimeRange) => {
    try {
      const updated = await getSingleWidgetData(widgetId, range)
      setWidgetsData((prev) => prev.map((w) => (w.widget_id === widgetId ? updated : w)))
    } catch {
      // ignore
    }
  }

  const handleEdit = (widgetId: number) => {
    navigate(`/widgets/${widgetId}/edit`)
  }

  const handleDuplicate = async (widgetId: number) => {
    const found = widgetsMeta.find((w) => w.id === widgetId)
    if (!found) return
    try {
      await createWidget({
        scope: found.scope,
        title: `${found.title} (Copy)`,
        category: found.category,
        chart_type: found.chart_type,
        time_range: found.time_range,
        width_span: found.width_span,
        config: found.config,
      })
      showToast('Widget duplicated', 'success')
      await loadAll(scope, true)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to duplicate widget', 'error')
    }
  }

  const handleDelete = async (widgetId: number) => {
    try {
      await deleteWidget(widgetId)
      showToast('Widget deleted', 'success')
      await loadAll(scope, true)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete widget', 'error')
    }
  }

  const handleMove = async (widgetId: number, dir: 'left' | 'right') => {
    const idx = widgetsData.findIndex((w) => w.widget_id === widgetId)
    if (idx < 0) return
    const swapIdx = dir === 'left' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= widgetsData.length) return

    const nextData = [...widgetsData]
    const [moved] = nextData.splice(idx, 1)
    nextData.splice(swapIdx, 0, moved)
    setWidgetsData(nextData)

    try {
      await reorderWidgets(
        scope,
        nextData.map((w) => w.widget_id),
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save widget order', 'error')
      await loadAll(scope, true)
    }
  }

  const handleQuickPreset = async (preset: 'traffic' | 'hardware' | 'icmp') => {
    setPresetBusy(true)
    try {
      const cat = await getWidgetsCatalog()
      if (preset === 'traffic') {
        const src = cat.sources.traffic[0]
        if (!src) {
          showToast('No active SNMP traffic sensors found', 'error')
          return
        }
        await createWidget({
          scope,
          title: `Uplink Traffic — ${src.device_name}`,
          category: 'traffic',
          chart_type: 'area',
          time_range: '24h',
          width_span: 'half',
          config: {
            sources: [
              {
                device_id: src.device_id,
                source_type: src.source_type,
                sensor_id: src.sensor_id ?? null,
                metric_field: src.metric_field,
                label: src.label,
                color: '#635BFF',
              },
            ],
            show_legend: true,
          },
        })
      } else if (preset === 'hardware') {
        const hwSources = cat.sources.hardware_health.slice(0, 3)
        if (hwSources.length === 0) {
          showToast('No hardware health sensors found', 'error')
          return
        }
        await createWidget({
          scope,
          title: 'Hardware Health Summary',
          category: 'hardware_health',
          chart_type: 'bar',
          time_range: '24h',
          width_span: 'half',
          config: {
            sources: hwSources.map((s) => ({
              device_id: s.device_id,
              source_type: s.source_type,
              sensor_id: s.sensor_id ?? null,
              sensor_key: s.sensor_key ?? null,
              port_key: s.port_key ?? null,
              metric_field: s.metric_field,
              label: s.label,
              color: '#30B130',
            })),
            show_legend: true,
          },
        })
      } else {
        const icmp = cat.sources.icmp_latency[0]
        if (!icmp) {
          showToast('No active devices found for ICMP Latency', 'error')
          return
        }
        await createWidget({
          scope,
          title: `ICMP Latency — ${icmp.device_name}`,
          category: 'icmp_latency',
          chart_type: 'line',
          time_range: '24h',
          width_span: 'half',
          config: {
            sources: [
              {
                device_id: icmp.device_id,
                source_type: 'icmp_ping',
                metric_field: 'latency_ms',
                label: icmp.label,
                color: '#0EA5E9',
              },
            ],
            show_legend: true,
          },
        })
      }
      await loadAll(scope, true)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create preset widget', 'error')
    } finally {
      setPresetBusy(false)
    }
  }

  // Fullscreen Wallboard Mode
  if (wallboard) {
    const wbDark = wallboardTheme === 'dark'
    return (
      <div
        className={`fixed inset-0 z-50 flex flex-col ${
          wbDark ? 'bg-[#061529] text-[#F6F9FC]' : 'bg-[#F6F9FC] text-[#0A2540]'
        }`}
      >
        <header
          className={`h-12 px-4 border-b flex items-center justify-between gap-4 shrink-0 ${
            wbDark
              ? 'border-[#1D3B5E] bg-[#0A2540]/95 text-[#F6F9FC]'
              : 'border-[#E3E8EE] bg-white text-[#0A2540]'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <Activity className="w-4 h-4 text-[#635BFF] shrink-0" />
            <span className="font-bold text-sm tracking-tight truncate">
              nodium · NOC Metrics Wallboard
            </span>
            <span className="text-xs px-2 py-0.5 rounded bg-[#635BFF]/15 text-[#635BFF] font-medium">
              {scope === 'shared' ? 'Shared NOC' : 'My Widgets'}
            </span>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="font-mono font-semibold">{nowClock}</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={toggleWallboardTheme}
              title={wbDark ? 'Switch to Light Wallboard' : 'Switch to Dark Wallboard'}
            >
              {wbDark ? <Sun className="w-3.5 h-3.5 mr-1.5" /> : <Moon className="w-3.5 h-3.5 mr-1.5" />}
              <span>{wbDark ? 'Light' : 'Dark'}</span>
            </Button>
            <Button variant="secondary" size="sm" onClick={exitWallboard}>
              <Minimize className="w-3.5 h-3.5 mr-1.5" />
              Exit Wallboard
            </Button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-4">
          <WidgetsGrid items={widgetsData} dark={wbDark} readOnly />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Clean Single-Canvas Header */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">Widgets</h2>
          <div className="inline-flex items-center rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#071A2E] p-0.5">
            <button
              type="button"
              onClick={() => setScope('shared')}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                scope === 'shared'
                  ? 'bg-[#635BFF] text-white'
                  : 'text-[#697386] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-white'
              }`}
            >
              Shared NOC
            </button>
            <button
              type="button"
              onClick={() => setScope('personal')}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                scope === 'personal'
                  ? 'bg-[#635BFF] text-white'
                  : 'text-[#697386] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-white'
              }`}
            >
              My Widgets
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canManageCurrentScope && widgetsData.length > 1 && (
            <label className="inline-flex items-center gap-2 h-[36px] px-1 bg-transparent border-0 shadow-none text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] cursor-pointer">
              <ArrowUpDown className="w-3.5 h-3.5 text-[#635BFF]" />
              <span>Reorder Layout</span>
              <Switch checked={reorderMode} onCheckedChange={setReorderMode} />
            </label>
          )}

          {canManageCurrentScope && (
            <Button
              size="sm"
              onClick={() => navigate(`/widgets/new?scope=${scope}`)}
            >
              <Plus className="w-3.5 h-3.5 mr-1" />
              Add Widget
            </Button>
          )}

          <Button variant="secondary" size="sm" onClick={enterWallboard} disabled={widgetsData.length === 0}>
            <Maximize className="w-3.5 h-3.5 mr-1.5" />
            Wallboard Mode
          </Button>
        </div>
      </div>

      {/* Canvas Body */}
      {loading ? (
        <div className="h-[360px] rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] flex items-center justify-center text-sm text-[#697386]">
          Loading widgets...
        </div>
      ) : widgetsData.length === 0 ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-8 flex flex-col items-center justify-center text-center gap-4">
          <BarChart3 className="w-10 h-10 text-[#635BFF]" />
          <div className="space-y-1">
            <h3 className="text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
              No {scope === 'shared' ? 'Shared NOC' : 'Personal'} Widgets Yet
            </h3>
            <p className="text-xs text-[#697386] dark:text-[#ADBDCC] max-w-md">
              Create customizable charts for Hardware Health, Interface Traffic Overlay, or ICMP Latency.
            </p>
          </div>
          {canManageCurrentScope && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                size="sm"
                onClick={() => navigate(`/widgets/new?scope=${scope}`)}
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add Widget
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={presetBusy}
                onClick={() => void handleQuickPreset('traffic')}
              >
                <Activity className="w-3.5 h-3.5 mr-1" />
                Quick Add: Uplink Traffic
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={presetBusy}
                onClick={() => void handleQuickPreset('hardware')}
              >
                <Cpu className="w-3.5 h-3.5 mr-1" />
                Quick Add: Hardware Health Summary
              </Button>
            </div>
          )}
        </div>
      ) : (
        <WidgetsGrid
          items={widgetsData}
          dark={isDark}
          canManage={canManageCurrentScope}
          reorderMode={reorderMode}
          onChangeTimeRange={handleTimeRangeChange}
          onEdit={handleEdit}
          onDuplicate={handleDuplicate}
          onDelete={handleDelete}
          onMove={handleMove}
        />
      )}
    </div>
  )
}
