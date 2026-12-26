import { useCallback, useEffect, useState } from 'react'
import { Radar, RefreshCw, Save } from 'lucide-react'
import { Button, Input, Switch } from './arc'
import { useToast } from './ToastProvider'
import {
  getSnmpAutoDiscoverySettings,
  runGlobalSnmpAutoDiscovery,
  updateSnmpAutoDiscoverySettings,
} from '../api'
import { useAuth } from '../contexts/AuthContext'
import type { SnmpAutoDiscoverySettings } from '../types'

const DEFAULT_SETTINGS: SnmpAutoDiscoverySettings = {
  enabled: true,
  interval_min: 5,
  only_physical: true,
  exclude_regex: '^(lo|loopback|null|dummy|sit|tun|tap|docker|veth|br-|virbr|ssl\\.|npu|ha-mgmt|<pppoe)',
  auto_map_chassis: true,
  notify_telegram: false,
  default_poll_sec: 60,
}

export default function SnmpAutoDiscoverySettingsSection() {
  const { hasPermission } = useAuth()
  const { showToast } = useToast()
  const canEditSettings = hasPermission('settings.edit')

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [runningScan, setRunningScan] = useState(false)

  const [enabled, setEnabled] = useState(DEFAULT_SETTINGS.enabled)
  const [intervalMin, setIntervalMin] = useState(String(DEFAULT_SETTINGS.interval_min))
  const [defaultPollSec, setDefaultPollSec] = useState(String(DEFAULT_SETTINGS.default_poll_sec))
  const [autoMapChassis, setAutoMapChassis] = useState(DEFAULT_SETTINGS.auto_map_chassis)
  const [onlyPhysical, setOnlyPhysical] = useState(DEFAULT_SETTINGS.only_physical)
  const [notifyTelegram, setNotifyTelegram] = useState(DEFAULT_SETTINGS.notify_telegram)
  const [excludeRegex, setExcludeRegex] = useState(DEFAULT_SETTINGS.exclude_regex)
  const [errors, setErrors] = useState<{ interval?: string; poll?: string; regex?: string }>({})

  const loadSettings = useCallback(async () => {
    setLoading(true)
    try {
      const data = await getSnmpAutoDiscoverySettings()
      setEnabled(data.enabled)
      setIntervalMin(String(data.interval_min))
      setDefaultPollSec(String(data.default_poll_sec))
      setAutoMapChassis(data.auto_map_chassis)
      setOnlyPhysical(data.only_physical)
      setNotifyTelegram(data.notify_telegram)
      setExcludeRegex(data.exclude_regex)
    } catch (err) {
      showToast('Failed to load discovery settings', 'error', err instanceof Error ? err.message : undefined)
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const handleSave = async () => {
    if (!canEditSettings) return
    const nextErrs: { interval?: string; poll?: string; regex?: string } = {}
    const parsedInterval = Number(intervalMin)
    const parsedPoll = Number(defaultPollSec)

    if (!Number.isInteger(parsedInterval) || parsedInterval < 1 || parsedInterval > 1440) {
      nextErrs.interval = 'Must be an integer between 1 and 1440 minutes.'
    }
    if (!Number.isInteger(parsedPoll) || parsedPoll < 10 || parsedPoll > 3600) {
      nextErrs.poll = 'Must be an integer between 10 and 3600 seconds.'
    }
    const trimmedRegex = excludeRegex.trim()
    if (trimmedRegex) {
      try {
        new RegExp(trimmedRegex, 'i')
      } catch (e) {
        nextErrs.regex = e instanceof Error ? e.message : 'Invalid regular expression.'
      }
    }

    setErrors(nextErrs)
    if (Object.keys(nextErrs).length > 0) return

    setSaving(true)
    try {
      const saved = await updateSnmpAutoDiscoverySettings({
        enabled,
        interval_min: parsedInterval,
        only_physical: onlyPhysical,
        exclude_regex: trimmedRegex,
        auto_map_chassis: autoMapChassis,
        notify_telegram: notifyTelegram,
        default_poll_sec: parsedPoll,
      })
      setEnabled(saved.enabled)
      setIntervalMin(String(saved.interval_min))
      setDefaultPollSec(String(saved.default_poll_sec))
      setAutoMapChassis(saved.auto_map_chassis)
      setOnlyPhysical(saved.only_physical)
      setNotifyTelegram(saved.notify_telegram)
      setExcludeRegex(saved.exclude_regex)
      showToast('Discovery Settings Saved', 'success', 'SNMP interface auto-discovery configuration updated.')
    } catch (err) {
      showToast('Save Failed', 'error', err instanceof Error ? err.message : 'Failed to update discovery settings')
    } finally {
      setSaving(false)
    }
  }

  const handleRunGlobalScan = async () => {
    if (!canEditSettings || !enabled) return
    setRunningScan(true)
    try {
      const res = await runGlobalSnmpAutoDiscovery()
      showToast(
        'Global Discovery Started',
        'neutral',
        `Scanning ${res.eligible_devices} eligible SNMP device(s) in the background.`,
      )
    } catch (err) {
      showToast('Global Scan Failed', 'error', err instanceof Error ? err.message : 'Unable to start global scan')
    } finally {
      setRunningScan(false)
    }
  }

  return (
    <div className="card p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#635BFF]/10 text-[#635BFF] flex items-center justify-center shrink-0 mt-0.5">
            <Radar className="w-4 h-4" />
          </div>
          <div>
            <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
              SNMP Interface Auto-Discovery
            </h2>
            <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
              Automatically detect newly UP network interfaces, create SNMP Traffic sensors, and map them to Front Panel ports.
            </p>
          </div>
        </div>

        <Switch
          label="Enabled"
          checked={enabled}
          onCheckedChange={setEnabled}
          disabled={!canEditSettings || loading}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
        <Input
          label="Scan Interval (Minutes)"
          type="number"
          min={1}
          max={1440}
          value={intervalMin}
          onChange={e => setIntervalMin(e.target.value)}
          error={errors.interval}
          disabled={!canEditSettings || loading}
          description="Background IF-MIB scan interval per device (1–1440 min)."
        />
        <Input
          label="Default Poll Interval (Seconds)"
          type="number"
          min={10}
          max={3600}
          value={defaultPollSec}
          onChange={e => setDefaultPollSec(e.target.value)}
          error={errors.poll}
          disabled={!canEditSettings || loading}
          description="Polling interval for newly created SNMP Traffic sensors (10–3600s)."
        />
      </div>

      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-4 py-3">
          <div>
            <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
              Auto-Map to Front Panel &amp; Rack View
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
              Automatically links discovered UP interfaces to matching unassigned chassis ports.
            </div>
          </div>
          <Switch
            checked={autoMapChassis}
            onCheckedChange={setAutoMapChassis}
            disabled={!canEditSettings || loading}
          />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-4 py-3">
          <div>
            <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
              Physical &amp; Main Interfaces Only
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
              Focus on Ethernet, Fiber, Wireless, and LAG ports; skips loopback and virtual interfaces.
            </div>
          </div>
          <Switch
            checked={onlyPhysical}
            onCheckedChange={setOnlyPhysical}
            disabled={!canEditSettings || loading}
          />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 px-4 py-3">
          <div>
            <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
              Notify via Telegram on Discovery
            </div>
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
              Send an informational alert to matching Telegram routing channels when new UP interfaces are added.
            </div>
          </div>
          <Switch
            checked={notifyTelegram}
            onCheckedChange={setNotifyTelegram}
            disabled={!canEditSettings || loading}
          />
        </div>
      </div>

      <div>
        <Input
          label="Exclude Interface Pattern (Regex)"
          value={excludeRegex}
          onChange={e => setExcludeRegex(e.target.value)}
          error={errors.regex}
          disabled={!canEditSettings || loading}
          className="font-mono text-xs"
          description="Case-insensitive regex matched against ifName / ifDescr. e.g. ^(lo|loopback|null|docker|veth)"
        />
      </div>

      {canEditSettings && (
        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
          <Button
            variant="secondary"
            onClick={handleRunGlobalScan}
            disabled={!enabled || runningScan || loading}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningScan ? 'animate-spin' : ''}`} />
            Run Global Scan Now
          </Button>
          <Button
            variant="primary"
            onClick={handleSave}
            disabled={saving || loading}
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Discovery Settings'}
          </Button>
        </div>
      )}
    </div>
  )
}
