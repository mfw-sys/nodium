import asyncio
import ipaddress
import math
import re
import socket
from typing import Any, Literal, Optional, Union
from pydantic import BaseModel, Field, field_validator, model_validator
from rbac import LEGACY_PERMISSION_MAP, VALID_PERMISSION_SET


def validate_coordinate_bounds(
    latitude: Optional[float],
    longitude: Optional[float],
    require_pair: bool = True,
) -> tuple[Optional[float], Optional[float]]:
    if require_pair and (latitude is None) != (longitude is None):
        raise ValueError("Both latitude and longitude must be provided together")
    if latitude is not None:
        if not math.isfinite(latitude) or latitude < -90.0 or latitude > 90.0:
            raise ValueError("latitude must be between -90 and 90")
    if longitude is not None:
        if not math.isfinite(longitude) or longitude < -180.0 or longitude > 180.0:
            raise ValueError("longitude must be between -180 and 180")
    return latitude, longitude


HOSTNAME_LABEL_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")


def is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True if IP is loopback, link-local (incl. metadata), unspecified, or multicast."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        if is_disallowed_ip(ip_obj.ipv4_mapped):
            return True
    return (
        str(ip_obj) == "169.254.169.254"
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_unspecified
        or ip_obj.is_multicast
    )


async def resolve_and_validate_target(host: str) -> str:
    """Resolve hostname/IP and reject loopback, link-local, metadata, unspecified, or multicast IPs.
    Private LAN RFC1918 addresses (10/8, 172.16/12, 192.168/16) are permitted."""
    cleaned = (host or "").strip()
    if not cleaned:
        raise ValueError("Target host is empty")
    if cleaned.lower() == "localhost":
        raise ValueError("Loopback target 'localhost' is not allowed")

    try:
        ip_obj = ipaddress.ip_address(cleaned)
        if is_disallowed_ip(ip_obj):
            raise ValueError(f"Disallowed target IP address: {ip_obj}")
        return str(ip_obj)
    except ValueError as exc:
        if "Disallowed target IP" in str(exc):
            raise

    loop = asyncio.get_running_loop()
    try:
        addr_infos = await loop.getaddrinfo(cleaned, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise ValueError(f"DNS resolution failed for '{cleaned}': {exc}") from exc

    resolved_ips: list[str] = []
    for info in addr_infos:
        raw_addr = info[4][0]
        # Strip IPv6 zone index if present
        addr_clean = raw_addr.split("%", 1)[0]
        ip_obj = ipaddress.ip_address(addr_clean)
        if is_disallowed_ip(ip_obj):
            raise ValueError(f"Target '{cleaned}' resolved to disallowed IP {ip_obj}")
        resolved_ips.append(str(ip_obj))

    if not resolved_ips:
        raise ValueError(f"No IP addresses resolved for '{cleaned}'")
    return resolved_ips[0]


def validate_target_ip_or_hostname(value: str) -> str:
    """Validate IPv4/IPv6 or RFC-1123 hostname while blocking metadata/loopback SSRF targets."""
    trimmed = value.strip()
    if not trimmed:
        raise ValueError("ip_address is required")
    if any(ch.isspace() or ord(ch) < 32 for ch in trimmed):
        raise ValueError("ip_address must not contain whitespace or control characters")
    if "://" in trimmed or "/" in trimmed:
        raise ValueError("ip_address must be a valid IP or hostname, not a URL")

    try:
        ip_obj = ipaddress.ip_address(trimmed)
        if is_disallowed_ip(ip_obj):
            raise ValueError("Loopback, link-local, multicast, and metadata IP addresses are not allowed")
        return str(ip_obj)
    except ValueError as exc:
        if "not allowed" in str(exc):
            raise

    if ":" in trimmed:
        raise ValueError("Invalid IPv6 address")
    if len(trimmed) > 253 or trimmed.lower() == "localhost":
        raise ValueError("Invalid or disallowed hostname")

    labels = trimmed.rstrip(".").split(".")
    if not labels or any(not HOSTNAME_LABEL_RE.match(lbl) for lbl in labels):
        raise ValueError("ip_address must be a valid IPv4/IPv6 address or RFC-1123 hostname")
    return trimmed


class GroupCreate(BaseModel):
    name: str
    parent_id: Optional[int] = None


class GroupUpdate(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[int] = None


class DeviceCreate(BaseModel):
    group_id: Optional[int] = None
    name: str
    ip_address: str
    gateway_ip: str = ""
    timeout_sec: int = Field(default=5, ge=1, le=120)
    packet_size_bytes: int = Field(default=32, ge=8, le=65500)
    ping_method: Literal["single", "multiple"] = "multiple"
    ping_count: int = Field(default=5, ge=1, le=100)
    ping_delay_ms: int = Field(default=5, ge=0, le=10000)
    notes: str = ""
    latitude: Optional[float] = None
    longitude: Optional[float] = None

    @field_validator("ip_address")
    @classmethod
    def check_ip_address(cls, value: str) -> str:
        return validate_target_ip_or_hostname(value)

    @field_validator("gateway_ip")
    @classmethod
    def check_gateway_ip(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            return ""
        return validate_target_ip_or_hostname(cleaned)


class DeviceUpdate(BaseModel):
    group_id: Optional[int] = None
    name: Optional[str] = None
    ip_address: Optional[str] = None
    gateway_ip: Optional[str] = None
    timeout_sec: Optional[int] = Field(default=None, ge=1, le=120)
    packet_size_bytes: Optional[int] = Field(default=None, ge=8, le=65500)
    ping_method: Optional[Literal["single", "multiple"]] = None
    ping_count: Optional[int] = Field(default=None, ge=1, le=100)
    ping_delay_ms: Optional[int] = Field(default=None, ge=0, le=10000)
    notes: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None

    @field_validator("ip_address")
    @classmethod
    def check_ip_address(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return validate_target_ip_or_hostname(value)

    @field_validator("gateway_ip")
    @classmethod
    def check_gateway_ip(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return ""
        return validate_target_ip_or_hostname(cleaned)


class GroupSummary(BaseModel):
    group_id: int
    group_name: str
    parent_id: Optional[int] = None
    full_path: str = ""
    depth: int = 0
    total: int = 0
    up: int = 0
    warn: int = 0
    down: int = 0
    avg_ms: float = 0.0


class TimePoint(BaseModel):
    t: str
    avg_ms: float


class RecentLog(BaseModel):
    device_id: int
    device_name: str
    ip_address: str
    group_name: str
    status: str
    avg_ms: float
    min_ms: float
    max_ms: float
    packet_loss: float
    checked_at: str


class DashboardSummary(BaseModel):
    total_devices: int = 0
    total_groups: int = 0
    up: int = 0
    warn: int = 0
    down: int = 0
    unknown: int = 0
    avg_latency_ms: float = 0.0
    avg_packet_loss: float = 0.0
    group_summaries: list[GroupSummary] = Field(default_factory=list)
    time_series: list[TimePoint] = Field(default_factory=list)
    recent_logs: list[RecentLog] = Field(default_factory=list)


class AppSettings(BaseModel):
    timezone: str = "Asia/Jakarta"
    time_format: Literal["24h", "12h"] = "24h"
    toast_ping_alerts: bool = True
    polling_interval_sec: int = Field(default=15, ge=5, le=300)
    warn_latency_ms: int = Field(default=150, ge=10, le=5000)
    flap_retries: int = Field(default=1, ge=1, le=5)
    default_timeout_sec: int = Field(default=5, ge=1, le=120)
    default_packet_size_bytes: int = Field(default=32, ge=8, le=65500)
    default_ping_method: Literal["single", "multiple"] = "multiple"
    default_ping_count: int = Field(default=5, ge=1, le=100)
    default_ping_delay_ms: int = Field(default=5, ge=0, le=10000)


class DeviceHistoryDetail(BaseModel):
    id: int
    name: str
    ip_address: str
    group_id: int
    group_name: str
    group_path: str
    is_active: bool
    timeout_sec: int
    packet_size_bytes: int
    ping_method: str
    ping_count: int
    ping_delay_ms: int
    notes: str = ""
    last_status: str
    last_avg_ms: float = 0.0
    last_min_ms: float = 0.0
    last_max_ms: float = 0.0
    last_packet_loss: float = 0.0
    last_checked_at: Optional[str] = None
    created_at: str = ""
    gateway_ip: str = ""
    gateway_status: Optional[str] = None
    gateway_latency_ms: Optional[float] = None
    outage_cause: Optional[str] = None


class DeviceHistorySummary(BaseModel):
    min_ms: float = 0.0
    avg_ms: float = 0.0
    max_ms: float = 0.0
    avg_packet_loss: float = 0.0
    uptime_percent: float = 0.0
    total_checks: int = 0
    min_latency_ms: float = 0.0
    avg_latency_ms: float = 0.0
    max_latency_ms: float = 0.0
    avg_packet_loss_pct: float = 0.0
    uptime_pct: float = 0.0
    total_samples: int = 0


class DeviceHistoryPoint(BaseModel):
    timestamp: str
    bucket_end: str
    latency_ms: Optional[float] = None
    avg_latency_ms: Optional[float] = None
    min_latency_ms: Optional[float] = None
    max_latency_ms: Optional[float] = None
    packet_loss_pct: Optional[float] = None
    sample_count: int = 0
    down_count: int = 0


class DeviceHistoryLog(BaseModel):
    id: int
    checked_at: str
    status: str
    min_ms: float = 0.0
    avg_ms: float = 0.0
    max_ms: float = 0.0
    packet_loss: float = 0.0
    packets_sent: int = 0
    packets_recv: int = 0


class DeviceHistoryResponse(BaseModel):
    range: Literal["1h", "6h", "24h", "7d", "30d"] = "1h"
    bucket_sec: int = 0
    range_start: str = ""
    range_end: str = ""
    device: DeviceHistoryDetail
    summary: DeviceHistorySummary
    points: list[DeviceHistoryPoint] = Field(default_factory=list)
    logs: list[DeviceHistoryLog] = Field(default_factory=list)


class PingHistoryItem(BaseModel):
    id: int
    checked_at: str
    status: str
    latency_ms: Optional[float] = None
    min_ms: Optional[float] = None
    max_ms: Optional[float] = None
    packet_loss: float = 0.0
    error: Optional[str] = None


class PingHistoryPageResponse(BaseModel):
    items: list[PingHistoryItem] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 15
    total_pages: int = 1


class ExportGroupItem(BaseModel):
    path: list[str]


class ExportDeviceItem(BaseModel):
    name: str
    ip_address: str
    group_path: list[str]
    timeout_sec: int = 5
    packet_size_bytes: int = 32
    ping_method: str = "multiple"
    ping_count: int = 5
    ping_delay_ms: int = 5
    notes: str = ""
    is_active: bool = True
    latitude: Optional[float] = None
    longitude: Optional[float] = None


class ExportPayload(BaseModel):
    app: str = "nodium"
    version: str = "1.0"
    exported_at: str
    groups: list[ExportGroupItem] = Field(default_factory=list)
    devices: list[ExportDeviceItem] = Field(default_factory=list)


class ImportGroupItem(BaseModel):
    path: list[str] = Field(min_length=1, max_length=20)

    @field_validator("path")
    @classmethod
    def clean_path(cls, value: list[str]) -> list[str]:
        cleaned = [seg.strip() for seg in value if isinstance(seg, str) and seg.strip()]
        if not cleaned:
            raise ValueError("group path must contain at least one non-empty segment")
        if len(cleaned) > 20:
            raise ValueError("group path depth must not exceed 20 levels")
        if any(len(seg) > 100 for seg in cleaned):
            raise ValueError("group segment name must not exceed 100 characters")
        return cleaned


class ImportDeviceItem(BaseModel):
    name: str
    ip_address: str
    group_path: list[str] = Field(default_factory=lambda: ["root"], max_length=20)
    timeout_sec: int = Field(default=5, ge=1, le=120)
    packet_size_bytes: int = Field(default=32, ge=8, le=65500)
    ping_method: Literal["single", "multiple"] = "multiple"
    ping_count: int = Field(default=5, ge=1, le=100)
    ping_delay_ms: int = Field(default=5, ge=0, le=10000)
    notes: str = ""
    is_active: bool = True
    latitude: Optional[float] = None
    longitude: Optional[float] = None

    @model_validator(mode="after")
    def check_coordinates(self) -> "ImportDeviceItem":
        validate_coordinate_bounds(self.latitude, self.longitude, require_pair=True)
        return self

    @field_validator("name")
    @classmethod
    def require_non_empty(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("must not be empty")
        return trimmed

    @field_validator("ip_address")
    @classmethod
    def check_ip_address(cls, value: str) -> str:
        return validate_target_ip_or_hostname(value)

    @field_validator("group_path", mode="before")
    @classmethod
    def normalize_group_path(cls, value: object) -> list[str]:
        if value is None:
            return ["root"]
        if not isinstance(value, list):
            raise ValueError("group_path must be a list of strings")
        cleaned = [seg.strip() for seg in value if isinstance(seg, str) and seg.strip()]
        if len(cleaned) > 20:
            raise ValueError("group_path depth must not exceed 20 levels")
        if any(len(seg) > 100 for seg in cleaned):
            raise ValueError("group segment name must not exceed 100 characters")
        return cleaned if cleaned else ["root"]


class ImportDataBody(BaseModel):
    app: Optional[str] = "nodium"
    version: Optional[str] = "1.0"
    exported_at: Optional[str] = None
    groups: list[ImportGroupItem] = Field(default_factory=list, max_length=2000)
    devices: list[ImportDeviceItem] = Field(default_factory=list, max_length=2000)


class ImportRequest(BaseModel):
    mode: Literal["merge", "replace"] = "merge"
    data: ImportDataBody


class ImportResponse(BaseModel):
    mode: Literal["merge", "replace"]
    groups_created: int
    groups_skipped: int
    devices_created: int
    devices_skipped: int


VALID_PERMISSIONS: list[str] = list(VALID_PERMISSION_SET | set(LEGACY_PERMISSION_MAP.keys()))


def _normalize_allowed_status_groups(value: list[Union[int, str]]) -> list[Union[int, str]]:
    if not value:
        return []
    for item in value:
        if item == "*":
            return ["*"]
    cleaned: list[int] = []
    seen: set[int] = set()
    for item in value:
        if isinstance(item, bool):
            raise ValueError("Invalid group id in allowed_status_groups")
        try:
            gid = int(item)
        except (TypeError, ValueError):
            raise ValueError(f"Invalid group id in allowed_status_groups: {item!r}")
        if gid <= 0:
            raise ValueError("Group id must be positive")
        if gid not in seen:
            seen.add(gid)
            cleaned.append(gid)
    return cleaned


class RoleOut(BaseModel):
    id: int
    name: str
    description: str = ""
    permissions: list[str]
    allowed_status_groups: list[Union[int, str]] = Field(default_factory=list)
    allowed_groups: list[str] = Field(default_factory=list)
    is_system: bool
    user_count: int
    created_at: str


class RoleCreate(BaseModel):
    name: str
    description: str = ""
    permissions: list[str] = Field(default_factory=list)
    allowed_status_groups: list[Union[int, str]] = Field(default_factory=list)
    allowed_groups: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Role name is required")
        if len(trimmed) > 64:
            raise ValueError("Role name must be 64 characters or fewer")
        return trimmed

    @field_validator("permissions")
    @classmethod
    def validate_permissions(cls, value: list[str]) -> list[str]:
        invalid = [p for p in value if p not in VALID_PERMISSIONS]
        if invalid:
            raise ValueError(f"Invalid permission keys: {invalid}")
        return list(dict.fromkeys(value))  # deduplicate, preserve order

    @field_validator("allowed_status_groups")
    @classmethod
    def validate_allowed_groups(cls, value: list[Union[int, str]]) -> list[Union[int, str]]:
        return _normalize_allowed_status_groups(value)


class RoleUpdate(BaseModel):
    name: str
    description: str = ""
    permissions: list[str] = Field(default_factory=list)
    allowed_status_groups: list[Union[int, str]] = Field(default_factory=list)
    allowed_groups: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Role name is required")
        if len(trimmed) > 64:
            raise ValueError("Role name must be 64 characters or fewer")
        return trimmed

    @field_validator("permissions")
    @classmethod
    def validate_permissions(cls, value: list[str]) -> list[str]:
        invalid = [p for p in value if p not in VALID_PERMISSIONS]
        if invalid:
            raise ValueError(f"Invalid permission keys: {invalid}")
        return list(dict.fromkeys(value))

    @field_validator("allowed_status_groups")
    @classmethod
    def validate_allowed_groups(cls, value: list[Union[int, str]]) -> list[Union[int, str]]:
        return _normalize_allowed_status_groups(value)


class AssignRoleRequest(BaseModel):
    role_id: int


USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{3,32}$")


class AuthIdentifyRequest(BaseModel):
    username: str

    @field_validator("username")
    @classmethod
    def clean_username(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Username is required")
        return trimmed


class AuthIdentifyResponse(BaseModel):
    username: str
    requires_setup: bool
    requires_setup_token: bool = True
    auth_mode: Literal["totp", "password"]


class AuthVerifySetupTokenRequest(BaseModel):
    username: str
    setup_token: Optional[str] = None

    @field_validator("username")
    @classmethod
    def clean_username(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Username is required")
        return trimmed


class AuthVerifySetupTokenResponse(BaseModel):
    username: str
    auth_mode: Literal["totp", "password"]
    qr_uri: Optional[str] = None
    qr_code: Optional[str] = None
    manual_secret: Optional[str] = None


class AuthLookupRequest(BaseModel):
    username: str
    setup_token: Optional[str] = None

    @field_validator("username")
    @classmethod
    def clean_username(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Username is required")
        return trimmed


class AuthLookupResponse(BaseModel):
    status: Literal["setup_required", "otp_required"]
    username: str
    secret: Optional[str] = None
    qr_code: Optional[str] = None


class AuthVerifyTotpRequest(BaseModel):
    username: str
    code: str
    setup_token: Optional[str] = None

    @field_validator("username")
    @classmethod
    def clean_username(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Username is required")
        return trimmed

    @field_validator("code")
    @classmethod
    def clean_code(cls, value: str) -> str:
        digits = "".join(ch for ch in value if ch.isdigit())
        if len(digits) != 6:
            raise ValueError("Authenticator code must be 6 digits")
        return digits


class AuthVerifyPasswordRequest(BaseModel):
    username: str
    password: Optional[str] = None
    setup_token: Optional[str] = None
    new_password: Optional[str] = None
    confirm_password: Optional[str] = None

    @field_validator("username")
    @classmethod
    def clean_username(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("Username is required")
        return trimmed


class AuthUserOut(BaseModel):
    id: int
    username: str
    is_active: bool
    totp_configured: bool
    auth_mode: Literal["totp", "password"] = "password"
    credentials_configured: bool = False
    last_login_at: Optional[str] = None
    created_at: str = ""
    role_id: Optional[int] = None
    role_name: Optional[str] = None
    is_system_admin: bool = False
    is_super_admin: bool = False
    permissions: list[str] = Field(default_factory=list)
    allowed_status_groups: list[Union[int, str]] = Field(default_factory=list)
    allowed_groups: list[str] = Field(default_factory=list)
    setup_token: Optional[str] = None


class UserCreateRequest(BaseModel):
    username: str
    is_active: bool = True
    allowed_groups: Optional[list[str]] = None

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        trimmed = value.strip()
        if not USERNAME_PATTERN.match(trimmed):
            raise ValueError(
                "Username must be 3-32 characters using letters, numbers, '.', '_', or '-'"
            )
        return trimmed


class UserToggleResponse(BaseModel):
    id: int
    is_active: bool


class AppSettingsUpdate(BaseModel):
    timezone: str = Field(default="Asia/Jakarta", min_length=1, max_length=64)
    time_format: Literal["24h", "12h"] = "24h"
    toast_ping_alerts: bool = True
    polling_interval_sec: int = Field(default=15, ge=5, le=300)
    warn_latency_ms: int = Field(default=150, ge=10, le=5000)
    flap_retries: int = Field(default=1, ge=1, le=5)
    default_timeout_sec: int = Field(default=5, ge=1, le=120)
    default_packet_size_bytes: int = Field(default=32, ge=8, le=65500)
    default_ping_method: Literal["single", "multiple"] = "multiple"
    default_ping_count: int = Field(default=5, ge=1, le=100)
    default_ping_delay_ms: int = Field(default=5, ge=0, le=10000)


class ServerHealthCpu(BaseModel):
    percent: float
    cores: int
    load_avg_1m: Optional[float] = None


class ServerHealthMemory(BaseModel):
    percent: float
    used_mb: float
    total_mb: float
    process_rss_mb: float


class ServerHealthSse(BaseModel):
    active_connections: int


class ServerHealthPollingWorker(BaseModel):
    last_cycle_duration_ms: float
    avg_cycle_duration_ms: float
    devices_polled_last_cycle: int
    polling_interval_seconds: int
    last_cycle_at: Optional[str] = None


class ServerHealthScheduler(BaseModel):
    status: Literal["running", "degraded", "stopped"]
    last_error: Optional[str] = None


class ServerHealthResponse(BaseModel):
    collected_at: str
    uptime_seconds: int
    cpu: ServerHealthCpu
    memory: ServerHealthMemory
    sse: ServerHealthSse
    polling_worker: ServerHealthPollingWorker
    scheduler: ServerHealthScheduler


class DbStatsResponse(BaseModel):
    db_size_bytes: int
    wal_size_bytes: int
    shm_size_bytes: int
    total_size_bytes: int
    ping_logs_count: int
    snmp_logs_count: int = 0
    oldest_log_at: Optional[str] = None
    newest_log_at: Optional[str] = None
    retention_days: int
    last_retention_cleanup_at: Optional[str] = None
    last_retention_deleted_rows: int = 0


class PurgeLogsRequest(BaseModel):
    mode: Literal["all", "device", "older_than"]
    device_id: Optional[int] = Field(default=None, ge=1)
    older_than_days: Optional[int] = Field(default=None, ge=1, le=3650)
    run_vacuum: bool = True


class PurgeLogsResponse(BaseModel):
    deleted_rows: int
    vacuum_executed: bool
    size_before_bytes: int
    size_after_bytes: int
    reclaimed_bytes: int


class VacuumResponse(BaseModel):
    size_before_bytes: int
    size_after_bytes: int
    reclaimed_bytes: int
    executed_at: str


class RetentionUpdateRequest(BaseModel):
    retention_days: int

    @field_validator("retention_days")
    @classmethod
    def check_retention_days(cls, value: int) -> int:
        if value != 0 and (value < 7 or value > 3650):
            raise ValueError("retention_days must be 0 (Disabled) or between 7 and 3650")
        return value


class RetentionResponse(BaseModel):
    retention_days: int
    last_retention_cleanup_at: Optional[str] = None
    last_retention_deleted_rows: int = 0


class AuditLogItem(BaseModel):
    id: int
    timestamp: str
    actor_user_id: Optional[int] = None
    actor_username: str
    ip_address: str
    category: str
    action: str
    target: Optional[str] = None
    details: Optional[str] = None


class AuditLogListResponse(BaseModel):
    items: list[AuditLogItem] = Field(default_factory=list)
    total: int
    page: int
    page_size: int
    total_pages: int
    actors: list[str] = Field(default_factory=list)


class ActiveSessionItem(BaseModel):
    session_id: int
    user_id: int
    username: str
    role_name: Optional[str] = None
    is_system_admin: bool = False
    ip_address: str
    browser: str
    os: str
    user_agent: str
    created_at: str
    last_activity_at: str
    expires_at: str
    is_current: bool


class RevokeSessionResponse(BaseModel):
    revoked: bool
    username: str


class RevokeOtherSessionsResponse(BaseModel):
    revoked_count: int


class AllowedGroupOption(BaseModel):
    id: int
    name: str
    full_path: str


class StatusLinkOut(BaseModel):
    id: int
    token: str
    group_id: int
    group_name: str
    group_path: str
    title: Optional[str] = None
    is_active: bool
    show_ip_address: bool
    show_map: bool = False
    show_snmp: bool = False
    show_topology_map: bool = False
    topology_group_filter: str = ""
    topology_wallboard_default: bool = False
    show_widgets: bool = False
    widgets_wallboard_default: bool = False
    synthetic_monitor_ids: list[int] = Field(default_factory=list)
    expires_at: Optional[str] = None
    created_by: Optional[int] = None
    created_by_username: Optional[str] = None
    created_at: str
    last_accessed_at: Optional[str] = None


class StatusLinkListResponse(BaseModel):
    items: list[StatusLinkOut] = Field(default_factory=list)
    allowed_groups: list[AllowedGroupOption] = Field(default_factory=list)


class StatusLinkCreate(BaseModel):
    group_id: int
    title: Optional[str] = None
    show_ip_address: bool = False
    show_map: bool = False
    show_snmp: bool = False
    show_topology_map: bool = False
    topology_group_filter: str = ""
    topology_wallboard_default: bool = False
    show_widgets: bool = False
    widgets_wallboard_default: bool = False
    synthetic_monitor_ids: list[int] = Field(default_factory=list)
    expires_at: Optional[str] = None

    @field_validator("title")
    @classmethod
    def clean_title(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        trimmed = value.strip()
        return trimmed[:120] if trimmed else None


class StatusLinkUpdate(BaseModel):
    title: Optional[str] = None
    is_active: Optional[bool] = None
    show_ip_address: Optional[bool] = None
    show_map: Optional[bool] = None
    show_snmp: Optional[bool] = None
    show_topology_map: Optional[bool] = None
    topology_group_filter: Optional[str] = None
    topology_wallboard_default: Optional[bool] = None
    show_widgets: Optional[bool] = None
    widgets_wallboard_default: Optional[bool] = None
    synthetic_monitor_ids: Optional[list[int]] = None
    expires_at: Optional[str] = None

    @field_validator("title")
    @classmethod
    def clean_title(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        trimmed = value.strip()
        return trimmed[:120] if trimmed else None


class PublicGroupSummary(BaseModel):
    group_id: int
    group_name: str
    group_path: str
    total_devices: int
    up_count: int
    warn_count: int = 0
    down_count: int
    paused_count: int
    avg_latency_ms: float
    uptime_pct: float


class PublicSnmpSensorItem(BaseModel):
    id: int
    name: str
    sensor_type: str
    last_status: str
    last_value: Optional[dict[str, Any]] = None
    last_polled_at: Optional[str] = None


class PublicDeviceItem(BaseModel):
    id: int
    name: str
    group_id: int
    group_name: str = ""
    group_path: str
    ip_address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    status: str
    latency_ms: float
    packet_loss_pct: float
    is_active: bool
    last_checked_at: Optional[str] = None
    snmp_sensors: list[PublicSnmpSensorItem] = Field(default_factory=list)


class PublicDisplaySettings(BaseModel):
    timezone: str
    time_format: str


class PublicStatusResponse(BaseModel):
    title: str
    group_id: int
    group_name: str
    group_path: list[str]
    generated_at: str
    display_settings: PublicDisplaySettings
    overall_status: Literal["operational", "degraded", "outage", "paused"]
    show_ip_address: bool
    show_map: bool = False
    show_snmp: bool = False
    show_topology_map: bool = False
    topology_group_filter: str = ""
    topology_wallboard_default: bool = False
    topology_map: Optional[dict[str, Any]] = None
    show_widgets: bool = False
    widgets_wallboard_default: bool = False
    widgets_data: Optional[list[dict[str, Any]]] = None
    synthetic_monitors: list[dict[str, Any]] = Field(default_factory=list)
    group_summary: PublicGroupSummary
    sub_group_summaries: list[PublicGroupSummary] = Field(default_factory=list)
    devices: list[PublicDeviceItem] = Field(default_factory=list)


class MapGroupItem(BaseModel):
    id: int
    name: str
    parent_id: Optional[int] = None
    full_path: str
    depth: int = 0


class MapDeviceItem(BaseModel):
    id: int
    name: str
    ip_address: str
    group_id: int
    group_name: str = ""
    group_path: str
    latitude: float
    longitude: float
    status: str
    latency_ms: float
    packet_loss_pct: float
    is_active: bool
    last_checked_at: Optional[str] = None


class MapDevicesResponse(BaseModel):
    groups: list[MapGroupItem] = Field(default_factory=list)
    devices: list[MapDeviceItem] = Field(default_factory=list)
    unmapped_count: int = 0


_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


class TelegramGroupOption(BaseModel):
    id: int
    name: str
    full_path: str


class TelegramRouteOut(BaseModel):
    id: int
    name: str
    chat_id: str
    thread_id: Optional[int] = None
    group_scope: Literal["all", "selected"]
    group_ids: list[int] = Field(default_factory=list)
    group_paths: list[str] = Field(default_factory=list)
    is_active: bool
    created_at: str
    updated_at: str


class TelegramRouteCreate(BaseModel):
    name: str
    chat_id: str
    thread_id: Optional[int] = None
    group_scope: Literal["all", "selected"] = "selected"
    group_ids: list[int] = Field(default_factory=list)
    is_active: bool = True

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("Channel name is required")
        return cleaned[:100]

    @field_validator("chat_id")
    @classmethod
    def check_chat_id(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("Chat ID is required")
        return cleaned[:120]

    @field_validator("thread_id")
    @classmethod
    def check_thread_id(cls, value: Optional[int]) -> Optional[int]:
        if value is None:
            return None
        if value <= 0:
            raise ValueError("thread_id must be a positive integer")
        return value

    @model_validator(mode="after")
    def check_scope_groups(self) -> "TelegramRouteCreate":
        if self.group_scope == "selected" and len(self.group_ids) == 0:
            raise ValueError("At least one group must be selected when group_scope is 'selected'")
        return self


class TelegramRouteUpdate(BaseModel):
    name: Optional[str] = None
    chat_id: Optional[str] = None
    thread_id: Optional[int] = None
    group_scope: Optional[Literal["all", "selected"]] = None
    group_ids: Optional[list[int]] = None
    is_active: Optional[bool] = None

    @field_validator("name")
    @classmethod
    def check_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Channel name cannot be empty")
        return cleaned[:100]

    @field_validator("chat_id")
    @classmethod
    def check_chat_id(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Chat ID cannot be empty")
        return cleaned[:120]

    @field_validator("thread_id")
    @classmethod
    def check_thread_id(cls, value: Optional[int]) -> Optional[int]:
        if value is None:
            return None
        if value <= 0:
            raise ValueError("thread_id must be a positive integer")
        return value


class TelegramSettingsOut(BaseModel):
    enabled: bool
    bot_token: Optional[str] = None
    bot_token_masked: Optional[str] = None
    has_bot_token: bool
    include_ip: bool
    flap_threshold: int
    cooldown_minutes: int
    quiet_hours_enabled: bool
    quiet_start: str
    quiet_end: str
    timezone: str
    time_format: str
    routes: list[TelegramRouteOut] = Field(default_factory=list)
    groups: list[TelegramGroupOption] = Field(default_factory=list)


class TelegramSettingsUpdate(BaseModel):
    enabled: bool = False
    bot_token: Optional[str] = None
    clear_bot_token: bool = False
    include_ip: bool = False
    flap_threshold: int = Field(default=3, ge=1, le=20)
    cooldown_minutes: int = Field(default=5, ge=0, le=1440)
    quiet_hours_enabled: bool = False
    quiet_start: str = "22:00"
    quiet_end: str = "06:00"

    @field_validator("quiet_start", "quiet_end")
    @classmethod
    def check_hhmm(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not _HHMM_RE.match(cleaned):
            raise ValueError("Time must be in HH:MM 24-hour format")
        return cleaned


class TelegramTestRequest(BaseModel):
    route_id: Optional[int] = None
    bot_token: Optional[str] = None
    chat_id: Optional[str] = None
    thread_id: Optional[int] = None
    channel_name: Optional[str] = None


class TelegramTestResponse(BaseModel):
    ok: bool
    message: str


class IncidentGroupOption(BaseModel):
    id: int
    name: str
    full_path: str


class IncidentTopRecurring(BaseModel):
    device_id: Optional[int] = None
    device_name: str
    group_path: str
    count: int


class IncidentSummary(BaseModel):
    total_incidents: int = 0
    ongoing_count: int = 0
    resolved_count: int = 0
    total_downtime_sec: int = 0
    avg_duration_sec: int = 0
    top_recurring_device: Optional[IncidentTopRecurring] = None


class IncidentItem(BaseModel):
    id: int
    device_id: Optional[int] = None
    device_exists: bool = False
    device_name: str
    ip_address: str
    group_id: Optional[int] = None
    group_path: str
    started_at: str
    resolved_at: Optional[str] = None
    duration_sec: int = 0
    status: Literal["ongoing", "resolved"]
    root_cause: Optional[str] = None
    notes: Optional[str] = None
    repeat_count: int = 1
    updated_by: Optional[str] = None
    updated_at: Optional[str] = None
    sensor_id: Optional[int] = None
    sensor_name: Optional[str] = None
    sensor_type: str = "ping"


class IncidentListResponse(BaseModel):
    items: list[IncidentItem] = Field(default_factory=list)
    summary: IncidentSummary
    groups: list[IncidentGroupOption] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 20
    total_pages: int = 1


class IncidentNoteUpdate(BaseModel):
    root_cause: Optional[str] = None
    notes: Optional[str] = None

    @field_validator("root_cause")
    @classmethod
    def clean_root_cause(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            return None
        if len(trimmed) > 200:
            raise ValueError("root_cause must not exceed 200 characters")
        return trimmed

    @field_validator("notes")
    @classmethod
    def clean_notes(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            return None
        if len(trimmed) > 2000:
            raise ValueError("notes must not exceed 2000 characters")
        return trimmed


class SnmpConfigIn(BaseModel):
    version: Literal["none", "2c", "3"] = "none"
    port: int = Field(default=161, ge=1, le=65535)
    timeout_sec: int = Field(default=3, ge=1, le=15)
    retries: int = Field(default=1, ge=0, le=3)
    community: Optional[str] = None
    clear_community: bool = False
    v3_username: Optional[str] = None
    v3_security_level: Literal["noAuthNoPriv", "authNoPriv", "authPriv"] = "authPriv"
    v3_auth_protocol: Literal["SHA", "SHA256", "MD5"] = "SHA"
    v3_auth_password: Optional[str] = None
    clear_auth_password: bool = False
    v3_priv_protocol: Literal["AES", "AES256", "DES"] = "AES"
    v3_priv_password: Optional[str] = None
    clear_priv_password: bool = False


class SnmpConfigMasked(BaseModel):
    version: str
    port: int
    timeout_sec: int
    retries: int
    v3_username: str = ""
    v3_security_level: str = "authPriv"
    v3_auth_protocol: str = "SHA"
    v3_priv_protocol: str = "AES"
    has_community: bool = False
    has_auth_password: bool = False
    has_priv_password: bool = False


class GroupSnmpConfigResponse(BaseModel):
    group_id: int
    config: Optional[SnmpConfigMasked] = None
    inherited_config: Optional[SnmpConfigMasked] = None
    inherited_from: Optional[str] = None


class DeviceSnmpConfigUpdate(BaseModel):
    snmp_inherit: bool = True
    config: Optional[SnmpConfigIn] = None


class DeviceSnmpConfigResponse(BaseModel):
    device_id: int
    snmp_inherit: bool
    config: Optional[SnmpConfigMasked] = None
    effective_config: Optional[SnmpConfigMasked] = None
    effective_source: Literal["device", "group", "none"]
    effective_source_name: Optional[str] = None


class SnmpTestRequest(BaseModel):
    snmp_inherit: Optional[bool] = None
    config: Optional[SnmpConfigIn] = None


class SnmpTestResponse(BaseModel):
    ok: bool
    sys_name: str = ""
    sys_descr: str = ""
    sys_object_id: str = ""
    uptime_sec: Optional[float] = None
    error: Optional[str] = None


class SnmpDiscoveredInterface(BaseModel):
    if_index: int
    if_descr: str
    if_name: str
    if_alias: str = ""
    admin_status: str
    oper_status: str
    oper_status_code: int
    speed_mbps: float
    supports_64bit: bool
    already_added: bool = False


class SnmpDiscoverInterfacesResponse(BaseModel):
    device_id: int
    interfaces: list[SnmpDiscoveredInterface] = Field(default_factory=list)


class SnmpSensorOut(BaseModel):
    id: int
    device_id: int
    name: str
    sensor_type: Literal["traffic", "system_health", "custom_oid", "custom_table"]
    is_active: bool
    poll_interval_sec: int
    config: dict[str, Any] = Field(default_factory=dict)
    thresholds: dict[str, Any] = Field(default_factory=dict)
    last_status: str
    last_value: Optional[dict[str, Any]] = None
    last_error: Optional[str] = None
    last_polled_at: Optional[str] = None
    created_at: str
    updated_at: str


class SnmpSensorCreateItem(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    sensor_type: Literal["traffic", "system_health", "custom_oid", "custom_table"]
    poll_interval_sec: int = Field(default=60, ge=10, le=3600)
    is_active: bool = True
    config: dict[str, Any] = Field(default_factory=dict)
    thresholds: dict[str, Any] = Field(default_factory=dict)


class SnmpSensorCreateRequest(BaseModel):
    sensors: list[SnmpSensorCreateItem] = Field(..., min_length=1, max_length=128)


class SnmpSensorUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    poll_interval_sec: Optional[int] = Field(default=None, ge=10, le=3600)
    is_active: Optional[bool] = None
    config: Optional[dict[str, Any]] = None
    thresholds: Optional[dict[str, Any]] = None


class SnmpHistoryPoint(BaseModel):
    timestamp: Optional[str] = None
    is_gap: bool = False
    status: Optional[str] = None
    value_1: Optional[float] = None
    value_2: Optional[float] = None
    value_3: Optional[float] = None
    values: Optional[dict[str, Optional[float]]] = None


class SnmpTableChannelStats(BaseModel):
    current: Optional[float] = None
    min: Optional[float] = None
    avg: Optional[float] = None
    max: Optional[float] = None


class SnmpTableChannelMeta(BaseModel):
    key: str
    name: str
    unit: str = ""
    mode: str = "gauge"
    stats: SnmpTableChannelStats


class SnmpHistorySummary(BaseModel):
    current_v1: Optional[float] = None
    avg_v1: Optional[float] = None
    min_v1: Optional[float] = None
    max_v1: Optional[float] = None
    current_v2: Optional[float] = None
    avg_v2: Optional[float] = None
    min_v2: Optional[float] = None
    max_v2: Optional[float] = None
    total_points: int = 0


class SnmpHistoryResponse(BaseModel):
    sensor: SnmpSensorOut
    range: str
    summary: SnmpHistorySummary
    points: list[SnmpHistoryPoint] = Field(default_factory=list)
    channels: list[SnmpTableChannelMeta] = Field(default_factory=list)


class SnmpInspectTableRequest(BaseModel):
    table_oid: str = Field(..., min_length=3, max_length=200)


class SnmpTableColumnInfo(BaseModel):
    sub_id: str
    full_oid: str
    sample_values: list[str] = Field(default_factory=list)
    detected_type: Literal["string", "numeric"] = "string"


class SnmpInspectTableResponse(BaseModel):
    table_oid: str
    columns: list[SnmpTableColumnInfo] = Field(default_factory=list)


class SnmpDiscoverTableChannelIn(BaseModel):
    key: str = Field(..., min_length=1, max_length=32)
    name: str = Field(..., min_length=1, max_length=120)
    column_oid: str = Field(..., min_length=1, max_length=200)


class SnmpDiscoverTableRequest(BaseModel):
    table_oid: str = Field(..., min_length=3, max_length=200)
    identification_column: str = Field(..., min_length=1, max_length=200)
    channel_columns: list[SnmpDiscoverTableChannelIn] = Field(..., min_length=1, max_length=10)


class SnmpDiscoveredTableRow(BaseModel):
    row_index: str
    identifier: str
    preview: dict[str, str] = Field(default_factory=dict)
    already_added: bool = False


class SnmpDiscoverTableResponse(BaseModel):
    table_oid: str
    identification_oid: str
    rows: list[SnmpDiscoveredTableRow] = Field(default_factory=list)


ChassisVendor = Literal["mikrotik", "fortigate", "cisco", "huawei", "juniper", "generic"]

VALID_CHASSIS_MODELS: dict[str, set[str]] = {
    "mikrotik": {
        "mikrotik_hex_rb750gr3",
        "mikrotik_rb951ui_2hnd",
        "mikrotik_rb4011igs",
        "mikrotik_ccr1009",
        "mikrotik_ccr1036_12g_4s",
        "mikrotik_ccr2004_16g_2s",
        "mikrotik_crs326_24g_2s",
    },
    "fortigate": {
        "fortigate_40f",
        "fortigate_60f",
        "fortigate_80f",
        "fortigate_100f",
        "fortigate_200f",
    },
    "cisco": {
        "cisco_isr4321",
        "cisco_isr4331",
        "cisco_c2960x_24",
        "cisco_c9200l_24p_4x",
        "cisco_c9200l_48p_4x",
    },
    "huawei": {
        "huawei_ne8000_m1d",
        "huawei_ne8000_m4",
    },
    "juniper": {
        "juniper_mx204",
        "juniper_mx104",
        "juniper_mx240",
    },
    "generic": {"generic_custom"},
}

VALID_MX104_MICS = {"mic_20x1ge_sfp", "mic_4x10ge_sfpp", "mic_10x1ge_2x10ge", "blank"}
VALID_MX240_MPCS = {"mpc_20x10ge_sfpp", "mpc_4x100ge_8x10ge", "mpc_24x1ge_4x10ge", "blank"}


class ChassisConfigModel(BaseModel):
    vendor: ChassisVendor
    model: str = Field(..., min_length=1, max_length=64)
    custom_rj45_count: int = Field(default=8, ge=0, le=48)
    custom_sfp_count: int = Field(default=2, ge=0, le=16)
    show_in_rack: bool = True
    rack_order: int = Field(default=0, ge=0, le=10000)
    port_mappings: dict[str, Optional[int]] = Field(default_factory=dict)
    slot_modules: Optional[dict[str, str]] = None

    @model_validator(mode="after")
    def validate_vendor_model(self):
        allowed = VALID_CHASSIS_MODELS.get(self.vendor, set())
        if self.model not in allowed:
            raise ValueError(f"Invalid model '{self.model}' for vendor '{self.vendor}'")
        if self.slot_modules:
            if self.model == "juniper_mx104":
                for slot_key, mod_id in self.slot_modules.items():
                    if slot_key not in ("mic_0_0", "mic_0_1", "mic_1_0", "mic_1_1"):
                        raise ValueError(f"Invalid MX104 MIC slot '{slot_key}'")
                    if mod_id not in VALID_MX104_MICS:
                        raise ValueError(f"Invalid MX104 MIC module '{mod_id}'")
            elif self.model == "juniper_mx240":
                for slot_key, mod_id in self.slot_modules.items():
                    if slot_key not in ("fpc1", "fpc2"):
                        raise ValueError(f"Invalid MX240 MPC slot '{slot_key}'")
                    if mod_id not in VALID_MX240_MPCS:
                        raise ValueError(f"Invalid MX240 MPC module '{mod_id}'")
        return self


class ChassisUpdateRequest(BaseModel):
    chassis_config: Optional[ChassisConfigModel] = None


class ChassisTrafficSensorBrief(BaseModel):
    id: int
    name: str
    if_index: Optional[int] = None
    if_descr: str = ""
    if_name: str = ""
    if_alias: str = ""
    if_speed_mbps: float = 0.0
    is_active: bool = True
    poll_interval_sec: int = 60
    thresholds: dict[str, Any] = Field(default_factory=dict)
    last_status: str = "unknown"
    in_bps: float = 0.0
    out_bps: float = 0.0
    oper_status: Optional[int] = None
    last_error: Optional[str] = None
    last_polled_at: Optional[str] = None


class ChassisHealthBrief(BaseModel):
    cpu_pct: Optional[float] = None
    mem_pct: Optional[float] = None
    uptime_sec: Optional[float] = None


class DeviceChassisResponse(BaseModel):
    device_id: int
    chassis_config: Optional[ChassisConfigModel] = None
    traffic_sensors: list[ChassisTrafficSensorBrief] = Field(default_factory=list)
    system_health: Optional[ChassisHealthBrief] = None
    snmp_auto_discovery: bool = True
    snmp_last_discovery_at: Optional[str] = None
    snmp_ignored_count: int = 0


class RackViewGroupOption(BaseModel):
    id: int
    name: str
    full_path: str
    depth: int = 0


class RackViewVlanMemberBrief(BaseModel):
    member_if_index: int
    member_if_name: str = ""
    physical_port_id: Optional[str] = None
    tagging_mode: Literal["tagged", "untagged"] = "tagged"


class RackViewVlanBrief(BaseModel):
    vlan_id: int
    vlan_name: str = ""
    oper_status: str = "unknown"
    subnets: list[str] = Field(default_factory=list)
    members: list[RackViewVlanMemberBrief] = Field(default_factory=list)


class RackViewAvailableVlan(BaseModel):
    vlan_id: int
    vlan_names: list[str] = Field(default_factory=list)
    device_count: int = 0
    port_count: int = 0


class RackViewDeviceItem(BaseModel):
    device_id: int
    name: str
    ip_address: str
    group_id: int
    group_name: str = ""
    group_path: str
    ping_status: str
    ping_latency_ms: float
    is_active: bool
    chassis_config: ChassisConfigModel
    traffic_sensors: list[ChassisTrafficSensorBrief] = Field(default_factory=list)
    system_health: Optional[ChassisHealthBrief] = None
    vlans: list[RackViewVlanBrief] = Field(default_factory=list)


class RackViewResponse(BaseModel):
    devices: list[RackViewDeviceItem] = Field(default_factory=list)
    groups: list[RackViewGroupOption] = Field(default_factory=list)
    available_vlans: list[RackViewAvailableVlan] = Field(default_factory=list)


class VlanMemberOut(BaseModel):
    member_if_index: int
    member_if_name: str = ""
    physical_port_id: Optional[str] = None
    tagging_mode: Literal["tagged", "untagged"] = "tagged"
    oper_status: str = "unknown"


class VlanTrafficSensorBrief(BaseModel):
    id: int
    name: str
    last_status: str = "unknown"
    in_bps: float = 0.0
    out_bps: float = 0.0
    if_speed_mbps: float = 0.0
    last_polled_at: Optional[str] = None


class DeviceVlanOut(BaseModel):
    vlan_id: int
    vlan_name: str = ""
    source_mib: str = "if-mib"
    vlan_if_index: Optional[int] = None
    vlan_if_name: Optional[str] = None
    oper_status: str = "unknown"
    subnets: list[str] = Field(default_factory=list)
    last_discovered_at: str
    members: list[VlanMemberOut] = Field(default_factory=list)
    traffic_sensor: Optional[VlanTrafficSensorBrief] = None


class PortTreeVlanItem(BaseModel):
    vlan_id: int
    vlan_name: str = ""
    tagging_mode: Literal["tagged", "untagged"] = "tagged"
    oper_status: str = "unknown"
    subnets: list[str] = Field(default_factory=list)
    vlan_if_index: Optional[int] = None
    vlan_if_name: Optional[str] = None
    traffic_sensor: Optional[VlanTrafficSensorBrief] = None


class PortTreeNodeOut(BaseModel):
    member_if_index: int
    member_if_name: str = ""
    physical_port_id: Optional[str] = None
    oper_status: str = "unknown"
    vlans: list[PortTreeVlanItem] = Field(default_factory=list)


class DeviceVlansResponse(BaseModel):
    device_id: int
    last_discovered_at: Optional[str] = None
    vlans: list[DeviceVlanOut] = Field(default_factory=list)
    port_tree: list[PortTreeNodeOut] = Field(default_factory=list)


class SnmpAutoDiscoverySettingsOut(BaseModel):
    enabled: bool = True
    interval_min: int = 5
    only_physical: bool = True
    exclude_regex: str = ""
    auto_map_chassis: bool = True
    notify_telegram: bool = False
    default_poll_sec: int = 60


class SnmpAutoDiscoverySettingsUpdate(BaseModel):
    enabled: bool = True
    interval_min: int = Field(5, ge=1, le=1440)
    only_physical: bool = True
    exclude_regex: str = ""
    auto_map_chassis: bool = True
    notify_telegram: bool = False
    default_poll_sec: int = Field(60, ge=10, le=3600)


class DeviceSnmpAutoDiscoveryUpdate(BaseModel):
    snmp_auto_discovery: Optional[bool] = None
    clear_ignored: bool = False


class SnmpAutoDiscoverAddedSensor(BaseModel):
    id: int
    name: str
    if_alias: str = ""
    if_speed_mbps: float = 0.0


class SnmpAutoDiscoverNowResponse(BaseModel):
    scanned_interfaces: int = 0
    added_count: int = 0
    added_sensors: list[SnmpAutoDiscoverAddedSensor] = Field(default_factory=list)
    mapped_ports: list[str] = Field(default_factory=list)
    last_discovery_at: Optional[str] = None


class SnmpSensorsWithMetaResponse(BaseModel):
    sensors: list[SnmpSensorOut] = Field(default_factory=list)
    snmp_auto_discovery: bool = True
    snmp_last_discovery_at: Optional[str] = None
    snmp_ignored_count: int = 0


# --- L2/L3 Topology & Patch Cable Matrix ---


class PortLinkCreate(BaseModel):
    source_device_id: int
    source_port_key: str = Field(..., min_length=1, max_length=128)
    target_device_id: int
    target_port_key: str = Field(..., min_length=1, max_length=128)
    cable_type: Literal["fiber_sm", "fiber_mm", "dac", "cat6a", "wireless", "virtual"] = "fiber_sm"
    link_speed: str = Field(default="", max_length=32)
    discovery_source: Literal["manual", "lldp", "cdp"] = "manual"
    notes: str = Field(default="", max_length=500)


class PortLinkOut(BaseModel):
    id: int
    source_device_id: int
    source_device_name: str = ""
    source_port_key: str
    target_device_id: int
    target_device_name: str = ""
    target_port_key: str
    cable_type: str = "fiber_sm"
    link_speed: str = ""
    discovery_source: str = "manual"
    notes: str = ""
    link_status: str = "up"
    created_at: str
    updated_at: str


class TopologyDiscoverRequest(BaseModel):
    device_ids: Optional[list[int]] = None
    auto_approve: bool = False


class TopologyNeighborCandidate(BaseModel):
    source_device_id: int
    source_device_name: str
    source_port_key: str
    target_device_id: Optional[int] = None
    target_device_name: str = ""
    target_port_key: str
    remote_sys_name: str = ""
    remote_mgmt_ip: str = ""
    discovery_source: Literal["lldp", "cdp"]
    already_linked: bool = False
    can_link: bool = False


class TopologyDiscoverResponse(BaseModel):
    scanned_devices: int = 0
    candidates: list[TopologyNeighborCandidate] = Field(default_factory=list)
    auto_created_count: int = 0


# --- Optical DDM/DOM & Hardware Sensors ---


class OpticalDdmMetricOut(BaseModel):
    id: int
    device_id: int
    port_key: str
    interface_name: str
    rx_power_dbm: Optional[float] = None
    tx_power_dbm: Optional[float] = None
    temperature_c: Optional[float] = None
    voltage_v: Optional[float] = None
    bias_current_ma: Optional[float] = None
    health_status: str = "normal"
    updated_at: str


class HardwareSensorOut(BaseModel):
    id: int
    device_id: int
    sensor_key: str
    sensor_type: str
    label: str
    numeric_value: Optional[float] = None
    unit: str = ""
    status: str = "ok"
    updated_at: str


class DeviceTelemetryResponse(BaseModel):
    device_id: int
    optical_ddm: list[OpticalDdmMetricOut] = Field(default_factory=list)
    hardware_sensors: list[HardwareSensorOut] = Field(default_factory=list)


class OpticalHistoryPoint(BaseModel):
    recorded_at: str
    rx_power_dbm: Optional[float] = None
    tx_power_dbm: Optional[float] = None
    temperature_c: Optional[float] = None


class OpticalHistoryResponse(BaseModel):
    device_id: int
    port_key: str
    range_key: str
    points: list[OpticalHistoryPoint] = Field(default_factory=list)


# --- BGP Peer & IPSec VPN Tunnel Monitor ---


class BgpPeerOut(BaseModel):
    id: int
    device_id: int
    peer_ip: str
    remote_asn: Optional[int] = None
    peer_description: str = ""
    session_state: str = "idle"
    accepted_prefixes: int = 0
    uptime_seconds: int = 0
    last_error: str = ""
    updated_at: str


class IpsecTunnelOut(BaseModel):
    id: int
    device_id: int
    tunnel_name: str
    phase2_name: str = ""
    local_gateway: str = ""
    remote_gateway: str = ""
    status: str = "down"
    rx_bytes: int = 0
    tx_bytes: int = 0
    uptime_seconds: int = 0
    updated_at: str


class DeviceRoutingVpnResponse(BaseModel):
    device_id: int
    bgp_peers: list[BgpPeerOut] = Field(default_factory=list)
    ipsec_tunnels: list[IpsecTunnelOut] = Field(default_factory=list)


class RoutingVpnSummaryDevice(BaseModel):
    device_id: int
    device_name: str
    ip_address: str
    bgp_total: int = 0
    bgp_established: int = 0
    ipsec_total: int = 0
    ipsec_up: int = 0


class RoutingVpnSummaryResponse(BaseModel):
    bgp_total: int = 0
    bgp_established: int = 0
    bgp_down: int = 0
    ipsec_total: int = 0
    ipsec_up: int = 0
    ipsec_down: int = 0
    devices: list[RoutingVpnSummaryDevice] = Field(default_factory=list)


class PushSubscriptionKeys(BaseModel):
    p256dh: str = Field(..., min_length=1, max_length=512)
    auth: str = Field(..., min_length=1, max_length=256)


class PushSubscribeRequest(BaseModel):
    endpoint: str = Field(..., min_length=1, max_length=2048)
    keys: PushSubscriptionKeys
    user_agent: str = Field(default="", max_length=512)


class PushUnsubscribeRequest(BaseModel):
    endpoint: str = Field(..., min_length=1, max_length=2048)


class PushVapidPublicKeyResponse(BaseModel):
    public_key: str
    enabled: bool = True


class PushTestResponse(BaseModel):
    sent: int
    total_subscriptions: int


# ---------------------------------------------------------------------------
# Schematic IP <-> IP Gateway Topology Map
# ---------------------------------------------------------------------------


class TopologyManualNodeCreate(BaseModel):
    label: str = Field(..., min_length=1, max_length=120)
    ip_address: str = Field(..., min_length=1, max_length=255)
    gateway_ip: str = Field(default="", max_length=255)
    group_name: str = Field(default="Default", max_length=120)
    notes: str = Field(default="", max_length=1000)

    @field_validator("ip_address")
    @classmethod
    def check_ip_address(cls, value: str) -> str:
        return validate_target_ip_or_hostname(value)

    @field_validator("gateway_ip")
    @classmethod
    def check_gateway_ip(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            return ""
        return validate_target_ip_or_hostname(cleaned)


class TopologyManualNodeUpdate(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=120)
    ip_address: Optional[str] = Field(default=None, min_length=1, max_length=255)
    gateway_ip: Optional[str] = Field(default=None, max_length=255)
    group_name: Optional[str] = Field(default=None, max_length=120)
    notes: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("ip_address")
    @classmethod
    def check_ip_address(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return validate_target_ip_or_hostname(value)

    @field_validator("gateway_ip")
    @classmethod
    def check_gateway_ip(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return ""
        return validate_target_ip_or_hostname(cleaned)


class TopologyCustomLinkCreate(BaseModel):
    source_key: str = Field(..., min_length=1, max_length=160)
    target_key: str = Field(..., min_length=1, max_length=160)
    label: str = Field(default="", max_length=160)
    link_role: Literal["primary", "backup"] = "primary"
    curve_offset: float = 0.0


class TopologyNodePositionItem(BaseModel):
    node_key: str = Field(..., min_length=1, max_length=160)
    pos_x: float
    pos_y: float


class TopologyNodePositionsBatch(BaseModel):
    positions: list[TopologyNodePositionItem] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Customizable Widgets (Hardware Health, Traffic, ICMP Latency)
# ---------------------------------------------------------------------------


class CustomWidgetSource(BaseModel):
    device_id: int
    source_type: Literal[
        "snmp_traffic",
        "snmp_health",
        "hardware_sensor",
        "optical_ddm",
        "icmp_ping",
        "custom_table",
        "synthetic_monitor",
    ]
    sensor_id: Optional[int] = None
    channel_id: Optional[int] = None
    sensor_key: Optional[str] = None
    port_key: Optional[str] = None
    metric_field: str = ""
    label: str = ""
    color: str = ""


class CustomWidgetConfig(BaseModel):
    sources: list[CustomWidgetSource] = Field(default_factory=list, max_length=6)
    warning_threshold: Optional[float] = None
    critical_threshold: Optional[float] = None
    unit_override: str = ""
    show_legend: bool = True


class CustomWidgetCreate(BaseModel):
    scope: Literal["shared", "personal"] = "shared"
    title: str = Field(..., min_length=1, max_length=120)
    category: Literal["hardware_health", "traffic", "icmp_latency", "custom_table", "synthetic_monitor"]
    chart_type: Literal["area", "line", "bar", "gauge_stat"] = "area"
    time_range: Literal["1h", "6h", "24h", "7d"] = "24h"
    width_span: Literal["third", "half", "two_thirds", "full"] = "half"
    config: CustomWidgetConfig = Field(default_factory=CustomWidgetConfig)


class CustomWidgetUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    category: Optional[Literal["hardware_health", "traffic", "icmp_latency", "custom_table", "synthetic_monitor"]] = None
    chart_type: Optional[Literal["area", "line", "bar", "gauge_stat"]] = None
    time_range: Optional[Literal["1h", "6h", "24h", "7d"]] = None
    width_span: Optional[Literal["third", "half", "two_thirds", "full"]] = None
    config: Optional[CustomWidgetConfig] = None


class CustomWidgetReorderRequest(BaseModel):
    scope: Literal["shared", "personal"] = "shared"
    ordered_ids: list[int] = Field(default_factory=list)
