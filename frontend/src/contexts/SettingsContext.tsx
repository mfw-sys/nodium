import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getSettings, updateSettings } from '../api'
import type { AppSettings } from '../types'

export const DEFAULT_SETTINGS: AppSettings = {
  timezone: 'Asia/Jakarta',
  time_format: '24h',
  toast_ping_alerts: true,
  polling_interval_sec: 15,
  warn_latency_ms: 150,
  flap_retries: 1,
  default_timeout_sec: 5,
  default_packet_size_bytes: 32,
  default_ping_method: 'multiple',
  default_ping_count: 5,
  default_ping_delay_ms: 5,
}

export function parseUtcDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  // SQLite UTC strings look like "2026-11-29 09:06:00" without 'T' or 'Z'
  const sqliteUtcPattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/
  const normalized = sqliteUtcPattern.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed

  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

interface SettingsContextValue {
  settings: AppSettings
  loaded: boolean
  saveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>
  formatDateTime: (value: string | Date | null | undefined) => string
  formatTime: (value: string | Date | null | undefined) => string
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  saveSettings: async () => DEFAULT_SETTINGS,
  formatDateTime: () => '—',
  formatTime: () => '—',
})

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let active = true
    getSettings()
      .then(data => {
        if (active) setSettings(data)
      })
      .catch(() => {
        // Keep defaults if settings fetch fails on startup
      })
      .finally(() => {
        if (active) setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [])

  const saveSettings = useCallback(
    async (partial: Partial<AppSettings>) => {
      const merged: Omit<AppSettings, 'updated_at'> = {
        timezone: partial.timezone ?? settings.timezone,
        time_format: partial.time_format ?? settings.time_format,
        toast_ping_alerts: partial.toast_ping_alerts ?? settings.toast_ping_alerts,
        polling_interval_sec: partial.polling_interval_sec ?? settings.polling_interval_sec,
        warn_latency_ms: partial.warn_latency_ms ?? settings.warn_latency_ms,
        flap_retries: partial.flap_retries ?? settings.flap_retries,
        default_timeout_sec: partial.default_timeout_sec ?? settings.default_timeout_sec,
        default_packet_size_bytes:
          partial.default_packet_size_bytes ?? settings.default_packet_size_bytes,
        default_ping_method: partial.default_ping_method ?? settings.default_ping_method,
        default_ping_count: partial.default_ping_count ?? settings.default_ping_count,
        default_ping_delay_ms: partial.default_ping_delay_ms ?? settings.default_ping_delay_ms,
      }
      const saved = await updateSettings(merged)
      setSettings(saved)
      return saved
    },
    [settings],
  )

  const formatDateTime = useCallback(
    (value: string | Date | null | undefined) => {
      const date = value instanceof Date ? value : parseUtcDate(value)
      if (!date) return '—'
      try {
        return new Intl.DateTimeFormat('en-US', {
          timeZone: settings.timezone,
          hour12: settings.time_format === '12h',
          year: 'numeric',
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(date)
      } catch {
        return date.toLocaleString()
      }
    },
    [settings.timezone, settings.time_format],
  )

  const formatTime = useCallback(
    (value: string | Date | null | undefined) => {
      const date = value instanceof Date ? value : parseUtcDate(value)
      if (!date) return '—'
      try {
        return new Intl.DateTimeFormat('en-US', {
          timeZone: settings.timezone,
          hour12: settings.time_format === '12h',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(date)
      } catch {
        return date.toLocaleTimeString()
      }
    },
    [settings.timezone, settings.time_format],
  )

  const ctxValue = useMemo(
    () => ({ settings, loaded, saveSettings, formatDateTime, formatTime }),
    [settings, loaded, saveSettings, formatDateTime, formatTime],
  )

  return <SettingsContext.Provider value={ctxValue}>{children}</SettingsContext.Provider>
}

export const useSettings = () => useContext(SettingsContext)
