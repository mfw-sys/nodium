import type {
  ActiveSessionItem,
  AppSettings,
  AuditLogListResponse,
  AuthIdentifyResponse,
  AuthLookupResponse,
  AuthUser,
  AuthVerifySetupTokenResponse,
  BrandingConfig,
  ChassisConfig,
  CustomTableChannelInput,
  CustomTableChannelsHistoryResponse,
  CustomTableSensorDetail,
  CustomWidgetItem,
  DashboardSummary,
  DbStatsResponse,
  Device,
  DeviceChassisResponse,
  DeviceHistoryResponse,
  DeviceSnmpConfigResponse,
  DeviceVlansResponse,
  DeviceTelemetryResponse,
  DeviceRoutingVpnResponse,
  OpticalHistoryResponse,
  PortLink,
  PortLinkCreate,
  RoutingVpnSummaryResponse,
  TopologyDiscoverResponse,
  TopologyEventLogsResponse,
  TopologyEventType,
  TopologyMapPayload,
  ExportBackupPayload,
  Group,
  GroupSnmpConfigResponse,
  HistoryRange,
  ImportBackupMode,
  ImportBackupResponse,
  IncidentItem,
  IncidentListResponse,
  IncidentNoteUpdatePayload,
  IncidentRange,
  MapDevicesResponse,
  PublicStatusResponse,
  PurgeLogsRequest,
  PurgeLogsResponse,
  RackViewResponse,
  RetentionResponse,
  RevokeOtherSessionsResponse,
  RevokeSessionResponse,
  Role,
  ServerHealthResponse,
  SnmpAutoDiscoverNowResponse,
  SnmpAutoDiscoverySettings,
  SnmpConfigPayload,
  SnmpTableTemplate,
  SnmpTableWalkResult,
  SnmpDiscoverInterfacesResponse,
  SnmpDiscoverTableResponse,
  SnmpHistoryResponse,
  SnmpInspectTableResponse,
  SnmpSensor,
  SnmpSensorCreateItem,
  SnmpSensorsWithMeta,
  SnmpTestResponse,
  StatusLinkItem,
  StatusLinkListResponse,
  TelegramRoute,
  TelegramRoutePayload,
  TelegramSettings,
  TelegramSettingsUpdatePayload,
  TelegramTestPayload,
  TelegramTestResponse,
  WidgetCategory,
  WidgetChartType,
  WidgetConfig,
  WidgetMetricCatalog,
  WidgetResolvedData,
  WidgetScope,
  WidgetTimeRange,
  WidgetWidthSpan,
  VacuumResponse,
  NotificationChannel,
  NotificationChannelPayload,
  NotificationChannelsListResponse,
  NotificationChannelType,
  NotificationLogsResponse,
  NotificationTestResult,
  PermissionsCatalogResponse,
  SyntheticMonitor,
  SyntheticMonitorHistoryResponse,
  SyntheticMonitorPayload,
  MtrDiagnosticTrace,
  MtrDiagnosticsListResponse,
  InAppNotificationsResponse,
} from './types'

const BASE = '/api'

export const API_STATUS_EVENT = 'pinger:api-status'
export const AUTH_EXPIRED_EVENT = 'pinger:auth-expired'

function notifyApiStatus(online: boolean) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<boolean>(API_STATUS_EVENT, { detail: online }))
  }
}

let inflightHealthCheck: Promise<boolean> | null = null

export async function verifyServerReachability(timeoutMs = 5000): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    notifyApiStatus(false)
    return false
  }
  if (inflightHealthCheck) {
    return inflightHealthCheck
  }

  inflightHealthCheck = (async () => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(`${BASE}/health`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
      })
      window.clearTimeout(timer)
      const ok = res.ok
      notifyApiStatus(ok)
      return ok
    } catch {
      window.clearTimeout(timer)
      notifyApiStatus(false)
      return false
    } finally {
      inflightHealthCheck = null
    }
  })()

  return inflightHealthCheck
}

export function notifyAuthExpired() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT))
  }
}

async function req<T>(path: string, options?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(BASE + path, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      ...options,
    })
  } catch (err) {
    void verifyServerReachability(5000)
    throw err
  }

  const isOfflineSnapshot = res.headers.get('X-Offline-Snapshot') === '1'
  if (isOfflineSnapshot) {
    notifyApiStatus(false)
  } else if (res.status === 502 || res.status === 503 || res.status === 504) {
    void verifyServerReachability(5000)
  } else {
    notifyApiStatus(true)
  }

  if (res.status === 401 && !path.startsWith('/auth/')) {
    notifyAuthExpired()
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    const msg = err.error || err.detail || res.statusText
    throw new Error(`${msg} (HTTP ${res.status})`)
  }
  if (res.status === 204) return undefined as T
  if (!isOfflineSnapshot && (!options?.method || options.method.toUpperCase() === 'GET')) {
    try {
      localStorage.setItem('pinger_last_snapshot_at', new Date().toISOString())
    } catch {
      // Ignore storage quota errors
    }
  }
  return res.json()
}

// Dashboard
export const getDashboardSummary = (params?: {
  group_id?: number
  q?: string
  start_date?: string
  end_date?: string
  backgroundPoll?: boolean
}) => {
  const sp = new URLSearchParams()
  if (params?.group_id) sp.set('group_id', String(params.group_id))
  if (params?.q) sp.set('q', params.q)
  if (params?.start_date) sp.set('start_date', params.start_date)
  if (params?.end_date) sp.set('end_date', params.end_date)
  const qs = sp.toString() ? '?' + sp.toString() : ''
  return req<DashboardSummary>(`/dashboard/summary${qs}`, {
    headers: params?.backgroundPoll ? { 'X-Background-Poll': '1' } : undefined,
  })
}

