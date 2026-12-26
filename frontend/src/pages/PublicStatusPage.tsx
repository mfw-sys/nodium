import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderTree,
  GitBranch,
  Globe,
  Layers,
  Map as MapIcon,
  Maximize,
  Maximize2,
  Minimize,
  Moon,
  PauseCircle,
  RotateCcw,
  ShieldOff,
  Sun,
  X,
  XCircle,
} from 'lucide-react'
import { getPublicStatusPage, getPublicStatusTopology, getPublicStatusWidgets } from '../api'
import { NodiumLogo } from '../components/NodiumLogo'
import { formatBps } from '../components/SnmpHistoryChart'
import { TopologySchematicCanvas } from '../components/TopologySchematicCanvas'
import WidgetsGrid from '../components/WidgetsGrid'
import RealtimeMapView, {
  type MapLayerMode,
  type RealtimeMapDevice,
} from '../components/RealtimeMapView'
import { Badge, Button, Pagination, Progress, SearchField, Select } from '../components/arc'
import { useBranding } from '../contexts/BrandingContext'
import { useTheme } from '../contexts/ThemeContext'
import type { PublicDeviceItem, PublicStatusResponse, TopologyMapPayload, WidgetResolvedData } from '../types'

interface PublicStatusPageProps {
  token: string
}

type StatusFilter = 'ALL' | 'DOWN' | 'UP' | 'PAUSED'

const ROWS_PER_PAGE_OPTIONS = [
  { value: '10', label: '10' },
  { value: '20', label: '20' },
  { value: '50', label: '50' },
  { value: '100', label: '100' },
]

function getFullscreenElement(): Element | null {
  const doc = document as Document & { webkitFullscreenElement?: Element | null }
  return document.fullscreenElement || doc.webkitFullscreenElement || null
}

async function requestElementFullscreen(el: HTMLElement): Promise<boolean> {
  const target = el as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }
  try {
    if (target.requestFullscreen) {
      await target.requestFullscreen()
      return true
    }
    if (target.webkitRequestFullscreen) {
      await target.webkitRequestFullscreen()
      return true
    }
  } catch {
    // Ignore browser fullscreen denial
  }
  return false
}

async function exitBrowserFullscreen(): Promise<void> {
  const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void }
  try {
    if (document.exitFullscreen) {
      await document.exitFullscreen()
    } else if (doc.webkitExitFullscreen) {
      await doc.webkitExitFullscreen()
    }
  } catch {
    // Ignore fullscreen exit errors
  }
}

function formatPublicTimestamp(
  iso: string | null | undefined,
  timezone: string,
  timeFormat: string,
): string {
  if (!iso) return '-'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return '-'
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Asia/Jakarta',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: timeFormat === '12h',
    }).format(dt)
  } catch {
    return dt.toISOString()
  }
}

function renderDeviceStatusBadge(device: PublicDeviceItem) {
  if (!device.is_active || device.status === 'PAUSED') {
    return (
      <Badge tone="neutral" size="sm" pill>
        Paused
      </Badge>
    )
  }
  if (device.status === 'DOWN') {
    return (
      <Badge tone="danger" size="sm" pill dot>
        DOWN
      </Badge>
    )
  }
  if (device.status === 'WARN') {
    return (
      <Badge tone="warning" size="sm" pill dot>
        WARN
      </Badge>
    )
  }
  if (device.status === 'UP') {
    return (
      <Badge color="teal" size="sm" pill dot>
        UP
      </Badge>
    )
  }
  return (
    <Badge tone="neutral" size="sm" pill>
      {device.status || 'UNKNOWN'}
    </Badge>
  )
}

