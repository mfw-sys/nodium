// API types matching Go backend

export interface Group {
  id: number
  name: string
  parent_id: number | null
  full_path?: string
  depth?: number
  created_at: string
}

export interface Device {
  id: number
  group_id: number
  group_name: string
  name: string
  ip_address: string
  gateway_ip?: string
  gateway_status?: 'up' | 'degraded' | 'down' | 'unknown' | null
  gateway_latency_ms?: number | null
  outage_cause?: 'gateway_down' | 'device_down' | null
  timeout_sec: number
  packet_size_bytes: number
  ping_method: 'single' | 'multiple'
  ping_count: number
  ping_delay_ms: number
  notes: string
  is_active: boolean
  last_status: 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'
  last_avg_ms: number
  last_min_ms: number
  last_max_ms: number
  last_packet_loss: number
  last_checked_at: string | null
  latitude?: number | null
  longitude?: number | null
  created_at: string
  snmp_sensor_count?: number
  snmp_up_count?: number
  snmp_warning_count?: number
  snmp_down_count?: number
  has_chassis?: boolean
  chassis_model?: string | null
}

export interface GroupSummary {
  group_id: number
  group_name: string
  parent_id?: number | null
  full_path?: string
  depth?: number
  total: number
  up: number
  warn: number
  down: number
  avg_ms: number
}

export interface TimePoint {
  t: string
  avg_ms: number
}

export interface RecentLog {
  device_id: number
  device_name: string
  ip_address: string
  group_name: string
  status: 'UP' | 'WARN' | 'DOWN'
  avg_ms: number
  min_ms: number
  max_ms: number
  packet_loss: number
  checked_at: string
}

export interface DashboardSummary {
  total_devices: number
  total_groups: number
  up: number
  warn: number
  down: number
  unknown: number
  avg_latency_ms: number
  avg_packet_loss: number
  group_summaries: GroupSummary[]
  time_series: TimePoint[]
  recent_logs: RecentLog[]
}

export interface SSEPingUpdate {
  device_id: number
  status: string
  avg_ms: number
  min_ms: number
  max_ms: number
  packet_loss: number
  last_checked_at: string
}

export interface AppSettings {
  timezone: string
  time_format: '24h' | '12h'
  toast_ping_alerts: boolean
  polling_interval_sec: number
  warn_latency_ms: number
  flap_retries: number
  default_timeout_sec: number
  default_packet_size_bytes: number
  default_ping_method: 'single' | 'multiple'
  default_ping_count: number
  default_ping_delay_ms: number
  updated_at?: string
}

export interface Role {
  id: number
  name: string
  description?: string
  permissions: string[]
  allowed_status_groups: (number | '*')[]
  allowed_groups?: string[]
  is_system: boolean
  user_count: number
  created_at: string
}

export interface PermissionCatalogItem {
  key: string
  label: string
  category: 'view' | 'operate' | 'manage'
  description: string
}

export interface PermissionCatalogModule {
  id: string
  label: string
  permissions: PermissionCatalogItem[]
}

export interface PermissionsCatalogResponse {
  modules: PermissionCatalogModule[]
  all_keys: string[]
  presets: Record<string, string[]>
}

// In-App Topbar Notification Center
export interface InAppNotificationItem {
  id: number
  category: 'DOWN' | 'RECOVERED'
  source_type: 'device' | 'gateway' | 'snmp' | 'monitor' | string
  target_id: number | null
  title: string
  message: string
  group_name: string
  target_url: string
  is_read: boolean
  created_at: string
}

export interface InAppNotificationCounts {
  down_total: number
  down_unread: number
  recovered_total: number
  recovered_unread: number
  total_unread: number
}

export interface InAppNotificationsResponse {
  items: InAppNotificationItem[]
  counts: InAppNotificationCounts
}

export type AuthMode = 'totp' | 'password'

export interface AuthIdentifyResponse {
  username: string
  requires_setup: boolean
  requires_setup_token: boolean
  auth_mode: AuthMode
}

export interface AuthVerifySetupTokenResponse {
  username: string
  auth_mode: AuthMode
  qr_uri?: string | null
  qr_code?: string | null
  manual_secret?: string | null
}

export interface AuthUser {
  id: number
  username: string
  is_active: boolean
  totp_configured: boolean
  auth_mode?: AuthMode
  credentials_configured?: boolean
  last_login_at: string | null
  created_at: string
  role_id: number | null
  role_name: string | null
  is_system_admin?: boolean
  is_super_admin?: boolean
  permissions: string[]
  allowed_status_groups?: (number | '*')[]
  allowed_groups?: string[]
  setup_token?: string | null
}

export interface ServerHealthResponse {
  collected_at: string
  uptime_seconds: number
  cpu: {
    percent: number
    cores: number
    load_avg_1m: number | null
  }
  memory: {
    percent: number
    used_mb: number
    total_mb: number
    process_rss_mb: number
  }
  sse: {
    active_connections: number
  }
  polling_worker: {
    last_cycle_duration_ms: number
    avg_cycle_duration_ms: number
    devices_polled_last_cycle: number
    polling_interval_seconds: number
    last_cycle_at: string | null
  }
  scheduler: {
    status: 'running' | 'degraded' | 'stopped'
    last_error: string | null
  }
}

export interface DbStatsResponse {
  db_size_bytes: number
  wal_size_bytes: number
  shm_size_bytes: number
  total_size_bytes: number
  ping_logs_count: number
  snmp_logs_count?: number
  oldest_log_at: string | null
  newest_log_at: string | null
  retention_days: number
  last_retention_cleanup_at: string | null
  last_retention_deleted_rows: number
}

export type PurgeLogsMode = 'all' | 'device' | 'older_than'

export interface PurgeLogsRequest {
  mode: PurgeLogsMode
  device_id?: number
  older_than_days?: number
  run_vacuum: boolean
}

