import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Eye,
  Folder,
  FolderOpen,
  FolderPlus,
  MapPin,
  MapPinOff,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  Badge,
  Button,
  DropdownMenu,
  SearchField,
  Select,
  TreeTable,
  collectExpandableIds,
  type TreeTableColumn,
} from '../components/arc'
import { DeleteConfirmDialog } from '../components/DeleteConfirmDialog'
import { ImportDataDialog } from '../components/ImportDataDialog'
import { StatusBadge } from '../components/StatusBadge'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { usePwa } from '../contexts/PwaContext'
import { useListReturnState } from '../hooks/useListReturnState'
import { useSettings } from '../contexts/SettingsContext'
import {
  getGroups,
  getDevices,
  deleteGroup,
  toggleDevice,
  deleteDevice,
  pingDevice,
  exportData,
} from '../api'
import {
  buildGroupDeviceTree,
  collectDescendantGroupIds,
  isRootGroup,
  type DeviceTreeRow,
} from '../utils/groupTree'
import type {
  Group,
  Device,
  SSEPingUpdate,
} from '../types'

const hasValidCoords = (d: { latitude?: number | null; longitude?: number | null }) =>
  typeof d.latitude === 'number' &&
  typeof d.longitude === 'number' &&
  Number.isFinite(d.latitude) &&
  Number.isFinite(d.longitude)

type MapCoordFilter = 'all' | 'mapped' | 'unmapped'

interface DevicePageProps {
  sseTick: number
  onDevicesMutated: () => Promise<void> | void
  lastSseUpdate?: SSEPingUpdate | null
  onFocusDeviceOnMap?: (deviceId: number) => void
}

type DeleteTarget =
  | { kind: 'device'; device: Device }
  | { kind: 'bulk'; ids: number[] }
  | { kind: 'group'; group: Group; subgroupCount: number; deviceCount: number }
  | null

