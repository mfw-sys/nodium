import { useEffect, useState } from 'react'
import { Activity, Bell, BellRing, Clock, Globe, Info, Send, Sliders } from 'lucide-react'
import {
  ActionButton,
  Input,
  Select,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../components/arc'
import { useToast } from '../components/ToastProvider'
import PushNotificationsSection from '../components/PushNotificationsSection'
import NotificationsSettingsSummarySection from '../components/NotificationsSettingsSummarySection'
import SnmpAutoDiscoverySettingsSection from '../components/SnmpAutoDiscoverySettingsSection'
import TelegramSettingsSection from '../components/TelegramSettingsSection'
import WebIdentitySection from '../components/WebIdentitySection'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'

const TIMEZONE_OPTIONS = [
  { value: 'Asia/Jakarta', label: 'Asia/Jakarta (WIB — UTC+7)' },
  { value: 'Asia/Makassar', label: 'Asia/Makassar (WITA — UTC+8)' },
  { value: 'Asia/Jayapura', label: 'Asia/Jayapura (WIT — UTC+9)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT — UTC+8)' },
  { value: 'UTC', label: 'UTC (UTC+0)' },
  { value: 'America/New_York', label: 'America/New_York (EST/EDT)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
]

const TIME_FORMAT_OPTIONS = [
  { value: '24h', label: '24-hour — 16:05' },
  { value: '12h', label: '12-hour — 04:05 PM' },
]

const FLAP_RETRY_OPTIONS = [
  { value: '1', label: '1 — Immediate' },
  { value: '2', label: '2 — 2 consecutive fails' },
  { value: '3', label: '3 — 3 consecutive fails' },
  { value: '5', label: '5 — 5 consecutive fails' },
]

export default function SettingsPage() {
  const { hasPermission } = useAuth()
  const { settings, loaded, saveSettings } = useSettings()
  const { showToast } = useToast()
  const [activeTab, setActiveTab] = useState('general')
  const canEditSettings = hasPermission('settings.edit')
  const canManageBranding = hasPermission('branding.manage')

  // Tab 1: General form state
  const [timezone, setTimezone] = useState(settings.timezone)
  const [timeFormat, setTimeFormat] = useState<'24h' | '12h'>(settings.time_format)
  const [toastPingAlerts, setToastPingAlerts] = useState(settings.toast_ping_alerts)
  const [nowTick, setNowTick] = useState(() => new Date())

  // Tab 2: Monitoring form state
  const [pollingInterval, setPollingInterval] = useState(String(settings.polling_interval_sec))
  const [warnLatency, setWarnLatency] = useState(String(settings.warn_latency_ms))
  const [flapRetries, setFlapRetries] = useState(String(settings.flap_retries))
  const [defaultTimeout, setDefaultTimeout] = useState(String(settings.default_timeout_sec))
  const [defaultPacketSize, setDefaultPacketSize] = useState(String(settings.default_packet_size_bytes))
  const [defaultMethod, setDefaultMethod] = useState<'single' | 'multiple'>(settings.default_ping_method)
  const [defaultCount, setDefaultCount] = useState(String(settings.default_ping_count))
  const [defaultDelay, setDefaultDelay] = useState(String(settings.default_ping_delay_ms))
  const [monitoringErrors, setMonitoringErrors] = useState<{ polling?: string; warn?: string }>({})

  // Sync form state when settings finish loading from backend
  useEffect(() => {
    if (!loaded) return
    setTimezone(settings.timezone)
    setTimeFormat(settings.time_format)
    setToastPingAlerts(settings.toast_ping_alerts)
    setPollingInterval(String(settings.polling_interval_sec))
    setWarnLatency(String(settings.warn_latency_ms))
    setFlapRetries(String(settings.flap_retries))
    setDefaultTimeout(String(settings.default_timeout_sec))
    setDefaultPacketSize(String(settings.default_packet_size_bytes))
    setDefaultMethod(settings.default_ping_method)
    setDefaultCount(String(settings.default_ping_count))
    setDefaultDelay(String(settings.default_ping_delay_ms))
  }, [loaded, settings])

  // Live local clock preview for selected timezone & format
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const localTimePreview = (() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour12: timeFormat === '12h',
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(nowTick)
    } catch {
      return nowTick.toLocaleString()
    }
  })()

  const handleSaveGeneral = async () => {
    await saveSettings({
      timezone,
      time_format: timeFormat,
      toast_ping_alerts: toastPingAlerts,
    })
    showToast('General Settings Saved', 'success', `Timezone set to ${timezone} (${timeFormat}).`)
  }

  const handleSaveMonitoring = async () => {
    const intervalNum = Number(pollingInterval)
    const warnNum = Number(warnLatency)
    const errs: { polling?: string; warn?: string } = {}
    if (!Number.isFinite(intervalNum) || intervalNum < 5 || intervalNum > 300) {
      errs.polling = 'Polling interval must be between 5 and 300 seconds'
    }
    if (!Number.isFinite(warnNum) || warnNum < 10 || warnNum > 5000) {
      errs.warn = 'Warning threshold must be between 10 and 5000 ms'
    }
    setMonitoringErrors(errs)
    if (Object.keys(errs).length > 0) {
      throw new Error('Validation failed')
    }

    const isSingle = defaultMethod === 'single'
    await saveSettings({
      polling_interval_sec: Math.round(intervalNum),
      warn_latency_ms: Math.round(warnNum),
      flap_retries: Number(flapRetries) || 1,
      default_timeout_sec: Math.max(1, Number(defaultTimeout) || 5),
      default_packet_size_bytes: Math.max(8, Number(defaultPacketSize) || 32),
      default_ping_method: defaultMethod,
      default_ping_count: isSingle ? 1 : Math.max(1, Number(defaultCount) || 5),
      default_ping_delay_ms: isSingle ? 0 : Math.max(0, Number(defaultDelay) || 5),
    })
    showToast(
      'Monitoring Settings Saved',
      'success',
      `Live worker updated (${Math.round(intervalNum)}s interval, ${Math.round(warnNum)}ms warn).`,
    )
  }

  const isSingleDefault = defaultMethod === 'single'

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Page Header */}
      <div>
        <h1 className="font-heading text-2xl font-extrabold text-[#0A2540] dark:text-[#F6F9FC] tracking-tight">
          Settings
        </h1>
        <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-0.5">
          Configure display preferences, live ICMP engine thresholds, and workspace defaults.
        </p>
      </div>

      {!canEditSettings && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-3 text-sm text-[#1D4ED8] dark:border-[#1E3A8A] dark:bg-[rgba(37,99,235,0.12)] dark:text-[#93C5FD]"
        >
          <Info className="w-4 h-4 shrink-0" />
          <span>
            <strong>View-only access</strong> — You can view settings, but modifying configuration requires edit permission.
          </span>
        </div>
      )}

      {/* Arc UI Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full max-w-none">
        <TabsList>
          <TabsTrigger value="general">
            <span className="inline-flex items-center gap-1.5">
              <Globe className="w-4 h-4" /> General
            </span>
          </TabsTrigger>
          <TabsTrigger value="monitoring">
            <span className="inline-flex items-center gap-1.5">
              <Sliders className="w-4 h-4" /> Monitoring
            </span>
          </TabsTrigger>
          <TabsTrigger value="telegram">
            <span className="inline-flex items-center gap-1.5">
              <Send className="w-4 h-4" /> Telegram
            </span>
          </TabsTrigger>
          <TabsTrigger value="push">
            <span className="inline-flex items-center gap-1.5">
              <BellRing className="w-4 h-4" /> Push Alerts
            </span>
          </TabsTrigger>
          <TabsTrigger value="notifications">
            <span className="inline-flex items-center gap-1.5">
              <Bell className="w-4 h-4" /> Notifications
            </span>
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: General */}
        <TabsContent value="general">
          <div className="space-y-6">
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
              <div className="card p-6 space-y-5">
                <div>
                  <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Regional & Timezone
                  </h2>
                  <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                    Applied immediately across Dashboard charts, ping logs, and Tree Table timestamps.
                  </p>
                </div>

                <div className="space-y-2">
                  <Select
                    label="Timezone"
                    value={timezone}
                    onValueChange={setTimezone}
                    options={TIMEZONE_OPTIONS}
                    disabled={!canEditSettings}
                  />
                  <div className="inline-flex items-center gap-2 text-xs text-[#425466] dark:text-[#ADBDCC] bg-white dark:bg-[#161E2E] border border-[#E3E8EE] dark:border-[#1D3B5E] rounded-lg px-3 py-1.5 tabular-nums">
                    <Clock className="w-3.5 h-3.5 text-[#30B130] dark:text-[#38C938]" />
                    <span>
                      Current local time:{' '}
                      <strong className="text-[#0A2540] dark:text-[#F6F9FC] font-semibold">{localTimePreview}</strong>
                    </span>
                  </div>
                </div>

                <Select
                  label="Time Format"
                  value={timeFormat}
                  onValueChange={v => setTimeFormat(v as '24h' | '12h')}
                  options={TIME_FORMAT_OPTIONS}
                  disabled={!canEditSettings}
                />
              </div>

              <div className="card p-6 space-y-5">
                <div>
                  <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Alert & Notification Preferences
                  </h2>
                  <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                    Control real-time status transition notifications delivered over SSE.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-white dark:bg-[#161E2E] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                  <div>
                    <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Real-Time Ping Alerts (Toast)
                    </div>
                    <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                      Show toast notification when a device goes DOWN or comes back UP
                    </p>
                  </div>
                  <Switch
                    checked={toastPingAlerts}
                    onCheckedChange={setToastPingAlerts}
                    disabled={!canEditSettings}
                    aria-label="Real-Time Ping Alerts"
                  />
                </div>
              </div>
            </div>

            {canEditSettings && (
              <div className="flex justify-end">
                <ActionButton
                  label="Save General Settings"
                  pendingLabel="Saving..."
                  successLabel="Saved!"
                  variant="primary"
                  onAction={handleSaveGeneral}
                  onActionError={(err) => {
                    showToast('Save Failed', 'error', err instanceof Error ? err.message : 'Unable to save general settings.')
                  }}
                />
              </div>
            )}

            <WebIdentitySection canEdit={canManageBranding} />
          </div>
        </TabsContent>

        {/* Tab 2: Monitoring */}
        <TabsContent value="monitoring">
          <div className="space-y-6">
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
              {/* Card 1: Engine & Thresholds */}
              <div className="card p-6 space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC] flex items-center gap-2">
                      <Activity className="w-4 h-4 text-[#30B130] dark:text-[#38C938]" />
                      <span>Engine & Thresholds</span>
                    </h2>
                    <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                      Changes take effect live on the background ping scheduler without restarting.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start [&_label]:md:min-h-[2.625rem] [&_label]:md:flex [&_label]:md:items-end">
                  <Input
                    label="Global Polling Interval (sec)"
                    type="number"
                    min={5}
                    max={300}
                    value={pollingInterval}
                    onChange={e => setPollingInterval(e.target.value)}
                    description="How often active devices are pinged (5 – 300 seconds)."
                    error={monitoringErrors.polling}
                    disabled={!canEditSettings}
                  />

                  <Input
                    label="Latency Warning Threshold (ms)"
                    type="number"
                    min={10}
                    max={5000}
                    value={warnLatency}
                    onChange={e => setWarnLatency(e.target.value)}
                    description="Devices exceeding this RTT are classified as WARN (10 – 5000 ms)."
                    error={monitoringErrors.warn}
                    disabled={!canEditSettings}
                  />
                </div>

                <Select
                  label="Flap Protection (Retries before DOWN)"
                  value={flapRetries}
                  onValueChange={setFlapRetries}
                  options={FLAP_RETRY_OPTIONS}
                  description="Consecutive failed checks required before transitioning a host to DOWN."
                  disabled={!canEditSettings}
                />
              </div>

              {/* Card 2: Default Ping Settings */}
              <div className="card p-6 space-y-5">
                <div>
                  <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Default Ping Settings (Add Device Modal)
                  </h2>
                  <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                    Pre-filled automatically whenever you open the Add Device modal.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input
                    label="Timeout (sec)"
                    type="number"
                    min={1}
                    max={120}
                    value={defaultTimeout}
                    onChange={e => setDefaultTimeout(e.target.value)}
                    disabled={!canEditSettings}
                  />
                  <Input
                    label="Packet Size (Bytes)"
                    type="number"
                    min={8}
                    max={65500}
                    value={defaultPacketSize}
                    onChange={e => setDefaultPacketSize(e.target.value)}
                    disabled={!canEditSettings}
                  />
                </div>

                <Select
                  label="Ping Method"
                  value={defaultMethod}
                  onValueChange={v => setDefaultMethod(v as 'single' | 'multiple')}
                  disabled={!canEditSettings}
                  options={[
                    { value: 'multiple', label: 'Send multiple ping requests' },
                    { value: 'single', label: 'Send one single ping' },
                  ]}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input
                    label="Ping Count"
                    type="number"
                    min={1}
                    max={100}
                    value={isSingleDefault ? '1' : defaultCount}
                    onChange={e => setDefaultCount(e.target.value)}
                    disabled={!canEditSettings || isSingleDefault}
                  />
                  <Input
                    label="Ping Delay (ms)"
                    type="number"
                    min={0}
                    max={10000}
                    value={isSingleDefault ? '0' : defaultDelay}
                    onChange={e => setDefaultDelay(e.target.value)}
                    disabled={!canEditSettings || isSingleDefault}
                  />
                </div>
              </div>
            </div>

            {canEditSettings && (
              <div className="flex justify-end">
                <ActionButton
                  label="Save Monitoring Settings"
                  pendingLabel="Saving..."
                  successLabel="Saved!"
                  variant="primary"
                  onAction={handleSaveMonitoring}
                  onActionError={(err) => {
                    if (err instanceof Error && err.message !== 'Validation failed') {
                      showToast('Save Failed', 'error', err.message)
                    }
                  }}
                />
              </div>
            )}

            <SnmpAutoDiscoverySettingsSection />
          </div>
        </TabsContent>

        {/* Tab 3: Telegram Notifications */}
        <TabsContent value="telegram">
          <TelegramSettingsSection />
        </TabsContent>

        {/* Tab 4: Push Alerts */}
        <TabsContent value="push">
          <PushNotificationsSection />
        </TabsContent>

        {/* Tab 5: Custom Webhook & SMTP Notification Channels */}
        <TabsContent value="notifications">
          <NotificationsSettingsSummarySection />
        </TabsContent>
      </Tabs>
    </div>
  )
}