export interface PurgeLogsResponse {
  deleted_rows: number
  vacuum_executed: boolean
  size_before_bytes: number
  size_after_bytes: number
  reclaimed_bytes: number
}

export interface VacuumResponse {
  size_before_bytes: number
  size_after_bytes: number
  reclaimed_bytes: number
  executed_at: string
}

export interface RetentionResponse {
  retention_days: number
  last_retention_cleanup_at: string | null
  last_retention_deleted_rows: number
}

export interface AuthLookupResponse {
  status: 'setup_required' | 'otp_required'
  username: string
  secret?: string | null
  qr_code?: string | null
}

export interface DeviceHistoryDetail {
  id: number
  name: string
  ip_address: string
  gateway_ip?: string
  gateway_status?: 'up' | 'degraded' | 'down' | 'unknown' | null
  gateway_latency_ms?: number | null
  outage_cause?: 'gateway_down' | 'device_down' | null
  group_id: number
  group_name: string
  group_path: string
  is_active: boolean
  timeout_sec: number
  packet_size_bytes: number
  ping_method: string
  ping_count: number
  ping_delay_ms: number
  notes: string
  last_status: 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'
  last_avg_ms: number
  last_min_ms: number
  last_max_ms: number
  last_packet_loss: number
  last_checked_at: string | null
  latitude?: number | null
  longitude?: number | null
  created_at: string
  snmp_sensor_count?: number
  snmp_up_count?: number
  snmp_warning_count?: number
  snmp_down_count?: number
  has_chassis?: boolean
  chassis_model?: string | null
}

export type HistoryRange = '1h' | '6h' | '24h' | '7d' | '30d'

export interface DeviceHistorySummary {
  min_ms: number
  avg_ms: number
  max_ms: number
  avg_packet_loss: number
  uptime_percent: number
  total_checks: number
  min_latency_ms?: number
  avg_latency_ms?: number
  max_latency_ms?: number
  avg_packet_loss_pct?: number
  uptime_pct?: number
  total_samples?: number
}

export interface DeviceHistoryPoint {
  timestamp: string
  bucket_end: string
  latency_ms: number | null
  avg_latency_ms: number | null
  min_latency_ms: number | null
  max_latency_ms: number | null
  packet_loss_pct: number | null
  sample_count: number
  down_count: number
}

export interface DeviceHistoryLog {
  id: number
  checked_at: string
  status: 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'
  min_ms: number
  avg_ms: number
  max_ms: number
  packet_loss: number
  packets_sent: number
  packets_recv: number
}

export interface DeviceHistoryResponse {
  range: HistoryRange
  bucket_sec: number
  range_start: string
  range_end: string
  device: DeviceHistoryDetail
  summary: DeviceHistorySummary
  points: DeviceHistoryPoint[]
  logs: DeviceHistoryLog[]
}

export interface PingHistoryItem {
  id: number
  checked_at: string
  status: 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'
  latency_ms: number | null
  min_ms?: number | null
  max_ms?: number | null
  packet_loss: number
  error: string | null
}

export interface PingHistoryPageResponse {
  items: PingHistoryItem[]
  total: number
  page: number
  page_size: number
  total_pages: number
}

// MTR Path Diagnostics (Module 3/4)
export interface MtrHop {
  hop: number
  ip: string
  rdns: string
  asn: string
  isp_name: string
  loss_pct: number
  sent: number
  last_ms: number
  avg_ms: number
  best_ms: number
  worst_ms: number
  stdev_ms: number
}

export interface MtrDiagnosticTrace {
  id: number
  device_id: number | null
  target_ip: string
  target_label: string
  trigger_reason: 'manual' | 'down' | 'packet_loss' | 'high_latency' | 'gateway_down' | string
  protocol: 'icmp' | 'tcp' | 'udp' | string
  probe_count: number
  status: 'completed' | 'failed' | string
  hop_count: number
  problem_hop_summary: string
  hops: MtrHop[]
  error_message: string
  created_at: string
}

export interface MtrDiagnosticsListResponse {
  items: MtrDiagnosticTrace[]
  total: number
  limit: number
  offset: number
}

export interface ExportGroupItem {
  path: string[]
}

export interface ExportDeviceItem {
  name: string
  ip_address: string
  group_path: string[]
  timeout_sec: number
  packet_size_bytes: number
  ping_method: 'single' | 'multiple' | string
  ping_count: number
  ping_delay_ms: number
  notes: string
  is_active: boolean
}

export interface ExportBackupPayload {
  app: string
  version: string
  exported_at?: string
  groups: ExportGroupItem[]
  devices: ExportDeviceItem[]
}

export type ImportBackupMode = 'merge' | 'replace'

export interface ImportBackupResponse {
  mode: ImportBackupMode
  groups_created: number
  groups_skipped: number
  devices_created: number
  devices_skipped: number
}

export interface AuditLogItem {
  id: number
  timestamp: string
  actor_user_id: number | null
  actor_username: string
  ip_address: string
  category: string
  action: string
  target: string | null
  details: string | null
}

export interface AuditLogListResponse {
  items: AuditLogItem[]
  total: number
  page: number
  page_size: number
  total_pages: number
  actors: string[]
}

export interface ActiveSessionItem {
  session_id: number
  user_id: number
  username: string
  role_name: string | null
  is_system_admin: boolean
  ip_address: string
  browser: string
  os: string
  user_agent: string
  created_at: string
  last_activity_at: string
  expires_at: string
  is_current: boolean
}

export interface RevokeSessionResponse {
  revoked: boolean
  username: string
}

export interface RevokeOtherSessionsResponse {
  revoked_count: number
}

export interface AllowedGroupOption {
  id: number
  name: string
  full_path: string
}

export interface StatusLinkItem {
  id: number
  token: string
  group_id: number
  group_name: string
  group_path: string
  title: string | null
  is_active: boolean
  show_ip_address: boolean
  show_map: boolean
  show_snmp?: boolean
  show_topology_map?: boolean
  topology_group_filter?: string
  topology_wallboard_default?: boolean
  show_widgets?: boolean
  widgets_wallboard_default?: boolean
  synthetic_monitor_ids?: number[]
  expires_at: string | null
  created_by: number | null
  created_by_username: string | null
  created_at: string
  last_accessed_at: string | null
}