export default function DevicePage({
  sseTick,
  onDevicesMutated,
  onFocusDeviceOnMap,
}: DevicePageProps) {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  useListReturnState('devices')

  const { hasPermission } = useAuth()
  const { isOffline } = usePwa()
  const { showToast } = useToast()
  const { formatTime } = useSettings()

  const canExport = hasPermission('device.export')
  const canImport = hasPermission('device.import')
  const canAddGroup = hasPermission('device.add_group')
  const canAddDevice = hasPermission('device.add_device')
  const canDeviceActions = hasPermission('device.actions')
  const canViewMaps = hasPermission('maps.view')
  const [groups, setGroups] = useState<Group[]>([])
  const [devices, setDevices] = useState<Device[]>([])
  const search = searchParams.get('search') ?? ''
  const groupFilter = searchParams.get('group') ?? ''
  const rawMapFilter = searchParams.get('map')
  const mapFilter: MapCoordFilter =
    rawMapFilter === 'mapped' || rawMapFilter === 'unmapped' ? rawMapFilter : 'all'

  const updateFilterParams = useCallback(
    (updates: { search?: string; group?: string; map?: MapCoordFilter }) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev)
          if (updates.search !== undefined) {
            if (updates.search) next.set('search', updates.search)
            else next.delete('search')
          }
          if (updates.group !== undefined) {
            if (updates.group) next.set('group', updates.group)
            else next.delete('group')
          }
          if (updates.map !== undefined) {
            if (updates.map !== 'all') next.set('map', updates.map)
            else next.delete('map')
          }
          return next
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )

  const setSearch = useCallback(
    (val: string) => updateFilterParams({ search: val }),
    [updateFilterParams],
  )
  const setGroupFilter = useCallback(
    (val: string) => updateFilterParams({ group: val }),
    [updateFilterParams],
  )
  const setMapFilter = useCallback(
    (val: MapCoordFilter) => updateFilterParams({ map: val }),
    [updateFilterParams],
  )

  const [loading, setLoading] = useState(true)

  // TreeTable controlled expand & selection state (preserved across SSE ticks)
  const [expandedIds, setExpandedIds] = useState<string[]>([])
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([])
  const hasInitializedExpandRef = useRef(false)
  const expandAfterImportRef = useRef(false)

  // Modals (confirmation & import only)
  const [importOpen, setImportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null)

  const loadAll = useCallback(async () => {
    try {
      const [gs, ds] = await Promise.all([
        getGroups(),
        getDevices({ group_id: groupFilter ? Number(groupFilter) : undefined }),
      ])
      setGroups(gs)
      setDevices(ds)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load devices'
      showToast('Load Failed', 'error', msg)
    } finally {
      setLoading(false)
    }
  }, [groupFilter, showToast])

  useEffect(() => {
    loadAll()
  }, [loadAll, sseTick])

  const refreshAndSync = useCallback(async () => {
    await Promise.all([loadAll(), Promise.resolve(onDevicesMutated())])
  }, [loadAll, onDevicesMutated])

  const coordCounts = useMemo(() => {
    let mapped = 0
    for (const d of devices) {
      if (hasValidCoords(d)) mapped += 1
    }
    return {
      all: devices.length,
      mapped,
      unmapped: devices.length - mapped,
    }
  }, [devices])

  const coordFilteredDevices = useMemo(() => {
    if (mapFilter === 'all') return devices
    return devices.filter(d => (mapFilter === 'mapped' ? hasValidCoords(d) : !hasValidCoords(d)))
  }, [devices, mapFilter])

  const {
    rows: treeRows,
    searchAutoExpandIds,
    orderedGroups,
  } = useMemo(
    () =>
      buildGroupDeviceTree({
        groups,
        devices: coordFilteredDevices,
        search,
        groupFilter,
        pruneEmptyGroups: mapFilter !== 'all',
      }),
    [groups, coordFilteredDevices, search, groupFilter, mapFilter],
  )

  const groupOptions = useMemo(
    () => [
      { value: '__all__', label: 'All Groups' },
      ...orderedGroups.map(g => ({
        value: String(g.id),
        label: isRootGroup(g) ? 'root (Default)' : g.full_path || g.name,
      })),
    ],
    [orderedGroups],
  )

  const allExpandableIds = useMemo(() => collectExpandableIds(treeRows), [treeRows])
  const allExpanded =
    allExpandableIds.length > 0 && allExpandableIds.every(id => expandedIds.includes(id))

  // Default expand groups that have children on initial load or right after an import
  useEffect(() => {
    if (loading) return
    if (!hasInitializedExpandRef.current || expandAfterImportRef.current) {
      hasInitializedExpandRef.current = true
      expandAfterImportRef.current = false
      if (allExpandableIds.length > 0) {
        setExpandedIds(prev => Array.from(new Set([...prev, ...allExpandableIds])))
      }
    }
  }, [loading, allExpandableIds])

  // Auto-expand ancestor path to any matching nested subgroup/device while searching or filtering
  useEffect(() => {
    if ((!search.trim() && mapFilter === 'all') || searchAutoExpandIds.length === 0) return
    setExpandedIds(prev => Array.from(new Set([...prev, ...searchAutoExpandIds])))
  }, [search, mapFilter, searchAutoExpandIds])

  const selectedDeviceIds = useMemo(
    () =>
      selectedRowIds
        .filter(id => id.startsWith('device-'))
        .map(id => Number(id.slice('device-'.length)))
        .filter(id => !Number.isNaN(id)),
    [selectedRowIds],
  )

  const handleToggle = useCallback(
    async (device: Device) => {
      try {
        const res = await toggleDevice(device.id)
        setDevices(prev =>
          prev.map(d => (d.id === device.id ? { ...d, is_active: res.is_active } : d)),
        )
        if (res.is_active) {
          showToast(
            'Device Resumed',
            'success',
            `Monitoring for "${device.name}" has been resumed.`,
          )
        } else {
          showToast(
            'Device Paused',
            'neutral',
            `Monitoring for "${device.name}" has been paused.`,
          )
        }
        loadAll()
      } catch (e: unknown) {
        showToast(
          'Toggle Failed',
          'error',
          e instanceof Error ? e.message : 'Unable to update monitoring state.',
        )
      }
    },
    [loadAll, showToast],
  )

  const handlePingNow = useCallback(
    async (device: Device) => {
      try {
        await pingDevice(device.id)
        showToast(
          'Ping Triggered',
          'neutral',
          `Running ICMP check for "${device.name}" (${device.ip_address}).`,
        )
        setTimeout(loadAll, 2500)
      } catch (e: unknown) {
        showToast(
          'Ping Failed',
          'error',
          e instanceof Error ? e.message : 'Unable to trigger ping.',
        )
      }
    },
    [loadAll, showToast],
  )

  const handleExport = useCallback(async () => {
    if (exporting) return
    setExporting(true)
    try {
      const payload = await exportData()
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
      const fileName = `nodium-backup-${stamp}.json`

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = fileName
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      URL.revokeObjectURL(url)

      showToast(
        'Export Successful',
        'success',
        `Exported ${payload.groups.length} group(s) and ${payload.devices.length} device(s).`,
      )
    } catch (e: unknown) {
      showToast(
        'Export Failed',
        'error',
        e instanceof Error ? e.message : 'Unable to export backup data.',
      )
    } finally {
      setExporting(false)
    }
  }, [exporting, showToast])

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    try {
      if (deleteTarget.kind === 'device') {
        const { device } = deleteTarget
        await deleteDevice(device.id)
        setSelectedRowIds(prev => prev.filter(id => id !== `device-${device.id}`))
        showToast(
          'Device Deleted',
          'neutral',
          `"${device.name}" (${device.ip_address}) has been removed.`,
        )
      } else if (deleteTarget.kind === 'bulk') {
        const { ids } = deleteTarget
        await Promise.all(ids.map(id => deleteDevice(id)))
        setSelectedRowIds([])
        showToast(
          'Devices Deleted',
          'neutral',
          `${ids.length} selected device${ids.length > 1 ? 's have' : ' has'} been removed.`,
        )
      } else if (deleteTarget.kind === 'group') {
        const { group } = deleteTarget
        const removedGroupIds = collectDescendantGroupIds(orderedGroups, group.id)
        await deleteGroup(group.id)
        if (groupFilter && removedGroupIds.has(Number(groupFilter))) {
          setGroupFilter('')
        }
        setSelectedRowIds([])
        showToast('Group Deleted', 'neutral', `Group "${group.name}" has been deleted.`)
      }
      await refreshAndSync()
    } catch (e: unknown) {
      showToast(
        'Delete Failed',
        'error',
        e instanceof Error ? e.message : 'Unable to delete item.',
      )
      throw e
    }
  }

  const deleteDialogCopy = (() => {
    if (!deleteTarget) return { title: '', description: '' }
    if (deleteTarget.kind === 'device') {
      return {
        title: 'Delete Device?',
        description: `Are you sure you want to delete "${deleteTarget.device.name}" (${deleteTarget.device.ip_address})? All ping history for this device will be permanently removed.`,
      }
    }
    if (deleteTarget.kind === 'bulk') {
      const count = deleteTarget.ids.length
      return {
        title: 'Delete Selected Devices?',
        description: `Are you sure you want to delete ${count} selected device${count > 1 ? 's' : ''}? All ping history for ${count > 1 ? 'these devices' : 'this device'} will be permanently removed.`,
      }
    }
    const { group, subgroupCount, deviceCount } = deleteTarget
    if (subgroupCount > 0 || deviceCount > 0) {
      return {
        title: 'Delete Group?',
        description: `Are you sure you want to delete "${group.name}"? This will permanently delete ${subgroupCount} nested subgroup(s), ${deviceCount} device(s), and all their ping logs.`,
      }
    }
    return {
      title: 'Delete Group?',
      description: `Are you sure you want to delete empty group "${group.name}"?`,
    }
  })()

  const columns = useMemo<TreeTableColumn<DeviceTreeRow>[]>(
    () => [
      {
        id: 'device',
        header: 'Device',
        width: 'minmax(260px, 2.5fr)',
        sortValue: row => (row.kind === 'group' ? row.group.name : row.device.name),
        cell: (row, { expanded }) => {
          if (row.kind === 'group') {
            const rootFlag = isRootGroup(row.group)
            return (
              <div className="flex items-center gap-2 min-w-0">
                {expanded ? (
                  <FolderOpen className="w-4 h-4 text-[#30B130] dark:text-[#38C938] shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-[#30B130] dark:text-[#38C938] shrink-0" />
                )}
                <span className="font-heading font-semibold text-sm text-[#0A2540] dark:text-[#F6F9FC] truncate">
                  {row.group.name}
                </span>
                {rootFlag && (
                  <Badge tone="neutral" size="sm" pill>
                    default
                  </Badge>
                )}
                <Badge tone="neutral" size="sm" pill>
                  {row.totalCount}
                </Badge>
                {row.subgroupCount > 0 && (
                  <span className="text-[11px] text-[#425466] dark:text-[#ADBDCC] font-normal tabular-nums shrink-0">
                    {row.subgroupCount} sub
                  </span>
                )}
              </div>
            )
          }
          const mapped = hasValidCoords(row.device)
          return (
            <div
              className={`flex items-center gap-2 min-w-0 ${row.device.is_active ? '' : 'opacity-75'}`}
            >
              <Server className="w-3.5 h-3.5 text-[#425466] dark:text-[#ADBDCC] shrink-0" />
              <span className="font-medium text-sm text-[#0A2540] dark:text-[#F6F9FC] truncate">
                {row.device.name}
              </span>
              {mapped ? (
                canViewMaps && onFocusDeviceOnMap ? (
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      onFocusDeviceOnMap(row.device.id)
                    }}
                    title={`Mapped (${row.device.latitude!.toFixed(6)}, ${row.device.longitude!.toFixed(6)}) â€” Click to view on Map`}
                    aria-label={`View ${row.device.name} on Map`}
                    className="inline-flex items-center justify-center rounded p-0.5 bg-teal-500/10 hover:bg-teal-500/20 text-[#30B130] transition-colors cursor-pointer shrink-0"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <span
                    title={`Mapped (${row.device.latitude!.toFixed(6)}, ${row.device.longitude!.toFixed(6)})`}
                    className="inline-flex items-center justify-center rounded p-0.5 bg-teal-500/10 text-[#30B130] cursor-default shrink-0"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                  </span>
                )
              ) : (
                <span
                  title="No coordinates"
                  className="inline-flex items-center justify-center p-0.5 text-gray-400/70 dark:text-gray-600 cursor-default shrink-0"
                >
                  <MapPinOff className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
          )
        },
      },
      {
        id: 'ip',
        header: 'IP',
        width: 'minmax(130px, 1.1fr)',
        sortValue: row => (row.kind === 'group' ? '' : row.device.ip_address),
        cell: row =>
          row.kind === 'group' ? (
            row.totalCount > 0 ? (
              <span className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                {row.upCount}/{row.totalCount} online
              </span>
            ) : (
              <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">â€”</span>
            )
          ) : (
            <code
              className={`font-mono text-xs text-[#0A2540] dark:text-[#F6F9FC] tabular-nums truncate ${
                row.device.is_active ? '' : 'opacity-75'
              }`}
            >
              {row.device.ip_address}
            </code>
          ),
      },
      {
        id: 'status',
        header: 'Status',
        width: 'minmax(150px, 1.2fr)',
        sortValue: row => (row.kind === 'group' ? row.downCount : row.device.last_status),
        cell: row => {
          if (row.kind === 'group') {
            if (row.totalCount === 0) {
              return (
                <Badge tone="neutral" size="sm" pill>
                  EMPTY
                </Badge>
              )
            }
            const hasChecked = row.upCount + row.warnCount + row.downCount > 0
            if (!hasChecked) {
              if (row.pausedCount === row.totalCount) {
                return (
                  <Badge tone="neutral" size="sm" pill>
                    PAUSED
                  </Badge>
                )
              }
              return <StatusBadge status="UNKNOWN" />
            }
            return (
              <div className="flex items-center gap-1.5 flex-nowrap tabular-nums overflow-hidden">
                {row.downCount > 0 && (
                  <Badge tone="danger" size="sm" dot pill>
                    {row.downCount} DOWN
                  </Badge>
                )}
                {row.warnCount > 0 && (
                  <Badge tone="warning" size="sm" dot pill>
                    {row.warnCount} WARN
                  </Badge>
                )}
                {row.upCount > 0 && (
                  <Badge tone="success" size="sm" dot pill>
                    {row.downCount === 0 && row.warnCount === 0 ? 'UP' : `${row.upCount} UP`}
                  </Badge>
                )}
              </div>
            )
          }
          const snmpCount = row.device.snmp_sensor_count ?? 0
          const snmpDotClass =
            (row.device.snmp_down_count ?? 0) > 0
              ? 'bg-[#DF1B41]'
              : (row.device.snmp_warning_count ?? 0) > 0
                ? 'bg-[#D97706]'
                : 'bg-[#30B130]'
          return (
            <div className="flex items-center gap-1.5 flex-wrap">
              {row.device.is_active ? (
                <StatusBadge status={row.device.last_status} />
              ) : (
                <Badge tone="neutral" size="sm" pill>
                  PAUSED
                </Badge>
              )}
              {snmpCount > 0 && (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation()
                    navigate(`/devices/${row.device.id}/snmp`)
                  }}
                  title="View SNMP Sensors"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F9FAFB] dark:bg-[#1F2937] text-[#0A2540] dark:text-[#F6F9FC] hover:border-[#635BFF] transition-colors cursor-pointer tabular-nums"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${snmpDotClass}`} />
                  {snmpCount} SNMP
                </button>
              )}
            </div>
          )
        },
      },
      {
        id: 'min',
        header: 'Min',
        width: '76px',
        align: 'end',
        cell: row => {
          if (row.kind === 'group') {
            return <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">-</span>
          }
          return row.device.last_checked_at ? (
            <span
              className={`text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums ${
                row.device.is_active ? '' : 'opacity-75'
              }`}
            >
              {row.device.last_min_ms.toFixed(1)} ms
            </span>
          ) : (
            <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">â€”</span>
          )
        },
      },
      {
        id: 'avg',
        header: 'Avg',
        width: '82px',
        align: 'end',
        sortValue: row => (row.kind === 'group' ? -1 : row.device.last_avg_ms),
        cell: row => {
          if (row.kind === 'group') {
            return <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">-</span>
          }
          return row.device.last_checked_at ? (
            <span
              className={`text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] tabular-nums ${
                row.device.is_active ? '' : 'opacity-75'
              }`}
            >
              {row.device.last_avg_ms.toFixed(1)} ms
            </span>
          ) : (
            <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">â€”</span>
          )
        },
      },
      {
        id: 'max',
        header: 'Max',
        width: '76px',
        align: 'end',
        cell: row => {
          if (row.kind === 'group') {
            return <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">-</span>
          }
          return row.device.last_checked_at ? (
            <span
              className={`text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums ${
                row.device.is_active ? '' : 'opacity-75'
              }`}
            >
              {row.device.last_max_ms.toFixed(1)} ms
            </span>
          ) : (
            <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">â€”</span>
          )
        },
      },
      {
        id: 'loss',
        header: 'Loss %',
        width: '72px',
        align: 'end',
        sortValue: row => (row.kind === 'group' ? -1 : row.device.last_packet_loss),
        cell: row => {
          if (row.kind === 'group') {
            return <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">-</span>
          }
          return row.device.last_checked_at ? (
            <span
              className={`text-xs tabular-nums ${
                row.device.last_packet_loss > 0
                  ? 'text-[#DF1B41] dark:text-[#EF4444] font-semibold'
                  : 'text-[#425466] dark:text-[#ADBDCC]'
              } ${row.device.is_active ? '' : 'opacity-75'}`}
            >
              {row.device.last_packet_loss.toFixed(0)}%
            </span>
          ) : (
            <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">â€”</span>
          )
        },
      },
      {
        id: 'lastCheck',
        header: 'Last Check',
        width: '96px',
        align: 'end',
        cell: row => {
          if (row.kind === 'group') {
            return <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">-</span>
          }
          const dimmed = row.device.is_active ? '' : 'opacity-75'
          return row.device.last_checked_at ? (
            <span className={`text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums ${dimmed}`}>
              {formatTime(row.device.last_checked_at)}
            </span>
          ) : (
            <span className="text-xs text-[#9CA3AF] dark:text-[#6B7280]">â€”</span>
          )
        },
      },
      {
        id: 'actions',
        header: 'Actions',
        width: '84px',
        align: 'end',
        cell: row => {
          if (row.kind === 'group') {
            const rootFlag = isRootGroup(row.group)
            const groupMenuItems = [
              ...(canAddGroup
                ? [
                    {
                      label: 'Add Subgroup',
                      icon: <FolderPlus className="w-4 h-4" />,
                      onSelect: () => navigate(`/groups/new?parent_id=${row.group.id}`),
                    },
                  ]
                : []),
              ...(canAddDevice
                ? [
                    {
                      label: 'Add Device',
                      icon: <Plus className="w-4 h-4" />,
                      onSelect: () => navigate(`/devices/new?group_id=${row.group.id}`),
                    },
                  ]
                : []),
              ...(!rootFlag && canDeviceActions
                ? [
                    {
                      label: 'Edit Group',
                      icon: <Pencil className="w-4 h-4" />,
                      onSelect: () => navigate(`/groups/${row.group.id}/edit`),
                    },
                    {
                      label: 'Delete Group',
                      icon: <Trash2 className="w-4 h-4" />,
                      onSelect: () =>
                        setDeleteTarget({
                          kind: 'group',
                          group: row.group,
                          subgroupCount: row.subgroupCount,
                          deviceCount: row.totalCount,
                        }),
                      destructive: true,
                      separatorBefore: canAddGroup || canAddDevice,
                    },
                  ]
                : []),
            ]
            if (groupMenuItems.length === 0) {
              return <span className="text-xs text-[#9CA3AF]">-</span>
            }
            return (
              <div
                className="inline-flex items-center justify-end"
                onClick={e => e.stopPropagation()}
                onKeyDown={e => e.stopPropagation()}
              >
                <DropdownMenu
                  ariaLabel={`Actions for group ${row.group.name}`}
                  icon={<MoreHorizontal className="w-4 h-4" />}
                  items={groupMenuItems}
                />
              </div>
            )
          }

          const dev = row.device
          const deviceMenuItems = [
            {
              label: 'View Detail',
              icon: <Eye className="w-4 h-4" />,
              onSelect: () => navigate(`/devices/${dev.id}/icmp`),
            },
            ...(canDeviceActions && !isOffline
              ? [
                  {
                    label: 'Ping Now',
                    icon: <RefreshCw className="w-4 h-4" />,
                    onSelect: () => handlePingNow(dev),
                  },
                  dev.is_active
                    ? {
                        label: 'Pause',
                        icon: <Pause className="w-4 h-4" />,
                        onSelect: () => handleToggle(dev),
                      }
                    : {
                        label: 'Resume',
                        icon: <Play className="w-4 h-4 text-[#30B130]" />,
                        onSelect: () => handleToggle(dev),
                      },
                  {
                    label: 'Edit Device',
                    icon: <Pencil className="w-4 h-4" />,
                    onSelect: () => navigate(`/devices/${dev.id}/edit`),
                  },
                  {
                    label: 'Delete Device',
                    icon: <Trash2 className="w-4 h-4" />,
                    onSelect: () => setDeleteTarget({ kind: 'device', device: dev }),
                    destructive: true,
                    separatorBefore: true,
                  },
                ]
              : []),
          ]
          return (
            <div
              className="inline-flex items-center justify-end"
              onClick={e => e.stopPropagation()}
              onKeyDown={e => e.stopPropagation()}
            >
              <DropdownMenu
                ariaLabel={`Actions for ${dev.name}`}
                icon={<MoreHorizontal className="w-4 h-4" />}
                items={deviceMenuItems}
              />
            </div>
          )
        },
      },
    ],
    [formatTime, handlePingNow, handleToggle, canAddGroup, canAddDevice, canDeviceActions, navigate],
  )

  return (
    <div className="w-full max-w-none space-y-5">
      {/* Page Title */}
      <div>
        <h1 className="font-heading text-2xl font-extrabold text-[#0A2540] dark:text-[#F6F9FC] tracking-tight">
          Device Management
        </h1>
        <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-0.5">
          Organize monitored hosts across unlimited nested groups with live rollup metrics.
        </p>
      </div>

      {/* Header Toolbar */}
      <div className="flex flex-wrap gap-2 items-center">
        <div className="flex-1 min-w-[210px]">
          <SearchField
            label="Search devices"
            hideLabel
            shortcut="/"
            value={search}
            onValueChange={setSearch}
            placeholder="Search device, IP, or group..."
          />
        </div>
        <div className="min-w-[195px]">
          <Select
            label="Filter group"
            hideLabel
            value={groupFilter || '__all__'}
            onValueChange={v => setGroupFilter(v === '__all__' ? '' : v)}
            options={groupOptions}
          />
        </div>
        <div
          role="group"
          aria-label="Filter by map coordinates"
          className="inline-flex items-center h-[var(--control-height-md)] rounded-[var(--radius-control)] border border-[var(--border-input)] bg-[var(--surface-input)] p-0.5 gap-0.5"
        >
          {(
            [
              { key: 'all', label: 'All', count: coordCounts.all, dot: null },
              { key: 'mapped', label: 'Mapped', count: coordCounts.mapped, dot: 'bg-[#30B130]' },
              { key: 'unmapped', label: 'Unmapped', count: coordCounts.unmapped, dot: 'bg-[#9CA3AF]' },
            ] as const
          ).map(opt => {
            const active = mapFilter === opt.key
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setMapFilter(opt.key)}
                className={`inline-flex items-center justify-center gap-1.5 h-full px-3 rounded-[calc(var(--radius-control)-2px)] text-sm leading-[var(--leading-body)] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#635BFF] text-white font-semibold shadow-xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
                }`}
              >
                {opt.dot && (
                  <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-white' : opt.dot}`} />
                )}
                <span>{opt.label}</span>
                <span className="tabular-nums opacity-85">({opt.count})</span>
              </button>
            )
          })}
        </div>
        <Button
          variant="ghost"
          size="md"
          className="whitespace-nowrap"
          disabled={allExpandableIds.length === 0}
          onClick={() => setExpandedIds(allExpanded ? [] : allExpandableIds)}
        >
          {allExpanded ? (
            <>
              <ChevronsDownUp className="w-4 h-4" /> Collapse All
            </>
          ) : (
            <>
              <ChevronsUpDown className="w-4 h-4" /> Expand All
            </>
          )}
        </Button>
        {canDeviceActions && selectedDeviceIds.length > 0 && (
          <Button
            variant="danger"
            size="md"
            disabled={isOffline}
            className="whitespace-nowrap"
            onClick={() => setDeleteTarget({ kind: 'bulk', ids: selectedDeviceIds })}
          >
            <Trash2 className="w-4 h-4" /> Delete Selected ({selectedDeviceIds.length})
          </Button>
        )}
        {canExport && (
          <Button
            variant="ghost"
            size="md"
            className="whitespace-nowrap"
            loading={exporting}
            onClick={handleExport}
            title="Export Groups & Devices to JSON"
          >
            <Download className="w-4 h-4" /> Export
          </Button>
        )}
        {canImport && (
          <Button
            variant="ghost"
            size="md"
            disabled={isOffline}
            className="whitespace-nowrap"
            onClick={() => setImportOpen(true)}
            title="Import Groups & Devices from JSON"
          >
            <Upload className="w-4 h-4" /> Import
          </Button>
        )}
        {canAddGroup && (
          <Button
            variant="secondary"
            size="md"
            disabled={isOffline}
            className="whitespace-nowrap"
            onClick={() => navigate('/groups/new')}
          >
            <Plus className="w-4 h-4" /> Add Group
          </Button>
        )}
        {canAddDevice && (
          <Button
            variant="primary"
            size="md"
            disabled={isOffline}
            className="whitespace-nowrap"
            onClick={() => navigate('/devices/new')}
          >
            <Plus className="w-4 h-4" /> Add Device
          </Button>
        )}
      </div>

      {/* Device Hierarchy Tree Table */}
      {loading ? (
        <div className="space-y-3">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="card p-4 h-14 animate-pulse bg-white dark:bg-[#0A2540]" />
          ))}
        </div>
      ) : (
        <>
          {/* Mobile 1-Column Stacked Cards */}
          <div className="md:hidden space-y-2.5">
            {(() => {
              const deviceRows = treeRows.filter(r => r.data.kind === 'device')
              if (deviceRows.length === 0) {
                return (
                  <div className="card p-6 text-center text-sm text-[#425466] dark:text-[#ADBDCC]">
                    No matching devices found.
                  </div>
                )
              }
              return deviceRows.map(row => {
                const dev = (row.data as Extract<DeviceTreeRow, { kind: 'device' }>).device
                return (
                  <button
                    key={dev.id}
                    type="button"
                    onClick={() => navigate(`/devices/${dev.id}/icmp`)}
                    className="w-full text-left card p-4 min-h-[44px] space-y-2 active:scale-[0.99] transition-transform cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-heading font-semibold text-sm text-[#0A2540] dark:text-[#F6F9FC] truncate">
                        {dev.name}
                      </div>
                      <StatusBadge status={dev.last_status} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#697386] dark:text-[#ADBDCC]">
                      <span className="font-mono text-[#0A2540] dark:text-[#F6F9FC]">{dev.ip_address}</span>
                      <span className="tabular-nums">
                        {dev.last_avg_ms > 0 ? `${dev.last_avg_ms.toFixed(1)} ms` : 'â€”'} Â·{' '}
                        {dev.last_packet_loss.toFixed(0)}% loss
                      </span>
                    </div>
                  </button>
                )
              })
            })()}
          </div>

          {/* Desktop Tree Table */}
          <div className="hidden md:block">
            <TreeTable<DeviceTreeRow>
              label="Monitored nested groups and devices"
              rows={treeRows}
              columns={columns}
              expanded={expandedIds}
              onExpandedChange={setExpandedIds}
              selectable
              selected={selectedRowIds}
              onSelectedChange={setSelectedRowIds}
              rowLabel={row => (row.kind === 'group' ? `group ${row.group.name}` : row.device.name)}
              emptyState={
                <div className="py-8 text-center text-[#425466] dark:text-[#ADBDCC]">
                  <div className="w-12 h-12 rounded-xl mx-auto mb-3 flex items-center justify-center bg-[#EFF6FF] dark:bg-[rgba(59,130,246,0.15)] text-[#2563EB] dark:text-[#3B82F6]">
                    <Server className="w-6 h-6" />
                  </div>
                  <div className="font-heading font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    No matching devices or groups
                  </div>
                  <div className="text-sm mt-1">
                    {search || groupFilter || mapFilter !== 'all'
                      ? 'Try adjusting your search query, group filter, or coordinate filter.'
                      : 'Add a group or device to start monitoring.'}
                  </div>
                  {(search || groupFilter || mapFilter !== 'all') && (
                    <div className="mt-3">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setSearch('')
                          setGroupFilter('')
                          setMapFilter('all')
                        }}
                      >
                        Reset Filters
                      </Button>
                    </div>
                  )}
                </div>
              }
            />
          </div>
        </>
      )}

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={open => {
          if (!open) setDeleteTarget(null)
        }}
        title={deleteDialogCopy.title}
        description={deleteDialogCopy.description}
        onConfirm={handleConfirmDelete}
      />

      {/* Import Data Dialog */}
      <ImportDataDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={async () => {
          setGroupFilter('')
          setSelectedRowIds([])
          expandAfterImportRef.current = true
          await refreshAndSync()
        }}
      />
    </div>
  )
}