// Groups
export const getGroups = () => req<Group[]>('/groups')
export const createGroup = (name: string, parent_id?: number | null) =>
  req<{ id: number; name: string; parent_id: number | null }>('/groups', {
    method: 'POST',
    body: JSON.stringify({ name, parent_id: parent_id ?? null }),
  })
export const updateGroup = (
  id: number,
  body: { name?: string; parent_id?: number | null },
) =>
  req<{ id: number; name: string; parent_id: number | null }>(`/groups/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
export const deleteGroup = (id: number) =>
  req<void>(`/groups/${id}`, { method: 'DELETE' })

// Devices
export const getDevices = (params?: { group_id?: number; q?: string }) => {
  const sp = new URLSearchParams()
  if (params?.group_id) sp.set('group_id', String(params.group_id))
  if (params?.q) sp.set('q', params.q)
  const qs = sp.toString() ? '?' + sp.toString() : ''
  return req<Device[]>(`/devices${qs}`)
}

export const createDevice = (body: {
  group_id?: number | null
  name: string
  ip_address: string
  gateway_ip?: string
  timeout_sec: number
  packet_size_bytes: number
  ping_method: string
  ping_count: number
  ping_delay_ms: number
  notes: string
  latitude?: number | null
  longitude?: number | null
}) => req<{ id: number }>('/devices', { method: 'POST', body: JSON.stringify(body) })

export const updateDevice = (id: number, body: Partial<Device>) =>
  req<{ id: number }>(`/devices/${id}`, { method: 'PUT', body: JSON.stringify(body) })

export const toggleDevice = (id: number) =>
  req<{ id: number; is_active: boolean }>(`/devices/${id}/toggle`, { method: 'PATCH' })

export const deleteDevice = (id: number) =>
  req<void>(`/devices/${id}`, { method: 'DELETE' })

export const pingDevice = (id: number) =>
  req<{ status: string }>(`/devices/${id}/ping`, { method: 'POST' })

export const pingAll = () => req<{ status: string }>('/ping/all', { method: 'POST' })

export const getDeviceHistory = (
  id: number,
  params?: { range?: HistoryRange; start_date?: string; end_date?: string; limit?: number },
  signal?: AbortSignal,
) => {
  const sp = new URLSearchParams()
  if (params?.range) sp.set('range', params.range)
  if (params?.start_date) sp.set('start_date', params.start_date)
  if (params?.end_date) sp.set('end_date', params.end_date)
  if (params?.limit) sp.set('limit', String(params.limit))
  const qs = sp.toString() ? '?' + sp.toString() : ''
  return req<DeviceHistoryResponse>(`/devices/${id}/history${qs}`, signal ? { signal } : undefined)
}

export const getDevicePingHistory = (
  id: number,
  params?: {
    page?: number
    page_size?: number
    date?: string
    date_from?: string
    date_to?: string
    tz_offset_min?: number
    status?: string
  },
  signal?: AbortSignal,
) => {
  const sp = new URLSearchParams()
  if (params?.page !== undefined) sp.set('page', String(params.page))
  if (params?.page_size !== undefined) sp.set('page_size', String(params.page_size))
  if (params?.date) sp.set('date', params.date)
  if (params?.date_from) sp.set('date_from', params.date_from)
  if (params?.date_to) sp.set('date_to', params.date_to)
  if (params?.tz_offset_min !== undefined) sp.set('tz_offset_min', String(params.tz_offset_min))
  if (params?.status) sp.set('status', params.status)
  const qs = sp.toString() ? '?' + sp.toString() : ''
  return req<import('./types').PingHistoryPageResponse>(
    `/devices/${id}/ping-history${qs}`,
    signal ? { signal } : undefined,
  )
}

// Data Export / Import
export const exportData = () => req<ExportBackupPayload>('/data/export')

export const importData = (mode: ImportBackupMode, data: ExportBackupPayload) =>
  req<ImportBackupResponse>('/data/import', {
    method: 'POST',
    body: JSON.stringify({ mode, data }),
  })

// Settings
export const getSettings = () => req<AppSettings>('/settings')
export const updateSettings = (body: Omit<AppSettings, 'updated_at'>) =>
  req<AppSettings>('/settings', {
    method: 'PUT',
    body: JSON.stringify(body),
  })

// Auth
export const authIdentify = (username: string) =>
  req<AuthIdentifyResponse>('/auth/identify', {
    method: 'POST',
    body: JSON.stringify({ username }),
  })

export const authVerifySetupToken = (username: string, setupToken?: string) =>
  req<AuthVerifySetupTokenResponse>('/auth/verify-setup-token', {
    method: 'POST',
    body: JSON.stringify(setupToken ? { username, setup_token: setupToken } : { username }),
  })

export const authLookup = (username: string, setupToken?: string) =>
  req<AuthLookupResponse>('/auth/lookup', {
    method: 'POST',
    body: JSON.stringify(setupToken ? { username, setup_token: setupToken } : { username }),
  })

export const authVerifyTotp = (username: string, code: string, setupToken?: string) =>
  req<AuthUser>('/auth/verify-totp', {
    method: 'POST',
    body: JSON.stringify(setupToken ? { username, code, setup_token: setupToken } : { username, code }),
  })

export const authVerifyPassword = (payload: {
  username: string
  password?: string
  setup_token?: string
  new_password?: string
  confirm_password?: string
}) =>
  req<AuthUser>('/auth/verify-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  })

export const authMe = (options?: { backgroundPoll?: boolean }) =>
  req<AuthUser>('/auth/me', {
    headers: options?.backgroundPoll ? { 'X-Background-Poll': '1' } : undefined,
  })

export const authLogout = () =>
  req<{ status: string }>('/auth/logout', { method: 'POST' })

// User Management
export const getUsers = () => req<AuthUser[]>('/users')

export const createUser = (body: {
  username: string
  is_active: boolean
  allowed_groups?: string[] | null
}) =>
  req<AuthUser>('/users', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateUserAllowedGroups = (userId: number, allowedGroups: string[] | null) =>
  req<AuthUser>(`/users/${userId}/allowed-groups`, {
    method: 'PATCH',
    body: JSON.stringify({ allowed_groups: allowedGroups }),
  })

export const toggleUser = (id: number) =>
  req<{ id: number; is_active: boolean }>(`/users/${id}/toggle`, { method: 'PATCH' })

export const resetUserTotp = (id: number) =>
  req<AuthUser>(`/users/${id}/reset-totp`, { method: 'POST' })

export const deleteUser = (id: number) =>
  req<void>(`/users/${id}`, { method: 'DELETE' })

// Roles & Permissions (RBAC)
export const getPermissionsCatalog = () =>
  req<PermissionsCatalogResponse>('/roles/permissions-catalog')

export const getRoles = () => req<Role[]>('/roles')

export const getRole = (id: number) => req<Role>(`/roles/${id}`)

export const createRole = (body: {
  name: string
  description?: string
  permissions: string[]
  allowed_status_groups?: (number | '*')[]
  allowed_groups?: string[]
}) =>
  req<Role>('/roles', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const cloneRole = (id: number) =>
  req<Role>(`/roles/${id}/clone`, { method: 'POST' })

export const updateRole = (
  id: number,
  body: {
    name: string
    description?: string
    permissions: string[]
    allowed_status_groups?: (number | '*')[]
    allowed_groups?: string[]
  }
) =>
  req<Role>(`/roles/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteRole = (id: number) =>
  req<void>(`/roles/${id}`, { method: 'DELETE' })

export const assignRole = (userId: number, roleId: number) =>
  req<AuthUser>(`/users/${userId}/role`, {
    method: 'PATCH',
    body: JSON.stringify({ role_id: roleId }),
  })

// Admin Server Health (Super Admin only)
export const getServerHealth = (options?: { backgroundPoll?: boolean; signal?: AbortSignal }) =>
  req<ServerHealthResponse>('/admin/server-health', {
    signal: options?.signal,
    headers: options?.backgroundPoll ? { 'X-Background-Poll': '1' } : undefined,
  })

// Admin System & Database Maintenance (Super Admin only)
export const getDbStats = () => req<DbStatsResponse>('/admin/db/stats')

export const downloadDbBackup = async (): Promise<string> => {
  const res = await fetch(BASE + '/admin/db/backup', {
    credentials: 'include',
  })
  if (res.status === 401) {
    notifyAuthExpired()
    throw new Error('Session expired')
  }
  if (!res.ok) {
    let msg = `Backup failed (HTTP ${res.status})`
    try {
      const errBody = await res.json()
      msg = errBody.error || errBody.detail || msg
    } catch {
      // ignore non-json error
    }
    throw new Error(msg)
  }
  const cd = res.headers.get('Content-Disposition') || ''
  const match = cd.match(/filename="?([^"]+)"?/)
  const filename = match ? match[1] : `nodium-backup-${new Date().toISOString().slice(0, 10)}.db`
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  return filename
}

