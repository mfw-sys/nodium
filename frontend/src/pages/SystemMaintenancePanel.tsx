import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Database,
  Download,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import {
  downloadDbBackup,
  getDbStats,
  getDevices,
  purgeDbLogs,
  runDbVacuum,
  updateDbRetention,
} from '../api'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Select,
} from '../components/arc'
import { useToast } from '../components/ToastProvider'
import { useSettings } from '../contexts/SettingsContext'
import type { DbStatsResponse, Device, PurgeLogsMode } from '../types'

const RETENTION_OPTIONS = [
  { value: '30', label: '30 Days (Recommended)' },
  { value: '60', label: '60 Days' },
  { value: '90', label: '90 Days' },
  { value: '180', label: '180 Days' },
  { value: '365', label: '365 Days' },
  { value: '0', label: 'Disabled (Keep Forever)' },
]

const PURGE_MODE_OPTIONS = [
  { value: 'all', label: 'All Devices (Clear All Latency Logs)' },
  { value: 'device', label: 'Specific Device' },
  { value: 'older_than', label: 'Older Than X Days' },
]

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${bytes} B`
}

export default function SystemMaintenancePanel() {
  const { formatDateTime } = useSettings()
  const { showToast } = useToast()

  const [stats, setStats] = useState<DbStatsResponse | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  // Backup & Vacuum state
  const [downloading, setDownloading] = useState(false)
  const [vacuuming, setVacuuming] = useState(false)

  // Purge state
  const [purgeMode, setPurgeMode] = useState<PurgeLogsMode>('older_than')
  const [purgeDeviceId, setPurgeDeviceId] = useState<string>('')
  const [olderThanDays, setOlderThanDays] = useState<string>('30')
  const [runVacuumAfterPurge, setRunVacuumAfterPurge] = useState(true)
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false)
  const [purging, setPurging] = useState(false)

  // Retention state
  const [retentionDays, setRetentionDays] = useState<string>('30')
  const [savingRetention, setSavingRetention] = useState(false)

  const loadAll = useCallback(
    async (isManualRefresh = false) => {
      if (isManualRefresh) setRefreshing(true)
      try {
        const [dbStats, devList] = await Promise.all([getDbStats(), getDevices()])
        setStats(dbStats)
        setDevices(devList)
        setRetentionDays(String(dbStats.retention_days))
        if (!purgeDeviceId && devList.length > 0) {
          setPurgeDeviceId(String(devList[0].id))
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load database statistics'
        showToast('Load Failed', 'error', msg)
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [purgeDeviceId, showToast],
  )

  useEffect(() => {
    void loadAll(false)
  }, [loadAll])

  const handleDownloadBackup = async () => {
    if (downloading) return
    setDownloading(true)
    try {
      const filename = await downloadDbBackup()
      showToast('Backup Downloaded', 'success', `Saved online snapshot "${filename}".`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to download backup'
      showToast('Backup Failed', 'error', msg)
    } finally {
      setDownloading(false)
    }
  }

  const handleVacuum = async () => {
    if (vacuuming) return
    setVacuuming(true)
    try {
      const res = await runDbVacuum()
      showToast(
        'VACUUM Completed',
        'success',
        `Reclaimed ${formatBytes(res.reclaimed_bytes)} (now ${formatBytes(res.size_after_bytes)}).`,
      )
      await loadAll(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to run VACUUM'
      showToast('VACUUM Failed', 'error', msg)
    } finally {
      setVacuuming(false)
    }
  }

  const selectedDevice = useMemo(
    () => devices.find(d => String(d.id) === purgeDeviceId) ?? null,
    [devices, purgeDeviceId],
  )

  const parsedOlderDays = Math.max(1, Math.min(3650, Number(olderThanDays) || 30))

  const purgeTargetSummary = useMemo(() => {
    if (purgeMode === 'all') {
      return 'ALL latency & ping history logs across every device'
    }
    if (purgeMode === 'device') {
      return selectedDevice
        ? `all latency logs for device "${selectedDevice.name}" (${selectedDevice.ip_address})`
        : 'all latency logs for the selected device'
    }
    return `all latency logs older than ${parsedOlderDays} day(s)`
  }, [purgeMode, selectedDevice, parsedOlderDays])

  const handleConfirmPurge = async () => {
    if (purging) return
    setPurging(true)
    try {
      const res = await purgeDbLogs({
        mode: purgeMode,
        device_id: purgeMode === 'device' && selectedDevice ? selectedDevice.id : undefined,
        older_than_days: purgeMode === 'older_than' ? parsedOlderDays : undefined,
        run_vacuum: runVacuumAfterPurge,
      })
      setPurgeConfirmOpen(false)
      showToast(
        'Logs Purged',
        'success',
        `Deleted ${res.deleted_rows.toLocaleString()} row(s)${
          res.vacuum_executed ? ` and reclaimed ${formatBytes(res.reclaimed_bytes)}` : ''
        }.`,
      )
      await loadAll(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to purge logs'
      showToast('Purge Failed', 'error', msg)
    } finally {
      setPurging(false)
    }
  }

  const handleSaveRetention = async () => {
    if (savingRetention) return
    setSavingRetention(true)
    try {
      const daysNum = Number(retentionDays)
      const res = await updateDbRetention(daysNum)
      setStats(prev =>
        prev
          ? {
              ...prev,
              retention_days: res.retention_days,
              last_retention_cleanup_at: res.last_retention_cleanup_at,
              last_retention_deleted_rows: res.last_retention_deleted_rows,
            }
          : prev,
      )
      showToast(
        'Retention Policy Saved',
        'success',
        res.retention_days === 0
          ? 'Auto-retention disabled (logs kept forever).'
          : `Auto-retention set to ${res.retention_days} days.`,
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save retention policy'
      showToast('Save Failed', 'error', msg)
    } finally {
      setSavingRetention(false)
    }
  }

  const walOverheadBytes = (stats?.wal_size_bytes ?? 0) + (stats?.shm_size_bytes ?? 0)
  const walLargeHint = walOverheadBytes >= 5 * 1024 * 1024

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
            System &amp; Database Maintenance
          </h1>
          <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-1">
            Monitor SQLite storage, download safe online backups, purge latency history, and manage auto-retention.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          loading={refreshing}
          onClick={() => void loadAll(true)}
          className="self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </Button>
      </div>

      {/* Section 1: Storage & ping_logs Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 tabular-nums">
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              Total DB Footprint
            </span>
            <Database className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
          </div>
          <div className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
            {loading && !stats ? '—' : formatBytes(stats?.total_size_bytes ?? 0)}
          </div>
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
            Main DB + WAL + SHM combined
          </p>
        </div>

        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              Main Database
            </span>
            <Badge color="teal" size="sm">
              WAL Active
            </Badge>
          </div>
          <div className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
            {loading && !stats ? '—' : formatBytes(stats?.db_size_bytes ?? 0)}
          </div>
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
            Primary SQLite store
          </p>
        </div>

        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              WAL &amp; SHM Overhead
            </span>
            <HardDrive className="w-4 h-4 text-[#425466] dark:text-[#ADBDCC]" />
          </div>
          <div className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
            {loading && !stats ? '—' : formatBytes(walOverheadBytes)}
          </div>
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
            {walLargeHint ? (
              <span className="text-[#D97706] dark:text-[#F59E0B] font-medium">
                WAL is large — ready to VACUUM
              </span>
            ) : (
              `WAL: ${formatBytes(stats?.wal_size_bytes ?? 0)} · SHM: ${formatBytes(stats?.shm_size_bytes ?? 0)}`
            )}
          </p>
        </div>

        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
              Total ping_logs Rows
            </span>
            <ShieldCheck className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
          </div>
          <div className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
            {loading && !stats ? '—' : `${(stats?.ping_logs_count ?? 0).toLocaleString()} rows`}
          </div>
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
            SNMP logs: {loading && !stats ? '—' : `${(stats?.snmp_logs_count ?? 0).toLocaleString()} rows`}
          </p>
          <p className="text-xs text-[#425466] dark:text-[#ADBDCC] truncate">
            {stats?.oldest_log_at && stats?.newest_log_at
              ? `${formatDateTime(stats.oldest_log_at)} – ${formatDateTime(stats.newest_log_at)}`
              : 'No ping logs recorded yet'}
          </p>
        </div>
      </div>

      {/* Section 2: Backup & Optimize Database */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="font-heading font-bold text-base text-[#0A2540] dark:text-[#F6F9FC]">
              Download Backup DB
            </h2>
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Creates a consistent SQLite Online Backup Snapshot (merging WAL transactions safely) without stopping active monitoring or SSE streams.
            </p>
          </div>
          <div>
            <Button
              variant="primary"
              size="md"
              loading={downloading}
              onClick={() => void handleDownloadBackup()}
            >
              <Download className="w-4 h-4" />
              Download Backup (.db)
            </Button>
          </div>
        </div>

        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="font-heading font-bold text-base text-[#0A2540] dark:text-[#F6F9FC]">
              Optimize &amp; Reclaim Disk Space (VACUUM)
            </h2>
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Runs a WAL checkpoint (<code className="text-xs">TRUNCATE</code>) and <code className="text-xs">VACUUM</code> to shrink the SQLite database and reclaim unused pages safely in-process.
            </p>
          </div>
          <div>
            <Button
              variant="secondary"
              size="md"
              loading={vacuuming}
              onClick={() => void handleVacuum()}
            >
              <HardDrive className="w-4 h-4" />
              Run VACUUM Now
            </Button>
          </div>
        </div>
      </div>

      {/* Section 3 & 4: Purge Latency Logs + Auto-Retention Policy */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {/* Section 3: Purge Latency Logs */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="font-heading font-bold text-base text-[#0A2540] dark:text-[#F6F9FC]">
              Purge Latency Logs
            </h2>
            <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-1">
              Remove historical records from <code className="text-xs">ping_logs</code>. Users, Roles, Devices, and Settings are never modified.
            </p>
          </div>

          <Select
            label="Purge Scope"
            value={purgeMode}
            onValueChange={v => setPurgeMode(v as PurgeLogsMode)}
            options={PURGE_MODE_OPTIONS}
          />

          {purgeMode === 'device' && (
            <Select
              label="Target Device"
              placeholder={devices.length === 0 ? 'No devices available' : 'Select a device'}
              value={purgeDeviceId}
              onValueChange={setPurgeDeviceId}
              options={devices.map(d => ({
                value: String(d.id),
                label: `${d.name} (${d.ip_address})`,
              }))}
            />
          )}

          {purgeMode === 'older_than' && (
            <div className="space-y-2.5">
              <Input
                label="Delete logs older than (days)"
                type="number"
                min={1}
                max={3650}
                value={olderThanDays}
                onChange={e => setOlderThanDays(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {[7, 14, 30, 90].map(preset => (
                  <Button
                    key={preset}
                    type="button"
                    variant={Number(olderThanDays) === preset ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={() => setOlderThanDays(String(preset))}
                  >
                    {preset}d
                  </Button>
                ))}
              </div>
            </div>
          )}

          <Checkbox
            label="Automatically run VACUUM after purge to reclaim disk space"
            checked={runVacuumAfterPurge}
            onCheckedChange={checked => setRunVacuumAfterPurge(checked === true)}
          />

          <div className="pt-1">
            <Button
              variant="danger"
              size="md"
              disabled={purgeMode === 'device' && !selectedDevice}
              onClick={() => setPurgeConfirmOpen(true)}
            >
              <Trash2 className="w-4 h-4" />
              Purge Latency Logs
            </Button>
          </div>
        </div>

        {/* Section 4: Auto-Retention Policy */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="font-heading font-bold text-base text-[#0A2540] dark:text-[#F6F9FC]">
              Auto-Retention Policy
            </h2>
            <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-1">
              Automatically prune old <code className="text-xs">ping_logs</code> in the background. 30 Days is recommended for the 30D PRTG chart filter.
            </p>
          </div>

          <Select
            label="Log Retention Period"
            value={retentionDays}
            onValueChange={setRetentionDays}
            options={RETENTION_OPTIONS}
          />

          <div>
            <Button
              variant="primary"
              size="md"
              loading={savingRetention}
              onClick={() => void handleSaveRetention()}
            >
              Save Retention Policy
            </Button>
          </div>

          <div className="pt-3 border-t border-gray-100 dark:border-gray-800 space-y-1 text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
            <div className="flex items-center justify-between gap-2">
              <span>Last Auto-Cleanup</span>
              <span className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                {stats?.last_retention_cleanup_at
                  ? formatDateTime(stats.last_retention_cleanup_at)
                  : 'Not run yet'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Rows Cleaned (Last Run)</span>
              <span className="font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                {(stats?.last_retention_deleted_rows ?? 0).toLocaleString()} rows
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Purge Confirmation Dialog */}
      <Dialog
        open={purgeConfirmOpen}
        onOpenChange={next => {
          if (!purging) setPurgeConfirmOpen(next)
        }}
      >
        <DialogContent title="Confirm Purge Latency Logs">
          <div className="space-y-5">
            <div className="flex items-start gap-3.5 p-4 rounded-xl bg-[#FEF2F2] dark:bg-[rgba(239,68,68,0.12)] border border-[#FECACA] dark:border-[#EF4444]/30">
              <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-white dark:bg-[#161E2E] border border-[#FECACA] dark:border-[#EF4444]/30 text-[#DF1B41] dark:text-[#EF4444]">
                <AlertTriangle className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="space-y-1.5 text-sm text-[#0A2540] dark:text-[#F6F9FC]">
                <p>
                  You are about to permanently delete <strong>{purgeTargetSummary}</strong>.
                  {runVacuumAfterPurge ? ' VACUUM will run automatically afterwards.' : ''}
                </p>
                <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                  Users, Roles, Devices, Groups, and Settings will NOT be deleted.
                </p>
              </div>
            </div>

            <hr className="section-divider" />

            <div className="flex items-center justify-end gap-3">
              <Button
                type="button"
                variant="ghost"
                disabled={purging}
                onClick={() => setPurgeConfirmOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                loading={purging}
                onClick={() => void handleConfirmPurge()}
              >
                <Trash2 className="w-4 h-4" />
                Confirm Purge
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
