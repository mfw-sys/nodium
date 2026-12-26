import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, Bell, CheckCircle2, FileText, Mail, Plus, Webhook, XCircle } from 'lucide-react'
import { Badge, Button } from './arc'
import { getNotificationChannels } from '../api'
import type { NotificationChannelsListResponse } from '../types'

export default function NotificationsSettingsSummarySection() {
  const navigate = useNavigate()
  const [data, setData] = useState<NotificationChannelsListResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getNotificationChannels()
      setData(res)
    } catch {
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const channels = data?.items ?? []
  const activeCount = channels.filter(c => c.is_enabled).length
  const stats = data?.stats_24h ?? { success: 0, failed: 0, retrying: 0, total: 0 }

  return (
    <div className="space-y-6">
      <div className="card p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC] flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#635BFF]" />
              Custom Webhook &amp; SMTP Notification Channels
            </h2>
            <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-1">
              Route device, gateway, and SNMP alerts to external HTTP webhooks (Slack, Discord, WhatsApp REST, custom JSON) or SMTP email servers with anti-flapping cooldown and retry queues.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('/notifications/logs')}
            >
              <FileText className="w-3.5 h-3.5 mr-1.5" />
              Delivery Logs
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('/notifications/channels')}
            >
              Manage Channels
              <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => navigate('/notifications/channels/new')}
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              Add Channel
            </Button>
          </div>
        </div>

        {/* 24h KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] p-4">
            <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Active Channels</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                {loading ? '—' : activeCount}
              </span>
              <span className="text-xs text-[#697386] dark:text-[#ADBDCC] font-mono">
                / {loading ? '—' : channels.length} configured
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] p-4">
            <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC] flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#30B130]" />
              Delivered (24h)
            </div>
            <div className="mt-1 text-2xl font-bold font-mono text-[#30B130] tabular-nums">
              {loading ? '—' : stats.success}
            </div>
          </div>

          <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] p-4">
            <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC] flex items-center gap-1.5">
              <XCircle className="w-3.5 h-3.5 text-[#DF1B41]" />
              Failed (24h)
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold font-mono text-[#DF1B41] tabular-nums">
                {loading ? '—' : stats.failed}
              </span>
              {stats.retrying > 0 && (
                <span className="text-xs font-mono text-[#FFBB00]">
                  ({stats.retrying} retrying)
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Quick list of configured channels */}
        {!loading && channels.length > 0 && (
          <div className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
            {channels.slice(0, 5).map(ch => (
              <div
                key={ch.id}
                className="flex items-center justify-between gap-3 px-4 py-3 bg-white dark:bg-[#0F294A] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] cursor-pointer transition-colors"
                onClick={() => navigate(`/notifications/channels/${ch.id}/edit`)}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {ch.channel_type === 'webhook' ? (
                    <Webhook className="w-4 h-4 text-[#635BFF] shrink-0" />
                  ) : (
                    <Mail className="w-4 h-4 text-[#0EA5E9] shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                    {ch.name}
                  </span>
                  <Badge tone="neutral" size="sm">
                    {ch.channel_type === 'webhook' ? 'Webhook' : 'SMTP'}
                  </Badge>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge tone={ch.is_enabled ? 'success' : 'neutral'} size="sm" pill>
                    {ch.is_enabled ? 'Enabled' : 'Disabled'}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