export default function PublicStatusPage({ token }: PublicStatusPageProps) {
  const { resolvedFooter } = useBranding()
  const { isDark, toggleTheme } = useTheme()

  const [data, setData] = useState<PublicStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [sseConnected, setSseConnected] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(getFullscreenElement()))

  // Table filter & pagination state
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL')
  const [selectedSubGroupId, setSelectedSubGroupId] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = useState(20)

  // Fullscreen Realtime Map overlay state
  const [isMapOpen, setIsMapOpen] = useState(false)
  const [mapFilterCollapsed, setMapFilterCollapsed] = useState(false)
  const [mapSearch, setMapSearch] = useState('')
  const [mapSubGroupId, setMapSubGroupId] = useState<string>('ALL')
  const [mapStatusFilter, setMapStatusFilter] = useState<StatusFilter>('ALL')
  const [mapLayerMode, setMapLayerMode] = useState<MapLayerMode>('map')
  const [mapFitTrigger, setMapFitTrigger] = useState(0)
  const [mapResizeTrigger, setMapResizeTrigger] = useState(0)

  const refreshTimerRef = useRef<number | null>(null)
  const mapOverlayRef = useRef<HTMLDivElement | null>(null)
  const wasFullscreenBeforeMapRef = useRef(false)
  const inFlightRef = useRef(false)
  const abortControllerRef = useRef<AbortController | null>(null)

  const fetchSnapshot = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (opts?.silent && inFlightRef.current) return
      if (!opts?.silent) {
        abortControllerRef.current?.abort()
        setLoading(true)
      }

      const controller = new AbortController()
      abortControllerRef.current = controller
      inFlightRef.current = true

      try {
        const res = await getPublicStatusPage(token, controller.signal)
        setData(res)
        if (res.show_topology_map && res.topology_map) {
          setTopologyMap(res.topology_map)
        }
        if (res.show_widgets && res.widgets_data) {
          setWidgetsData(res.widgets_data)
        }
        if (!topologyInitRef.current && res.show_topology_map) {
          topologyInitRef.current = true
          const params = new URLSearchParams(window.location.search)
          if (params.get('wallboard') === '1' || res.topology_wallboard_default) {
            setTopologyWallboard(true)
          }
        }
        if (!widgetsInitRef.current && res.show_widgets) {
          widgetsInitRef.current = true
          const params = new URLSearchParams(window.location.search)
          if (params.get('wallboard') === 'widgets' || res.widgets_wallboard_default) {
            setWidgetsWallboard(true)
          }
        }
        setUnavailable(false)
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return
        const status = (err as { status?: number })?.status
        if (status === 404 || !opts?.silent) {
          setUnavailable(true)
          setData(null)
        }
      } finally {
        if (abortControllerRef.current === controller) {
          inFlightRef.current = false
          setLoading(false)
        }
      }
    },
    [token],
  )

  useEffect(() => {
    void fetchSnapshot()
  }, [fetchSnapshot])

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) return
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null
      void fetchSnapshot({ silent: true })
    }, 450)
  }, [fetchSnapshot])

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current)
      }
    }
  }, [])

  // Sync browser fullscreen state (including Esc key)
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(getFullscreenElement()))
      setMapResizeTrigger(n => n + 1)
    }
    const handleResize = () => {
      setMapResizeTrigger(n => n + 1)
    }
    document.addEventListener('fullscreenchange', handleFsChange)
    document.addEventListener('webkitfullscreenchange', handleFsChange)
    window.addEventListener('resize', handleResize)
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange)
      document.removeEventListener('webkitfullscreenchange', handleFsChange)
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  // Scoped SSE live updates
  useEffect(() => {
    if (unavailable) return
    const es = new EventSource(`/api/public/status/${encodeURIComponent(token)}/events`)
    es.addEventListener('connected', () => setSseConnected(true))
    es.onopen = () => setSseConnected(true)
    es.onerror = () => setSseConnected(false)
    es.addEventListener('ping_update', () => {
      scheduleRefresh()
    })
    es.addEventListener('status_refresh', () => {
      scheduleRefresh()
    })
    return () => {
      es.close()
      setSseConnected(false)
    }
  }, [token, unavailable, scheduleRefresh])

  // Silent auto-refresh every 10s (pauses when tab is hidden, refreshes immediately on return)
  useEffect(() => {
    if (unavailable) return

    const interval = window.setInterval(() => {
      if (document.hidden || inFlightRef.current) return
      void fetchSnapshot({ silent: true })
    }, 10000)

    const onVisibilityChange = () => {
      if (!document.hidden && !inFlightRef.current) {
        void fetchSnapshot({ silent: true })
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      abortControllerRef.current?.abort()
    }
  }, [unavailable, fetchSnapshot])

  const [topologyMap, setTopologyMap] = useState<TopologyMapPayload | null>(null)
  const [topologyWallboard, setTopologyWallboard] = useState(false)
  const [wallboardTheme, setWallboardTheme] = useState<'light' | 'dark'>(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      const qTheme = params.get('theme')
      if (qTheme === 'light' || qTheme === 'dark') return qTheme
      const saved = localStorage.getItem('pinger_wallboard_theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      // ignore
    }
    return 'dark'
  })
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
  const [topologySelectedNodeKey, setTopologySelectedNodeKey] = useState<string | null>(null)
  const [topologySelectedLinkKey, setTopologySelectedLinkKey] = useState<string | null>(null)
  const [widgetsData, setWidgetsData] = useState<WidgetResolvedData[] | null>(null)
  const [widgetsWallboard, setWidgetsWallboard] = useState(false)
  const [wallboardClock, setWallboardClock] = useState(() =>
    new Date().toLocaleTimeString('en-GB', { hour12: false }),
  )
  const topologyInitRef = useRef(false)
  const widgetsInitRef = useRef(false)

  // 30s lightweight polling for Schematic Topology map (no extra EventSource)
  useEffect(() => {
    if (unavailable || !data?.show_topology_map) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      void getPublicStatusTopology(token)
        .then((res) => setTopologyMap(res))
        .catch(() => undefined)
    }, 30000)
    return () => window.clearInterval(timer)
  }, [token, unavailable, data?.show_topology_map])

  // 30s lightweight polling for Widgets (no extra EventSource)
  useEffect(() => {
    if (unavailable || !data?.show_widgets) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      void getPublicStatusWidgets(token)
        .then((res) => setWidgetsData(res.items))
        .catch(() => undefined)
    }, 30000)
    return () => window.clearInterval(timer)
  }, [token, unavailable, data?.show_widgets])

  useEffect(() => {
    if (!topologyWallboard && !widgetsWallboard) return
    const clockTimer = window.setInterval(() => {
      setWallboardClock(new Date().toLocaleTimeString('en-GB', { hour12: false }))
    }, 1000)
    return () => window.clearInterval(clockTimer)
  }, [topologyWallboard, widgetsWallboard])

  const handleToggleFullscreen = useCallback(async () => {
    if (getFullscreenElement()) {
      await exitBrowserFullscreen()
    } else {
      const target = isMapOpen && mapOverlayRef.current ? mapOverlayRef.current : document.documentElement
      await requestElementFullscreen(target)
    }
  }, [isMapOpen])

  const handleCloseMap = useCallback(async () => {
    setIsMapOpen(false)
    if (!wasFullscreenBeforeMapRef.current && getFullscreenElement()) {
      await exitBrowserFullscreen()
    }
  }, [])

  const handleOpenMap = useCallback(() => {
    wasFullscreenBeforeMapRef.current = Boolean(getFullscreenElement())
    setIsMapOpen(true)
    setMapResizeTrigger(n => n + 1)
    setMapFitTrigger(n => n + 1)
  }, [])

  // Lock body scroll, request fullscreen on overlay, and handle Esc key while map overlay is open
  useEffect(() => {
    if (!isMapOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    if (!wasFullscreenBeforeMapRef.current && mapOverlayRef.current && !getFullscreenElement()) {
      void requestElementFullscreen(mapOverlayRef.current)
    }

    const t1 = window.setTimeout(() => {
      setMapResizeTrigger(n => n + 1)
      setMapFitTrigger(n => n + 1)
    }, 100)

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void handleCloseMap()
      }
    }
    window.addEventListener('keydown', onKeyDown)

    return () => {
      window.clearTimeout(t1)
      window.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
    }
  }, [isMapOpen, handleCloseMap])

  // Table filtering
  const filteredDevices = useMemo(() => {
    if (!data) return []
    const q = search.trim().toLowerCase()
    const selectedSub =
      selectedSubGroupId !== null
        ? data.sub_group_summaries.find(s => s.group_id === selectedSubGroupId)
        : null

    return data.devices.filter(d => {
      if (selectedSub) {
        const prefix = selectedSub.group_path
        if (d.group_path !== prefix && !d.group_path.startsWith(`${prefix} / `)) {
          return false
        }
      }
      if (statusFilter === 'DOWN' && (!d.is_active || d.status !== 'DOWN')) return false
      if (statusFilter === 'UP' && (!d.is_active || (d.status !== 'UP' && d.status !== 'WARN'))) {
        return false
      }
      if (statusFilter === 'PAUSED' && d.is_active) return false
      if (q) {
        const hay = `${d.name} ${d.group_path} ${d.ip_address ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [data, search, selectedSubGroupId, statusFilter])

  const totalFiltered = filteredDevices.length
  const totalPages = Math.max(1, Math.ceil(totalFiltered / rowsPerPage))
  const safePage = Math.min(currentPage, totalPages)
  const paginatedDevices = useMemo(() => {
    const startIdx = (safePage - 1) * rowsPerPage
    return filteredDevices.slice(startIdx, startIdx + rowsPerPage)
  }, [filteredDevices, safePage, rowsPerPage])

  const rangeStart = totalFiltered === 0 ? 0 : (safePage - 1) * rowsPerPage + 1
  const rangeEnd = Math.min(safePage * rowsPerPage, totalFiltered)

  // Map devices & independent floating filter card logic
  const mappedDevicesAll = useMemo(() => {
    if (!data) return []
    return data.devices.filter(
      (d): d is PublicDeviceItem & { latitude: number; longitude: number } =>
        d.latitude != null && d.longitude != null,
    )
  }, [data])

  const mapGroupScopedDevices = useMemo(() => {
    if (!data) return []
    const q = mapSearch.trim().toLowerCase()
    const selectedSub =
      mapSubGroupId !== 'ALL'
        ? data.sub_group_summaries.find(s => String(s.group_id) === mapSubGroupId)
        : null

    return mappedDevicesAll.filter(d => {
      if (selectedSub) {
        const prefix = selectedSub.group_path
        if (d.group_path !== prefix && !d.group_path.startsWith(`${prefix} / `)) {
          return false
        }
      }
      if (q) {
        const hay = `${d.name} ${d.group_path} ${d.ip_address ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [data, mappedDevicesAll, mapSubGroupId, mapSearch])

  const mapStatusCounts = useMemo(() => {
    let up = 0
    let down = 0
    let paused = 0
    for (const d of mapGroupScopedDevices) {
      if (!d.is_active || d.status === 'PAUSED') {
        paused += 1
      } else if (d.status === 'DOWN') {
        down += 1
      } else {
        up += 1
      }
    }
    return {
      ALL: mapGroupScopedDevices.length,
      UP: up,
      DOWN: down,
      PAUSED: paused,
    }
  }, [mapGroupScopedDevices])

  const mapFilteredDevices: RealtimeMapDevice[] = useMemo(() => {
    const list =
      mapStatusFilter === 'ALL'
        ? mapGroupScopedDevices
        : mapGroupScopedDevices.filter(d => {
            const isPaused = !d.is_active || d.status === 'PAUSED'
            if (mapStatusFilter === 'PAUSED') return isPaused
            if (mapStatusFilter === 'DOWN') return !isPaused && d.status === 'DOWN'
            return !isPaused && d.status !== 'DOWN'
          })

    return list.map(d => ({
      id: d.id,
      name: d.name,
      ip_address: d.ip_address,
      group_id: d.group_id,
      group_path: d.group_path,
      latitude: d.latitude,
      longitude: d.longitude,
      status: d.status,
      latency_ms: d.latency_ms,
      packet_loss_pct: d.packet_loss_pct,
      is_active: d.is_active,
      last_checked_at: d.last_checked_at,
    }))
  }, [mapGroupScopedDevices, mapStatusFilter])

  const hasActiveMapFilter =
    mapSearch.trim() !== '' || mapSubGroupId !== 'ALL' || mapStatusFilter !== 'ALL'

  const mapSubGroupOptions = useMemo(() => {
    if (!data) return [{ value: 'ALL', label: 'All Groups' }]
    return [
      { value: 'ALL', label: 'All Groups' },
      ...data.sub_group_summaries.map(sub => ({
        value: String(sub.group_id),
        label: sub.group_path || sub.group_name,
      })),
    ]
  }, [data])

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F6F9FC] dark:bg-[#061424] flex items-center justify-center p-6">
        <div className="text-sm text-[#425466] dark:text-[#ADBDCC]">
          Loading status page...
        </div>
      </div>
    )
  }

  if (unavailable || !data) {
    return (
      <div className="min-h-screen bg-[#F6F9FC] dark:bg-[#061424] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] p-8 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-[#DF1B41]/10 text-[#DF1B41] flex items-center justify-center mx-auto">
            <ShieldOff className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-heading font-bold text-xl text-[#0A2540] dark:text-[#F6F9FC]">
              Status Page Unavailable
            </h1>
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              This shareable link is invalid, disabled, or has expired.
            </p>
          </div>
          <div className="pt-2 flex justify-center">
            <Button variant="ghost" size="sm" onClick={toggleTheme}>
              {isDark ? <Sun className="w-4 h-4 text-[#F59E0B]" /> : <Moon className="w-4 h-4" />}
              {isDark ? 'Light Mode' : 'Dark Mode'}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  const { timezone, time_format: timeFormat } = data.display_settings
  const gs = data.group_summary

  const bannerConfig =
    data.overall_status === 'operational'
      ? {
          wrap: 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E] dark:bg-[#30B130]/10 dark:border-[#30B130]/30 dark:text-[#5EEAD4]',
          icon: <CheckCircle2 className="w-5 h-5 shrink-0" />,
          label: 'All Systems Operational',
        }
      : data.overall_status === 'degraded'
        ? {
            wrap: 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309] dark:bg-[#D97706]/10 dark:border-[#D97706]/30 dark:text-[#FCD34D]',
            icon: <AlertTriangle className="w-5 h-5 shrink-0" />,
            label: `Partial Disruption — ${gs.down_count} Device(s) Down`,
          }
        : data.overall_status === 'outage'
          ? {
              wrap: 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C] dark:bg-[#DF1B41]/10 dark:border-[#DF1B41]/30 dark:text-[#FCA5A5]',
              icon: <XCircle className="w-5 h-5 shrink-0" />,
              label: 'Major Outage — All Devices Down',
            }
          : {
              wrap: 'bg-[#F3F4F6] border-[#E5E7EB] text-[#4B5563] dark:bg-[#1F2937] dark:border-[#374151] dark:text-[#D1D5DB]',
              icon: <PauseCircle className="w-5 h-5 shrink-0" />,
              label: 'Monitoring Paused',
            }

  return (
    <div className="min-h-screen w-full bg-[#F6F9FC] dark:bg-[#061424] text-[#0A2540] dark:text-[#F6F9FC]">
      {/* Full-Width Top Header */}
      <header className="sticky top-0 z-30 w-full bg-white/95 dark:bg-[#0A2540]/95 backdrop-blur border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
        <div className="w-full max-w-none px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <NodiumLogo variant="horizontal" size="sm" />
            <div className="h-5 w-px bg-[#E5E7EB] dark:bg-[#1F2937]" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-heading font-bold text-base sm:text-lg truncate">
                  {data.title}
                </h1>
                <Badge tone="neutral" size="sm" pill>
                  Read-Only Status
                </Badge>
              </div>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC] truncate">
                {data.group_path.join(' / ')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                sseConnected
                  ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#30B130] dark:bg-[#30B130]/10 dark:border-[#30B130]/30 dark:text-[#2DD4BF]'
                  : 'bg-[#FFFBEB] border-[#FDE68A] text-[#D97706] dark:bg-[#D97706]/10 dark:border-[#D97706]/30 dark:text-[#FBBF24]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  sseConnected ? 'bg-[#30B130] animate-pulse' : 'bg-[#D97706]'
                }`}
              />
              {sseConnected ? 'Live' : 'Reconnecting...'}
            </div>

            {data.show_widgets && widgetsData && widgetsData.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWidgetsWallboard(true)}
                title="Open Widgets Wallboard"
              >
                <BarChart3 className="w-4 h-4 text-[#635BFF]" />
                <span className="hidden sm:inline">Widgets Wallboard</span>
              </Button>
            )}

            {data.show_topology_map && topologyMap && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setTopologyWallboard(true)}
                title="Open Topology Wallboard Mode"
              >
                <GitBranch className="w-4 h-4 text-[#635BFF]" />
                <span className="hidden sm:inline">Wallboard Mode</span>
              </Button>
            )}

            {data.show_map && (
              <Button
                variant="primary"
                size="sm"
                onClick={handleOpenMap}
                disabled={mappedDevicesAll.length === 0}
                title={
                  mappedDevicesAll.length === 0
                    ? 'No coordinates configured'
                    : 'Open Fullscreen Realtime Map'
                }
              >
                <MapIcon className="w-4 h-4" />
                <span>Realtime Map</span>
                <span className="ml-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums bg-white/20 text-white">
                  {mappedDevicesAll.length}
                </span>
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleToggleFullscreen()}
              aria-label={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
              title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
            >
              {isFullscreen ? (
                <Minimize className="w-4 h-4" />
              ) : (
                <Maximize className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">
                {isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
              </span>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={toggleTheme}
              aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="!px-2 !min-w-0"
            >
              {isDark ? <Sun className="w-4 h-4 text-[#F59E0B]" /> : <Moon className="w-4 h-4" />}
            </Button>
          </div>
        </div>
      </header>

      {/* Full-Width Main Content */}
      <main className="w-full max-w-none px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Overall Status Banner */}
        <div
          className={`rounded-xl border px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${bannerConfig.wrap}`}
        >
          <div className="flex items-center gap-2.5 font-heading font-semibold text-sm sm:text-base">
            {bannerConfig.icon}
            <span>{bannerConfig.label}</span>
          </div>
          <div className="text-xs opacity-85 tabular-nums flex items-center gap-2">
            <span>
              Last updated: {formatPublicTimestamp(data.generated_at, timezone, timeFormat)}
            </span>
            <span className="opacity-70">·</span>
            <span className="opacity-80">Auto-refresh 10s</span>
          </div>
        </div>

        {/* Section 0a (Optional): Schematic IP <-> Gateway Topology Map */}
        {data.show_topology_map && topologyMap && (
          <section className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-[#635BFF]" />
                <h2 className="text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  IP ↔ Gateway Topology Map
                </h2>
                {data.topology_group_filter && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#635BFF]/10 text-[#635BFF]">
                    {data.topology_group_filter}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="font-mono text-[#30B130] font-semibold">
                  UP: {topologyMap.summary.links_up}
                </span>
                <span className="font-mono text-[#FFBB00] font-semibold">
                  DEGRADED: {topologyMap.summary.links_degraded}
                </span>
                <span className="font-mono text-[#DF1B41] font-semibold">
                  DOWN: {topologyMap.summary.links_down}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setTopologyWallboard(true)}
                >
                  <Maximize className="w-3.5 h-3.5 mr-1" />
                  Wallboard Mode
                </Button>
              </div>
            </div>

            <div className="h-[460px] rounded-xl overflow-hidden border border-[#E3E8EE] dark:border-[#1D3B5E]">
              <TopologySchematicCanvas
                nodes={topologyMap.nodes}
                links={topologyMap.links}
                selectedNodeKey={topologySelectedNodeKey}
                selectedLinkKey={topologySelectedLinkKey}
                dark={isDark}
                onSelectNode={(n) => {
                  setTopologySelectedLinkKey(null)
                  setTopologySelectedNodeKey(n ? n.node_key : null)
                }}
                onSelectLink={(l) => {
                  setTopologySelectedNodeKey(null)
                  setTopologySelectedLinkKey(l ? l.link_key : null)
                }}
              />
            </div>
          </section>
        )}

        {/* Section 0b (Optional): Live Telemetry & Hardware Widgets */}
        {data.show_widgets && widgetsData && widgetsData.length > 0 && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[#635BFF]" />
                <h2 className="text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Live Telemetry & Hardware Widgets
                </h2>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setWidgetsWallboard(true)}
              >
                <Maximize className="w-3.5 h-3.5 mr-1" />
                Widgets Wallboard
              </Button>
            </div>
            <WidgetsGrid items={widgetsData} dark={isDark} readOnly />
          </section>
        )}

        {data.synthetic_monitors && data.synthetic_monitors.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              <Globe className="w-4 h-4 text-[#635BFF]" />
              <span>Service Monitors</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {data.synthetic_monitors.map(sm => (
                <div
                  key={sm.id}
                  className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] p-4 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                        {sm.name}
                      </div>
                      <div className="text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC] truncate">
                        {sm.monitor_type.toUpperCase()}
                        {sm.target ? ` · ${sm.target}` : ''}
                      </div>
                    </div>
                    <Badge
                      tone={
                        sm.last_status === 'up'
                          ? 'success'
                          : sm.last_status === 'warning'
                            ? 'warning'
                            : sm.last_status === 'down'
                              ? 'danger'
                              : 'neutral'
                      }
                      size="sm"
                      pill
                    >
                      {sm.last_status.toUpperCase()}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-mono text-[#425466] dark:text-[#ADBDCC]">
                    <span>24h: {sm.uptime_24h != null ? `${sm.uptime_24h}%` : '—'}</span>
                    <span>·</span>
                    <span>7d: {sm.uptime_7d != null ? `${sm.uptime_7d}%` : '—'}</span>
                    {sm.last_latency_ms != null && (
                      <>
                        <span>·</span>
                        <span>{sm.last_latency_ms} ms</span>
                      </>
                    )}
                    {sm.last_ssl_days_remaining != null && (
                      <Badge
                        tone={
                          sm.last_ssl_days_remaining <= 7
                            ? 'danger'
                            : sm.last_ssl_days_remaining <= 30
                              ? 'warning'
                              : 'success'
                        }
                        size="sm"
                      >
                        SSL {sm.last_ssl_days_remaining}d
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 1: Unified Group & Sub-Group Summaries */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              <Activity className="w-4 h-4 text-[#30B130]" />
              <span>Group Summary</span>
              {data.sub_group_summaries.length > 0 && (
                <>
                  <span className="opacity-50">/</span>
                  <FolderTree className="w-3.5 h-3.5 text-[#635BFF]" />
                  <span>Sub-Groups</span>
                </>
              )}
            </div>
            {selectedSubGroupId !== null && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSelectedSubGroupId(null)
                  setCurrentPage(1)
                }}
              >
                Clear sub-group filter
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6 gap-4">
            {[
              { item: gs, isPrimary: true },
              ...data.sub_group_summaries.map(sub => ({ item: sub, isPrimary: false })),
            ].map(({ item, isPrimary }) => {
              const isSelected = isPrimary
                ? selectedSubGroupId === null
                : selectedSubGroupId === item.group_id
              const progressTone =
                item.uptime_pct >= 99 ? 'teal' : item.uptime_pct >= 80 ? 'warning' : 'danger'

              return (
                <button
                  key={isPrimary ? `primary-${item.group_id}` : `sub-${item.group_id}`}
                  type="button"
                  onClick={() => {
                    if (isPrimary) {
                      setSelectedSubGroupId(null)
                    } else {
                      setSelectedSubGroupId(prev =>
                        prev === item.group_id ? null : item.group_id,
                      )
                    }
                    setCurrentPage(1)
                  }}
                  className={`text-left rounded-xl border p-4 transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                    isSelected
                      ? 'ring-2 ring-[#635BFF] border-[#635BFF] bg-[#635BFF]/15 dark:bg-[#635BFF]/14 dark:border-[#635BFF]'
                      : 'bg-white border-[#E5E7EB] hover:border-[#D1D5DB] dark:bg-[#111827] dark:border-[#1F2937] dark:hover:border-[#374151]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-heading font-semibold text-sm truncate">
                          {item.group_name}
                        </span>
                        {isPrimary && (
                          <Badge color="teal" size="sm" pill>
                            All
                          </Badge>
                        )}
                      </div>
                      <Badge
                        color={item.down_count === 0 ? 'teal' : undefined}
                        tone={item.down_count > 0 ? 'danger' : undefined}
                        size="sm"
                        pill
                      >
                        {item.uptime_pct.toFixed(0)}% UP
                      </Badge>
                    </div>
                    <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC] truncate mt-0.5">
                      {item.group_path}
                    </div>
                  </div>

                  <div className="grid grid-cols-5 gap-1.5 text-center rounded-lg bg-[#F9FAFB] dark:bg-[#0B0F17]/70 px-2 py-2 tabular-nums">
                    <div>
                      <div className="text-[10px] text-[#425466] dark:text-[#ADBDCC]">Total</div>
                      <div className="text-xs font-heading font-bold">{item.total_devices}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#425466] dark:text-[#ADBDCC]">UP</div>
                      <div className="text-xs font-heading font-bold text-[#30B130]">
                        {item.up_count + item.warn_count}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#425466] dark:text-[#ADBDCC]">DOWN</div>
                      <div className="text-xs font-heading font-bold text-[#DF1B41]">
                        {item.down_count}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#425466] dark:text-[#ADBDCC]">Paused</div>
                      <div className="text-xs font-heading font-bold text-[#425466] dark:text-[#ADBDCC]">
                        {item.paused_count}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#425466] dark:text-[#ADBDCC]">Latency</div>
                      <div className="text-xs font-heading font-bold">
                        {item.avg_latency_ms.toFixed(0)}ms
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[#4B5563] dark:text-[#D1D5DB]">
                        Availability
                      </span>
                      <span className="font-semibold tabular-nums">
                        {item.uptime_pct.toFixed(1)}%
                      </span>
                    </div>
                    <Progress value={item.uptime_pct} tone={progressTone} />
                  </div>
                </button>
              )
            })}
          </div>
        </section>

        {/* Section 2: Live Device Status List (Read-Only) with Arc UI Pagination */}
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['ALL', 'DOWN', 'UP', 'PAUSED'] as StatusFilter[]).map(filterKey => (
                <button
                  key={filterKey}
                  type="button"
                  onClick={() => {
                    setStatusFilter(filterKey)
                    setCurrentPage(1)
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                    statusFilter === filterKey
                      ? 'bg-[#635BFF] text-white font-semibold'
                      : 'bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
                  }`}
                >
                  {filterKey === 'ALL' ? `All (${data.devices.length})` : filterKey}
                </button>
              ))}
            </div>
            <div className="w-full sm:w-72">
              <SearchField
                label="Search devices"
                hideLabel
                placeholder="Search device or group..."
                value={search}
                onValueChange={val => {
                  setSearch(val)
                  setCurrentPage(1)
                }}
              />
            </div>
          </div>

          <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Device</th>
                    <th className="py-3 px-4">Group</th>
                    {data.show_ip_address && <th className="py-3 px-4">IP Address</th>}
                    <th className="py-3 px-4">Latency</th>
                    <th className="py-3 px-4">Packet Loss</th>
                    <th className="py-3 px-4">Last Checked</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                  {paginatedDevices.length === 0 ? (
                    <tr>
                      <td
                        colSpan={data.show_ip_address ? 7 : 6}
                        className="py-10 text-center text-[#425466] dark:text-[#ADBDCC]"
                      >
                        No devices match your current filter.
                      </td>
                    </tr>
                  ) : (
                    paginatedDevices.map(dev => (
                      <Fragment key={dev.id}>
                        <tr className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E] transition-colors">
                          <td className="py-3 px-4 whitespace-nowrap">
                            {renderDeviceStatusBadge(dev)}
                          </td>
                          <td className="py-3 px-4 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            {dev.name}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#425466] dark:text-[#ADBDCC]">
                            {dev.group_path}
                          </td>
                          {data.show_ip_address && (
                            <td className="py-3 px-4 font-mono text-xs text-[#4B5563] dark:text-[#D1D5DB] tabular-nums whitespace-nowrap">
                              {dev.ip_address || '-'}
                            </td>
                          )}
                          <td className="py-3 px-4 text-xs tabular-nums whitespace-nowrap">
                            {dev.is_active ? `${dev.latency_ms.toFixed(1)} ms` : '-'}
                          </td>
                          <td className="py-3 px-4 text-xs tabular-nums whitespace-nowrap">
                            {dev.is_active ? `${dev.packet_loss_pct.toFixed(1)}%` : '-'}
                          </td>
                          <td className="py-3 px-4 text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums whitespace-nowrap">
                            {formatPublicTimestamp(dev.last_checked_at, timezone, timeFormat)}
                          </td>
                        </tr>
                        {data.show_snmp && dev.snmp_sensors && dev.snmp_sensors.length > 0 && (
                          <tr className="bg-[#F9FAFB]/70 dark:bg-[#0B0F19]/40">
                            <td
                              colSpan={data.show_ip_address ? 7 : 6}
                              className="px-4 py-2 border-t border-[#F3F4F6] dark:border-[#1F2937]"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                {dev.snmp_sensors.map(sensor => {
                                  const dotCls =
                                    sensor.last_status === 'up'
                                      ? 'bg-[#30B130]'
                                      : sensor.last_status === 'warning'
                                        ? 'bg-[#D97706]'
                                        : sensor.last_status === 'down'
                                          ? 'bg-[#DF1B41]'
                                          : 'bg-[#9CA3AF]'
                                  const v = sensor.last_value || {}
                                  let metric = '—'
                                  if (sensor.sensor_type === 'traffic') {
                                    metric = `In ${formatBps(v.in_bps as number | undefined)} / Out ${formatBps(v.out_bps as number | undefined)}`
                                  } else if (sensor.sensor_type === 'system_health') {
                                    const c = typeof v.cpu_pct === 'number' ? `${v.cpu_pct.toFixed(0)}%` : '—'
                                    const m = typeof v.mem_pct === 'number' ? `${v.mem_pct.toFixed(0)}%` : '—'
                                    metric = `CPU ${c} · RAM ${m}`
                                  } else if (sensor.sensor_type === 'custom_table') {
                                    const chs = Array.isArray(v.channels)
                                      ? (v.channels as { name?: string; value?: unknown; raw_value?: string; unit?: string; mode?: string; status?: string }[])
                                      : []
                                    metric =
                                      chs.length > 0
                                        ? chs
                                            .slice(0, 2)
                                            .map(c => {
                                              const disp =
                                                c.mode === 'status'
                                                  ? (c.status === 'up' ? 'OK' : c.raw_value || String(c.value ?? '—'))
                                                  : `${c.value ?? '—'}${c.unit ? ` ${c.unit}` : ''}`
                                              return `${c.name || 'Ch'}: ${disp}`
                                            })
                                            .join(' · ')
                                        : '—'
                                  } else if (v.value != null) {
                                    metric = `${v.value}${v.unit ? ` ${String(v.unit)}` : ''}`
                                  }
                                  return (
                                    <span
                                      key={sensor.id}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-[11px] tabular-nums"
                                    >
                                      <span className={`w-1.5 h-1.5 rounded-full ${dotCls}`} />
                                      <span className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                                        {sensor.name}:
                                      </span>
                                      <span className="text-[#425466] dark:text-[#ADBDCC]">
                                        {metric}
                                      </span>
                                    </span>
                                  )
                                })}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Table Pagination Footer */}
            <div className="border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F9FAFB]/70 dark:bg-[#161E2E]/60 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                {totalFiltered === 0
                  ? 'Showing 0 of 0 devices'
                  : `Showing ${rangeStart}–${rangeEnd} of ${totalFiltered} devices`}
              </div>

              <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap">
                    Rows per page
                  </span>
                  <div className="w-20">
                    <Select
                      label=""
                      value={String(rowsPerPage)}
                      onValueChange={val => {
                        setRowsPerPage(Number(val) || 20)
                        setCurrentPage(1)
                      }}
                      options={ROWS_PER_PAGE_OPTIONS}
                    />
                  </div>
                </div>

                <Pagination
                  page={safePage}
                  totalPages={totalPages}
                  onPageChange={setCurrentPage}
                />
              </div>
            </div>
          </div>
        </section>

        <footer className="pt-2 pb-4 text-center text-xs text-[#697386] dark:text-slate-400">
          {resolvedFooter}
        </footer>
      </main>

      {/* Fullscreen Realtime Map Overlay (Strict Read-Only) */}
      {isMapOpen && data.show_map && (
        <div
          ref={mapOverlayRef}
          role="dialog"
          aria-modal="true"
          aria-label="Fullscreen Realtime Map"
          className="fixed inset-0 z-50 w-screen h-screen bg-[#F6F9FC] dark:bg-[#061424] overflow-hidden"
        >
          {/* Full-Viewport Map */}
          <RealtimeMapView
            mode="public"
            devices={mapFilteredDevices}
            timezone={timezone}
            timeFormat={timeFormat}
            fitTrigger={mapFitTrigger}
            resizeTrigger={mapResizeTrigger}
            layerMode={mapLayerMode}
            onLayerModeChange={setMapLayerMode}
            hideLayerSwitcher
            className="w-full h-full"
          />

          {/* Floating Card Filtering (Top-Left) */}
          <div className="absolute top-4 left-4 z-[1000] w-[calc(100vw-2rem)] max-w-sm bg-white/95 dark:bg-[#111827]/95 backdrop-blur-md border border-[#E3E8EE] dark:border-[#1D3B5E] rounded-xl shadow-xl overflow-hidden">
            {/* Card Header */}
            <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-[#E5E7EB]/80 dark:border-[#1F2937]">
              <div className="min-w-0 flex items-center gap-2">
                <h2 className="font-heading font-bold text-sm text-[#0A2540] dark:text-[#F6F9FC] truncate">
                  {data.title}
                </h2>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border shrink-0 ${
                    sseConnected
                      ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#30B130] dark:bg-[#30B130]/10 dark:border-[#30B130]/30 dark:text-[#2DD4BF]'
                      : 'bg-[#FFFBEB] border-[#FDE68A] text-[#D97706] dark:bg-[#D97706]/10 dark:border-[#D97706]/30 dark:text-[#FBBF24]'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      sseConnected ? 'bg-[#30B130] animate-pulse' : 'bg-[#D97706]'
                    }`}
                  />
                  {sseConnected ? 'Live' : 'Sync'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setMapFilterCollapsed(prev => !prev)}
                aria-label={mapFilterCollapsed ? 'Expand filters' : 'Collapse filters'}
                className="p-1 rounded-md text-[#425466] dark:text-[#ADBDCC] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937] transition-colors cursor-pointer"
              >
                {mapFilterCollapsed ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronUp className="w-4 h-4" />
                )}
              </button>
            </div>

            {/* Collapsible Filter Controls */}
            {!mapFilterCollapsed && (
              <div className="p-3.5 space-y-3">
                <SearchField
                  label="Search map devices"
                  hideLabel
                  placeholder={
                    data.show_ip_address
                      ? 'Search device, group, or IP...'
                      : 'Search device or group...'
                  }
                  value={mapSearch}
                  onValueChange={val => {
                    setMapSearch(val)
                    setMapFitTrigger(n => n + 1)
                  }}
                />

                {data.sub_group_summaries.length > 0 && (
                  <Select
                    label=""
                    value={mapSubGroupId}
                    onValueChange={val => {
                      setMapSubGroupId(val)
                      setMapFitTrigger(n => n + 1)
                    }}
                    options={mapSubGroupOptions}
                    placeholder="All Groups"
                  />
                )}

                {/* Status Filter Pills with Live Counters */}
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { key: 'ALL', label: 'All', dot: null },
                      { key: 'UP', label: 'UP', dot: 'bg-[#30B130]' },
                      { key: 'DOWN', label: 'DOWN', dot: 'bg-[#DF1B41]' },
                      { key: 'PAUSED', label: 'Paused', dot: 'bg-[#9CA3AF]' },
                    ] as const
                  ).map(pill => {
                    const active = mapStatusFilter === pill.key
                    return (
                      <button
                        key={pill.key}
                        type="button"
                        onClick={() => {
                          setMapStatusFilter(pill.key)
                          setMapFitTrigger(n => n + 1)
                        }}
                        className={`flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer border ${
                          active
                            ? 'bg-[#635BFF] text-white font-semibold border-[#635BFF]'
                            : 'bg-[#F6F9FC] dark:bg-[#112B4A] text-[#0A2540] dark:text-[#F6F9FC] border-[#E3E8EE] dark:border-[#1D3B5E] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
                        }`}
                      >
                        {pill.dot && (
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              active ? 'bg-white' : pill.dot
                            }`}
                          />
                        )}
                        <span className="truncate">{pill.label}</span>
                        <span className="tabular-nums opacity-85">
                          {mapStatusCounts[pill.key]}
                        </span>
                      </button>
                    )
                  })}
                </div>

                {/* Compact Action Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#E5E7EB]/80 dark:border-[#1F2937]">
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setMapFitTrigger(n => n + 1)}
                      disabled={mapFilteredDevices.length === 0}
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      Fit All
                    </Button>

                    {hasActiveMapFilter && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setMapSearch('')
                          setMapSubGroupId('ALL')
                          setMapStatusFilter('ALL')
                          setMapFitTrigger(n => n + 1)
                        }}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reset
                      </Button>
                    )}
                  </div>

                  {/* Map / Satellite Switcher */}
                  <div className="inline-flex items-center rounded-lg bg-[#F6F9FC] dark:bg-[#112B4A] border border-[#E3E8EE] dark:border-[#1D3B5E] p-0.5 text-[11px] font-medium">
                    <Layers className="w-3 h-3 text-[#425466] dark:text-[#ADBDCC] ml-1.5 mr-1" />
                    <button
                      type="button"
                      onClick={() => setMapLayerMode('map')}
                      className={`px-2 py-1 rounded-md transition-colors cursor-pointer ${
                        mapLayerMode === 'map'
                          ? 'bg-[#635BFF] text-white font-semibold'
                          : 'text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#E5E7EB]/60 dark:hover:bg-[#1F2937]'
                      }`}
                    >
                      Map
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapLayerMode('satellite')}
                      className={`px-2 py-1 rounded-md transition-colors cursor-pointer ${
                        mapLayerMode === 'satellite'
                          ? 'bg-[#635BFF] text-white font-semibold'
                          : 'text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#E5E7EB]/60 dark:hover:bg-[#1F2937]'
                      }`}
                    >
                      Satellite
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Top-Right Overlay Controls */}
          <div className="absolute top-4 right-4 z-[1000] flex items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-xl bg-white/95 dark:bg-[#111827]/95 backdrop-blur-md border border-[#E3E8EE] dark:border-[#1D3B5E] shadow-xl p-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleTheme}
                aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                className="!px-2 !min-w-0"
              >
                {isDark ? <Sun className="w-4 h-4 text-[#F59E0B]" /> : <Moon className="w-4 h-4" />}
              </Button>

              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleToggleFullscreen()}
                aria-label={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
                title={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
                className="!px-2 !min-w-0"
              >
                {isFullscreen ? (
                  <Minimize className="w-4 h-4" />
                ) : (
                  <Maximize className="w-4 h-4" />
                )}
              </Button>

              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleCloseMap()}
                aria-label="Close Map"
              >
                <X className="w-4 h-4" />
                <span>Close Map</span>
              </Button>
            </div>
          </div>

          {mapFilteredDevices.length === 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-6 z-[1000] flex justify-center px-4">
              <div className="px-4 py-2 rounded-xl bg-white/95 dark:bg-[#111827]/95 backdrop-blur-md border border-[#E3E8EE] dark:border-[#1D3B5E] shadow-lg text-xs text-[#425466] dark:text-[#ADBDCC]">
                No mapped devices match the current filter.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Topology Public Wallboard Mode Overlay */}
      {topologyWallboard && topologyMap && (() => {
        const wbDark = wallboardTheme === 'dark'
        return (
          <div
            className={`fixed inset-0 z-[1050] flex flex-col ${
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
                <GitBranch className="w-4 h-4 text-[#635BFF] shrink-0" />
                <span className="font-bold text-sm tracking-tight truncate">
                  {data.title} — IP ↔ Gateway Topology
                </span>
                {data.topology_group_filter && (
                  <span className="text-xs px-2 py-0.5 rounded bg-[#635BFF]/15 text-[#635BFF] font-medium">
                    {data.topology_group_filter}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 sm:gap-4 text-xs">
                <span className={`font-mono font-semibold ${wbDark ? 'text-[#4ADE80]' : 'text-[#30B130]'}`}>
                  UP: {topologyMap.summary.links_up}
                </span>
                <span className={`font-mono font-semibold ${wbDark ? 'text-[#FCD34D]' : 'text-[#D97706]'}`}>
                  DEGRADED: {topologyMap.summary.links_degraded}
                </span>
                <span className={`font-mono font-semibold ${wbDark ? 'text-[#FF5C7C]' : 'text-[#DF1B41]'}`}>
                  DOWN: {topologyMap.summary.links_down}
                </span>
                <span className={`hidden md:inline ${wbDark ? 'text-[#ADBDCC]' : 'text-[#697386]'}`}>
                  Auto-refresh 30s
                </span>
                <span className="font-mono font-semibold">{wallboardClock}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={toggleWallboardTheme}
                  title={wbDark ? 'Switch to Light Wallboard' : 'Switch to Dark Wallboard'}
                >
                  {wbDark ? <Sun className="w-3.5 h-3.5 mr-1.5" /> : <Moon className="w-3.5 h-3.5 mr-1.5" />}
                  <span>{wbDark ? 'Light' : 'Dark'}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setTopologyWallboard(false)}
                >
                  <Minimize className="w-3.5 h-3.5 mr-1.5" />
                  Exit Wallboard
                </Button>
              </div>
            </header>

            <div className="flex-1 p-3 min-h-0">
              <div className="w-full h-full rounded-xl overflow-hidden border border-[#E3E8EE] dark:border-[#1D3B5E]">
                <TopologySchematicCanvas
                  nodes={topologyMap.nodes}
                  links={topologyMap.links}
                  selectedNodeKey={topologySelectedNodeKey}
                  selectedLinkKey={topologySelectedLinkKey}
                  dark={wbDark}
                  onSelectNode={(n) => {
                    setTopologySelectedLinkKey(null)
                    setTopologySelectedNodeKey(n ? n.node_key : null)
                  }}
                  onSelectLink={(l) => {
                    setTopologySelectedNodeKey(null)
                    setTopologySelectedLinkKey(l ? l.link_key : null)
                  }}
                />
              </div>
            </div>
          </div>
        )
      })()}

      {/* Widgets Public Wallboard Mode Overlay */}
      {widgetsWallboard && widgetsData && (() => {
        const wbDark = wallboardTheme === 'dark'
        return (
          <div
            className={`fixed inset-0 z-[1050] flex flex-col ${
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
                <BarChart3 className="w-4 h-4 text-[#635BFF] shrink-0" />
                <span className="font-bold text-sm tracking-tight truncate">
                  {data.title} — NOC Metrics Wallboard
                </span>
              </div>

              <div className="flex items-center gap-3 sm:gap-4 text-xs">
                <span className={`hidden md:inline ${wbDark ? 'text-[#ADBDCC]' : 'text-[#697386]'}`}>
                  Auto-refresh 30s
                </span>
                <span className="font-mono font-semibold">{wallboardClock}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={toggleWallboardTheme}
                  title={wbDark ? 'Switch to Light Wallboard' : 'Switch to Dark Wallboard'}
                >
                  {wbDark ? <Sun className="w-3.5 h-3.5 mr-1.5" /> : <Moon className="w-3.5 h-3.5 mr-1.5" />}
                  <span>{wbDark ? 'Light' : 'Dark'}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setWidgetsWallboard(false)}
                >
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
      })()}
    </div>
  )
}