export interface StatusLinkListResponse {
  items: StatusLinkItem[]
  allowed_groups: AllowedGroupOption[]
}

export interface PublicGroupSummary {
  group_id: number
  group_name: string
  group_path: string
  total_devices: number
  up_count: number
  warn_count: number
  down_count: number
  paused_count: number
  avg_latency_ms: number
  uptime_pct: number
}

export interface PublicSnmpSensorItem {
  id: number
  name: string
  sensor_type: SnmpSensorType
  last_status: string
  last_value: Record<string, unknown> | null
  last_polled_at: string | null
}

export interface PublicDeviceItem {
  id: number
  name: string
  group_id: number
  group_name?: string
  group_path: string
  ip_address: string | null
  latitude?: number | null
  longitude?: number | null
  status: string
  latency_ms: number
  packet_loss_pct: number
  is_active: boolean
  last_checked_at: string | null
  snmp_sensors?: PublicSnmpSensorItem[]
}

export interface PublicDisplaySettings {
  timezone: string
  time_format: string
}

export interface PublicStatusResponse {
  title: string
  group_id: number
  group_name: string
  group_path: string[]
  generated_at: string
  display_settings: PublicDisplaySettings
  overall_status: 'operational' | 'degraded' | 'outage' | 'paused'
  show_ip_address: boolean
  show_map: boolean
  show_snmp?: boolean
  show_topology_map?: boolean
  topology_group_filter?: string
  topology_wallboard_default?: boolean
  topology_map?: TopologyMapPayload | null
  show_widgets?: boolean
  widgets_wallboard_default?: boolean
  widgets_data?: WidgetResolvedData[] | null
  synthetic_monitors?: PublicSyntheticMonitorItem[]
  group_summary: PublicGroupSummary
  sub_group_summaries: PublicGroupSummary[]
  devices: PublicDeviceItem[]
}

export interface MapGroupItem {
  id: number
  name: string
  parent_id: number | null
  full_path: string
  depth: number
}

export interface MapDeviceItem {
  id: number
  name: string
  ip_address: string
  group_id: number
  group_name?: string
  group_path: string
  latitude: number
  longitude: number
  status: string
  latency_ms: number
  packet_loss_pct: number
  is_active: boolean
  last_checked_at: string | null
}

export interface MapDevicesResponse {
  groups: MapGroupItem[]
  devices: MapDeviceItem[]
  unmapped_count: number
}

export interface TelegramGroupOption {
  id: number
  name: string
  full_path: string
}