export const purgeDbLogs = (body: PurgeLogsRequest) =>
  req<PurgeLogsResponse>('/admin/db/purge-logs', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const runDbVacuum = () =>
  req<VacuumResponse>('/admin/db/vacuum', { method: 'POST' })

export const updateDbRetention = (retentionDays: number) =>
  req<RetentionResponse>('/admin/db/retention', {
    method: 'PUT',
    body: JSON.stringify({ retention_days: retentionDays }),
  })

// Admin Audit Log & Active Session Manager (Super Admin only)
export const getAuditLogs = (params?: {
  q?: string
  category?: string
  actor?: string
  page?: number
  page_size?: number
}) => {
  const qs = new URLSearchParams()
  if (params?.q && params.q.trim()) qs.set('q', params.q.trim())
  if (params?.category && params.category !== 'all') qs.set('category', params.category)
  if (params?.actor && params.actor !== 'all') qs.set('actor', params.actor)
  if (params?.page) qs.set('page', String(params.page))
  if (params?.page_size) qs.set('page_size', String(params.page_size))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return req<AuditLogListResponse>(`/admin/audit-logs${suffix}`)
}

export const getActiveSessions = () =>
  req<ActiveSessionItem[]>('/admin/sessions')

export const revokeSession = (sessionId: number) =>
  req<RevokeSessionResponse>(`/admin/sessions/${sessionId}`, {
    method: 'DELETE',
  })

export const revokeOtherSessions = () =>
  req<RevokeOtherSessionsResponse>('/admin/sessions/revoke-others', {
    method: 'POST',
  })

// Shareable Status Links (Authenticated + Per-Group RBAC)
export const getStatusLinks = () =>
  req<StatusLinkListResponse>('/status-links')

export const createStatusLink = (body: {
  group_id: number
  title?: string | null
  show_ip_address?: boolean
  show_map?: boolean
  show_snmp?: boolean
  show_topology_map?: boolean
  topology_group_filter?: string
  topology_wallboard_default?: boolean
  show_widgets?: boolean
  widgets_wallboard_default?: boolean
  synthetic_monitor_ids?: number[]
  expires_at?: string | null
}) =>
  req<StatusLinkItem>('/status-links', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateStatusLink = (
  id: number,
  body: {
    title?: string | null
    is_active?: boolean
    show_ip_address?: boolean
    show_map?: boolean
    show_snmp?: boolean
    show_topology_map?: boolean
    topology_group_filter?: string
    topology_wallboard_default?: boolean
    show_widgets?: boolean
    widgets_wallboard_default?: boolean
    synthetic_monitor_ids?: number[]
    expires_at?: string | null
  }
) =>
  req<StatusLinkItem>(`/status-links/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })

// Realtime Map Monitoring
export const getMapDevices = () => req<MapDevicesResponse>('/maps/devices')

// Telegram Webhook Notifications
export const getTelegramSettings = () => req<TelegramSettings>('/settings/telegram')

export const updateTelegramSettings = (body: TelegramSettingsUpdatePayload) =>
  req<TelegramSettings>('/settings/telegram', {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const createTelegramRoute = (body: TelegramRoutePayload) =>
  req<TelegramRoute>('/settings/telegram/routes', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateTelegramRoute = (id: number, body: Partial<TelegramRoutePayload>) =>
  req<TelegramRoute>(`/settings/telegram/routes/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteTelegramRoute = (id: number) =>
  req<void>(`/settings/telegram/routes/${id}`, {
    method: 'DELETE',
  })

export const testTelegramSettings = (body: TelegramTestPayload) =>
  req<TelegramTestResponse>('/settings/telegram/test', {
    method: 'POST',
    body: JSON.stringify(body),
  })

// Incident & Downtime Log
export const getIncidents = (params?: {
  page?: number
  page_size?: number
  status?: 'all' | 'ongoing' | 'resolved'
  range?: IncidentRange
  group_id?: number | null
  device_id?: number | null
  search?: string
  sort_by?: 'started_at' | 'duration_sec'
  sort_dir?: 'desc' | 'asc'
}) => {
  const sp = new URLSearchParams()
  if (params?.page) sp.set('page', String(params.page))
  if (params?.page_size) sp.set('page_size', String(params.page_size))
  if (params?.status) sp.set('status', params.status)
  if (params?.range) sp.set('range', params.range)
  if (params?.group_id != null) sp.set('group_id', String(params.group_id))
  if (params?.device_id != null) sp.set('device_id', String(params.device_id))
  if (params?.search) sp.set('search', params.search)
  if (params?.sort_by) sp.set('sort_by', params.sort_by)
  if (params?.sort_dir) sp.set('sort_dir', params.sort_dir)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return req<IncidentListResponse>(`/incidents${qs}`)
}

export const updateIncidentNote = (id: number, body: IncidentNoteUpdatePayload) =>
  req<IncidentItem>(`/incidents/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })

export const getIncidentsExportUrl = (params?: {
  status?: 'all' | 'ongoing' | 'resolved'
  range?: IncidentRange
  group_id?: number | null
  device_id?: number | null
  search?: string
  sort_by?: 'started_at' | 'duration_sec'
  sort_dir?: 'desc' | 'asc'
}) => {
  const sp = new URLSearchParams()
  if (params?.status) sp.set('status', params.status)
  if (params?.range) sp.set('range', params.range)
  if (params?.group_id != null) sp.set('group_id', String(params.group_id))
  if (params?.device_id != null) sp.set('device_id', String(params.device_id))
  if (params?.search) sp.set('search', params.search)
  if (params?.sort_by) sp.set('sort_by', params.sort_by)
  if (params?.sort_dir) sp.set('sort_dir', params.sort_dir)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return `${BASE}/incidents/export${qs}`
}

export const rotateStatusLinkToken = (id: number) =>
  req<StatusLinkItem>(`/status-links/${id}/rotate-token`, {
    method: 'POST',
  })

export const deleteStatusLink = (id: number) =>
  req<void>(`/status-links/${id}`, {
    method: 'DELETE',
  })

// Public Read-Only Status Page (No auth cookie required)
export const getPublicStatusPage = async (token: string, signal?: AbortSignal): Promise<PublicStatusResponse> => {
  const res = await fetch(`${BASE}/public/status/${encodeURIComponent(token)}`, {
    signal,
    cache: 'no-store',
  })
  if (!res.ok) {
    let msg = res.status === 404 ? 'Status page not found or expired' : `HTTP ${res.status}`
    try {
      const errBody = await res.json()
      msg = errBody.detail || errBody.error || msg
    } catch {
      // ignore non-json error
    }
    const err = new Error(msg) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return res.json()
}





// SNMP Monitoring
export const getGroupSnmpConfig = (groupId: number) =>
  req<GroupSnmpConfigResponse>(`/groups/${groupId}/snmp-config`)

export const updateGroupSnmpConfig = (groupId: number, body: SnmpConfigPayload) =>
  req<GroupSnmpConfigResponse>(`/groups/${groupId}/snmp-config`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const getDeviceSnmpConfig = (deviceId: number) =>
  req<DeviceSnmpConfigResponse>(`/devices/${deviceId}/snmp-config`)

export const updateDeviceSnmpConfig = (
  deviceId: number,
  body: { snmp_inherit: boolean; config?: SnmpConfigPayload | null },
) =>
  req<DeviceSnmpConfigResponse>(`/devices/${deviceId}/snmp-config`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const testDeviceSnmp = (
  deviceId: number,
  body?: { snmp_inherit?: boolean; config?: SnmpConfigPayload | null },
) =>
  req<SnmpTestResponse>(`/devices/${deviceId}/snmp/test`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  })

export const discoverDeviceSnmpInterfaces = (deviceId: number) =>
  req<SnmpDiscoverInterfacesResponse>(`/devices/${deviceId}/snmp/discover-interfaces`, {
    method: 'POST',
  })

export const inspectDeviceSnmpTable = (deviceId: number, table_oid: string) =>
  req<SnmpInspectTableResponse>(`/devices/${deviceId}/snmp/inspect-table`, {
    method: 'POST',
    body: JSON.stringify({ table_oid }),
  })

export const discoverDeviceSnmpTable = (
  deviceId: number,
  body: {
    table_oid: string
    identification_column: string
    channel_columns: { key: string; name: string; column_oid: string }[]
  },
) =>
  req<SnmpDiscoverTableResponse>(`/devices/${deviceId}/snmp/discover-table`, {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const getDeviceSnmpSensors = (deviceId: number) =>
  req<SnmpSensor[]>(`/devices/${deviceId}/snmp/sensors`)

export const getDeviceSnmpSensorsWithMeta = (deviceId: number) =>
  req<SnmpSensorsWithMeta>(`/devices/${deviceId}/snmp/sensors?include_meta=true`)

export const createDeviceSnmpSensors = (deviceId: number, sensors: SnmpSensorCreateItem[]) =>
  req<SnmpSensor[]>(`/devices/${deviceId}/snmp/sensors`, {
    method: 'POST',
    body: JSON.stringify({ sensors }),
  })

export const updateSnmpSensor = (
  sensorId: number,
  body: {
    name?: string
    poll_interval_sec?: number
    is_active?: boolean
    config?: Record<string, unknown>
    thresholds?: Record<string, unknown>
  },
) =>
  req<SnmpSensor>(`/snmp/sensors/${sensorId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteSnmpSensor = (sensorId: number, ignoreInAutoDiscovery = true) =>
  req<void>(`/snmp/sensors/${sensorId}?ignore_in_auto_discovery=${ignoreInAutoDiscovery ? 'true' : 'false'}`, {
    method: 'DELETE',
  })

export const pollSnmpSensorNow = (sensorId: number) =>
  req<Record<string, unknown>>(`/snmp/sensors/${sensorId}/poll-now`, { method: 'POST' })

export const getSnmpSensorHistory = (sensorId: number, range: HistoryRange) =>
  req<SnmpHistoryResponse>(`/snmp/sensors/${sensorId}/history?range=${range}`)


// Hardware Front-Panel & Virtual Rack View
export const getDeviceChassis = (deviceId: number) =>
  req<DeviceChassisResponse>(`/devices/${deviceId}/chassis`)

export const updateDeviceChassis = (deviceId: number, chassis_config: ChassisConfig | null) =>
  req<DeviceChassisResponse>(`/devices/${deviceId}/chassis`, {
    method: 'PUT',
    body: JSON.stringify({ chassis_config }),
  })

export const getRackView = (params?: {
  group_id?: number | null
  vendor?: string
  search?: string
  backgroundPoll?: boolean
}) => {
  const qs = new URLSearchParams()
  if (params?.group_id != null && params.group_id > 0) qs.set('group_id', String(params.group_id))
  if (params?.vendor && params.vendor !== 'all') qs.set('vendor', params.vendor)
  if (params?.search && params.search.trim()) qs.set('search', params.search.trim())
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return req<RackViewResponse>(`/rack-view${suffix}`, {
    headers: params?.backgroundPoll ? { 'X-Background-Poll': '1' } : undefined,
  })
}

// SNMP Auto-Discovery
export const getSnmpAutoDiscoverySettings = () =>
  req<SnmpAutoDiscoverySettings>('/settings/snmp-auto-discovery')

export const updateSnmpAutoDiscoverySettings = (body: SnmpAutoDiscoverySettings) =>
  req<SnmpAutoDiscoverySettings>('/settings/snmp-auto-discovery', {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const runGlobalSnmpAutoDiscovery = () =>
  req<{ status: string; eligible_devices: number }>('/settings/snmp-auto-discovery/run-now', {
    method: 'POST',
  })

export const updateDeviceSnmpAutoDiscovery = (
  deviceId: number,
  body: { snmp_auto_discovery?: boolean; clear_ignored?: boolean },
) =>
  req<{
    device_id: number
    snmp_auto_discovery: boolean
    snmp_last_discovery_at: string | null
    snmp_ignored_count: number
  }>(`/devices/${deviceId}/snmp-auto-discovery`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })

export const triggerDeviceSnmpAutoDiscoverNow = (deviceId: number) =>
  req<SnmpAutoDiscoverNowResponse>(`/devices/${deviceId}/snmp/auto-discover-now`, {
    method: 'POST',
  })

// Multi-Vendor SNMP VLAN Discovery
export const getDeviceVlans = (deviceId: number) =>
  req<DeviceVlansResponse>(`/devices/${deviceId}/vlans`)

export const scanDeviceVlans = (deviceId: number) =>
  req<DeviceVlansResponse>(`/devices/${deviceId}/vlans/scan`, {
    method: 'POST',
  })

export const monitorVlanTraffic = (deviceId: number, vlanIfIndex: number) =>
  req<SnmpSensor>(`/devices/${deviceId}/vlans/${vlanIfIndex}/monitor-traffic`, {
    method: 'POST',
  })

// L2/L3 Topology & Patch Cable Matrix
export const getTopologyLinks = () => req<PortLink[]>('/topology/links')

export const createTopologyLink = (body: PortLinkCreate) =>
  req<PortLink>('/topology/links', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const deleteTopologyLink = (linkId: number) =>
  req<void>(`/topology/links/${linkId}`, {
    method: 'DELETE',
  })

export const discoverTopologyNeighbors = (deviceIds?: number[], autoApprove = false) =>
  req<TopologyDiscoverResponse>('/topology/discover', {
    method: 'POST',
    body: JSON.stringify({ device_ids: deviceIds ?? null, auto_approve: autoApprove }),
  })

// Optical DDM & Hardware Telemetry
export const getDeviceTelemetry = (deviceId: number) =>
  req<DeviceTelemetryResponse>(`/devices/${deviceId}/telemetry`)

export const getOpticalPortHistory = (deviceId: number, portKey: string, range = '24h') =>
  req<OpticalHistoryResponse>(
    `/devices/${deviceId}/optical/${encodeURIComponent(portKey)}/history?range=${encodeURIComponent(range)}`,
  )

// BGP & IPSec VPN Monitor
export const getDeviceRoutingVpn = (deviceId: number) =>
  req<DeviceRoutingVpnResponse>(`/devices/${deviceId}/routing-vpn`)

export const getNetworkRoutingVpnSummary = () =>
  req<RoutingVpnSummaryResponse>('/network/routing-vpn-summary')

// Web Push Notifications
export const getPushVapidPublicKey = () =>
  req<{ public_key: string; enabled: boolean }>('/push/vapid-public-key')

export const subscribeWebPush = (body: {
  endpoint: string
  keys: { p256dh: string; auth: string }
  user_agent?: string
}) =>
  req<{ ok: boolean }>('/push/subscribe', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const unsubscribeWebPush = (endpoint: string) =>
  req<{ ok: boolean; deleted: number }>('/push/unsubscribe', {
    method: 'DELETE',
    body: JSON.stringify({ endpoint }),
  })

export const testWebPush = () =>
  req<{ sent: number; total_subscriptions: number }>('/push/test', {
    method: 'POST',
  })

// Schematic IP <-> IP Gateway Topology API
export const getTopologyMap = (group = '') =>
  req<TopologyMapPayload>(
    group ? `/topology/map?group=${encodeURIComponent(group)}` : '/topology/map',
  )

export const syncTopologyNow = () =>
  req<{ ok: boolean }>('/topology/sync-now', { method: 'POST' })

export const createTopologyNode = (body: {
  label: string
  ip_address: string
  gateway_ip?: string
  group_name?: string
  notes?: string
}) =>
  req<{ id: number; node_key: string }>('/topology/nodes', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateTopologyNode = (
  nodeId: number,
  body: {
    label?: string
    ip_address?: string
    gateway_ip?: string
    group_name?: string
    notes?: string
  },
) =>
  req<{ ok: boolean }>(`/topology/nodes/${nodeId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteTopologyNode = (nodeId: number) =>
  req<{ ok: boolean }>(`/topology/nodes/${nodeId}`, {
    method: 'DELETE',
  })

export const createSchematicTopologyLink = (body: {
  source_key: string
  target_key: string
  label?: string
  link_role?: 'primary' | 'backup'
  curve_offset?: number
}) =>
  req<{ id: number }>('/topology/links', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const deleteSchematicTopologyLink = (linkId: number) =>
  req<{ ok: boolean }>(`/topology/links/${linkId}`, {
    method: 'DELETE',
  })

export const saveTopologyPositions = (
  positions: { node_key: string; pos_x: number; pos_y: number }[],
) =>
  req<{ ok: boolean; updated: number }>('/topology/positions', {
    method: 'PUT',
    body: JSON.stringify({ positions }),
  })

export const getTopologyLogs = (params?: {
  event_type?: 'all' | TopologyEventType
  group?: string
  search?: string
  limit?: number
  offset?: number
}) => {
  const qs = new URLSearchParams()
  if (params?.event_type) qs.set('event_type', params.event_type)
  if (params?.group) qs.set('group', params.group)
  if (params?.search) qs.set('search', params.search)
  if (params?.limit != null) qs.set('limit', String(params.limit))
  if (params?.offset != null) qs.set('offset', String(params.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return req<TopologyEventLogsResponse>(`/topology/logs${suffix}`)
}

export const clearTopologyLogs = () =>
  req<{ ok: boolean; deleted: number }>('/topology/logs', {
    method: 'DELETE',
  })

export const getPublicStatusTopology = (token: string) =>
  req<TopologyMapPayload>(
    `/public/status/${encodeURIComponent(token)}/topology`,
    { headers: { 'X-Background-Poll': '1' } },
  )

// Customizable Widgets API
export const getPublicStatusWidgets = (token: string) =>
  req<{ items: WidgetResolvedData[]; generated_at: string }>(
    `/public/status/${encodeURIComponent(token)}/widgets`,
    { headers: { 'X-Background-Poll': '1' } },
  )

export const getWidgetsCatalog = () => req<WidgetMetricCatalog>('/widgets/catalog')

export const getWidgets = (scope: WidgetScope = 'shared') =>
  req<{ items: CustomWidgetItem[] }>(`/widgets?scope=${encodeURIComponent(scope)}`)

export const getWidgetsData = (scope: WidgetScope = 'shared') =>
  req<{ items: WidgetResolvedData[]; generated_at: string }>(
    `/widgets/data?scope=${encodeURIComponent(scope)}`,
  )

export const getSingleWidgetData = (widgetId: number, timeRange?: WidgetTimeRange) =>
  req<WidgetResolvedData>(
    timeRange
      ? `/widgets/${widgetId}/data?time_range=${encodeURIComponent(timeRange)}`
      : `/widgets/${widgetId}/data`,
  )

export const createWidget = (body: {
  scope: WidgetScope
  title: string
  category: WidgetCategory
  chart_type: WidgetChartType
  time_range: WidgetTimeRange
  width_span: WidgetWidthSpan
  config: WidgetConfig
}) =>
  req<CustomWidgetItem>('/widgets', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateWidget = (
  widgetId: number,
  body: {
    title?: string
    category?: WidgetCategory
    chart_type?: WidgetChartType
    time_range?: WidgetTimeRange
    width_span?: WidgetWidthSpan
    config?: WidgetConfig
  },
) =>
  req<CustomWidgetItem>(`/widgets/${widgetId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteWidget = (widgetId: number) =>
  req<{ ok: boolean }>(`/widgets/${widgetId}`, {
    method: 'DELETE',
  })

export const reorderWidgets = (scope: WidgetScope, orderedIds: number[]) =>
  req<{ ok: boolean }>('/widgets/reorder', {
    method: 'PUT',
    body: JSON.stringify({ scope, ordered_ids: orderedIds }),
  })

export const getBranding = () => req<BrandingConfig>('/branding', { cache: 'no-store' })

export const updateBranding = async (formData: FormData): Promise<BrandingConfig> => {
  const res = await fetch(`${BASE}/settings/branding`, {
    method: 'POST',
    credentials: 'include',
    body: formData,
  })
  if (!res.ok) {
    let msg = `Request failed (${res.status})`
    try {
      const data = (await res.json()) as { detail?: string }
      if (data?.detail) msg = data.detail
    } catch {
      // ignore
    }
    throw new Error(msg)
  }
  return (await res.json()) as BrandingConfig
}

export const resetBrandingAssets = () =>
  req<BrandingConfig>('/settings/branding/assets', {
    method: 'DELETE',
  })

// PRTG-Style SNMP Custom Table & Templates API
export const walkDeviceSnmpTable = (deviceId: number, tableOid: string) =>
  req<SnmpTableWalkResult>(`/devices/${deviceId}/snmp/walk-table`, {
    method: 'POST',
    body: JSON.stringify({ table_oid: tableOid }),
  })

export const createCustomTableBulk = (
  deviceId: number,
  body: {
    table_oid: string
    id_column_oid: string
    name_prefix?: string
    poll_interval_sec: number
    selected_rows: { table_index: string; id_value: string; custom_name?: string }[]
    channels: CustomTableChannelInput[]
    template_id?: number | null
  },
) =>
  req<{ created_ids: number[]; count: number }>(`/devices/${deviceId}/snmp/custom-table/bulk`, {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const getCustomTableSensorDetail = (sensorId: number) =>
  req<CustomTableSensorDetail>(`/snmp/sensors/${sensorId}/custom-table`)

export const updateCustomTableSensor = (
  sensorId: number,
  body: {
    name?: string
    poll_interval_sec?: number
    table_oid?: string
    id_column_oid?: string
    id_match_value?: string
    current_row_index?: string
    channels: CustomTableChannelInput[]
  },
) =>
  req<{ ok: boolean; id: number }>(`/snmp/sensors/${sensorId}/custom-table`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const getCustomTableChannelsHistory = (sensorId: number, range: HistoryRange) =>
  req<CustomTableChannelsHistoryResponse>(
    `/snmp/sensors/${sensorId}/channels/history?range=${encodeURIComponent(range)}`,
  )

export const getSnmpTableTemplates = () =>
  req<SnmpTableTemplate[]>('/snmp/table-templates')

export const createSnmpTableTemplate = (body: {
  name: string
  description?: string
  table_oid: string
  id_column_oid: string
  channels: CustomTableChannelInput[]
}) =>
  req<SnmpTableTemplate>('/snmp/table-templates', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateSnmpTableTemplate = (
  templateId: number,
  body: {
    name?: string
    description?: string
    table_oid?: string
    id_column_oid?: string
    channels?: CustomTableChannelInput[]
  },
) =>
  req<{ ok: boolean; id: number }>(`/snmp/table-templates/${templateId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteSnmpTableTemplate = (templateId: number) =>
  req<{ ok: boolean }>(`/snmp/table-templates/${templateId}`, {
    method: 'DELETE',
  })

// Notification Channels & Delivery Logs (Module 1/4)
export const getNotificationChannels = () =>
  req<NotificationChannelsListResponse>('/notifications/channels')

export const getNotificationChannel = (channelId: number) =>
  req<NotificationChannel>(`/notifications/channels/${channelId}`)

export const createNotificationChannel = (body: NotificationChannelPayload) =>
  req<NotificationChannel>('/notifications/channels', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateNotificationChannel = (channelId: number, body: NotificationChannelPayload) =>
  req<NotificationChannel>(`/notifications/channels/${channelId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteNotificationChannel = (channelId: number) =>
  req<{ ok: boolean }>(`/notifications/channels/${channelId}`, {
    method: 'DELETE',
  })

export const testNotificationChannel = (channelId: number) =>
  req<NotificationTestResult>(`/notifications/channels/${channelId}/test`, {
    method: 'POST',
  })

export const testNotificationChannelDraft = (body: {
  name: string
  channel_type: NotificationChannelType
  config: Record<string, unknown>
  channel_id?: number | null
}) =>
  req<NotificationTestResult>('/notifications/channels/test-draft', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const getNotificationLogs = (params?: {
  channel_id?: number | null
  status?: string
  event_type?: string
  search?: string
  page?: number
  page_size?: number
}) => {
  const qs = new URLSearchParams()
  if (params?.channel_id != null) qs.set('channel_id', String(params.channel_id))
  if (params?.status) qs.set('status', params.status)
  if (params?.event_type) qs.set('event_type', params.event_type)
  if (params?.search) qs.set('search', params.search)
  if (params?.page) qs.set('page', String(params.page))
  if (params?.page_size) qs.set('page_size', String(params.page_size))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return req<NotificationLogsResponse>(`/notifications/logs${suffix}`)
}

// Synthetic Service Monitoring (Module 2/4)
export const getSyntheticMonitors = (params?: {
  type?: string
  status?: string
  group?: string
  device_id?: number | null
  search?: string
}) => {
  const qs = new URLSearchParams()
  if (params?.type) qs.set('type', params.type)
  if (params?.status) qs.set('status', params.status)
  if (params?.group) qs.set('group', params.group)
  if (params?.device_id != null) qs.set('device_id', String(params.device_id))
  if (params?.search) qs.set('search', params.search)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return req<{ items: SyntheticMonitor[] }>(`/monitors${suffix}`)
}

export const getSyntheticMonitor = (id: number) =>
  req<SyntheticMonitor>(`/monitors/${id}`)

export const createSyntheticMonitor = (body: SyntheticMonitorPayload) =>
  req<SyntheticMonitor>('/monitors', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateSyntheticMonitor = (id: number, body: SyntheticMonitorPayload) =>
  req<SyntheticMonitor>(`/monitors/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const deleteSyntheticMonitor = (id: number) =>
  req<{ ok: boolean }>(`/monitors/${id}`, {
    method: 'DELETE',
  })

export const checkSyntheticMonitorNow = (id: number) =>
  req<SyntheticMonitor>(`/monitors/${id}/check-now`, {
    method: 'POST',
  })

export const getSyntheticMonitorHistory = (
  id: number,
  params?: { range?: string; page?: number; page_size?: number },
) => {
  const qs = new URLSearchParams()
  if (params?.range) qs.set('range', params.range)
  if (params?.page) qs.set('page', String(params.page))
  if (params?.page_size) qs.set('page_size', String(params.page_size))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return req<SyntheticMonitorHistoryResponse>(`/monitors/${id}/history${suffix}`)
}

// MTR Path Diagnostics (Module 3/4)
export const getDeviceMtrDiagnostics = (deviceId: number, limit = 30, offset = 0) =>
  req<MtrDiagnosticsListResponse>(`/devices/${deviceId}/diagnostics/mtr?limit=${limit}&offset=${offset}`)

export const runDeviceMtrDiagnostic = (
  deviceId: number,
  body: { protocol: 'icmp' | 'tcp' | 'udp'; target: 'device' | 'gateway'; count?: number },
) =>
  req<MtrDiagnosticTrace>(`/devices/${deviceId}/diagnostics/mtr/run`, {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const getMtrPlainTextReport = async (traceId: number): Promise<string> => {
  const res = await fetch(`${BASE}/diagnostics/mtr/${traceId}/plain-text`, {
    method: 'GET',
    credentials: 'include',
  })
  if (!res.ok) throw new Error(`Failed to load plain-text report (${res.status})`)
  return await res.text()
}

// In-App Topbar Notification Center
export const getInAppNotifications = (category?: 'DOWN' | 'RECOVERED', limit = 50) => {
  const qs = new URLSearchParams()
  if (category) qs.set('category', category)
  qs.set('limit', String(limit))
  return req<InAppNotificationsResponse>(`/in-app-notifications?${qs.toString()}`)
}

export const markInAppNotificationRead = (id: number) =>
  req<{ ok: boolean }>(`/in-app-notifications/${id}/read`, { method: 'POST' })

export const markAllInAppNotificationsRead = (category?: 'DOWN' | 'RECOVERED' | null) =>
  req<{ ok: boolean }>('/in-app-notifications/read-all', {
    method: 'POST',
    body: JSON.stringify({ category: category ?? null }),
  })

export const clearInAppNotification = (id: number) =>
  req<{ ok: boolean }>(`/in-app-notifications/${id}`, { method: 'DELETE' })

export const clearAllInAppNotifications = (category?: 'DOWN' | 'RECOVERED') => {
  const qs = category ? `?category=${category}` : ''
  return req<{ ok: boolean }>(`/in-app-notifications${qs}`, { method: 'DELETE' })
}
