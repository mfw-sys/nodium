import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  CheckCircle2,
  FileText,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Send,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react'
import { Badge, Button, Dialog, DialogContent, Switch } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import {
  deleteNotificationChannel,
  getNotificationChannels,
  testNotificationChannel,
  updateNotificationChannel,
} from '../api'
import type { NotificationChannel, NotificationChannelsListResponse } from '../types'

export default function NotificationChannelsPage() {
  const navigate = useNavigate()
  const { can } = useAuth()
  const { showToast } = useToast()
  const canManage = can('notifications.manage')
  const canTest = can('notifications.test')
  const canViewLogs = can('notifications.logs.view')

  const [data, setData] = useState<NotificationChannelsListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [testingId, setTestingId] = useState<number | null>(null)
  const [togglingId, setTogglingId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NotificationChannel | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getNotificationChannels()
      setData(res)
    } catch (err) {
      showToast(
        'Failed to Load Channels',
        'error',
        err instanceof Error ? err.message : 'Unable to load notification channels',
      )
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void load()
  }, [load])

  const handleToggleEnabled = async (ch: NotificationChannel) => {
    setTogglingId(ch.id)
    try {
      const updated = await updateNotificationChannel(ch.id, {
        name: ch.name,
        channel_type: ch.channel_type,
        is_enabled: !ch.is_enabled,
        config: ch.config,
        group_filters: ch.group_filters,
        event_types: ch.event_types,
        cooldown_sec: ch.cooldown_sec,
      })
      setData(prev =>
        prev
          ? {
              ...prev,
              items: prev.items.map(item => (item.id === ch.id ? updated : item)),
            }
          : prev,
      )
      showToast(
        updated.is_enabled ? 'Channel Enabled' : 'Channel Disabled',
        'success',
        `${ch.name} is now ${updated.is_enabled ? 'active' : 'paused'}.`,
      )
    } catch (err) {
      showToast('Update Failed', 'error', err instanceof Error ? err.message : 'Failed to toggle channel')
    } finally {
      setTogglingId(null)
    }
  }

  const handleTest = async (ch: NotificationChannel) => {
    setTestingId(ch.id)
    try {
      const res = await testNotificationChannel(ch.id)
      if (res.ok) {
        showToast(
          'Test Delivery Succeeded',
          'success',
          `${ch.name}${res.http_status ? ` · HTTP ${res.http_status}` : ''}${res.latency_ms != null ? ` · ${res.latency_ms} ms` : ''}`,
        )
      } else {
        showToast(
          'Test Delivery Failed',
          'error',
          res.error || res.response_body || 'Delivery returned an error',
        )
      }
    } catch (err) {
      showToast('Test Failed', 'error', err instanceof Error ? err.message : 'Unable to test channel')
    } finally {
      setTestingId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteNotificationChannel(deleteTarget.id)
      showToast('Channel Deleted', 'success', `${deleteTarget.name} has been removed.`)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      showToast('Delete Failed', 'error', err instanceof Error ? err.message : 'Unable to delete channel')
    } finally {
      setDeleting(false)
    }
  }

  const channels = data?.items ?? []
  const stats = data?.stats_24h ?? { success: 0, failed: 0, retrying: 0, total: 0 }

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Notifications' },
          { label: 'Channels' },
        ]}
        title="Notification Channels"
        subtitle="Configure outbound HTTP webhooks and SMTP email channels for real-time alert routing."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canViewLogs && (
              <Button variant="secondary" size="sm" onClick={() => navigate('/notifications/logs')}>
                <FileText className="w-4 h-4 mr-1.5" />
                Delivery Logs
              </Button>
            )}
            {canManage && (
              <Button variant="primary" size="sm" onClick={() => navigate('/notifications/channels/new')}>
                <Plus className="w-4 h-4 mr-1.5" />
                Add Channel
              </Button>
            )}
          </div>
        }
      />

      {/* 24h KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Configured Channels</div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
            {channels.length}
          </div>
        </div>
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Active Channels</div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#635BFF] tabular-nums">
            {channels.filter(c => c.is_enabled).length}
          </div>
        </div>
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC] flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#30B130]" />
            Delivered (24h)
          </div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#30B130] tabular-nums">
            {stats.success}
          </div>
        </div>
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC] flex items-center gap-1.5">
            <XCircle className="w-3.5 h-3.5 text-[#DF1B41]" />
            Failed (24h)
          </div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#DF1B41] tabular-nums">
            {stats.failed}
          </div>
        </div>
      </div>

      {/* Channels Table */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] overflow-hidden">
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-[#697386] dark:text-[#ADBDCC]">
            <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" />
            Loading notification channels...
          </div>
        ) : channels.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
              No notification channels configured
            </div>
            <p className="text-xs text-[#697386] dark:text-[#ADBDCC] max-w-md mx-auto">
              Create your first HTTP Webhook (Slack, Discord, WhatsApp REST, custom JSON) or SMTP Email channel to receive automated outage alerts.
            </p>
            <Button variant="primary" size="sm" onClick={() => navigate('/notifications/channels/new')}>
              <Plus className="w-4 h-4 mr-1.5" />
              Add Channel
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                  <th className="py-3 px-4 font-semibold">Channel</th>
                  <th className="py-3 px-4 font-semibold">Type</th>
                  <th className="py-3 px-4 font-semibold">Routing Scope</th>
                  <th className="py-3 px-4 font-semibold">Cooldown</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                {channels.map(ch => (
                  <tr
                    key={ch.id}
                    className="hover:bg-[#F6F9FC]/70 dark:hover:bg-[#112B4A]/60 transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{ch.name}</div>
                      <div className="text-xs font-mono text-[#697386] dark:text-[#ADBDCC] truncate max-w-[280px]">
                        {ch.channel_type === 'webhook'
                          ? String((ch.config as { url?: string })?.url || '—')
                          : `${String((ch.config as { host?: string })?.host || '—')}:${String((ch.config as { port?: number })?.port || 587)}`}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <Badge tone={ch.channel_type === 'webhook' ? 'info' : 'neutral'} size="sm">
                        <span className="inline-flex items-center gap-1">
                          {ch.channel_type === 'webhook' ? (
                            <Webhook className="w-3 h-3" />
                          ) : (
                            <Mail className="w-3 h-3" />
                          )}
                          {ch.channel_type === 'webhook' ? 'Webhook' : 'SMTP'}
                        </span>
                      </Badge>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ch.group_filters.length === 0 ? (
                          <Badge tone="neutral" size="sm">All Groups</Badge>
                        ) : (
                          ch.group_filters.slice(0, 2).map(g => (
                            <Badge key={g} tone="neutral" size="sm">{g}</Badge>
                          ))
                        )}
                        {ch.group_filters.length > 2 && (
                          <Badge tone="neutral" size="sm">+{ch.group_filters.length - 2}</Badge>
                        )}
                        <span className="text-xs font-mono text-[#697386] dark:text-[#ADBDCC]">
                          · {ch.event_types.length} events
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                      {ch.cooldown_sec}s
                    </td>
                    <td className="py-3.5 px-4">
                      <Switch
                        checked={ch.is_enabled}
                        disabled={!canManage || togglingId === ch.id}
                        onCheckedChange={() => void handleToggleEnabled(ch)}
                      />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-end gap-1">
                        {canTest && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={testingId === ch.id}
                            onClick={() => void handleTest(ch)}
                            title="Send Test Notification"
                          >
                            {testingId === ch.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                            ) : (
                              <Send className="w-3.5 h-3.5 mr-1" />
                            )}
                            Test
                          </Button>
                        )}
                        {canManage && (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => navigate(`/notifications/channels/${ch.id}/edit`)}
                              title="Edit Channel"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setDeleteTarget(ch)}
                              title="Delete Channel"
                              className="!text-[#DF1B41] hover:!bg-[#DF1B41]/10"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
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

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent title="Delete Notification Channel" className="max-w-md">
          <div className="space-y-4">
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Are you sure you want to delete <strong>{deleteTarget?.name}</strong>? Historical delivery logs will be preserved.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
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
                Delete Channel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
