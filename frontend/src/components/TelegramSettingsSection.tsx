import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Eye,
  EyeOff,
  Lock,
  Pencil,
  Plus,
  Route,
  Send,
  Trash2,
} from 'lucide-react'
import {
  createTelegramRoute,
  deleteTelegramRoute,
  getTelegramSettings,
  testTelegramSettings,
  updateTelegramRoute,
  updateTelegramSettings,
} from '../api'
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Select,
  Switch,
} from './arc'
import { useToast } from './ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import type {
  TelegramGroupOption,
  TelegramRoute,
  TelegramSettingsUpdatePayload,
} from '../types'

const ROUTE_SCOPE_OPTIONS = [
  { value: 'selected', label: 'Specific Groups Only' },
  { value: 'all', label: 'All Groups' },
]

export default function TelegramSettingsSection() {
  const { isSuperAdmin, hasPermission } = useAuth()
  const { settings } = useSettings()
  const { showToast } = useToast()

  const canEdit = hasPermission('settings.edit')

  const [loading, setLoading] = useState(true)
  const [savingGlobal, setSavingGlobal] = useState(false)
  const [testingRouteId, setTestingRouteId] = useState<number | null>(null)
  const [nowTick, setNowTick] = useState(() => new Date())

  // Card 1: Global Bot & Alert Policy
  const [enabled, setEnabled] = useState(false)
  const [botToken, setBotToken] = useState('')
  const [botTokenMasked, setBotTokenMasked] = useState<string | null>(null)
  const [showBotToken, setShowBotToken] = useState(false)
  const [hasBotToken, setHasBotToken] = useState(false)
  const [includeIp, setIncludeIp] = useState(false)
  const [flapThreshold, setFlapThreshold] = useState('3')
  const [cooldownMinutes, setCooldownMinutes] = useState('5')
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(false)
  const [quietStart, setQuietStart] = useState('22:00')
  const [quietEnd, setQuietEnd] = useState('06:00')
  const [globalErrors, setGlobalErrors] = useState<{ flap?: string; cooldown?: string }>({})

  // Card 2: Multi-Channel Routes
  const [routes, setRoutes] = useState<TelegramRoute[]>([])
  const [groups, setGroups] = useState<TelegramGroupOption[]>([])

  // Add / Edit Route Dialog
  const [routeModalOpen, setRouteModalOpen] = useState(false)
  const [editingRoute, setEditingRoute] = useState<TelegramRoute | null>(null)
  const [routeName, setRouteName] = useState('')
  const [routeChatId, setRouteChatId] = useState('')
  const [routeThreadId, setRouteThreadId] = useState('')
  const [routeScope, setRouteScope] = useState<'all' | 'selected'>('selected')
  const [routeGroupIds, setRouteGroupIds] = useState<number[]>([])
  const [routeActive, setRouteActive] = useState(true)
  const [routeErrors, setRouteErrors] = useState<{
    name?: string
    chatId?: string
    threadId?: string
    groups?: string
  }>({})
  const [savingRoute, setSavingRoute] = useState(false)
  const [testingModal, setTestingModal] = useState(false)

  // Delete Route Dialog
  const [deleteTarget, setDeleteTarget] = useState<TelegramRoute | null>(null)
  const [deletingRoute, setDeletingRoute] = useState(false)

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const loadConfig = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getTelegramSettings()
      setEnabled(res.enabled)
      setBotToken('')
      setBotTokenMasked(res.bot_token_masked ?? null)
      setHasBotToken(res.has_bot_token)
      setIncludeIp(res.include_ip)
      setFlapThreshold(String(res.flap_threshold))
      setCooldownMinutes(String(res.cooldown_minutes))
      setQuietHoursEnabled(res.quiet_hours_enabled)
      setQuietStart(res.quiet_start)
      setQuietEnd(res.quiet_end)
      setRoutes(res.routes)
      setGroups(res.groups)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load Telegram settings', 'error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  const previewTime = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: settings.timezone || 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: settings.time_format === '12h',
      }).format(nowTick)
    } catch {
      return nowTick.toLocaleString()
    }
  }, [nowTick, settings.timezone, settings.time_format])

  const validateGlobal = (): boolean => {
    const nextErrs: { flap?: string; cooldown?: string } = {}
    const flapNum = Number(flapThreshold)
    if (!Number.isInteger(flapNum) || flapNum < 1 || flapNum > 20) {
      nextErrs.flap = 'Flap threshold must be between 1 and 20'
    }
    const coolNum = Number(cooldownMinutes)
    if (!Number.isInteger(coolNum) || coolNum < 0 || coolNum > 1440) {
      nextErrs.cooldown = 'Cooldown must be between 0 and 1440 minutes'
    }
    setGlobalErrors(nextErrs)
    return Object.keys(nextErrs).length === 0
  }

  const handleSaveGlobal = async () => {
    if (!canEdit || !validateGlobal()) return
    setSavingGlobal(true)
    try {
      const payload: TelegramSettingsUpdatePayload = {
        enabled,
        include_ip: includeIp,
        flap_threshold: Number(flapThreshold),
        cooldown_minutes: Number(cooldownMinutes),
        quiet_hours_enabled: quietHoursEnabled,
        quiet_start: quietStart || '22:00',
        quiet_end: quietEnd || '06:00',
      }
      if (isSuperAdmin) {
        const trimmedToken = botToken.trim()
        if (trimmedToken) {
          payload.bot_token = trimmedToken
        }
      }

      const res = await updateTelegramSettings(payload)
      setHasBotToken(res.has_bot_token)
      setBotTokenMasked(res.bot_token_masked ?? null)
      if (isSuperAdmin) {
        setBotToken('')
      }
      setRoutes(res.routes)
      showToast(
        'Global Telegram Settings Saved',
        'success',
        'Bot and alert policy configuration updated.',
      )
    } catch (err) {
      showToast('Save Failed', 'error', err instanceof Error ? err.message : 'Unable to save')
    } finally {
      setSavingGlobal(false)
    }
  }

  const openAddRouteModal = () => {
    setEditingRoute(null)
    setRouteName('')
    setRouteChatId('')
    setRouteThreadId('')
    setRouteScope('selected')
    setRouteGroupIds([])
    setRouteActive(true)
    setRouteErrors({})
    setRouteModalOpen(true)
  }

  const openEditRouteModal = (route: TelegramRoute) => {
    setEditingRoute(route)
    setRouteName(route.name)
    setRouteChatId(route.chat_id)
    setRouteThreadId(route.thread_id != null ? String(route.thread_id) : '')
    setRouteScope(route.group_scope)
    setRouteGroupIds(route.group_ids)
    setRouteActive(route.is_active)
    setRouteErrors({})
    setRouteModalOpen(true)
  }

  const toggleRouteGroup = (gid: number, checked: boolean) => {
    setRouteGroupIds(prev => {
      if (checked) return prev.includes(gid) ? prev : [...prev, gid]
      return prev.filter(id => id !== gid)
    })
  }

  const validateRouteModal = (): boolean => {
    const errs: typeof routeErrors = {}
    if (!routeName.trim()) errs.name = 'Channel name is required'
    if (!routeChatId.trim()) errs.chatId = 'Telegram Chat ID is required'
    const cleanThread = routeThreadId.trim()
    if (cleanThread && (!/^\d+$/.test(cleanThread) || Number(cleanThread) <= 0)) {
      errs.threadId = 'Topic / Thread ID must be a positive integer'
    }
    if (routeScope === 'selected' && routeGroupIds.length === 0) {
      errs.groups = 'Select at least one group when using Specific Groups Only'
    }
    setRouteErrors(errs)
    return Object.keys(errs).length === 0
  }

  const handleSaveRoute = async () => {
    if (!canEdit || !validateRouteModal()) return
    setSavingRoute(true)
    try {
      const cleanThread = routeThreadId.trim()
      const payload = {
        name: routeName.trim(),
        chat_id: routeChatId.trim(),
        thread_id: cleanThread ? Number(cleanThread) : null,
        group_scope: routeScope,
        group_ids: routeScope === 'selected' ? routeGroupIds : [],
        is_active: routeActive,
      }
      if (editingRoute) {
        const updated = await updateTelegramRoute(editingRoute.id, payload)
        setRoutes(prev => prev.map(r => (r.id === updated.id ? updated : r)))
        showToast('Route Updated', 'success', `Updated channel "${updated.name}".`)
      } else {
        const created = await createTelegramRoute(payload)
        setRoutes(prev => [...prev, created])
        showToast('Route Created', 'success', `Added channel "${created.name}".`)
      }
      setRouteModalOpen(false)
    } catch (err) {
      showToast('Save Route Failed', 'error', err instanceof Error ? err.message : 'Unable to save route')
    } finally {
      setSavingRoute(false)
    }
  }

  const handleToggleRouteActive = async (route: TelegramRoute, nextActive: boolean) => {
    if (!canEdit) return
    try {
      const updated = await updateTelegramRoute(route.id, { is_active: nextActive })
      setRoutes(prev => prev.map(r => (r.id === updated.id ? updated : r)))
      showToast(
        nextActive ? 'Channel Enabled' : 'Channel Disabled',
        'success',
        `"${route.name}" is now ${nextActive ? 'active' : 'disabled'}.`,
      )
    } catch (err) {
      showToast('Update Failed', 'error', err instanceof Error ? err.message : 'Unable to update route')
    }
  }

  const handleTestRoute = async (route: TelegramRoute) => {
    if (!canEdit) return
    setTestingRouteId(route.id)
    try {
      const res = await testTelegramSettings({
        route_id: route.id,
        ...(isSuperAdmin && botToken.trim() ? { bot_token: botToken.trim() } : {}),
      })
      showToast('Test Message Sent', 'success', res.message)
    } catch (err) {
      showToast(
        'Telegram Test Failed',
        'error',
        err instanceof Error ? err.message : 'Failed to send test message',
      )
    } finally {
      setTestingRouteId(null)
    }
  }

  const handleTestModalRoute = async () => {
    if (!canEdit || !routeChatId.trim()) return
    const cleanThread = routeThreadId.trim()
    if (cleanThread && (!/^\d+$/.test(cleanThread) || Number(cleanThread) <= 0)) {
      setRouteErrors(prev => ({ ...prev, threadId: 'Topic / Thread ID must be a positive integer' }))
      return
    }
    setTestingModal(true)
    try {
      const res = await testTelegramSettings({
        ...(isSuperAdmin && botToken.trim() ? { bot_token: botToken.trim() } : {}),
        chat_id: routeChatId.trim(),
        thread_id: cleanThread ? Number(cleanThread) : null,
        channel_name: routeName.trim() || 'Draft Route',
      })
      showToast('Test Message Sent', 'success', res.message)
    } catch (err) {
      showToast(
        'Telegram Test Failed',
        'error',
        err instanceof Error ? err.message : 'Failed to send test message',
      )
    } finally {
      setTestingModal(false)
    }
  }

  const handleConfirmDeleteRoute = async () => {
    if (!deleteTarget) return
    setDeletingRoute(true)
    try {
      await deleteTelegramRoute(deleteTarget.id)
      setRoutes(prev => prev.filter(r => r.id !== deleteTarget.id))
      showToast('Route Deleted', 'success', `Removed channel "${deleteTarget.name}".`)
      setDeleteTarget(null)
    } catch (err) {
      showToast('Delete Failed', 'error', err instanceof Error ? err.message : 'Unable to delete route')
    } finally {
      setDeletingRoute(false)
    }
  }

  const hasUsableToken = hasBotToken || (isSuperAdmin && Boolean(botToken.trim()))

  return (
    <div className="space-y-6">
      {/* Card 1: Global Telegram Bot & Alert Policy */}
      <div className="card p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 border border-[#635BFF]/20 flex items-center justify-center text-[#635BFF] shrink-0">
              <Send className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                Telegram Notifications
              </h2>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                Global bot configuration, flap protection, cooldown, and quiet hours for multi-channel Telegram alerts.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-xs font-semibold text-[#4B5563] dark:text-[#D1D5DB]">
              {enabled ? 'Enabled' : 'Disabled'}
            </span>
            <Switch
              aria-label="Enable Telegram Notifications"
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={!canEdit || loading}
            />
          </div>
        </div>

        {loading ? (
          <div className="py-8 text-center text-sm text-[#425466] dark:text-[#ADBDCC]">
            Loading Telegram configuration...
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              {/* Global Bot Token & Flap/Cooldown */}
              <div className="space-y-4">
                {isSuperAdmin ? (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Global Bot Token
                    </label>
                    <div className="relative">
                      <Input
                        label=""
                        type={showBotToken ? 'text' : 'password'}
                        value={botToken}
                        onChange={e => setBotToken(e.target.value)}
                        placeholder={
                          hasBotToken
                            ? botTokenMasked
                              ? `Configured (${botTokenMasked}) — leave blank to keep existing`
                              : 'Leave blank to keep existing token'
                            : '123456789:AAH...'
                        }
                        disabled={!canEdit}
                        className="pr-10 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setShowBotToken(prev => !prev)}
                        aria-label={showBotToken ? 'Hide Bot Token' : 'Show Bot Token'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:text-[#F9FAFB] cursor-pointer"
                      >
                        {showBotToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <p className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                      Global Bot Token shared by all routing channels. Only visible &amp; editable by Super Admin.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Global Bot Token
                    </div>
                    <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs text-[#4B5563] dark:text-[#D1D5DB]">
                        <Lock className="w-4 h-4 text-[#6B7280]" />
                        <span>Super Admin Protected</span>
                      </div>
                      {hasBotToken ? (
                        <Badge color="teal" size="sm" pill>
                          Configured by Super Admin
                        </Badge>
                      ) : (
                        <Badge tone="warning" size="sm" pill>
                          Not Configured — Contact Super Admin
                        </Badge>
                      )}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input
                    label="Flap Protection (Consecutive Failures)"
                    type="number"
                    min={1}
                    max={20}
                    value={flapThreshold}
                    onChange={e => setFlapThreshold(e.target.value)}
                    disabled={!canEdit}
                    error={globalErrors.flap}
                    description="Send DOWN alert only after X consecutive failed checks."
                  />
                  <Input
                    label="Alert Cooldown (Minutes)"
                    type="number"
                    min={0}
                    max={1440}
                    value={cooldownMinutes}
                    onChange={e => setCooldownMinutes(e.target.value)}
                    disabled={!canEdit}
                    error={globalErrors.cooldown}
                    description="Minimum wait before re-alerting rapid flapping. No duplicate alerts are sent while a device stays DOWN."
                  />
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5">
                  <div>
                    <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Include IP Address in Message
                    </div>
                    <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                      Show target IP/hostname inside Telegram alert messages.
                    </div>
                  </div>
                  <Switch
                    aria-label="Include IP Address in Message"
                    checked={includeIp}
                    onCheckedChange={setIncludeIp}
                    disabled={!canEdit}
                  />
                </div>
              </div>

              {/* Quiet Hours & Live Preview */}
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5">
                  <div>
                    <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Enable Quiet Hours
                    </div>
                    <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                      Suppress Telegram alerts during scheduled hours.
                    </div>
                  </div>
                  <Switch
                    aria-label="Enable Quiet Hours"
                    checked={quietHoursEnabled}
                    onCheckedChange={setQuietHoursEnabled}
                    disabled={!canEdit}
                  />
                </div>

                {quietHoursEnabled && (
                  <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                        Overnight ranges (e.g. 22:00 to 06:00) are supported.
                      </span>
                      <Badge tone="neutral" size="sm" pill>
                        Timezone: {settings.timezone}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <Input
                        label="Start Time"
                        type="time"
                        value={quietStart}
                        onChange={e => setQuietStart(e.target.value)}
                        disabled={!canEdit}
                      />
                      <Input
                        label="End Time"
                        type="time"
                        value={quietEnd}
                        onChange={e => setQuietEnd(e.target.value)}
                        disabled={!canEdit}
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                    Message Preview (Read-Only)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/70 p-3.5 text-[11px] font-mono space-y-0.5 text-[#0A2540] dark:text-[#F6F9FC]">
                      <div className="font-bold flex items-center gap-1.5">
                        <span className="inline-block w-2 h-2 rounded-full bg-[#DF1B41]" />
                        DEVICE DOWN
                      </div>
                      <div className="pt-1">
                        <strong>Device:</strong> Core Gateway
                      </div>
                      <div>
                        <strong>Group:</strong> Bank Jateng / KC
                      </div>
                      {includeIp && (
                        <div>
                          <strong>IP Address:</strong> <code>10.10.1.1</code>
                        </div>
                      )}
                      <div>
                        <strong>Latency:</strong> Timeout / N/A
                      </div>
                      <div>
                        <strong>Packet Loss:</strong> 100.0%
                      </div>
                      <div>
                        <strong>Time:</strong> {previewTime}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/70 p-3.5 text-[11px] font-mono space-y-0.5 text-[#0A2540] dark:text-[#F6F9FC]">
                      <div className="font-bold flex items-center gap-1.5">
                        <span className="inline-block w-2 h-2 rounded-full bg-[#30B130]" />
                        DEVICE RECOVERED
                      </div>
                      <div className="pt-1">
                        <strong>Device:</strong> Core Gateway
                      </div>
                      <div>
                        <strong>Group:</strong> Bank Jateng / KC
                      </div>
                      {includeIp && (
                        <div>
                          <strong>IP Address:</strong> <code>10.10.1.1</code>
                        </div>
                      )}
                      <div>
                        <strong>Latency:</strong> 14.2 ms
                      </div>
                      <div>
                        <strong>Packet Loss:</strong> 0.0%
                      </div>
                      <div>
                        <strong>Downtime Duration:</strong> 12m 30s
                      </div>
                      <div>
                        <strong>Time:</strong> {previewTime}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {canEdit && (
              <div className="flex justify-end pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  onClick={() => void handleSaveGlobal()}
                  loading={savingGlobal}
                >
                  Save Global Settings
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Card 2: Multi-Channel Routing per Group */}
      <div className="card p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#30B130]/10 border border-[#30B130]/20 flex items-center justify-center text-[#30B130] shrink-0">
              <Route className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                Routing Channels (Per-Group Chat Mapping)
              </h2>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
                Route alerts from different device groups to separate Telegram groups or topics.
              </p>
            </div>
          </div>

          {canEdit && (
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={openAddRouteModal}
              className="whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add Channel Route
            </Button>
          )}
        </div>

        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                  <th className="py-3 px-4">Channel Name</th>
                  <th className="py-3 px-4">Target Chat</th>
                  <th className="py-3 px-4">Monitored Groups</th>
                  <th className="py-3 px-4">Status</th>
                  {canEdit && <th className="py-3 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                {loading ? (
                  <tr>
                    <td
                      colSpan={canEdit ? 5 : 4}
                      className="py-10 text-center text-[#425466] dark:text-[#ADBDCC]"
                    >
                      Loading routing channels...
                    </td>
                  </tr>
                ) : routes.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 5 : 4} className="py-10 text-center">
                      <div className="flex flex-col items-center gap-2 text-[#425466] dark:text-[#ADBDCC] max-w-md mx-auto">
                        <Route className="w-7 h-7 opacity-40" />
                        <p className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                          No Telegram routing channels configured yet.
                        </p>
                        <p className="text-xs">
                          Add a channel route to map groups like Bank Jateng / KC and Bank Jateng / KCP to their respective Telegram chats.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  routes.map(route => (
                    <tr
                      key={route.id}
                      className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E] transition-colors"
                    >
                      <td className="py-3.5 px-4 font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                        {route.name}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="px-2 py-0.5 rounded-md bg-[#EFF3F7] dark:bg-[#112B4A] text-xs font-mono tabular-nums text-[#0A2540] dark:text-[#F6F9FC]">
                            {route.chat_id}
                          </code>
                          {route.thread_id != null && (
                            <Badge tone="neutral" size="sm" pill>
                              Topic #{route.thread_id}
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {route.group_scope === 'all' ? (
                          <Badge color="teal" size="sm" pill>
                            All Groups
                          </Badge>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {route.group_paths.map(path => (
                              <Badge key={path} tone="neutral" size="sm" pill>
                                {path}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <Switch
                          aria-label={`Toggle channel ${route.name}`}
                          checked={route.is_active}
                          onCheckedChange={checked => void handleToggleRouteActive(route, checked)}
                          disabled={!canEdit}
                        />
                      </td>
                      {canEdit && (
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleTestRoute(route)}
                              loading={testingRouteId === route.id}
                              disabled={!hasBotToken}
                              title={
                                hasBotToken
                                  ? 'Send Test Message'
                                  : 'Configure Global Bot Token first'
                              }
                              className="!px-2 !min-w-0 text-[#30B130] hover:bg-[#30B130]/10"
                            >
                              <Send className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => openEditRouteModal(route)}
                              title="Edit route"
                              className="!px-2 !min-w-0"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setDeleteTarget(route)}
                              title="Delete route"
                              className="!px-2 !min-w-0 text-[#DF1B41] hover:bg-[#DF1B41]/10"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Add / Edit Channel Route Dialog */}
      <Dialog
        open={routeModalOpen}
        onOpenChange={open => {
          if (!savingRoute && !testingModal) setRouteModalOpen(open)
        }}
      >
        <DialogContent
          title={editingRoute ? 'Edit Channel Route' : 'Add Channel Route'}
          description="Map a Telegram chat or topic to receive alerts for specific device groups or all groups."
          className="max-w-lg"
        >
          <form
            onSubmit={e => {
              e.preventDefault()
              void handleSaveRoute()
            }}
            className="space-y-4"
          >
            <Input
              label="Channel Name"
              value={routeName}
              onChange={e => setRouteName(e.target.value)}
              placeholder="e.g. NOC Bank Jateng KC"
              required
              error={routeErrors.name}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Telegram Chat ID"
                value={routeChatId}
                onChange={e => setRouteChatId(e.target.value)}
                placeholder="e.g. -1001234567890"
                required
                error={routeErrors.chatId}
              />
              <Input
                label="Topic / Thread ID (Optional)"
                type="number"
                min={1}
                value={routeThreadId}
                onChange={e => setRouteThreadId(e.target.value)}
                placeholder="e.g. 42"
                error={routeErrors.threadId}
              />
            </div>

            <Select
              label="Group Scope"
              value={routeScope}
              onValueChange={val => setRouteScope(val as 'all' | 'selected')}
              options={ROUTE_SCOPE_OPTIONS}
            />

            {routeScope === 'selected' && (
              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#4B5563] dark:text-[#D1D5DB]">
                    Monitored Groups ({routeGroupIds.length} selected)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setRouteGroupIds(groups.map(g => g.id))}
                    >
                      Select All
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setRouteGroupIds([])}
                    >
                      Clear
                    </Button>
                  </div>
                </div>

                <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2 pr-1">
                  {groups.map(g => (
                    <div
                      key={g.id}
                      className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] px-2.5 py-2"
                    >
                      <Checkbox
                        label={g.full_path || g.name}
                        checked={routeGroupIds.includes(g.id)}
                        onCheckedChange={checked => toggleRouteGroup(g.id, checked === true)}
                      />
                    </div>
                  ))}
                </div>
                {routeErrors.groups && (
                  <p className="text-xs text-[#DF1B41]">{routeErrors.groups}</p>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3">
              <div>
                <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                  Route Active
                </div>
                <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                  Enable alert delivery to this channel.
                </div>
              </div>
              <Switch
                aria-label="Route Active"
                checked={routeActive}
                onCheckedChange={setRouteActive}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleTestModalRoute()}
                loading={testingModal}
                disabled={!routeChatId.trim() || !hasUsableToken || savingRoute}
              >
                <Send className="w-3.5 h-3.5" />
                Send Test Message
              </Button>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRouteModalOpen(false)}
                  disabled={savingRoute || testingModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingRoute}
                  disabled={testingModal}
                >
                  Save Route
                </Button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Route Confirmation Dialog */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={open => {
          if (!open && !deletingRoute) setDeleteTarget(null)
        }}
      >
        <DialogContent
          title="Delete Channel Route"
          description="Are you sure you want to remove this Telegram routing channel? Alerts will no longer be delivered to this chat."
          className="max-w-md"
        >
          <div className="space-y-4">
            {deleteTarget && (
              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3 text-xs space-y-1">
                <div className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                  {deleteTarget.name}
                </div>
                <div className="font-mono text-[#425466] dark:text-[#ADBDCC]">
                  Chat ID: {deleteTarget.chat_id}
                  {deleteTarget.thread_id != null ? ` · Topic #${deleteTarget.thread_id}` : ''}
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingRoute}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => void handleConfirmDeleteRoute()}
                loading={deletingRoute}
              >
                Delete Route
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