export interface TelegramRoute {
  id: number
  name: string
  chat_id: string
  thread_id: number | null
  group_scope: 'all' | 'selected'
  group_ids: number[]
  group_paths: string[]
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface TelegramRoutePayload {
  name: string
  chat_id: string
  thread_id?: number | null
  group_scope: 'all' | 'selected'
  group_ids: number[]
  is_active: boolean
}

export interface TelegramSettings {
  enabled: boolean
  bot_token: string | null
  bot_token_masked?: string | null
  has_bot_token: boolean
  include_ip: boolean
  flap_threshold: number
  cooldown_minutes: number
  quiet_hours_enabled: boolean
  quiet_start: string
  quiet_end: string
  timezone: string
  time_format: string
  routes: TelegramRoute[]
  groups: TelegramGroupOption[]
}

export interface TelegramSettingsUpdatePayload {
  enabled: boolean
  bot_token?: string
  clear_bot_token?: boolean
  include_ip: boolean
  flap_threshold: number
  cooldown_minutes: number
  quiet_hours_enabled: boolean
  quiet_start: string
  quiet_end: string
}

export interface TelegramTestPayload {
  route_id?: number
  bot_token?: string
  chat_id?: string
  thread_id?: number | null
  channel_name?: string
}

export interface TelegramTestResponse {
  ok: boolean
  message: string
}

export type IncidentStatus = 'ongoing' | 'resolved'
export type IncidentRange = '24h' | '7d' | '30d' | '90d' | 'all'

export interface IncidentGroupOption {
  id: number
  name: string
  full_path: string
}

export interface IncidentTopRecurring {
  device_id: number | null
  device_name: string
  group_path: string
  count: number
}

export interface IncidentSummary {
  total_incidents: number
  ongoing_count: number
  resolved_count: number
  total_downtime_sec: number
  avg_duration_sec: number
  top_recurring_device: IncidentTopRecurring | null
}

export interface IncidentItem {
  id: number
  device_id: number | null
  device_exists: boolean
  device_name: string
  ip_address: string
  group_id: number | null
  group_path: string
  started_at: string
  resolved_at: string | null
  duration_sec: number
  status: IncidentStatus
  root_cause: string | null
  notes: string | null
  repeat_count: number
  updated_by: string | null
  updated_at: string | null
  sensor_id?: number | null
  sensor_name?: string | null
  sensor_type?: string
}

export interface IncidentListResponse {
  items: IncidentItem[]
  summary: IncidentSummary
  groups: IncidentGroupOption[]
  total: number
  page: number
  page_size: number
  total_pages: number
}

// MTR Path Diagnostics (Module 3/4)
export interface MtrHop {
  hop: number
  ip: string
  rdns: string
  asn: string
  isp_name: string
  loss_pct: number
  sent: number
  last_ms: number
  avg_ms: number
  best_ms: number
  worst_ms: number
  stdev_ms: number
}

export interface MtrDiagnosticTrace {
  id: number
  device_id: number | null
  target_ip: string
  target_label: string
  trigger_reason: 'manual' | 'down' | 'packet_loss' | 'high_latency' | 'gateway_down' | string
  protocol: 'icmp' | 'tcp' | 'udp' | string
  probe_count: number
  status: 'completed' | 'failed' | string
  hop_count: number
  problem_hop_summary: string
  hops: MtrHop[]
  error_message: string
  created_at: string
}

export interface MtrDiagnosticsListResponse {
  items: MtrDiagnosticTrace[]
  total: number
  limit: number
  offset: number
}

export interface IncidentNoteUpdatePayload {
  root_cause: string | null
  notes: string | null
}




export type SnmpVersion = 'none' | '2c' | '3'
export type SnmpV3SecurityLevel = 'noAuthNoPriv' | 'authNoPriv' | 'authPriv'
export type SnmpV3AuthProtocol = 'SHA' | 'SHA256' | 'MD5'
export type SnmpV3PrivProtocol = 'AES' | 'AES256' | 'DES'

export interface SnmpConfigPayload {
  version: SnmpVersion
  port: number
  timeout_sec: number
  retries: number
  community?: string | null
  clear_community?: boolean
  v3_username?: string | null
  v3_security_level?: SnmpV3SecurityLevel
  v3_auth_protocol?: SnmpV3AuthProtocol
  v3_auth_password?: string | null
  clear_auth_password?: boolean
  v3_priv_protocol?: SnmpV3PrivProtocol
  v3_priv_password?: string | null
  clear_priv_password?: boolean
}

export interface SnmpConfigMasked {
  version: SnmpVersion
  port: number
  timeout_sec: number
  retries: number
  v3_username: string
  v3_security_level: SnmpV3SecurityLevel
  v3_auth_protocol: SnmpV3AuthProtocol
  v3_priv_protocol: SnmpV3PrivProtocol
  has_community: boolean
  has_auth_password: boolean
  has_priv_password: boolean
}

export interface GroupSnmpConfigResponse {
  group_id: number
  config: SnmpConfigMasked | null
  inherited_config: SnmpConfigMasked | null
  inherited_from: string | null
}

export interface DeviceSnmpConfigResponse {
  device_id: number
  snmp_inherit: boolean
  config: SnmpConfigMasked | null
  effective_config: SnmpConfigMasked | null
  effective_source: 'device' | 'group' | 'none'
  effective_source_name: string | null
}

export interface SnmpTestResponse {
  ok: boolean
  sys_name: string
  sys_descr: string
  sys_object_id: string
  uptime_sec: number | null
  error: string | null
}

export interface SnmpDiscoveredInterface {
  if_index: number
  if_descr: string
  if_name: string
  if_alias: string
  admin_status: string
  oper_status: string
  oper_status_code: number
  speed_mbps: number
  supports_64bit: boolean
  already_added: boolean
}

export interface SnmpDiscoverInterfacesResponse {
  device_id: number
  interfaces: SnmpDiscoveredInterface[]
}

export type SnmpSensorType = 'traffic' | 'system_health' | 'custom_oid' | 'custom_table'

export type SnmpTableChannelMode = 'gauge' | 'counter' | 'status'
export type SnmpTableIndexMode = 'static' | 'auto_match'

export interface SnmpTableChannelConfig {
  key: string
  name: string
  column_oid: string
  mode: SnmpTableChannelMode
  unit: string
  multiplier: number
  divider: number
  expected_ok_values?: string[]
  warning_values?: string[]
  warn_low?: number | null
  warn_high?: number | null
  crit_low?: number | null
  crit_high?: number | null
}

export interface SnmpTableColumnInfo {
  sub_id: string
  full_oid: string
  sample_values: string[]
  detected_type: 'string' | 'numeric'
}

export interface SnmpInspectTableResponse {
  table_oid: string
  columns: SnmpTableColumnInfo[]
}

export interface SnmpDiscoveredTableRow {
  row_index: string
  identifier: string
  preview: Record<string, string>
  already_added: boolean
}

export interface SnmpDiscoverTableResponse {
  table_oid: string
  identification_oid: string
  rows: SnmpDiscoveredTableRow[]
}

export interface SnmpTableChannelMeta {
  key: string
  name: string
  unit: string
  mode: SnmpTableChannelMode
  stats: {
    current: number | null
    min: number | null
    avg: number | null
    max: number | null
  }
}

export interface SnmpSensor {
  id: number
  device_id: number
  name: string
  sensor_type: SnmpSensorType
  is_active: boolean
  poll_interval_sec: number
  config: Record<string, unknown>
  thresholds: Record<string, unknown>
  last_status: 'up' | 'warning' | 'down' | 'paused' | 'unknown'
  last_value: Record<string, unknown> | null
  last_error: string | null
  last_polled_at: string | null
  created_at: string
  updated_at: string
}

export interface SnmpSensorCreateItem {
  name: string
  sensor_type: SnmpSensorType
  poll_interval_sec: number
  is_active?: boolean
  config: Record<string, unknown>
  thresholds: Record<string, unknown>
}

export interface SnmpHistoryPoint {
  timestamp: string | null
  is_gap: boolean
  status: string | null
  value_1: number | null
  value_2: number | null
  value_3: number | null
  values?: Record<string, number | null> | null
}

export interface SnmpHistorySummary {
  current_v1: number | null
  avg_v1: number | null
  min_v1: number | null
  max_v1: number | null
  current_v2: number | null
  avg_v2: number | null
  min_v2: number | null
  max_v2: number | null
  total_points: number
}

export interface SnmpHistoryResponse {
  sensor: SnmpSensor
  range: HistoryRange
  summary: SnmpHistorySummary
  points: SnmpHistoryPoint[]
  channels?: SnmpTableChannelMeta[]
}

export interface SnmpSseUpdate {
  device_id: number
  sensor_id: number
  last_status: 'up' | 'warning' | 'down' | 'paused' | 'unknown'
  last_value: Record<string, unknown> | null
  last_error: string | null
  last_polled_at: string
}


export type ChassisVendor = 'mikrotik' | 'fortigate' | 'cisco' | 'huawei' | 'juniper' | 'generic'

export interface ChassisConfig {
  vendor: ChassisVendor
  model: string
  custom_rj45_count: number
  custom_sfp_count: number
  show_in_rack: boolean
  rack_order: number
  port_mappings: Record<string, number | null>
  slot_modules?: Record<string, string>
}

export interface ChassisTrafficSensorBrief {
  id: number
  name: string
  if_index: number | null
  if_descr: string
  if_name: string
  if_alias: string
  if_speed_mbps: number
  is_active: boolean
  poll_interval_sec?: number
  thresholds?: Record<string, unknown>
  last_status: 'up' | 'warning' | 'down' | 'paused' | 'unknown' | string
  in_bps: number
  out_bps: number
  oper_status: number | null
  last_error: string | null
  last_polled_at: string | null
}

export interface ChassisHealthBrief {
  cpu_pct: number | null
  mem_pct: number | null
  uptime_sec: number | null
}

export interface DeviceChassisResponse {
  device_id: number
  chassis_config: ChassisConfig | null
  traffic_sensors: ChassisTrafficSensorBrief[]
  system_health: ChassisHealthBrief | null
  snmp_auto_discovery?: boolean
  snmp_last_discovery_at?: string | null
  snmp_ignored_count?: number
}

export interface RackViewGroupOption {
  id: number
  name: string
  full_path: string
  depth: number
}

export interface RackViewVlanMemberBrief {
  member_if_index: number
  member_if_name: string
  physical_port_id: string | null
  tagging_mode: 'tagged' | 'untagged'
}

export interface RackViewVlanBrief {
  vlan_id: number
  vlan_name: string
  oper_status: string
  subnets: string[]
  members: RackViewVlanMemberBrief[]
}

export interface RackViewAvailableVlan {
  vlan_id: number
  vlan_names: string[]
  device_count: number
  port_count: number
}

export interface RackViewDeviceItem {
  device_id: number
  name: string
  ip_address: string
  group_id: number
  group_name?: string
  group_path: string
  ping_status: string
  ping_latency_ms: number
  is_active: boolean
  chassis_config: ChassisConfig
  traffic_sensors: ChassisTrafficSensorBrief[]
  system_health: ChassisHealthBrief | null
  vlans?: RackViewVlanBrief[]
}

export interface RackViewResponse {
  devices: RackViewDeviceItem[]
  groups: RackViewGroupOption[]
  available_vlans?: RackViewAvailableVlan[]
}

export interface SnmpAutoDiscoverySettings {
  enabled: boolean
  interval_min: number
  only_physical: boolean
  exclude_regex: string
  auto_map_chassis: boolean
  notify_telegram: boolean
  default_poll_sec: number
}

export interface SnmpAutoDiscoverAddedSensor {
  id: number
  name: string
  if_alias: string
  if_speed_mbps: number
}

export interface SnmpAutoDiscoverNowResponse {
  scanned_interfaces: number
  added_count: number
  added_sensors: SnmpAutoDiscoverAddedSensor[]
  mapped_ports: string[]
  last_discovery_at: string | null
}

export interface SnmpSensorsWithMeta {
  sensors: SnmpSensor[]
  snmp_auto_discovery: boolean
  snmp_last_discovery_at: string | null
  snmp_ignored_count: number
}

export interface SnmpDiscoverySseEvent {
  device_id: number
  device_name: string
  added_sensors: SnmpAutoDiscoverAddedSensor[]
  mapped_ports: string[]
  last_discovery_at: string | null
}

export interface VlanMember {
  member_if_index: number
  member_if_name: string
  physical_port_id: string | null
  tagging_mode: 'tagged' | 'untagged'
  oper_status: string
}

export interface VlanTrafficSensorBrief {
  id: number
  name: string
  last_status: 'up' | 'warning' | 'down' | 'paused' | 'unknown'
  in_bps: number
  out_bps: number
  if_speed_mbps: number
  last_polled_at: string | null
}

export interface DeviceVlanItem {
  vlan_id: number
  vlan_name: string
  source_mib: string
  vlan_if_index: number | null
  vlan_if_name: string | null
  oper_status: string
  subnets: string[]
  last_discovered_at: string
  members: VlanMember[]
  traffic_sensor: VlanTrafficSensorBrief | null
}

export interface PortTreeVlanItem {
  vlan_id: number
  vlan_name: string
  tagging_mode: 'tagged' | 'untagged'
  oper_status: string
  subnets: string[]
  vlan_if_index: number | null
  vlan_if_name: string | null
  traffic_sensor: VlanTrafficSensorBrief | null
}

export interface PortTreeNode {
  member_if_index: number
  member_if_name: string
  physical_port_id: string | null
  oper_status: string
  vlans: PortTreeVlanItem[]
}

export interface DeviceVlansResponse {
  device_id: number
  last_discovered_at: string | null
  vlans: DeviceVlanItem[]
  port_tree: PortTreeNode[]
}

export interface VlanUpdateSseEvent {
  device_id: number
  vlan_count: number
  last_discovered_at: string
}

export type CableType = 'fiber_sm' | 'fiber_mm' | 'dac' | 'cat6a' | 'wireless' | 'virtual'

export interface PortLink {
  id: number
  source_device_id: number
  source_device_name: string
  source_port_key: string
  target_device_id: number
  target_device_name: string
  target_port_key: string
  cable_type: CableType
  link_speed: string
  discovery_source: 'manual' | 'lldp' | 'cdp'
  notes: string
  link_status: 'up' | 'warning' | 'down' | 'unknown'
  created_at: string
  updated_at: string
}

export interface PortLinkCreate {
  source_device_id: number
  source_port_key: string
  target_device_id: number
  target_port_key: string
  cable_type: CableType
  link_speed?: string
  discovery_source?: 'manual' | 'lldp' | 'cdp'
  notes?: string
}

export interface TopologyNeighborCandidate {
  source_device_id: number
  source_device_name: string
  source_port_key: string
  target_device_id: number | null
  target_device_name: string
  target_port_key: string
  remote_sys_name: string
  remote_mgmt_ip: string
  discovery_source: 'lldp' | 'cdp'
  already_linked: boolean
  can_link: boolean
}

export interface TopologyDiscoverResponse {
  scanned_devices: number
  candidates: TopologyNeighborCandidate[]
  auto_created_count: number
}

export interface OpticalDdmMetric {
  id: number
  device_id: number
  port_key: string
  interface_name: string
  rx_power_dbm: number | null
  tx_power_dbm: number | null
  temperature_c: number | null
  voltage_v: number | null
  bias_current_ma: number | null
  health_status: 'normal' | 'warning' | 'critical' | 'los'
  updated_at: string
}

export interface HardwareSensor {
  id: number
  device_id: number
  sensor_key: string
  sensor_type: 'psu' | 'temperature' | 'fan'
  label: string
  numeric_value: number | null
  unit: string
  status: 'ok' | 'warning' | 'critical' | 'absent'
  updated_at: string
}

export interface DeviceTelemetryResponse {
  device_id: number
  optical_ddm: OpticalDdmMetric[]
  hardware_sensors: HardwareSensor[]
}

export interface OpticalHistoryPoint {
  recorded_at: string
  rx_power_dbm: number | null
  tx_power_dbm: number | null
  temperature_c: number | null
}

export interface OpticalHistoryResponse {
  device_id: number
  port_key: string
  range_key: string
  points: OpticalHistoryPoint[]
}

export interface BgpPeer {
  id: number
  device_id: number
  peer_ip: string
  remote_asn: number | null
  peer_description: string
  session_state: 'idle' | 'connect' | 'active' | 'opensent' | 'openconfirm' | 'established'
  accepted_prefixes: number
  uptime_seconds: number
  last_error: string
  updated_at: string
}

export interface IpsecTunnel {
  id: number
  device_id: number
  tunnel_name: string
  phase2_name: string
  local_gateway: string
  remote_gateway: string
  status: 'up' | 'down'
  rx_bytes: number
  tx_bytes: number
  uptime_seconds: number
  updated_at: string
}

export interface DeviceRoutingVpnResponse {
  device_id: number
  bgp_peers: BgpPeer[]
  ipsec_tunnels: IpsecTunnel[]
}

export interface RoutingVpnSummaryDevice {
  device_id: number
  device_name: string
  ip_address: string
  bgp_total: number
  bgp_established: number
  ipsec_total: number
  ipsec_up: number
}

export interface RoutingVpnSummaryResponse {
  bgp_total: number
  bgp_established: number
  bgp_down: number
  ipsec_total: number
  ipsec_up: number
  ipsec_down: number
  devices: RoutingVpnSummaryDevice[]
}

// Schematic IP <-> IP Gateway Topology Types
export type TopologyState = 'up' | 'degraded' | 'down' | 'unknown'

export interface TopologySchematicNode {
  node_key: string
  kind: 'device' | 'manual' | 'gateway'
  is_gateway?: boolean
  device_id: number | null
  manual_id: number | null
  label: string
  ip_address: string
  gateway_ip: string
  group_name: string
  status: TopologyState
  latency_ms: number | null
  packet_loss: number
  gateway_status: TopologyState | null
  gateway_latency_ms: number | null
  outage_cause: 'gateway_down' | 'device_down' | null
  last_checked_at: string | null
  notes: string
  pos_x: number
  pos_y: number
}

export interface TopologySchematicLink {
  link_key: string
  custom_link_id: number | null
  kind: 'auto_gateway' | 'custom'
  source_key: string
  target_key: string
  label: string
  link_role: 'primary' | 'backup'
  curve_offset: number
  line_state: TopologyState
  source_status: TopologyState
  target_status: TopologyState
  outage_cause: 'gateway_down' | 'device_down' | null
}

export interface TopologyMapSummary {
  total_nodes: number
  gateways: number
  links_total: number
  links_up: number
  links_degraded: number
  links_down: number
}

export interface TopologyMapPayload {
  groups: string[]
  nodes: TopologySchematicNode[]
  links: TopologySchematicLink[]
  summary: TopologyMapSummary
}

export type TopologyEventType = 'degraded' | 'down' | 'recovered'

export interface TopologyEventLogItem {
  id: number
  node_key: string
  node_label: string
  ip_address: string
  gateway_ip: string
  group_name: string
  event_type: TopologyEventType
  previous_state: string
  new_state: string
  latency_ms: number | null
  packet_loss: number | null
  details: string
  duration_sec: number | null
  created_at: string
}

export interface TopologyEventLogsResponse {
  items: TopologyEventLogItem[]
  total: number
  counts: {
    all: number
    down: number
    degraded: number
    recovered: number
  }
}

// Customizable Widgets Types
export type WidgetScope = 'shared' | 'personal'
export type WidgetCategory = 'hardware_health' | 'traffic' | 'icmp_latency' | 'custom_table' | 'synthetic_monitor'
export type WidgetChartType = 'area' | 'line' | 'bar' | 'gauge_stat'
export type WidgetTimeRange = '1h' | '6h' | '24h' | '7d'
export type WidgetWidthSpan = 'third' | 'half' | 'two_thirds' | 'full'
export type WidgetSourceType =
  | 'snmp_traffic'
  | 'snmp_health'
  | 'hardware_sensor'
  | 'optical_ddm'
  | 'icmp_ping'
  | 'custom_table'
  | 'synthetic_monitor'

export interface WidgetSourceConfig {
  device_id: number
  source_type: WidgetSourceType
  sensor_id?: number | null
  channel_id?: number | null
  sensor_key?: string | null
  port_key?: string | null
  metric_field?: string
  label?: string
  color?: string
}

export interface WidgetConfig {
  sources: WidgetSourceConfig[]
  warning_threshold?: number | null
  critical_threshold?: number | null
  unit_override?: string
  show_legend?: boolean
}

export interface CustomWidgetItem {
  id: number
  scope: WidgetScope
  owner_user_id: number | null
  title: string
  category: WidgetCategory
  chart_type: WidgetChartType
  time_range: WidgetTimeRange
  width_span: WidgetWidthSpan
  sort_order: number
  config: WidgetConfig
  created_at: string
  updated_at: string
}

export interface WidgetCatalogDevice {
  id: number
  name: string
  ip_address: string
  status: string
  avg_ms: number
}

export interface WidgetCatalogSource {
  device_id: number
  device_name: string
  source_type: WidgetSourceType
  sensor_id?: number
  channel_id?: number
  sensor_key?: string
  port_key?: string
  metric_field: string
  label: string
  unit: string
}

export interface WidgetMetricCatalog {
  devices: WidgetCatalogDevice[]
  sources: {
    hardware_health: WidgetCatalogSource[]
    traffic: WidgetCatalogSource[]
    icmp_latency: WidgetCatalogSource[]
    custom_table?: WidgetCatalogSource[]
    synthetic_monitor?: WidgetCatalogSource[]
  }
}

export interface WidgetSeriesPoint {
  t: string
  v: number
}

export interface WidgetSeriesData {
  label: string
  device_name: string
  color: string
  unit: string
  points: WidgetSeriesPoint[]
  current: number | null
  min: number | null
  max: number | null
  avg: number | null
  packet_loss_pct?: number
  status: string
}

export interface WidgetSnapshotItem {
  label: string
  value: number | null
  unit: string
  status: string
  color: string
}

export interface WidgetResolvedData {
  widget_id: number
  scope?: WidgetScope
  title: string
  category: WidgetCategory
  chart_type: WidgetChartType
  time_range: WidgetTimeRange
  width_span: WidgetWidthSpan
  unit: string
  warning_threshold?: number | null
  critical_threshold?: number | null
  show_legend: boolean
  series: WidgetSeriesData[]
  snapshot_items: WidgetSnapshotItem[]
}

export type BrandingSlot =
  | 'logo_light'
  | 'logo_dark'
  | 'collapsed_logo_light'
  | 'collapsed_logo_dark'
  | 'favicon'

export interface BrandingConfig {
  site_name: string
  page_title: string
  footer_text: string
  has_custom_assets: boolean
  assets_version: string
  assets: Record<BrandingSlot, string | null>
}

// PRTG-Style SNMP Custom Table Types
export type PrtgValueType = 'abs_uint' | 'abs_int' | 'abs_float' | 'delta_counter'

export type PrtgUnit =
  | 'BytesBandwidth'
  | 'BytesMemory'
  | 'BytesDisk'
  | 'Temperature'
  | 'Percent'
  | 'TimeResponse'
  | 'TimeSeconds'
  | 'TimeHours'
  | 'Count'
  | 'CPU'
  | 'BytesFile'
  | 'SpeedDisk'
  | 'SpeedNet'
  | 'Custom'
  | 'Lookup'

export interface LookupMapEntry {
  value: string
  label: string
  status: 'up' | 'warning' | 'down'
}

export interface SnmpTableWalkColumn {
  rel_oid: string
  full_oid: string
  sample_values: string[]
}

export interface SnmpTableWalkRow {
  table_index: string
  cells: Record<string, string>
}

export interface SnmpTableWalkResult {
  table_oid: string
  columns: SnmpTableWalkColumn[]
  rows: SnmpTableWalkRow[]
  row_count: number
}

export interface CustomTableChannelInput {
  id?: number
  name: string
  column_oid: string
  value_type: PrtgValueType
  unit: PrtgUnit
  custom_unit?: string
  lookup_map?: LookupMapEntry[]
  upper_warning?: number | null
  upper_error?: number | null
  lower_warning?: number | null
  lower_error?: number | null
}

export interface CustomTableSensorDetail {
  id: number
  device_id: number
  name: string
  poll_interval_sec: number
  table_oid: string
  id_column_oid: string
  id_match_value: string
  current_row_index: string
  template_id: number | null
  channels: (CustomTableChannelInput & {
    id: number
    channel_order: number
    last_value: number | null
    last_display_value: string
    last_status: string
  })[]
}

export interface CustomTableChannelHistoryPoint {
  t: string
  v: number | null
  display_value: string
  status: string
}

export interface CustomTableChannelHistoryItem {
  id: number
  channel_order: number
  name: string
  value_type: PrtgValueType
  unit: PrtgUnit
  custom_unit: string
  unit_display: string
  unit_group: string
  lookup_map: LookupMapEntry[]
  upper_warning: number | null
  upper_error: number | null
  lower_warning: number | null
  lower_error: number | null
  last_value: number | null
  last_display_value: string
  last_status: string
  stats: {
    current: number | null
    min: number | null
    avg: number | null
    max: number | null
  }
  points: CustomTableChannelHistoryPoint[]
}

export interface CustomTableChannelsHistoryResponse {
  sensor_id: number
  sensor_name: string
  range: string
  channels: CustomTableChannelHistoryItem[]
}

export interface SnmpTableTemplate {
  id: number
  name: string
  description: string
  table_oid: string
  id_column_oid: string
  channels: CustomTableChannelInput[]
  created_at: string
  updated_at: string
}

// Notification Channels & Delivery Logs (Module 1/4)
export type NotificationChannelType = 'webhook' | 'smtp'

export type NotificationEventType =
  | 'DOWN'
  | 'WARNING'
  | 'RECOVERED'
  | 'GATEWAY_DOWN'
  | 'SNMP_ALERT'
  | 'SERVICE_DOWN'
  | 'SERVICE_RECOVERED'
  | 'SSL_EXPIRING'

export interface WebhookHeaderItem {
  key: string
  value: string
  is_secret: boolean
}

export interface WebhookChannelConfig {
  url: string
  method: 'POST' | 'PUT'
  auth_type: 'none' | 'bearer' | 'basic'
  auth_username: string
  auth_token: string
  headers: WebhookHeaderItem[]
  body_template: string
  preset: 'generic_json' | 'whatsapp_rest' | 'slack' | 'discord' | 'custom'
  signing_secret: string
  timeout_sec: number
}

export interface SmtpChannelConfig {
  host: string
  port: number
  security: 'starttls' | 'ssl' | 'none'
  username: string
  password: string
  from_address: string
  from_name: string
  to_addresses: string[]
  subject_template: string
  body_template: string
}

export interface NotificationChannel {
  id: number
  name: string
  channel_type: NotificationChannelType
  is_enabled: boolean
  config: WebhookChannelConfig | SmtpChannelConfig | Record<string, unknown>
  group_filters: string[]
  event_types: NotificationEventType[]
  cooldown_sec: number
  created_at: string
  updated_at: string
}

export interface NotificationChannelPayload {
  name: string
  channel_type: NotificationChannelType
  is_enabled: boolean
  config: WebhookChannelConfig | SmtpChannelConfig | Record<string, unknown>
  group_filters: string[]
  event_types: NotificationEventType[]
  cooldown_sec: number
}

export interface NotificationChannelsListResponse {
  items: NotificationChannel[]
  stats_24h: {
    success: number
    failed: number
    retrying: number
    total: number
  }
}

export interface NotificationTestResult {
  ok: boolean
  channel_name: string
  http_status: number | null
  latency_ms: number | null
  response_body: string
  error: string | null
  payload_preview?: string
}

export interface NotificationDeliveryLog {
  id: number
  channel_id: number | null
  channel_name: string
  channel_type: NotificationChannelType
  event_type: string
  target_key: string
  target_name: string
  status: 'success' | 'failed' | 'retrying' | 'suppressed_cooldown'
  attempt_count: number
  http_status: number | null
  latency_ms: number | null
  response_snippet: string
  error_message: string
  payload_preview: string
  created_at: string
}

export interface NotificationLogsResponse {
  items: NotificationDeliveryLog[]
  total: number
  page: number
  page_size: number
  total_pages: number
}

// MTR Path Diagnostics (Module 3/4)
export interface MtrHop {
  hop: number
  ip: string
  rdns: string
  asn: string
  isp_name: string
  loss_pct: number
  sent: number
  last_ms: number
  avg_ms: number
  best_ms: number
  worst_ms: number
  stdev_ms: number
}

export interface MtrDiagnosticTrace {
  id: number
  device_id: number | null
  target_ip: string
  target_label: string
  trigger_reason: 'manual' | 'down' | 'packet_loss' | 'high_latency' | 'gateway_down' | string
  protocol: 'icmp' | 'tcp' | 'udp' | string
  probe_count: number
  status: 'completed' | 'failed' | string
  hop_count: number
  problem_hop_summary: string
  hops: MtrHop[]
  error_message: string
  created_at: string
}

export interface MtrDiagnosticsListResponse {
  items: MtrDiagnosticTrace[]
  total: number
  limit: number
  offset: number
}

// Synthetic Service Monitoring (Module 2/4)
export type SyntheticMonitorType = 'tcp' | 'http' | 'ssl' | 'dns'

export interface PublicSyntheticMonitorItem {
  id: number
  name: string
  monitor_type: SyntheticMonitorType
  target: string
  last_status: string
  last_latency_ms: number | null
  last_ssl_days_remaining: number | null
  last_checked_at: string | null
  uptime_24h: number | null
  uptime_7d: number | null
}

export interface SyntheticMonitor {
  id: number
  name: string
  monitor_type: SyntheticMonitorType
  device_id: number | null
  device_name: string
  group_name: string
  target: string
  config: Record<string, unknown>
  interval_sec: number
  consecutive_failures_threshold: number
  current_consecutive_failures: number
  is_active: boolean
  last_status: 'up' | 'warning' | 'down' | 'unknown'
  last_latency_ms: number | null
  last_http_status: number | null
  last_ssl_days_remaining: number | null
  last_ssl_issuer: string
  last_ssl_cn: string
  last_ssl_not_after: string
  last_ssl_alert_level: string
  last_message: string
  last_checked_at: string | null
  created_at: string
  updated_at: string
}

export interface SyntheticMonitorPayload {
  name: string
  monitor_type: SyntheticMonitorType
  device_id?: number | null
  group_name: string
  target: string
  config: Record<string, unknown>
  interval_sec: number
  consecutive_failures_threshold: number
  is_active: boolean
}

export interface SyntheticMonitorLogItem {
  id: number
  status: 'up' | 'warning' | 'down'
  latency_ms: number | null
  http_status: number | null
  ssl_days_remaining: number | null
  message: string
  checked_at: string
}

export interface SyntheticMonitorHistoryResponse {
  monitor_id: number
  range: string
  uptime_pct: number | null
  avg_latency_ms: number | null
  points: { t: string; v: number | null; status: string }[]
  logs: SyntheticMonitorLogItem[]
  total_logs: number
  page: number
  page_size: number
  total_pages: number
}

// MTR Path Diagnostics (Module 3/4)
export interface MtrHop {
  hop: number
  ip: string
  rdns: string
  asn: string
  isp_name: string
  loss_pct: number
  sent: number
  last_ms: number
  avg_ms: number
  best_ms: number
  worst_ms: number
  stdev_ms: number
}

export interface MtrDiagnosticTrace {
  id: number
  device_id: number | null
  target_ip: string
  target_label: string
  trigger_reason: 'manual' | 'down' | 'packet_loss' | 'high_latency' | 'gateway_down' | string
  protocol: 'icmp' | 'tcp' | 'udp' | string
  probe_count: number
  status: 'completed' | 'failed' | string
  hop_count: number
  problem_hop_summary: string
  hops: MtrHop[]
  error_message: string
  created_at: string
}

export interface MtrDiagnosticsListResponse {
  items: MtrDiagnosticTrace[]
  total: number
  limit: number
  offset: number
}
