import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MapPin, Maximize2, RefreshCw } from 'lucide-react'
import { getMapDevices } from '../api'
import { Button, Select } from '../components/arc'
import RealtimeMapView from '../components/RealtimeMapView'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import type { MapDeviceItem, MapGroupItem, SSEPingUpdate } from '../types'

interface MapsPageProps {
  lastSseUpdate?: SSEPingUpdate | null
  sseConnected?: boolean
  focusDeviceId?: number | null
  onFocusHandled?: () => void
}

type MapStatusFilter = 'ALL' | 'UP' | 'DOWN' | 'PAUSED'

export default function MapsPage({
  lastSseUpdate = null,
  sseConnected = false,
  focusDeviceId = null,
  onFocusHandled,
}: MapsPageProps) {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { hasPermission } = useAuth()
  const { settings } = useSettings()

  const canViewDeviceDetail = hasPermission('device.view')

  const [groups, setGroups] = useState<MapGroupItem[]>([])
  const [devices, setDevices] = useState<MapDeviceItem[]>([])
  const [unmappedCount, setUnmappedCount] = useState(0)
  const [loading, setLoading] = useState(true)

  const [selectedGroupId, setSelectedGroupId] = useState<string>('ALL')
  const [statusFilter, setStatusFilter] = useState<MapStatusFilter>('ALL')
  const [fitTrigger, setFitTrigger] = useState(0)

  const loadMapData = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getMapDevices()
      setGroups(res.groups)
      setDevices(res.devices)
      setUnmappedCount(res.unmapped_count)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load map devices', 'error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadMapData()
  }, [loadMapData])

  // Ensure target focusDeviceId is not hidden by active filters
  useEffect(() => {
    if (focusDeviceId == null || loading) return
    const exists = devices.some(d => d.id === focusDeviceId)
    if (!exists) {
      onFocusHandled?.()
      return
    }
    if (selectedGroupId !== 'ALL') setSelectedGroupId('ALL')
    if (statusFilter !== 'ALL') setStatusFilter('ALL')
  }, [focusDeviceId, loading, devices, selectedGroupId, statusFilter, onFocusHandled])

  // Apply live SSE ping updates in-place without resetting map zoom/pan
  useEffect(() => {
    if (!lastSseUpdate) return
    setDevices(prev => {
      let changed = false
      const next = prev.map(dev => {
        if (dev.id !== lastSseUpdate.device_id) return dev
        changed = true
        return {
          ...dev,
          status: dev.is_active ? lastSseUpdate.status : 'PAUSED',
          latency_ms: Number(lastSseUpdate.avg_ms ?? dev.latency_ms),
          packet_loss_pct: Number(lastSseUpdate.packet_loss ?? dev.packet_loss_pct),
          last_checked_at: lastSseUpdate.last_checked_at || dev.last_checked_at,
        }
      })
      return changed ? next : prev
    })
  }, [lastSseUpdate])

  // Collect selected group ID + all descendant group IDs
  const allowedGroupIds = useMemo(() => {
    if (selectedGroupId === 'ALL') return null
    const rootGid = Number(selectedGroupId)
    if (!Number.isFinite(rootGid)) return null

    const childrenByParent = new Map<number, number[]>()
    for (const g of groups) {
      if (g.parent_id !== null) {
        const list = childrenByParent.get(g.parent_id) ?? []
        list.push(g.id)
        childrenByParent.set(g.parent_id, list)
      }
    }

    const result = new Set<number>([rootGid])
    const queue = [rootGid]
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const childId of childrenByParent.get(cur) ?? []) {
        if (!result.has(childId)) {
          result.add(childId)
          queue.push(childId)
        }
      }
    }
    return result
  }, [selectedGroupId, groups])

  const groupScopedDevices = useMemo(() => {
    if (!allowedGroupIds) return devices
    return devices.filter(d => allowedGroupIds.has(d.group_id))
  }, [devices, allowedGroupIds])

  const statusCounts = useMemo(() => {
    let up = 0
    let down = 0
    let paused = 0
    for (const d of groupScopedDevices) {
      if (!d.is_active || d.status === 'PAUSED') {
        paused += 1
      } else if (d.status === 'DOWN') {
        down += 1
      } else {
        up += 1
      }
    }
    return {
      ALL: groupScopedDevices.length,
      UP: up,
      DOWN: down,
      PAUSED: paused,
    }
  }, [groupScopedDevices])

  const filteredDevices = useMemo(() => {
    if (statusFilter === 'ALL') return groupScopedDevices
    return groupScopedDevices.filter(d => {
      const isPaused = !d.is_active || d.status === 'PAUSED'
      if (statusFilter === 'PAUSED') return isPaused
      if (statusFilter === 'DOWN') return !isPaused && d.status === 'DOWN'
      return !isPaused && d.status !== 'DOWN'
    })
  }, [groupScopedDevices, statusFilter])

  const groupOptions = useMemo(() => {
    return [
      { value: 'ALL', label: 'All Groups' },
      ...groups.map(g => ({
        value: String(g.id),
        label: g.full_path || g.name,
      })),
    ]
  }, [groups])

  const handleGroupChange = (val: string) => {
    setSelectedGroupId(val)
    setFitTrigger(n => n + 1)
  }

  const handleStatusChange = (next: MapStatusFilter) => {
    setStatusFilter(next)
    setFitTrigger(n => n + 1)
  }

  const handleViewDetail = useCallback(
    (deviceId: number) => {
      if (!canViewDeviceDetail) return
      navigate(`/devices/${deviceId}/icmp`)
    },
    [canViewDeviceDetail, navigate],
  )

  return (
    <div className="w-full max-w-none space-y-4">
      {/* Header & Compact Filter Bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 border border-[#635BFF]/20 flex items-center justify-center text-[#635BFF]">
              <MapPin size={20} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
                  Realtime Map Monitoring
                </h1>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${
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
                  {sseConnected ? 'Live' : 'Reconnecting'}
                </span>
              </div>
              <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
                Live geographic status overview across monitored infrastructure.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {unmappedCount > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#EFF3F7] dark:bg-[#112B4A] text-[#4B5563] dark:text-[#D1D5DB] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                {unmappedCount} device{unmappedCount === 1 ? '' : 's'} without coordinates
              </span>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadMapData()}
              disabled={loading}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56 max-w-full">
              <Select
                label=""
                value={selectedGroupId}
                onValueChange={handleGroupChange}
                options={groupOptions}
                placeholder="All Groups"
                className="h-[38px] py-0 px-3 rounded-[8px] box-border"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { key: 'ALL', label: 'All', dot: null },
                  { key: 'UP', label: 'UP', dot: 'bg-[#30B130]' },
                  { key: 'DOWN', label: 'DOWN', dot: 'bg-[#DF1B41]' },
                  { key: 'PAUSED', label: 'Paused', dot: 'bg-[#9CA3AF]' },
                ] as const
              ).map(pill => {
                const active = statusFilter === pill.key
                return (
                  <button
                    key={pill.key}
                    type="button"
                    onClick={() => handleStatusChange(pill.key)}
                    className={`h-[38px] px-3 box-border inline-flex items-center gap-2 rounded-[8px] text-[13px] font-medium leading-none transition-colors cursor-pointer border ${
                      active
                        ? 'bg-[#635BFF] text-white border-[#635BFF]'
                        : 'bg-[#F6F9FC] dark:bg-[#112B4A] text-[#0A2540] dark:text-[#F6F9FC] border-[#E3E8EE] dark:border-[#1D3B5E] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
                    }`}
                  >
                    {pill.dot && (
                      <span
                        className={`w-2 h-2 rounded-full ${active ? 'bg-white' : pill.dot}`}
                      />
                    )}
                    <span>{pill.label}</span>
                    <span
                      className={`tabular-nums px-1.5 py-0.5 rounded-full text-[11px] ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-[#E5E7EB]/70 dark:bg-[#1F2937] text-[#4B5563] dark:text-[#9CA3AF]'
                      }`}
                    >
                      {statusCounts[pill.key]}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => setFitTrigger(n => n + 1)}
            disabled={filteredDevices.length === 0}
            className="!h-[38px] !px-3.5 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium leading-none"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Fit Bounds
          </Button>
        </div>
      </div>

      {/* Main Map Area */}
      <div className="h-[calc(100vh-230px)] min-h-[480px] rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden bg-white dark:bg-[#0A2540] relative">
        <RealtimeMapView
          mode="internal"
          devices={filteredDevices}
          canViewDeviceDetail={canViewDeviceDetail}
          onViewDetail={handleViewDetail}
          timezone={settings.timezone}
          timeFormat={settings.time_format}
          fitTrigger={fitTrigger}
          focusDeviceId={focusDeviceId}
          onFocusHandled={onFocusHandled}
        />
        {!loading && filteredDevices.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-[400] flex justify-center px-4">
            <div className="px-4 py-2 rounded-lg bg-white/95 dark:bg-[#111827]/95 border border-[#E3E8EE] dark:border-[#1D3B5E] shadow-md text-xs text-[#425466] dark:text-[#ADBDCC]">
              No devices with coordinates match the current filter.
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
