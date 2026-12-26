import asyncio
import csv
import hashlib
import hmac
import io
import ipaddress
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import tempfile
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal, Optional, Union

import aiosqlite
import psutil
import pyotp
import segno
from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from branding import (
    BRANDING_SLOTS,
    SLOT_ORDER,
    delete_all_branding_assets,
    get_branding_asset_path,
    sanitize_svg_bytes,
    write_branding_asset,
)
from db import (
    ADMINISTRATOR_PERMISSIONS,
    DB_PATH,
    ensure_root_group,
    init_db,
    load_settings_row,
    load_snmp_auto_discovery_settings_row,
    load_telegram_settings_row,
    pruner_loop,
    to_utc_iso,
    utc_now_iso,
)
from engine import (
    get_engine_health,
    ping_all,
    ping_one_and_save,
    reset_device_flap_counter,
    scheduler_loop,
    update_runtime_config,
)
from gateway_topology_engine import (
    compute_topology_map_payload,
    gateway_polling_loop,
    poll_gateways_once,
)
from widgets_engine import (
    get_widget_metric_catalog,
    resolve_widget_data,
)
from schemas import (
    ActiveSessionItem,
    AllowedGroupOption,
    AppSettings,
    AppSettingsUpdate,
    AssignRoleRequest,
    AuditLogItem,
    AuditLogListResponse,
    AuthIdentifyRequest,
    AuthIdentifyResponse,
    AuthUserOut,
    AuthVerifyPasswordRequest,
    AuthVerifySetupTokenRequest,
    AuthVerifySetupTokenResponse,
    AuthVerifyTotpRequest,
    ChassisConfigModel,
    ChassisHealthBrief,
    ChassisTrafficSensorBrief,
    ChassisUpdateRequest,
    CustomWidgetCreate,
    CustomWidgetReorderRequest,
    CustomWidgetUpdate,
    DashboardSummary,
    DbStatsResponse,
    DeviceChassisResponse,
    DeviceCreate,
    DeviceHistoryDetail,
    DeviceHistoryLog,
    DeviceHistoryPoint,
    DeviceHistoryResponse,
    DeviceHistorySummary,
    PingHistoryItem,
    PingHistoryPageResponse,
    DeviceSnmpAutoDiscoveryUpdate,
    DeviceSnmpConfigResponse,
    DeviceSnmpConfigUpdate,
    DeviceUpdate,
    DeviceVlanOut,
    DeviceVlansResponse,
    ExportDeviceItem,
    ExportGroupItem,
    ExportPayload,
    GroupCreate,
    GroupSnmpConfigResponse,
    GroupSummary,
    GroupUpdate,
    IncidentGroupOption,
    IncidentItem,
    IncidentListResponse,
    IncidentNoteUpdate,
    IncidentSummary,
    IncidentTopRecurring,
    ImportRequest,
    ImportResponse,
    MapDeviceItem,
    MapDevicesResponse,
    MapGroupItem,
    PortTreeNodeOut,
    PortTreeVlanItem,
    PublicDeviceItem,
    PublicDisplaySettings,
    PublicGroupSummary,
    PublicSnmpSensorItem,
    PublicStatusResponse,
    PurgeLogsRequest,
    PurgeLogsResponse,
    RackViewAvailableVlan,
    RackViewDeviceItem,
    RackViewGroupOption,
    RackViewResponse,
    RackViewVlanBrief,
    RackViewVlanMemberBrief,
    RecentLog,
    RetentionResponse,
    RetentionUpdateRequest,
    RevokeOtherSessionsResponse,
    RevokeSessionResponse,
    RoleCreate,
    RoleOut,
    RoleUpdate,
    ServerHealthCpu,
    ServerHealthMemory,
    ServerHealthPollingWorker,
    ServerHealthResponse,
    ServerHealthScheduler,
    ServerHealthSse,
    SnmpAutoDiscoverAddedSensor,
    SnmpAutoDiscoverNowResponse,
    SnmpAutoDiscoverySettingsOut,
    SnmpAutoDiscoverySettingsUpdate,
    SnmpConfigIn,
    SnmpConfigMasked,
    SnmpDiscoverInterfacesResponse,
    SnmpDiscoverTableRequest,
    SnmpDiscoverTableResponse,
    SnmpDiscoveredInterface,
    SnmpDiscoveredTableRow,
    SnmpHistoryPoint,
    SnmpHistoryResponse,
    SnmpHistorySummary,
    SnmpInspectTableRequest,
    SnmpInspectTableResponse,
    SnmpSensorCreateRequest,
    SnmpSensorOut,
    SnmpSensorsWithMetaResponse,
    SnmpSensorUpdateRequest,
    SnmpTableChannelMeta,
    SnmpTableChannelStats,
    SnmpTableColumnInfo,
    SnmpTestRequest,
    SnmpTestResponse,
    StatusLinkCreate,
    BgpPeerOut,
    DeviceRoutingVpnResponse,
    DeviceTelemetryResponse,
    HardwareSensorOut,
    IpsecTunnelOut,
    OpticalDdmMetricOut,
    OpticalHistoryPoint,
    OpticalHistoryResponse,
    PortLinkCreate,
    PortLinkOut,
    PushSubscribeRequest,
    PushTestResponse,
    PushUnsubscribeRequest,
    PushVapidPublicKeyResponse,
    RoutingVpnSummaryDevice,
    RoutingVpnSummaryResponse,
    StatusLinkListResponse,
    StatusLinkOut,
    StatusLinkUpdate,
    TelegramGroupOption,
    TelegramRouteCreate,
    TelegramRouteOut,
    TelegramRouteUpdate,
    TelegramSettingsOut,
    TopologyCustomLinkCreate,
    TopologyManualNodeCreate,
    TopologyManualNodeUpdate,
    TopologyNodePositionsBatch,
    TelegramSettingsUpdate,
    TelegramTestRequest,
    TelegramTestResponse,
    TimePoint,
    TopologyDiscoverRequest,
    TopologyDiscoverResponse,
    TopologyNeighborCandidate,
    UserCreateRequest,
    UserToggleResponse,
    VacuumResponse,
    VALID_PERMISSIONS,
    VlanMemberOut,
    VlanTrafficSensorBrief,
    validate_coordinate_bounds,
)
from sse import hub
from web_push import get_vapid_config, send_web_push_alert
from incident_tracker import close_ongoing_incident_on_pause, reset_incident_streak
from snmp_engine import (
    OID_IF_ALIAS,
    OID_IF_DESCR,
    OID_IF_HIGH_SPEED,
    OID_IF_NAME,
    OID_IF_SPEED,
    _get_chassis_port_aliases,
    _norm_port_token,
    close_ongoing_snmp_incidents_on_pause,
    close_shared_snmp_engine,
    discover_and_sync_device_interfaces,
    discover_device_lldp_cdp,
    discover_device_vlans,
    discover_interfaces as snmp_discover_interfaces,
    discover_table_rows as snmp_discover_table_rows,
    get_eligible_discovery_device_ids,
    inspect_table_columns as snmp_inspect_table_columns,
    mask_snmp_config,
    merge_snmp_config,
    parse_snmp_config,
    poll_single_sensor,
    poll_single_sensor_by_id,
    prtg_unit_display,
    prtg_unit_group,
    reset_sensor_baseline,
    resolve_column_oid,
    resolve_group_inherited_snmp,
    resolve_snmp_credentials,
    run_global_snmp_auto_discovery,
    sanitize_snmp_error,
    snmp_auto_discovery_loop,
    snmp_get,
    walk_snmp_table,
    snmp_polling_loop,
    telemetry_polling_loop,
    test_snmp_connection,
)
from telegram_notifier import (
    build_test_message,
    format_downtime_duration,
    format_telegram_timestamp,
    send_telegram_message,
)
from notifier import (
    ALL_EVENT_TYPES as NOTIF_ALL_EVENT_TYPES,
    mask_channel_config,
    merge_and_encrypt_config,
    test_notification_channel,
)
from synthetic_engine import check_and_save_monitor, synthetic_polling_loop
from mtr_engine import format_mtr_plain_text, run_mtr_probe
from rbac import (
    ADMIN_ROLE_NAMES,
    ALL_PERMISSION_KEYS,
    assert_group_access,
    get_effective_allowed_groups,
    get_permissions_catalog_payload,
    is_super_admin_user,
    parse_json_str_list,
    user_has_permission,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
logger = logging.getLogger("pinger")

_frontend_dist_env = os.getenv("FRONTEND_DIST_DIR", "").strip()
FRONTEND_DIST = (
    Path(_frontend_dist_env)
    if _frontend_dist_env
    else Path(__file__).resolve().parent.parent / "frontend" / "dist"
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    db_lock = asyncio.Lock()
    conn = await init_db(DB_PATH)
    initial_settings = await load_settings_row(conn)
    update_runtime_config(
        polling_interval_sec=initial_settings["polling_interval_sec"],
        warn_latency_ms=initial_settings["warn_latency_ms"],
        flap_retries=initial_settings["flap_retries"],
    )
    app.state.db = conn
    app.state.db_path = DB_PATH
    app.state.db_lock = db_lock
    app.state.bg_tasks = set()
    app.state.settings = initial_settings
    app.state.started_at = datetime.now(timezone.utc)
    psutil.cpu_percent(interval=None)
    try:
        await asyncio.to_thread(get_vapid_config)
    except Exception as exc:
        logger.warning("Failed to warm VAPID config cache on startup: %s", exc)

    scheduler_task = asyncio.create_task(scheduler_loop(conn, db_lock))
    pruner_task = asyncio.create_task(pruner_loop(conn, db_lock))
    snmp_task = asyncio.create_task(snmp_polling_loop(conn, db_lock))
    snmp_discovery_task = asyncio.create_task(snmp_auto_discovery_loop(conn, db_lock))
    telemetry_task = asyncio.create_task(telemetry_polling_loop(conn, db_lock))
    gateway_task = asyncio.create_task(gateway_polling_loop(conn, db_lock))
    synthetic_task = asyncio.create_task(synthetic_polling_loop(conn, db_lock))
    app.state.scheduler_task = scheduler_task
    app.state.snmp_task = snmp_task
    app.state.snmp_discovery_task = snmp_discovery_task
    app.state.telemetry_task = telemetry_task
    app.state.gateway_task = gateway_task
    app.state.synthetic_task = synthetic_task

    try:
        yield
    finally:
        scheduler_task.cancel()
        pruner_task.cancel()
        snmp_task.cancel()
        snmp_discovery_task.cancel()
        telemetry_task.cancel()
        gateway_task.cancel()
        synthetic_task.cancel()
        for t in list(app.state.bg_tasks):
            t.cancel()
        await asyncio.gather(
            scheduler_task,
            pruner_task,
            snmp_task,
            snmp_discovery_task,
            telemetry_task,
            gateway_task,
            synthetic_task,
            return_exceptions=True,
        )
        close_shared_snmp_engine()
        await conn.close()


app = FastAPI(title="nodium Backend", lifespan=lifespan)

DEFAULT_CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:8080"]
_cors_env = os.getenv("CORS_ORIGINS", "").strip()
ALLOWED_CORS_ORIGINS = (
    [o.strip() for o in _cors_env.split(",") if o.strip()] if _cors_env else DEFAULT_CORS_ORIGINS
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_CORS_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"error": str(exc.detail)})


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=400, content={"error": str(exc)})


def _spawn_bg(request: Request, coro: Any) -> None:
    task = asyncio.create_task(coro)
    request.app.state.bg_tasks.add(task)
    task.add_done_callback(request.app.state.bg_tasks.discard)


# --- AUTHENTICATION & USERS ---

SESSION_COOKIE_NAME = "pinger_session"
SESSION_TTL_HOURS = 24
SESSION_IDLE_TIMEOUT_SECONDS = 1800
SESSION_ACTIVITY_THROTTLE_SECONDS = 60


def _parse_permissions(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        return [str(p) for p in raw]
    try:
        parsed = json.loads(str(raw))
        if isinstance(parsed, list):
            return [str(p) for p in parsed]
    except (TypeError, ValueError):
        pass
    return []


def _parse_allowed_status_groups(raw: Any) -> list[Union[int, str]]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
        if not isinstance(parsed, list):
            return []
        if "*" in parsed:
            return ["*"]
        result: list[int] = []
        seen: set[int] = set()
        for item in parsed:
            try:
                gid = int(item)
            except (TypeError, ValueError):
                continue
            if gid > 0 and gid not in seen:
                seen.add(gid)
                result.append(gid)
        return result
    except (TypeError, ValueError):
        return []


def get_user_auth_mode(is_sys_admin: bool, role_name: Optional[str]) -> Literal["totp", "password"]:
    """Administrators authenticate via TOTP; all other roles authenticate via password."""
    if is_sys_admin:
        return "totp"
    if (role_name or "").strip().lower() in ("administrator", "admin"):
        return "totp"
    return "password"


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def _verify_password(password: str, stored_hash: Optional[str]) -> bool:
    if not stored_hash or not stored_hash.startswith("scrypt$"):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3:
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=len(expected))
    return hmac.compare_digest(dk, expected)


def _row_to_user_out(row: Any) -> AuthUserOut:
    role_id = int(row["role_id"]) if row["role_id"] is not None else None
    role_name = str(row["role_name"]) if row["role_name"] is not None else None
    permissions = _parse_permissions(row["role_permissions"])
    is_sys_admin = (str(role_name or "").strip().lower() in ADMIN_ROLE_NAMES) or ("*" in permissions)
    if is_sys_admin:
        # Include '*' plus all catalog keys so both wildcard checks and legacy .includes(key) pass
        permissions = ["*", *ALL_PERMISSION_KEYS]
    raw_allowed = row["role_allowed_status_groups"] if "role_allowed_status_groups" in row.keys() else "[]"
    allowed_status_groups: list[Union[int, str]] = ["*"] if is_sys_admin else _parse_allowed_status_groups(raw_allowed)
    user_grp_raw = row["user_allowed_groups_json"] if "user_allowed_groups_json" in row.keys() else None
    role_grp_raw = row["role_allowed_groups_json"] if "role_allowed_groups_json" in row.keys() else "[]"
    if is_sys_admin:
        eff_allowed_groups: list[str] = []
    elif user_grp_raw is not None and str(user_grp_raw).strip() not in ("", "null"):
        eff_allowed_groups = parse_json_str_list(user_grp_raw)
    else:
        eff_allowed_groups = parse_json_str_list(role_grp_raw)
    auth_mode = get_user_auth_mode(is_sys_admin, role_name)
    totp_cfg = bool(row["totp_configured"])
    has_pw = bool(row["has_password"]) if "has_password" in row.keys() else False
    creds_configured = totp_cfg if auth_mode == "totp" else has_pw
    return AuthUserOut(
        id=int(row["id"]),
        username=str(row["username"]),
        is_active=bool(row["is_active"]),
        totp_configured=totp_cfg,
        auth_mode=auth_mode,
        credentials_configured=creds_configured,
        last_login_at=to_utc_iso(row["last_login_at"]),
        created_at=to_utc_iso(row["created_at"]) or "",
        role_id=role_id,
        role_name=role_name,
        is_system_admin=is_sys_admin,
        is_super_admin=is_sys_admin,
        permissions=permissions,
        allowed_status_groups=allowed_status_groups,
        allowed_groups=eff_allowed_groups,
    )


def _parse_utc_dt(value: Optional[str]) -> Optional[datetime]:
    iso = to_utc_iso(value)
    if not iso:
        return None
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


async def get_current_user(request: Request) -> AuthUserOut:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
                   u.last_login_at, u.created_at, u.allowed_groups_json AS user_allowed_groups_json,
                   u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS role_allowed_groups_json,
                   COALESCE(r.is_system, 0) AS role_is_system,
                   s.expires_at, s.last_activity_at, s.created_at AS session_created_at
            FROM user_sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE s.token = ?
            LIMIT 1
            """,
            (token,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="Session expired or invalid")

        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        expires_iso = to_utc_iso(row["expires_at"]) or ""
        if not expires_iso or expires_iso <= now_iso:
            await conn.execute("DELETE FROM user_sessions WHERE token = ?", (token,))
            await conn.commit()
            raise HTTPException(status_code=401, detail="Session expired")

        last_act_dt = _parse_utc_dt(row["last_activity_at"]) or _parse_utc_dt(row["session_created_at"])
        if not last_act_dt or (now_dt - last_act_dt).total_seconds() > SESSION_IDLE_TIMEOUT_SECONDS:
            await conn.execute("DELETE FROM user_sessions WHERE token = ?", (token,))
            await conn.commit()
            raise HTTPException(status_code=401, detail="Session expired due to inactivity")

        if not bool(row["is_active"]):
            await conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (row["id"],))
            await conn.commit()
            raise HTTPException(status_code=401, detail="This account is deactivated")

        is_bg_poll = request.headers.get("x-background-poll", "").strip() == "1"
        if (
            request.url.path != "/api/events"
            and not is_bg_poll
            and (now_dt - last_act_dt).total_seconds() >= SESSION_ACTIVITY_THROTTLE_SECONDS
        ):
            await conn.execute(
                "UPDATE user_sessions SET last_activity_at = ? WHERE token = ?",
                (now_iso, token),
            )
            await conn.commit()

    return _row_to_user_out(row)


async def require_super_admin(current_user: AuthUserOut = Depends(get_current_user)) -> AuthUserOut:
    if not is_super_admin_user(current_user):
        raise HTTPException(status_code=403, detail="Super Admin access required")
    return current_user


def require_permission(perm_key: str):
    """FastAPI dependency factory enforcing that the authenticated user holds perm_key."""
    async def _guard(current_user: AuthUserOut = Depends(get_current_user)) -> AuthUserOut:
        if not user_has_permission(current_user, perm_key):
            raise HTTPException(
                status_code=403,
                detail=f"Permission denied: '{perm_key}' is required",
            )
        return current_user

    return _guard


def require_any_permission(*perm_keys: str):
    async def _guard(current_user: AuthUserOut = Depends(get_current_user)) -> AuthUserOut:
        if any(user_has_permission(current_user, k) for k in perm_keys):
            return current_user
        raise HTTPException(
            status_code=403,
            detail=f"Permission denied: one of {list(perm_keys)} is required",
        )

    return _guard


TOTP_MAX_ATTEMPTS = 5
TOTP_IP_MAX_ATTEMPTS = 25
TOTP_WINDOW_SEC = 300
SETUP_TOKEN_TTL_HOURS = 24
_totp_ip_user_failures: dict[tuple[str, str], list[float]] = {}
_totp_user_failures: dict[str, list[float]] = {}
_totp_ip_failures: dict[str, list[float]] = {}


DEFAULT_TRUSTED_PROXY_IPS = "127.0.0.1,::1,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
_trusted_proxy_raw = os.getenv("TRUSTED_PROXY_IPS", DEFAULT_TRUSTED_PROXY_IPS)
TRUSTED_PROXY_NETWORKS: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
for _cidr in _trusted_proxy_raw.split(","):
    _cidr_clean = _cidr.strip()
    if not _cidr_clean:
        continue
    try:
        TRUSTED_PROXY_NETWORKS.append(ipaddress.ip_network(_cidr_clean, strict=False))
    except ValueError:
        logger.warning("Ignoring invalid TRUSTED_PROXY_IPS entry: %s", _cidr_clean)


def _is_trusted_proxy(remote_host: Optional[str]) -> bool:
    if not remote_host:
        return False
    try:
        addr = ipaddress.ip_address(remote_host.split("%", 1)[0].strip())
    except ValueError:
        return False
    return any(addr in net for net in TRUSTED_PROXY_NETWORKS)


def _get_client_ip(request: Request) -> str:
    direct_ip = request.client.host if request.client and request.client.host else "unknown"
    if not _is_trusted_proxy(direct_ip):
        return direct_ip
    xff = request.headers.get("x-forwarded-for", "").strip()
    if xff:
        # Walk right-to-left, skipping trusted proxy hops so a spoofed leftmost XFF header cannot bypass rate limits
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        for hop in reversed(parts):
            if not _is_trusted_proxy(hop):
                return hop
        if parts:
            return parts[0]
    xri = request.headers.get("x-real-ip", "").strip()
    if xri:
        return xri
    return direct_ip


def parse_user_agent(ua: Optional[str]) -> tuple[str, str]:
    """Lightweight User-Agent parser returning (browser, os) without external dependencies."""
    raw = (ua or "").strip()
    if not raw:
        return "API/Client", "Unknown"
    low = raw.lower()

    if "edg/" in low or "edge/" in low:
        browser = "Edge"
    elif "opr/" in low or "opera" in low:
        browser = "Opera"
    elif "chrome/" in low or "crios/" in low:
        browser = "Chrome"
    elif "firefox/" in low or "fxios/" in low:
        browser = "Firefox"
    elif "safari/" in low and "chrome/" not in low:
        browser = "Safari"
    else:
        browser = "API/Client"

    if "iphone" in low or "ipad" in low or "ipod" in low:
        os_name = "iOS"
    elif "android" in low:
        os_name = "Android"
    elif "windows" in low:
        os_name = "Windows"
    elif "mac os x" in low or "macintosh" in low:
        os_name = "macOS"
    elif "ubuntu" in low:
        os_name = "Ubuntu/Linux"
    elif "linux" in low:
        os_name = "Linux"
    else:
        os_name = "Unknown"

    return browser, os_name


async def record_audit_log(
    request: Request,
    actor: Optional[AuthUserOut],
    category: str,
    action: str,
    target: Optional[str] = None,
    details: Optional[str] = None,
    actor_username_override: Optional[str] = None,
    acquire_lock: bool = True,
) -> None:
    """Safely record an audit log entry without breaking the caller's main flow."""
    try:
        conn: aiosqlite.Connection = request.app.state.db
        lock: asyncio.Lock = request.app.state.db_lock
        actor_id = actor.id if actor else None
        actor_name = (
            actor.username
            if actor
            else (actor_username_override or "anonymous").strip() or "anonymous"
        )
        ip_addr = _get_client_ip(request)
        ts_iso = utc_now_iso()

        async def _write_row() -> None:
            await conn.execute(
                """
                INSERT INTO audit_logs (
                    timestamp, actor_user_id, actor_username, ip_address,
                    category, action, target, details
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (ts_iso, actor_id, actor_name, ip_addr, category, action, target, details),
            )
            await conn.commit()

        if acquire_lock:
            async with lock:
                await _write_row()
        else:
            await _write_row()
    except Exception as exc:
        logger.error("[audit] failed to record %s/%s: %s", category, action, exc)


def _prune_attempts(bucket: list[float], now_mono: float) -> list[float]:
    cutoff = now_mono - TOTP_WINDOW_SEC
    return [t for t in bucket if t > cutoff]


def _check_totp_rate_limit(client_ip: str, username: str) -> None:
    now_mono = time.monotonic()
    uname = username.strip().lower()
    ip_key = (client_ip, uname)

    ip_list = _prune_attempts(_totp_ip_user_failures.get(ip_key, []), now_mono)
    if ip_list:
        _totp_ip_user_failures[ip_key] = ip_list
    else:
        _totp_ip_user_failures.pop(ip_key, None)

    user_list = _prune_attempts(_totp_user_failures.get(uname, []), now_mono)
    if user_list:
        _totp_user_failures[uname] = user_list
    else:
        _totp_user_failures.pop(uname, None)

    ip_only_list = _prune_attempts(_totp_ip_failures.get(client_ip, []), now_mono)
    if ip_only_list:
        _totp_ip_failures[client_ip] = ip_only_list
    else:
        _totp_ip_failures.pop(client_ip, None)

    if (
        len(ip_list) >= TOTP_MAX_ATTEMPTS
        or len(user_list) >= TOTP_MAX_ATTEMPTS
        or len(ip_only_list) >= TOTP_IP_MAX_ATTEMPTS
    ):
        raise HTTPException(
            status_code=429,
            detail="Too many failed authenticator attempts. Please wait 5 minutes and try again.",
        )


def _record_totp_failure(client_ip: str, username: str) -> None:
    now_mono = time.monotonic()
    uname = username.strip().lower()
    ip_key = (client_ip, uname)
    _totp_ip_user_failures[ip_key] = _prune_attempts(_totp_ip_user_failures.get(ip_key, []), now_mono) + [now_mono]
    _totp_user_failures[uname] = _prune_attempts(_totp_user_failures.get(uname, []), now_mono) + [now_mono]
    _totp_ip_failures[client_ip] = _prune_attempts(_totp_ip_failures.get(client_ip, []), now_mono) + [now_mono]


def _clear_totp_failures(client_ip: str, username: str) -> None:
    uname = username.strip().lower()
    _totp_ip_user_failures.pop((client_ip, uname), None)
    _totp_user_failures.pop(uname, None)


def _hash_setup_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _issue_setup_token() -> tuple[str, str, str]:
    raw = secrets.token_urlsafe(24)
    expires_iso = (datetime.now(timezone.utc) + timedelta(hours=SETUP_TOKEN_TTL_HOURS)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    return raw, _hash_setup_token(raw), expires_iso


def is_cookie_secure(request: Request) -> bool:
    """Determine Secure cookie flag via COOKIE_SECURE env override or HTTPS scheme/proxy header."""
    override = os.getenv("COOKIE_SECURE", "").strip().lower()
    if override == "true":
        return True
    if override == "false":
        return False
    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return request.url.scheme == "https" or forwarded_proto == "https"


def is_system_admin(user: AuthUserOut) -> bool:
    """Return True if the user holds the system Administrator role or wildcard '*'."""
    return is_super_admin_user(user)


def check_no_escalation(current_user: AuthUserOut, target_perms: list[str]) -> None:
    """Reject attempts by non-system-admins to grant or modify permissions they do not possess."""
    if is_system_admin(current_user):
        return
    missing = set(target_perms) - set(current_user.permissions)
    if missing:
        raise HTTPException(status_code=403, detail="Cannot grant permissions you do not possess")


def get_allowed_status_group_ids(user: AuthUserOut) -> Union[set[int], Literal["*"]]:
    """Return '*' for full status group access or set of allowed integer group IDs."""
    if user.is_system_admin or is_system_admin(user) or "*" in user.allowed_status_groups:
        return "*"
    allowed: set[int] = set()
    for item in user.allowed_status_groups:
        try:
            gid = int(item)
            if gid > 0:
                allowed.add(gid)
        except (TypeError, ValueError):
            continue
    return allowed


async def can_share_group(user: AuthUserOut, group_id: int, conn: Optional[aiosqlite.Connection] = None) -> bool:
    """Check whether the user is authorized to manage shareable status links for group_id."""
    allowed = get_allowed_status_group_ids(user)
    if allowed == "*":
        if conn is None:
            return True
        cur = await conn.execute("SELECT 1 FROM groups WHERE id = ? LIMIT 1", (group_id,))
        return (await cur.fetchone()) is not None
    if group_id not in allowed:
        return False
    if conn is not None:
        cur = await conn.execute("SELECT 1 FROM groups WHERE id = ? LIMIT 1", (group_id,))
        return (await cur.fetchone()) is not None
    return True


def check_no_group_escalation(current_user: AuthUserOut, target_groups: list[Union[int, str]]) -> None:
    """Prevent non-Super Admin from granting shareable status group access beyond their own."""
    if current_user.is_system_admin or is_system_admin(current_user):
        return
    actor_allowed = get_allowed_status_group_ids(current_user)
    if actor_allowed == "*":
        return
    if "*" in target_groups:
        raise HTTPException(status_code=403, detail="Cannot grant access to all status groups")
    target_set = {int(g) for g in target_groups}
    if target_set - actor_allowed:
        raise HTTPException(status_code=403, detail="Cannot grant status group permissions you do not possess")


def _verify_totp_step(secret: str, code: str, last_step: Optional[int]) -> Optional[int]:
    """Verify 6-digit TOTP with valid_window=1 and reject replayed time-steps."""
    totp = pyotp.TOTP(str(secret))
    current_step = int(time.time()) // 30
    for offset in (0, -1, 1):
        step = current_step + offset
        if secrets.compare_digest(totp.at(step * 30), code):
            if last_step is not None and step <= last_step:
                raise HTTPException(
                    status_code=401,
                    detail="Authenticator code already used. Wait for the next 30-second code.",
                )
            return step
    return None


async def _issue_session_for_user(
    conn: aiosqlite.Connection,
    user_id: int,
    client_ip: str,
    user_agent_raw: str,
    now_iso: str,
) -> tuple[str, AuthUserOut]:
    expires_iso = (datetime.now(timezone.utc) + timedelta(hours=SESSION_TTL_HOURS)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    token = secrets.token_urlsafe(32)
    await conn.execute("DELETE FROM user_sessions WHERE expires_at <= ?", (now_iso,))
    await conn.execute(
        """
        INSERT INTO user_sessions (token, user_id, expires_at, last_activity_at, ip_address, user_agent, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (token, user_id, expires_iso, now_iso, client_ip, user_agent_raw, now_iso),
    )
    await conn.commit()

    cur_updated = await conn.execute(
        """
        SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
               u.last_login_at, u.created_at, u.allowed_groups_json AS user_allowed_groups_json,
               u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
               COALESCE(r.allowed_groups_json, '[]') AS role_allowed_groups_json,
               COALESCE(r.is_system, 0) AS role_is_system
        FROM users u
        LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = ?
        """,
        (user_id,),
    )
    updated_row = await cur_updated.fetchone()
    return token, _row_to_user_out(updated_row)


def _set_session_cookie(request: Request, response: Response, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_cookie_secure(request),
        path="/",
        max_age=SESSION_TTL_HOURS * 3600,
    )


async def _validate_setup_token_for_user(
    conn: aiosqlite.Connection,
    row: Any,
    provided_token: Optional[str],
) -> None:
    cur_any = await conn.execute(
        "SELECT 1 FROM users WHERE id != ? AND (totp_configured = 1 OR password_hash IS NOT NULL) LIMIT 1",
        (row["id"],),
    )
    has_configured_user = (await cur_any.fetchone()) is not None
    token_hash = row["setup_token_hash"]
    requires_setup_token = has_configured_user or (token_hash is not None)
    if not requires_setup_token:
        return
    provided = (provided_token or "").strip()
    if not provided:
        raise HTTPException(
            status_code=403,
            detail="Setup token required for first-time account activation",
        )
    expires_iso = to_utc_iso(row["setup_token_expires_at"]) or ""
    if (
        not token_hash
        or not expires_iso
        or expires_iso <= utc_now_iso()
        or not hmac.compare_digest(_hash_setup_token(provided), str(token_hash))
    ):
        raise HTTPException(status_code=403, detail="Invalid or expired setup token")


@app.post("/api/auth/identify", response_model=AuthIdentifyResponse)
async def auth_identify(body: AuthIdentifyRequest, request: Request):
    client_ip = _get_client_ip(request)
    _check_totp_rate_limit(client_ip, body.username)

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_secret, u.totp_configured, u.password_hash,
                   u.setup_token_hash, r.name AS role_name, COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE TRIM(LOWER(u.username)) = TRIM(LOWER(?))
            LIMIT 1
            """,
            (body.username,),
        )
        row = await cur.fetchone()
        if not row or not bool(row["is_active"]):
            _record_totp_failure(client_ip, body.username)
            raise HTTPException(status_code=401, detail="Invalid username or inactive account")

        role_name = str(row["role_name"]) if row["role_name"] is not None else None
        is_sys_admin = bool(row["role_is_system"])
        auth_mode = get_user_auth_mode(is_sys_admin, role_name)
        if auth_mode == "totp":
            requires_setup = not (bool(row["totp_secret"]) and bool(row["totp_configured"]))
        else:
            requires_setup = not bool(row["password_hash"])

        requires_setup_token = False
        if requires_setup:
            cur_any = await conn.execute(
                "SELECT 1 FROM users WHERE id != ? AND (totp_configured = 1 OR password_hash IS NOT NULL) LIMIT 1",
                (row["id"],),
            )
            has_configured_user = (await cur_any.fetchone()) is not None
            requires_setup_token = has_configured_user or (row["setup_token_hash"] is not None)

    return AuthIdentifyResponse(
        username=str(row["username"]),
        requires_setup=requires_setup,
        requires_setup_token=requires_setup_token,
        auth_mode=auth_mode,
    )


@app.post("/api/auth/verify-setup-token", response_model=AuthVerifySetupTokenResponse)
async def auth_verify_setup_token(body: AuthVerifySetupTokenRequest, request: Request):
    client_ip = _get_client_ip(request)
    _check_totp_rate_limit(client_ip, body.username)

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_secret, u.totp_configured, u.password_hash,
                   u.setup_token_hash, u.setup_token_expires_at,
                   r.name AS role_name, COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE TRIM(LOWER(u.username)) = TRIM(LOWER(?))
            LIMIT 1
            """,
            (body.username,),
        )
        row = await cur.fetchone()
        if not row or not bool(row["is_active"]):
            _record_totp_failure(client_ip, body.username)
            raise HTTPException(status_code=401, detail="Invalid username or inactive account")

        role_name = str(row["role_name"]) if row["role_name"] is not None else None
        auth_mode = get_user_auth_mode(bool(row["role_is_system"]), role_name)
        if auth_mode == "totp" and bool(row["totp_secret"]) and bool(row["totp_configured"]):
            raise HTTPException(status_code=400, detail="Account is already configured")
        if auth_mode == "password" and bool(row["password_hash"]):
            raise HTTPException(status_code=400, detail="Account is already configured")

        try:
            await _validate_setup_token_for_user(conn, row, body.setup_token)
        except HTTPException:
            _record_totp_failure(client_ip, body.username)
            raise

        username = str(row["username"])
        totp_secret_for_qr: Optional[str] = None
        if auth_mode == "totp":
            secret = row["totp_secret"]
            if not secret:
                secret = pyotp.random_base32()
                await conn.execute(
                    "UPDATE users SET totp_secret = ? WHERE id = ?",
                    (secret, row["id"]),
                )
                await conn.commit()
            totp_secret_for_qr = str(secret)

    if auth_mode == "totp" and totp_secret_for_qr is not None:
        uri = pyotp.TOTP(totp_secret_for_qr).provisioning_uri(name=username, issuer_name="nodium")
        qr_code = await asyncio.to_thread(
            lambda: segno.make(uri).svg_data_uri(scale=6, border=2, dark="#111827", light="#FFFFFF")
        )
        return AuthVerifySetupTokenResponse(
            username=username,
            auth_mode="totp",
            qr_uri=uri,
            qr_code=qr_code,
            manual_secret=totp_secret_for_qr,
        )

    return AuthVerifySetupTokenResponse(
        username=username,
        auth_mode="password",
    )


@app.post("/api/auth/verify-totp", response_model=AuthUserOut)
async def auth_verify_totp(body: AuthVerifyTotpRequest, request: Request, response: Response):
    client_ip = _get_client_ip(request)
    _check_totp_rate_limit(client_ip, body.username)

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_secret, u.totp_configured, u.last_totp_step,
                   u.setup_token_hash, u.setup_token_expires_at,
                   u.last_login_at, u.created_at,
                   r.name AS role_name, COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE TRIM(LOWER(u.username)) = TRIM(LOWER(?))
            LIMIT 1
            """,
            (body.username,),
        )
        row = await cur.fetchone()
        if not row or not bool(row["is_active"]) or not row["totp_secret"]:
            _record_totp_failure(client_ip, body.username)
            await record_audit_log(
                request,
                None,
                "auth",
                "auth.login_failed",
                target=body.username,
                details="Invalid username, inactive account, or TOTP not configured",
                actor_username_override=body.username,
                acquire_lock=False,
            )
            raise HTTPException(status_code=401, detail="Invalid username or authenticator code")

        role_name = str(row["role_name"]) if row["role_name"] is not None else None
        if get_user_auth_mode(bool(row["role_is_system"]), role_name) != "totp":
            raise HTTPException(status_code=400, detail="This account uses password authentication")

        if int(row["totp_configured"]) == 0:
            try:
                await _validate_setup_token_for_user(conn, row, body.setup_token)
            except HTTPException:
                _record_totp_failure(client_ip, body.username)
                raise

        secret = row["totp_secret"]
        last_step = int(row["last_totp_step"]) if row["last_totp_step"] is not None else None
        try:
            matched_step = _verify_totp_step(str(secret), body.code, last_step)
        except HTTPException:
            await record_audit_log(
                request,
                None,
                "auth",
                "auth.login_failed",
                target=str(row["username"]),
                details="Replayed TOTP code rejected",
                actor_username_override=str(row["username"]),
                acquire_lock=False,
            )
            raise
        if matched_step is None:
            _record_totp_failure(client_ip, body.username)
            await record_audit_log(
                request,
                None,
                "auth",
                "auth.login_failed",
                target=str(row["username"]),
                details="Invalid 6-digit authenticator code",
                actor_username_override=str(row["username"]),
                acquire_lock=False,
            )
            raise HTTPException(status_code=401, detail="Invalid username or authenticator code")

        _clear_totp_failures(client_ip, body.username)
        now_iso = utc_now_iso()
        user_agent_raw = (request.headers.get("user-agent") or "")[:512]

        await conn.execute(
            """
            UPDATE users
            SET totp_configured = 1,
                last_login_at = ?,
                last_totp_step = ?,
                setup_token_hash = NULL,
                setup_token_expires_at = NULL
            WHERE id = ?
            """,
            (now_iso, matched_step, row["id"]),
        )
        token, user_out = await _issue_session_for_user(conn, int(row["id"]), client_ip, user_agent_raw, now_iso)

    browser, os_name = parse_user_agent(user_agent_raw)
    await record_audit_log(
        request,
        user_out,
        "auth",
        "auth.login",
        target=user_out.username,
        details=f"{browser} on {os_name} (TOTP)",
    )
    _set_session_cookie(request, response, token)
    return user_out


@app.post("/api/auth/verify-password", response_model=AuthUserOut)
async def auth_verify_password(body: AuthVerifyPasswordRequest, request: Request, response: Response):
    client_ip = _get_client_ip(request)
    _check_totp_rate_limit(client_ip, body.username)

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.password_hash,
                   u.setup_token_hash, u.setup_token_expires_at,
                   r.name AS role_name, COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE TRIM(LOWER(u.username)) = TRIM(LOWER(?))
            LIMIT 1
            """,
            (body.username,),
        )
        row = await cur.fetchone()
        if not row or not bool(row["is_active"]):
            _record_totp_failure(client_ip, body.username)
            await record_audit_log(
                request,
                None,
                "auth",
                "auth.login_failed",
                target=body.username,
                details="Invalid username or inactive account (password login)",
                actor_username_override=body.username,
                acquire_lock=False,
            )
            raise HTTPException(status_code=401, detail="Invalid username or password")

        role_name = str(row["role_name"]) if row["role_name"] is not None else None
        if get_user_auth_mode(bool(row["role_is_system"]), role_name) != "password":
            raise HTTPException(status_code=400, detail="Administrator accounts must sign in with TOTP authenticator")

        stored_pw_hash = row["password_hash"]
        if not stored_pw_hash:
            try:
                await _validate_setup_token_for_user(conn, row, body.setup_token)
            except HTTPException:
                _record_totp_failure(client_ip, body.username)
                raise

    now_iso = utc_now_iso()
    user_agent_raw = (request.headers.get("user-agent") or "")[:512]

    if not stored_pw_hash:
        new_pw = body.new_password or ""
        confirm_pw = body.confirm_password or ""
        if new_pw != confirm_pw:
            raise HTTPException(status_code=400, detail="Passwords do not match")
        if len(new_pw) < 8:
            raise HTTPException(status_code=400, detail="Password must be at least 8 characters long")

        pw_hash = await asyncio.to_thread(_hash_password, new_pw)
        async with lock:
            await conn.execute(
                """
                UPDATE users
                SET password_hash = ?,
                    totp_secret = NULL,
                    totp_configured = 0,
                    last_totp_step = NULL,
                    setup_token_hash = NULL,
                    setup_token_expires_at = NULL,
                    last_login_at = ?
                WHERE id = ?
                """,
                (pw_hash, now_iso, row["id"]),
            )
            login_detail_suffix = "Password Setup & Login"
            _clear_totp_failures(client_ip, body.username)
            token, user_out = await _issue_session_for_user(conn, int(row["id"]), client_ip, user_agent_raw, now_iso)
    else:
        pw_ok = bool(body.password) and await asyncio.to_thread(_verify_password, body.password, str(stored_pw_hash))
        if not pw_ok:
            _record_totp_failure(client_ip, body.username)
            await record_audit_log(
                request,
                None,
                "auth",
                "auth.login_failed",
                target=str(row["username"]),
                details="Invalid password",
                actor_username_override=str(row["username"]),
            )
            raise HTTPException(status_code=401, detail="Invalid username or password")

        async with lock:
            await conn.execute(
                "UPDATE users SET last_login_at = ? WHERE id = ?",
                (now_iso, row["id"]),
            )
            login_detail_suffix = "Password"
            _clear_totp_failures(client_ip, body.username)
            token, user_out = await _issue_session_for_user(conn, int(row["id"]), client_ip, user_agent_raw, now_iso)

    browser, os_name = parse_user_agent(user_agent_raw)
    await record_audit_log(
        request,
        user_out,
        "auth",
        "auth.login",
        target=user_out.username,
        details=f"{browser} on {os_name} ({login_detail_suffix})",
    )
    _set_session_cookie(request, response, token)
    return user_out


@app.get("/api/auth/me", response_model=AuthUserOut)
async def auth_me(current_user: AuthUserOut = Depends(get_current_user)):
    return current_user


@app.post("/api/auth/logout")
async def auth_logout(request: Request, response: Response):
    token = request.cookies.get(SESSION_COOKIE_NAME)
    actor_user: Optional[AuthUserOut] = None
    if token:
        conn: aiosqlite.Connection = request.app.state.db
        lock: asyncio.Lock = request.app.state.db_lock
        async with lock:
            cur_u = await conn.execute(
                """
                SELECT u.id, u.username, u.is_active, u.totp_configured, u.last_login_at, u.created_at,
                       u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                       COALESCE(r.is_system, 0) AS role_is_system
                FROM user_sessions s
                JOIN users u ON u.id = s.user_id
                LEFT JOIN roles r ON r.id = u.role_id
                WHERE s.token = ?
                LIMIT 1
                """,
                (token,),
            )
            row_u = await cur_u.fetchone()
            if row_u:
                actor_user = _row_to_user_out(row_u)
            await conn.execute("DELETE FROM user_sessions WHERE token = ?", (token,))
            await conn.commit()
    if actor_user:
        await record_audit_log(
            request,
            actor_user,
            "auth",
            "auth.logout",
            target=actor_user.username,
        )
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        samesite="lax",
        httponly=True,
        secure=is_cookie_secure(request),
    )
    return {"status": "ok"}


@app.get("/api/users", response_model=list[AuthUserOut])
async def list_users(request: Request, _user: AuthUserOut = Depends(require_permission("users.view"))):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
                   u.last_login_at, u.created_at, u.allowed_groups_json AS user_allowed_groups_json,
                   u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS role_allowed_groups_json,
                   COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            ORDER BY LOWER(u.username) ASC
            """
        )
        rows = await cur.fetchall()
    return [_row_to_user_out(r) for r in rows]


@app.post("/api/users", status_code=201, response_model=AuthUserOut)
async def create_user(
    body: UserCreateRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("users.create")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_dup = await conn.execute(
            "SELECT 1 FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1",
            (body.username,),
        )
        if await cur_dup.fetchone():
            raise HTTPException(status_code=409, detail="Username already exists")

        now_iso = utc_now_iso()
        raw_setup_token, setup_hash, setup_expires = _issue_setup_token()
        allowed_grp_val = json.dumps(body.allowed_groups) if body.allowed_groups is not None else None
        cur_ins = await conn.execute(
            """
            INSERT INTO users (
                username, is_active, totp_secret, totp_configured,
                last_login_at, created_at, setup_token_hash, setup_token_expires_at, allowed_groups_json
            )
            VALUES (?, ?, NULL, 0, NULL, ?, ?, ?, ?)
            """,
            (body.username, 1 if body.is_active else 0, now_iso, setup_hash, setup_expires, allowed_grp_val),
        )
        user_id = int(cur_ins.lastrowid)
        await conn.commit()

        cur_row = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
                   u.last_login_at, u.created_at, u.allowed_groups_json AS user_allowed_groups_json,
                   u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS role_allowed_groups_json,
                   COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.id = ?
            """,
            (user_id,),
        )
        row = await cur_row.fetchone()
    user_out = _row_to_user_out(row)
    user_out.setup_token = raw_setup_token
    await record_audit_log(
        request,
        current_user,
        "user",
        "user.create",
        target=user_out.username,
        details=f"Created user #{user_id} (active={user_out.is_active})",
    )
    return user_out


@app.patch("/api/users/{user_id}/toggle", response_model=UserToggleResponse)
async def toggle_user(
    user_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("users.edit")),
):
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot deactivate your own active account")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute("SELECT id, username, is_active FROM users WHERE id = ?", (user_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")

        target_username = str(row["username"])
        next_active = 0 if bool(row["is_active"]) else 1
        if next_active == 0:
            cur_cnt = await conn.execute(
                "SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1 AND id != ?",
                (user_id,),
            )
            cnt_row = await cur_cnt.fetchone()
            if not cnt_row or int(cnt_row["cnt"]) == 0:
                raise HTTPException(status_code=400, detail="Cannot deactivate the last active user")

        await conn.execute("UPDATE users SET is_active = ? WHERE id = ?", (next_active, user_id))
        if next_active == 0:
            await conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "user",
        "user.toggle",
        target=target_username,
        details=f"Set active={bool(next_active)} for user #{user_id}",
    )
    return UserToggleResponse(id=user_id, is_active=bool(next_active))


@app.post("/api/users/{user_id}/reset-totp", response_model=AuthUserOut)
@app.post("/api/users/{user_id}/reset-credentials", response_model=AuthUserOut)
async def reset_user_totp(
    user_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("users.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute("SELECT id FROM users WHERE id = ?", (user_id,))
        if not await cur.fetchone():
            raise HTTPException(status_code=404, detail="User not found")

        raw_setup_token, setup_hash, setup_expires = _issue_setup_token()
        await conn.execute(
            """
            UPDATE users
            SET totp_secret = NULL,
                totp_configured = 0,
                last_totp_step = NULL,
                password_hash = NULL,
                setup_token_hash = ?,
                setup_token_expires_at = ?
            WHERE id = ?
            """,
            (setup_hash, setup_expires, user_id),
        )
        await conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
        await conn.commit()

        cur_updated = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
                   u.last_login_at, u.created_at,
                   u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                   COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.id = ?
            """,
            (user_id,),
        )
        updated_row = await cur_updated.fetchone()

    user_out = _row_to_user_out(updated_row)
    user_out.setup_token = raw_setup_token
    await record_audit_log(
        request,
        current_user,
        "user",
        "user.reset_credentials",
        target=user_out.username,
        details=f"Reset {user_out.auth_mode} credentials & revoked active sessions for user #{user_id}",
    )
    return user_out


@app.delete("/api/users/{user_id}", status_code=204)
async def delete_user(
    user_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("users.delete")),
):
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot delete your own active account")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute("SELECT id, username, is_active FROM users WHERE id = ?", (user_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found")

        target_username = str(row["username"])
        if bool(row["is_active"]):
            cur_cnt = await conn.execute(
                "SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1 AND id != ?",
                (user_id,),
            )
            cnt_row = await cur_cnt.fetchone()
            if not cnt_row or int(cnt_row["cnt"]) == 0:
                raise HTTPException(status_code=400, detail="Cannot delete the last active user")

        await conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
        await conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "user",
        "user.delete",
        target=target_username,
        details=f"Deleted user #{user_id}",
    )
    return Response(status_code=204)


# --- ROLES & PERMISSIONS (RBAC) ---


def _row_to_role_out(row: Any) -> RoleOut:
    is_sys = bool(row["is_system"])
    role_name = str(row["name"])
    is_admin_role = role_name.strip().lower() == "administrator"
    raw_allowed = row["allowed_status_groups"] if "allowed_status_groups" in row.keys() else "[]"
    allowed_status_groups: list[Union[int, str]] = ["*"] if is_admin_role else _parse_allowed_status_groups(raw_allowed)
    raw_grp = row["allowed_groups_json"] if "allowed_groups_json" in row.keys() else "[]"
    allowed_groups = [] if is_admin_role else parse_json_str_list(raw_grp)
    desc = str(row["description"] or "") if "description" in row.keys() else ""
    return RoleOut(
        id=int(row["id"]),
        name=role_name,
        description=desc,
        permissions=_parse_permissions(row["permissions"]),
        allowed_status_groups=allowed_status_groups,
        allowed_groups=allowed_groups,
        is_system=is_sys,
        user_count=int(row["user_count"] or 0),
        created_at=to_utc_iso(row["created_at"]) or "",
    )


async def _validate_allowed_status_groups_exist(
    conn: aiosqlite.Connection,
    allowed_groups: list[Union[int, str]],
) -> None:
    if not allowed_groups or allowed_groups == ["*"]:
        return
    ids = [int(g) for g in allowed_groups]
    placeholders = ",".join("?" for _ in ids)
    cur = await conn.execute(f"SELECT id FROM groups WHERE id IN ({placeholders})", ids)
    found = {int(r["id"]) for r in await cur.fetchall()}
    missing = set(ids) - found
    if missing:
        raise HTTPException(status_code=400, detail=f"Invalid group ID(s) in allowed_status_groups: {sorted(missing)}")


class UserAllowedGroupsUpdate(BaseModel):
    allowed_groups: Optional[list[str]] = None


@app.patch("/api/users/{user_id}/allowed-groups", response_model=AuthUserOut)
async def update_user_allowed_groups(
    user_id: int,
    body: UserAllowedGroupsUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_any_permission("users.manage", "users.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    val_json = json.dumps([g.strip() for g in body.allowed_groups if g.strip()]) if body.allowed_groups is not None else None
    async with lock:
        cur = await conn.execute("SELECT id, username FROM users WHERE id = ?", (user_id,))
        u = await cur.fetchone()
        if not u:
            raise HTTPException(status_code=404, detail="User not found")
        await conn.execute("UPDATE users SET allowed_groups_json = ? WHERE id = ?", (val_json, user_id))
        await conn.commit()
        cur_row = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
                   u.last_login_at, u.created_at, u.allowed_groups_json AS user_allowed_groups_json,
                   u.role_id, r.name AS role_name, r.permissions AS role_permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS role_allowed_groups_json,
                   COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.id = ?
            """,
            (user_id,),
        )
        row = await cur_row.fetchone()
    out = _row_to_user_out(row)
    await record_audit_log(
        request,
        current_user,
        "user",
        "user.allowed_groups.update",
        target=out.username,
        details=f"Updated user #{user_id} allowed_groups={out.allowed_groups}",
    )
    return out


@app.get("/api/roles/permissions-catalog")
async def get_roles_permissions_catalog(
    _user: AuthUserOut = Depends(get_current_user),
):
    return get_permissions_catalog_payload()


@app.get("/api/roles", response_model=list[RoleOut])
async def list_roles(
    request: Request,
    _user: AuthUserOut = Depends(require_any_permission("roles.view", "users.manage", "users.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT r.id, r.name, COALESCE(r.description, '') AS description, r.permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS allowed_groups_json,
                   r.is_system, r.created_at, COUNT(u.id) AS user_count
            FROM roles r
            LEFT JOIN users u ON u.role_id = r.id
            GROUP BY r.id
            ORDER BY r.is_system DESC, LOWER(r.name) ASC
            """
        )
        rows = await cur.fetchall()
    return [_row_to_role_out(r) for r in rows]


@app.get("/api/roles/{role_id}", response_model=RoleOut)
async def get_role(
    role_id: int,
    request: Request,
    _user: AuthUserOut = Depends(require_any_permission("roles.view", "users.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT r.id, r.name, COALESCE(r.description, '') AS description, r.permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS allowed_groups_json,
                   r.is_system, r.created_at, COUNT(u.id) AS user_count
            FROM roles r
            LEFT JOIN users u ON u.role_id = r.id
            WHERE r.id = ?
            GROUP BY r.id
            """,
            (role_id,),
        )
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Role not found")
    return _row_to_role_out(row)


@app.post("/api/roles", status_code=201, response_model=RoleOut)
async def create_role(
    body: RoleCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_any_permission("roles.manage", "users.create")),
):
    if "*" in body.permissions and not is_system_admin(current_user):
        raise HTTPException(status_code=403, detail="Only Administrator can assign wildcard '*' permission")
    check_no_escalation(current_user, body.permissions)
    check_no_group_escalation(current_user, body.allowed_status_groups)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    perms_json = json.dumps(body.permissions)
    allowed_status_json = json.dumps(body.allowed_status_groups)
    allowed_groups_json = json.dumps([g.strip() for g in body.allowed_groups if g.strip()])

    async with lock:
        await _validate_allowed_status_groups_exist(conn, body.allowed_status_groups)
        cur_dup = await conn.execute(
            "SELECT 1 FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1",
            (body.name,),
        )
        if await cur_dup.fetchone():
            raise HTTPException(status_code=409, detail="Role name already exists")

        cur_ins = await conn.execute(
            """
            INSERT INTO roles (name, description, permissions, allowed_status_groups, allowed_groups_json, is_system, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (body.name, body.description.strip(), perms_json, allowed_status_json, allowed_groups_json, now_iso, now_iso),
        )
        role_id = int(cur_ins.lastrowid)
        await conn.commit()

        cur_row = await conn.execute(
            """
            SELECT r.id, r.name, COALESCE(r.description, '') AS description, r.permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS allowed_groups_json,
                   r.is_system, r.created_at, COUNT(u.id) AS user_count
            FROM roles r
            LEFT JOIN users u ON u.role_id = r.id
            WHERE r.id = ?
            GROUP BY r.id
            """,
            (role_id,),
        )
        row = await cur_row.fetchone()
    role_out = _row_to_role_out(row)
    await record_audit_log(
        request,
        current_user,
        "role",
        "role.create",
        target=role_out.name,
        details=f"Created role #{role_id} with {len(role_out.permissions)} permission(s)",
    )
    return role_out


@app.post("/api/roles/{role_id}/clone", status_code=201, response_model=RoleOut)
async def clone_role(
    role_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_any_permission("roles.manage", "users.create")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        cur = await conn.execute("SELECT * FROM roles WHERE id = ?", (role_id,))
        src = await cur.fetchone()
        if not src:
            raise HTTPException(status_code=404, detail="Role not found")
        base_name = f"{src['name']} (Copy)"
        cand_name = base_name
        suffix = 2
        while True:
            cur_dup = await conn.execute("SELECT 1 FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1", (cand_name,))
            if not await cur_dup.fetchone():
                break
            cand_name = f"{src['name']} (Copy {suffix})"
            suffix += 1
        src_perms = _parse_permissions(src["permissions"])
        if "*" in src_perms and not is_system_admin(current_user):
            raise HTTPException(status_code=403, detail="Only Administrator can clone the Administrator role")
        cur_ins = await conn.execute(
            """
            INSERT INTO roles (name, description, permissions, allowed_status_groups, allowed_groups_json, is_system, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                cand_name,
                str(src["description"] or "") if "description" in src.keys() else "",
                src["permissions"],
                src["allowed_status_groups"] if "allowed_status_groups" in src.keys() else "[]",
                src["allowed_groups_json"] if "allowed_groups_json" in src.keys() else "[]",
                now_iso,
                now_iso,
            ),
        )
        new_id = int(cur_ins.lastrowid)
        await conn.commit()
        cur_row = await conn.execute(
            """
            SELECT r.id, r.name, COALESCE(r.description, '') AS description, r.permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS allowed_groups_json,
                   r.is_system, r.created_at, COUNT(u.id) AS user_count
            FROM roles r
            LEFT JOIN users u ON u.role_id = r.id
            WHERE r.id = ?
            GROUP BY r.id
            """,
            (new_id,),
        )
        row = await cur_row.fetchone()
    role_out = _row_to_role_out(row)
    await record_audit_log(
        request,
        current_user,
        "role",
        "role.clone",
        target=role_out.name,
        details=f"Cloned role #{role_id} -> #{new_id}",
    )
    return role_out


@app.put("/api/roles/{role_id}", response_model=RoleOut)
async def update_role(
    role_id: int,
    body: RoleUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_any_permission("roles.manage", "users.edit")),
):
    if "*" in body.permissions and not is_system_admin(current_user):
        raise HTTPException(status_code=403, detail="Only Administrator can assign wildcard '*' permission")
    check_no_escalation(current_user, body.permissions)
    check_no_group_escalation(current_user, body.allowed_status_groups)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    perms_json = json.dumps(body.permissions)
    allowed_status_json = json.dumps(body.allowed_status_groups)
    allowed_groups_json = json.dumps([g.strip() for g in body.allowed_groups if g.strip()])

    async with lock:
        cur = await conn.execute(
            "SELECT id, name, permissions, COALESCE(allowed_status_groups, '[]') AS allowed_status_groups, is_system FROM roles WHERE id = ?",
            (role_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Role not found")
        if str(existing["name"]).strip().lower() == "administrator":
            raise HTTPException(status_code=400, detail="System role 'Administrator' cannot be modified")
        check_no_escalation(current_user, _parse_permissions(existing["permissions"]))
        check_no_group_escalation(current_user, _parse_allowed_status_groups(existing["allowed_status_groups"]))
        await _validate_allowed_status_groups_exist(conn, body.allowed_status_groups)

        cur_dup = await conn.execute(
            "SELECT 1 FROM roles WHERE LOWER(name) = LOWER(?) AND id != ? LIMIT 1",
            (body.name, role_id),
        )
        if await cur_dup.fetchone():
            raise HTTPException(status_code=409, detail="Role name already exists")

        await conn.execute(
            """
            UPDATE roles
            SET name = ?, description = ?, permissions = ?, allowed_status_groups = ?, allowed_groups_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (body.name, body.description.strip(), perms_json, allowed_status_json, allowed_groups_json, now_iso, role_id),
        )
        await conn.commit()

        cur_row = await conn.execute(
            """
            SELECT r.id, r.name, COALESCE(r.description, '') AS description, r.permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS allowed_status_groups,
                   COALESCE(r.allowed_groups_json, '[]') AS allowed_groups_json,
                   r.is_system, r.created_at, COUNT(u.id) AS user_count
            FROM roles r
            LEFT JOIN users u ON u.role_id = r.id
            WHERE r.id = ?
            GROUP BY r.id
            """,
            (role_id,),
        )
        row = await cur_row.fetchone()
    role_out = _row_to_role_out(row)
    await record_audit_log(
        request,
        current_user,
        "role",
        "role.update",
        target=role_out.name,
        details=f"Updated role #{role_id} ({len(role_out.permissions)} permission(s))",
    )
    return role_out


@app.delete("/api/roles/{role_id}", status_code=204)
async def delete_role(
    role_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_any_permission("roles.manage", "users.delete")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT r.id, r.name, r.is_system, COUNT(u.id) AS user_count
            FROM roles r
            LEFT JOIN users u ON u.role_id = r.id
            WHERE r.id = ?
            GROUP BY r.id
            """,
            (role_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Role not found")
        if bool(existing["is_system"]):
            raise HTTPException(status_code=400, detail=f"Built-in system role '{existing['name']}' cannot be deleted")
        ucount = int(existing["user_count"] or 0)
        if ucount > 0:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot delete role '{existing['name']}' because {ucount} active user(s) are assigned to it",
            )

        role_name = str(existing["name"])
        await conn.execute("DELETE FROM roles WHERE id = ?", (role_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "role",
        "role.delete",
        target=role_name,
        details=f"Deleted role #{role_id}",
    )
    return Response(status_code=204)


@app.patch("/api/users/{user_id}/role", response_model=AuthUserOut)
async def assign_user_role(
    user_id: int,
    body: AssignRoleRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("users.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_u = await conn.execute(
            """
            SELECT u.id, u.is_active, u.role_id, u.totp_configured,
                   r.name AS role_name, COALESCE(r.is_system, 0) AS role_is_system,
                   r.permissions AS role_permissions,
                   COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.id = ?
            """,
            (user_id,),
        )
        user_row = await cur_u.fetchone()
        if not user_row:
            raise HTTPException(status_code=404, detail="User not found")

        if user_id != current_user.id and user_row["role_permissions"]:
            check_no_escalation(current_user, _parse_permissions(user_row["role_permissions"]))
            check_no_group_escalation(
                current_user, _parse_allowed_status_groups(user_row["role_allowed_status_groups"])
            )

        cur_r = await conn.execute(
            "SELECT id, name, COALESCE(is_system, 0) AS is_system, permissions, COALESCE(allowed_status_groups, '[]') AS allowed_status_groups FROM roles WHERE id = ?",
            (body.role_id,),
        )
        role_row = await cur_r.fetchone()
        if not role_row:
            raise HTTPException(status_code=404, detail="Role not found")

        new_perms = _parse_permissions(role_row["permissions"])
        check_no_escalation(current_user, new_perms)
        check_no_group_escalation(
            current_user, _parse_allowed_status_groups(role_row["allowed_status_groups"])
        )
        if user_id == current_user.id and ("users.edit" not in new_perms or "users.view" not in new_perms):
            raise HTTPException(
                status_code=400,
                detail="Cannot assign a role without user management permissions to your own account",
            )

        old_auth_mode = get_user_auth_mode(
            bool(user_row["role_is_system"]),
            str(user_row["role_name"]) if user_row["role_name"] is not None else None,
        )
        new_auth_mode = get_user_auth_mode(bool(role_row["is_system"]), str(role_row["name"]))

        await conn.execute("UPDATE users SET role_id = ? WHERE id = ?", (body.role_id, user_id))
        if old_auth_mode != new_auth_mode:
            await conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
            if new_auth_mode == "totp" and int(user_row["totp_configured"] or 0) == 0:
                await conn.execute(
                    "UPDATE users SET setup_token_hash = NULL, setup_token_expires_at = NULL WHERE id = ?",
                    (user_id,),
                )
        await conn.commit()

        cur_updated = await conn.execute(
            """
            SELECT u.id, u.username, u.is_active, u.totp_configured, (u.password_hash IS NOT NULL) AS has_password,
                   u.last_login_at, u.created_at,
                   u.role_id, r.name AS role_name, r.permissions AS role_permissions, COALESCE(r.allowed_status_groups, '[]') AS role_allowed_status_groups,
                   COALESCE(r.is_system, 0) AS role_is_system
            FROM users u
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.id = ?
            """,
            (user_id,),
        )
        updated_row = await cur_updated.fetchone()

    user_out = _row_to_user_out(updated_row)
    await record_audit_log(
        request,
        current_user,
        "user",
        "user.assign_role",
        target=user_out.username,
        details=f"Assigned role '{role_row['name']}' (#{body.role_id}) to user #{user_id}",
    )
    return user_out


# --- ADMIN SERVER HEALTH (SUPER ADMIN ONLY) ---


@app.get("/api/admin/server-health", response_model=ServerHealthResponse)
async def get_admin_server_health(
    request: Request,
    _admin: AuthUserOut = Depends(require_super_admin),
):
    now_dt = datetime.now(timezone.utc)
    started_at: Optional[datetime] = getattr(request.app.state, "started_at", None)
    uptime_seconds = max(0, int((now_dt - started_at).total_seconds())) if started_at else 0

    cpu_pct = round(float(psutil.cpu_percent(interval=None)), 1)
    cpu_cores = int(psutil.cpu_count(logical=True) or 1)
    load_avg_1m: Optional[float] = None
    if hasattr(os, "getloadavg"):
        try:
            load_avg_1m = round(float(os.getloadavg()[0]), 2)
        except (OSError, AttributeError):
            load_avg_1m = None

    vm = psutil.virtual_memory()
    proc_rss_mb = round(psutil.Process().memory_info().rss / (1024.0 * 1024.0), 1)
    used_mb = round(vm.used / (1024.0 * 1024.0), 1)
    total_mb = round(vm.total / (1024.0 * 1024.0), 1)

    engine_stats = get_engine_health()
    interval_sec = int(engine_stats["polling_interval_seconds"])
    last_cycle_at: Optional[datetime] = engine_stats["last_cycle_at"]
    last_error: Optional[str] = engine_stats["last_error"]
    last_duration_ms = float(engine_stats["last_cycle_duration_ms"])

    scheduler_task = getattr(request.app.state, "scheduler_task", None)
    if scheduler_task is None or scheduler_task.done():
        sched_status = "stopped"
    else:
        stale_limit = max(interval_sec * 3, 60)
        is_stale = last_cycle_at is not None and (now_dt - last_cycle_at).total_seconds() > stale_limit
        is_slow = last_duration_ms > (interval_sec * 1000.0)
        if last_error or is_stale or is_slow:
            sched_status = "degraded"
        else:
            sched_status = "running"

    return ServerHealthResponse(
        collected_at=now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        uptime_seconds=uptime_seconds,
        cpu=ServerHealthCpu(
            percent=cpu_pct,
            cores=cpu_cores,
            load_avg_1m=load_avg_1m,
        ),
        memory=ServerHealthMemory(
            percent=round(float(vm.percent), 1),
            used_mb=used_mb,
            total_mb=total_mb,
            process_rss_mb=proc_rss_mb,
        ),
        sse=ServerHealthSse(active_connections=hub.active_connections),
        polling_worker=ServerHealthPollingWorker(
            last_cycle_duration_ms=last_duration_ms,
            avg_cycle_duration_ms=float(engine_stats["avg_cycle_duration_ms"]),
            devices_polled_last_cycle=int(engine_stats["devices_polled_last_cycle"]),
            polling_interval_seconds=interval_sec,
            last_cycle_at=last_cycle_at.strftime("%Y-%m-%dT%H:%M:%SZ") if last_cycle_at else None,
        ),
        scheduler=ServerHealthScheduler(
            status=sched_status,
            last_error=last_error,
        ),
    )


# --- ADMIN DATABASE & SYSTEM MAINTENANCE (SUPER ADMIN ONLY) ---


def _resolve_active_db_path(request: Request) -> str:
    return getattr(request.app.state, "db_path", None) or os.getenv("DB_PATH", DB_PATH)


def _safe_file_size(path: str) -> int:
    try:
        return int(os.path.getsize(path)) if os.path.exists(path) else 0
    except OSError:
        return 0


def _get_db_file_sizes(db_path: str) -> tuple[int, int, int, int]:
    db_sz = _safe_file_size(db_path)
    wal_sz = _safe_file_size(f"{db_path}-wal")
    shm_sz = _safe_file_size(f"{db_path}-shm")
    return db_sz, wal_sz, shm_sz, db_sz + wal_sz + shm_sz


def _sqlite_online_backup(src_path: str, dst_path: str) -> None:
    src_conn = sqlite3.connect(src_path, timeout=15.0)
    dst_conn = sqlite3.connect(dst_path, timeout=15.0)
    try:
        with dst_conn:
            src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()


def _sqlite_checkpoint_and_vacuum(db_path: str, run_vacuum: bool) -> None:
    conn = sqlite3.connect(db_path, timeout=15.0, isolation_level=None)
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
        if run_vacuum:
            conn.execute("VACUUM;")
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
    finally:
        conn.close()


def _remove_file_quietly(path: str) -> None:
    try:
        if os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


@app.get("/api/admin/db/stats", response_model=DbStatsResponse)
async def get_admin_db_stats(
    request: Request,
    _admin: AuthUserOut = Depends(require_super_admin),
):
    db_path = _resolve_active_db_path(request)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_logs = await conn.execute(
            """
            SELECT COUNT(*) AS cnt,
                   MIN(checked_at) AS oldest_at,
                   MAX(checked_at) AS newest_at
            FROM ping_logs
            """
        )
        log_row = await cur_logs.fetchone()

        cur_snmp_logs = await conn.execute("SELECT COUNT(*) AS cnt FROM snmp_logs")
        snmp_log_row = await cur_snmp_logs.fetchone()

        cur_ret = await conn.execute(
            """
            SELECT COALESCE(log_retention_days, 30) AS retention_days,
                   last_retention_cleanup_at,
                   COALESCE(last_retention_deleted_rows, 0) AS deleted_rows
            FROM app_settings WHERE id = 1
            """
        )
        ret_row = await cur_ret.fetchone()

    db_sz, wal_sz, shm_sz, total_sz = await asyncio.to_thread(_get_db_file_sizes, db_path)
    return DbStatsResponse(
        db_size_bytes=db_sz,
        wal_size_bytes=wal_sz,
        shm_size_bytes=shm_sz,
        total_size_bytes=total_sz,
        ping_logs_count=int(log_row["cnt"] or 0) if log_row else 0,
        snmp_logs_count=int(snmp_log_row["cnt"] or 0) if snmp_log_row else 0,
        oldest_log_at=to_utc_iso(log_row["oldest_at"]) if log_row and log_row["oldest_at"] else None,
        newest_log_at=to_utc_iso(log_row["newest_at"]) if log_row and log_row["newest_at"] else None,
        retention_days=int(ret_row["retention_days"]) if ret_row else 30,
        last_retention_cleanup_at=(
            to_utc_iso(ret_row["last_retention_cleanup_at"])
            if ret_row and ret_row["last_retention_cleanup_at"]
            else None
        ),
        last_retention_deleted_rows=int(ret_row["deleted_rows"] or 0) if ret_row else 0,
    )


@app.get("/api/admin/db/backup")
async def download_admin_db_backup(
    request: Request,
    background_tasks: BackgroundTasks,
    current_user: AuthUserOut = Depends(require_super_admin),
):
    db_path = _resolve_active_db_path(request)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    def _create_temp_backup_file() -> str:
        tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".db")
        path = tmp.name
        tmp.close()
        return path

    tmp_path = await asyncio.to_thread(_create_temp_backup_file)

    try:
        async with lock:
            if conn.in_transaction:
                await conn.commit()
            await asyncio.to_thread(_sqlite_online_backup, db_path, tmp_path)
    except Exception:
        _remove_file_quietly(tmp_path)
        raise

    filename = f"nodium-backup-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}.db"
    background_tasks.add_task(_remove_file_quietly, tmp_path)
    await record_audit_log(
        request,
        current_user,
        "system",
        "system.db_backup",
        target=filename,
        details="Downloaded SQLite database backup",
    )
    return FileResponse(
        path=tmp_path,
        media_type="application/octet-stream",
        filename=filename,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.post("/api/admin/db/purge-logs", response_model=PurgeLogsResponse)
async def purge_admin_db_logs(
    body: PurgeLogsRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_super_admin),
):
    if body.mode == "device" and (body.device_id is None or body.device_id <= 0):
        raise HTTPException(status_code=400, detail="device_id is required when mode is 'device'")
    if body.mode == "older_than" and (body.older_than_days is None or body.older_than_days < 1):
        raise HTTPException(status_code=400, detail="older_than_days >= 1 is required when mode is 'older_than'")

    db_path = _resolve_active_db_path(request)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        _, _, _, size_before = await asyncio.to_thread(_get_db_file_sizes, db_path)

        if body.mode == "all":
            cur = await conn.execute("DELETE FROM ping_logs")
            cur_snmp = await conn.execute("DELETE FROM snmp_logs")
        elif body.mode == "device":
            cur_dev = await conn.execute("SELECT id FROM devices WHERE id = ?", (body.device_id,))
            if not await cur_dev.fetchone():
                raise HTTPException(status_code=404, detail="Device not found")
            cur = await conn.execute("DELETE FROM ping_logs WHERE device_id = ?", (body.device_id,))
            cur_snmp = await conn.execute("DELETE FROM snmp_logs WHERE device_id = ?", (body.device_id,))
        else:
            cutoff_iso = (
                datetime.now(timezone.utc) - timedelta(days=int(body.older_than_days or 30))
            ).strftime("%Y-%m-%dT%H:%M:%SZ")
            cur = await conn.execute(
                "DELETE FROM ping_logs WHERE checked_at < ?",
                (cutoff_iso,),
            )
            cur_snmp = await conn.execute(
                "DELETE FROM snmp_logs WHERE timestamp < ?",
                (cutoff_iso,),
            )

        deleted_rows = int(cur.rowcount or 0) + int(cur_snmp.rowcount or 0)
        await conn.commit()

        await asyncio.to_thread(_sqlite_checkpoint_and_vacuum, db_path, body.run_vacuum)
        _, _, _, size_after = await asyncio.to_thread(_get_db_file_sizes, db_path)

    await record_audit_log(
        request,
        current_user,
        "system",
        "system.db_purge",
        target=body.mode,
        details=f"Purged {deleted_rows} ping_logs rows (mode={body.mode}, vacuum={body.run_vacuum})",
    )
    return PurgeLogsResponse(
        deleted_rows=deleted_rows,
        vacuum_executed=body.run_vacuum,
        size_before_bytes=size_before,
        size_after_bytes=size_after,
        reclaimed_bytes=max(0, size_before - size_after),
    )


@app.post("/api/admin/db/vacuum", response_model=VacuumResponse)
async def run_admin_db_vacuum(
    request: Request,
    current_user: AuthUserOut = Depends(require_super_admin),
):
    db_path = _resolve_active_db_path(request)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        _, _, _, size_before = await asyncio.to_thread(_get_db_file_sizes, db_path)
        if conn.in_transaction:
            await conn.commit()
        await asyncio.to_thread(_sqlite_checkpoint_and_vacuum, db_path, True)
        _, _, _, size_after = await asyncio.to_thread(_get_db_file_sizes, db_path)

    reclaimed = max(0, size_before - size_after)
    await record_audit_log(
        request,
        current_user,
        "system",
        "system.db_vacuum",
        target="sqlite",
        details=f"VACUUM & checkpoint completed (reclaimed {reclaimed} bytes)",
    )
    return VacuumResponse(
        size_before_bytes=size_before,
        size_after_bytes=size_after,
        reclaimed_bytes=reclaimed,
        executed_at=utc_now_iso(),
    )


@app.put("/api/admin/db/retention", response_model=RetentionResponse)
async def update_admin_db_retention(
    body: RetentionUpdateRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_super_admin),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        await conn.execute(
            "UPDATE app_settings SET log_retention_days = ?, updated_at = ? WHERE id = 1",
            (body.retention_days, utc_now_iso()),
        )
        await conn.commit()
        cur = await conn.execute(
            """
            SELECT COALESCE(log_retention_days, 30) AS retention_days,
                   last_retention_cleanup_at,
                   COALESCE(last_retention_deleted_rows, 0) AS deleted_rows
            FROM app_settings WHERE id = 1
            """
        )
        row = await cur.fetchone()

    days_val = int(row["retention_days"]) if row else body.retention_days
    await record_audit_log(
        request,
        current_user,
        "system",
        "system.retention_update",
        target=f"{days_val}d",
        details=f"Updated ping_logs retention policy to {days_val} day(s)",
    )
    return RetentionResponse(
        retention_days=days_val,
        last_retention_cleanup_at=(
            to_utc_iso(row["last_retention_cleanup_at"])
            if row and row["last_retention_cleanup_at"]
            else None
        ),
        last_retention_deleted_rows=int(row["deleted_rows"] or 0) if row else 0,
    )


# --- SUPER ADMIN: AUDIT LOG & ACTIVE SESSION MANAGER ---


@app.get("/api/admin/audit-logs", response_model=AuditLogListResponse)
async def get_admin_audit_logs(
    request: Request,
    q: Optional[str] = Query(default=None),
    category: Optional[str] = Query(default=None),
    actor: Optional[str] = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    _admin: AuthUserOut = Depends(require_super_admin),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    conditions: list[str] = []
    params: list[Any] = []

    if q and q.strip():
        like_val = f"%{q.strip()}%"
        conditions.append(
            "(actor_username LIKE ? OR action LIKE ? OR COALESCE(target, '') LIKE ? OR COALESCE(details, '') LIKE ? OR ip_address LIKE ?)"
        )
        params.extend([like_val, like_val, like_val, like_val, like_val])

    if category and category.strip() and category.strip().lower() != "all":
        conditions.append("LOWER(category) = LOWER(?)")
        params.append(category.strip())

    if actor and actor.strip() and actor.strip().lower() != "all":
        conditions.append("LOWER(actor_username) = LOWER(?)")
        params.append(actor.strip())

    where_sql = (" WHERE " + " AND ".join(conditions)) if conditions else ""

    async with lock:
        cur_cnt = await conn.execute(f"SELECT COUNT(*) AS cnt FROM audit_logs{where_sql}", params)
        cnt_row = await cur_cnt.fetchone()
        total = int(cnt_row["cnt"] or 0) if cnt_row else 0

        total_pages = max(1, math.ceil(total / page_size))
        safe_page = min(page, total_pages)
        offset = (safe_page - 1) * page_size

        cur_rows = await conn.execute(
            f"""
            SELECT id, timestamp, actor_user_id, actor_username, ip_address, category, action, target, details
            FROM audit_logs
            {where_sql}
            ORDER BY timestamp DESC, id DESC
            LIMIT ? OFFSET ?
            """,
            [*params, page_size, offset],
        )
        rows = await cur_rows.fetchall()

        cur_actors = await conn.execute(
            """
            SELECT DISTINCT actor_username
            FROM audit_logs
            WHERE actor_username IS NOT NULL AND actor_username != ''
            ORDER BY LOWER(actor_username) ASC
            """
        )
        actor_rows = await cur_actors.fetchall()

    return AuditLogListResponse(
        items=[
            AuditLogItem(
                id=int(r["id"]),
                timestamp=to_utc_iso(r["timestamp"]) or str(r["timestamp"]),
                actor_user_id=int(r["actor_user_id"]) if r["actor_user_id"] is not None else None,
                actor_username=str(r["actor_username"] or "system"),
                ip_address=str(r["ip_address"] or "unknown"),
                category=str(r["category"] or "system"),
                action=str(r["action"] or ""),
                target=str(r["target"]) if r["target"] is not None else None,
                details=str(r["details"]) if r["details"] is not None else None,
            )
            for r in rows
        ],
        total=total,
        page=safe_page,
        page_size=page_size,
        total_pages=total_pages,
        actors=[str(r["actor_username"]) for r in actor_rows],
    )


@app.get("/api/admin/sessions", response_model=list[ActiveSessionItem])
async def get_admin_sessions(
    request: Request,
    _admin: AuthUserOut = Depends(require_super_admin),
):
    current_token = request.cookies.get(SESSION_COOKIE_NAME) or ""
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_dt = datetime.now(timezone.utc)
    now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    idle_cutoff_iso = (now_dt - timedelta(seconds=SESSION_IDLE_TIMEOUT_SECONDS)).strftime("%Y-%m-%dT%H:%M:%SZ")

    async with lock:
        await conn.execute(
            """
            DELETE FROM user_sessions
            WHERE expires_at <= ?
               OR COALESCE(last_activity_at, created_at) <= ?
            """,
            (now_iso, idle_cutoff_iso),
        )
        await conn.commit()

        cur = await conn.execute(
            """
            SELECT s.rowid AS session_id,
                   s.token AS session_token,
                   s.user_id,
                   u.username,
                   r.name AS role_name,
                   COALESCE(r.is_system, 0) AS is_system_admin,
                   COALESCE(NULLIF(s.ip_address, ''), 'unknown') AS ip_address,
                   COALESCE(s.user_agent, '') AS user_agent,
                   s.created_at,
                   COALESCE(s.last_activity_at, s.created_at) AS last_activity_at,
                   s.expires_at
            FROM user_sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN roles r ON r.id = u.role_id
            ORDER BY COALESCE(s.last_activity_at, s.created_at) DESC, s.rowid DESC
            """
        )
        rows = await cur.fetchall()

    items: list[ActiveSessionItem] = []
    for r in rows:
        ua_raw = str(r["user_agent"] or "")
        browser, os_name = parse_user_agent(ua_raw)
        is_current = bool(current_token and str(r["session_token"]) == current_token)
        items.append(
            ActiveSessionItem(
                session_id=int(r["session_id"]),
                user_id=int(r["user_id"]),
                username=str(r["username"]),
                role_name=str(r["role_name"]) if r["role_name"] is not None else None,
                is_system_admin=bool(r["is_system_admin"]),
                ip_address=str(r["ip_address"] or "unknown"),
                browser=browser,
                os=os_name,
                user_agent=ua_raw,
                created_at=to_utc_iso(r["created_at"]) or str(r["created_at"]),
                last_activity_at=to_utc_iso(r["last_activity_at"]) or str(r["last_activity_at"]),
                expires_at=to_utc_iso(r["expires_at"]) or str(r["expires_at"]),
                is_current=is_current,
            )
        )
    return items


@app.delete("/api/admin/sessions/{session_id}", response_model=RevokeSessionResponse)
async def revoke_admin_session(
    session_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_super_admin),
):
    current_token = request.cookies.get(SESSION_COOKIE_NAME) or ""
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT s.rowid AS session_id, s.token AS session_token, s.user_id, u.username
            FROM user_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.rowid = ?
            """,
            (session_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")

        if current_token and str(row["session_token"]) == current_token:
            raise HTTPException(status_code=400, detail="Cannot revoke your own current session")

        target_username = str(row["username"])
        await conn.execute("DELETE FROM user_sessions WHERE rowid = ?", (session_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "session",
        "session.revoke",
        target=target_username,
        details=f"Revoked active session #{session_id} for user '{target_username}'",
    )
    return RevokeSessionResponse(revoked=True, username=target_username)


@app.post("/api/admin/sessions/revoke-others", response_model=RevokeOtherSessionsResponse)
async def revoke_other_admin_sessions(
    request: Request,
    current_user: AuthUserOut = Depends(require_super_admin),
):
    current_token = request.cookies.get(SESSION_COOKIE_NAME) or ""
    if not current_token:
        raise HTTPException(status_code=400, detail="Current session token not found")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            "DELETE FROM user_sessions WHERE token != ?",
            (current_token,),
        )
        revoked_count = int(cur.rowcount or 0)
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "session",
        "session.revoke_others",
        target="all_other_sessions",
        details=f"Revoked {revoked_count} other active session(s)",
    )
    return RevokeOtherSessionsResponse(revoked_count=revoked_count)


# --- SSE ---

@app.get("/api/events")
async def sse_events(current_user: AuthUserOut = Depends(get_current_user)):
    if not hub.can_subscribe(current_user.id):
        raise HTTPException(status_code=429, detail="Too many active SSE connections")
    return StreamingResponse(
        hub.event_stream(current_user.id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# --- GROUPS ---

GROUP_TREE_CTE = """
WITH RECURSIVE group_tree AS (
    SELECT
        id,
        name,
        parent_id,
        created_at,
        name AS full_path,
        0 AS depth
    FROM groups
    WHERE parent_id IS NULL
    UNION ALL
    SELECT
        g.id,
        g.name,
        g.parent_id,
        g.created_at,
        gt.full_path || ' / ' || g.name AS full_path,
        gt.depth + 1 AS depth
    FROM groups g
    JOIN group_tree gt ON g.parent_id = gt.id
)
"""


async def _is_root_group(conn: aiosqlite.Connection, group_id: int) -> bool:
    cur = await conn.execute(
        "SELECT 1 FROM groups WHERE id = ? AND parent_id IS NULL AND LOWER(name) = 'root' LIMIT 1",
        (group_id,),
    )
    return (await cur.fetchone()) is not None


async def _get_subtree_group_ids(conn: aiosqlite.Connection, root_group_id: int) -> list[int]:
    cur = await conn.execute(
        """
        WITH RECURSIVE subtree AS (
            SELECT id FROM groups WHERE id = ?
            UNION ALL
            SELECT g.id FROM groups g JOIN subtree s ON g.parent_id = s.id
        )
        SELECT id FROM subtree
        """,
        (root_group_id,),
    )
    rows = await cur.fetchall()
    return [int(r["id"]) for r in rows]


@app.get("/api/groups", dependencies=[Depends(require_permission("device.view"))])
async def get_groups(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, parent_id, created_at, full_path, depth
            FROM group_tree
            ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
            """
        )
        rows = await cur.fetchall()
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "parent_id": r["parent_id"],
            "full_path": r["full_path"],
            "depth": int(r["depth"]),
            "created_at": to_utc_iso(r["created_at"]) or "",
        }
        for r in rows
    ]


@app.post("/api/groups", status_code=201)
async def create_group(
    body: GroupCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.add_group")),
):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="name is required")
    parent_id = body.parent_id
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        if parent_id is not None:
            cur_p = await conn.execute("SELECT id FROM groups WHERE id = ?", (parent_id,))
            if not await cur_p.fetchone():
                raise HTTPException(status_code=404, detail="parent group not found")
        try:
            cur = await conn.execute(
                "INSERT INTO groups(name, parent_id, created_at) VALUES(?, ?, ?)",
                (name, parent_id, now_iso),
            )
            await conn.commit()
            gid = int(cur.lastrowid)
        except aiosqlite.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"group name already exists in this parent ({exc})")

        cur_out = await conn.execute(
            GROUP_TREE_CTE
            + " SELECT id, name, parent_id, created_at, full_path, depth FROM group_tree WHERE id = ?",
            (gid,),
        )
        created_row = await cur_out.fetchone()

    full_path = created_row["full_path"] if created_row else name
    await record_audit_log(
        request,
        current_user,
        "group",
        "group.create",
        target=full_path,
        details=f"Created group #{gid} (parent_id={parent_id})",
    )
    if created_row:
        return {
            "id": created_row["id"],
            "name": created_row["name"],
            "parent_id": created_row["parent_id"],
            "full_path": created_row["full_path"],
            "depth": int(created_row["depth"]),
            "created_at": to_utc_iso(created_row["created_at"]) or now_iso,
        }
    return {"id": gid, "name": name, "parent_id": parent_id, "full_path": name, "depth": 0, "created_at": now_iso}


@app.put("/api/groups/{group_id}")
async def update_group(
    group_id: int,
    body: GroupUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, name, parent_id FROM groups WHERE id = ?", (group_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="group not found")

        is_root = existing["parent_id"] is None and str(existing["name"]).lower() == "root"

        new_name = existing["name"]
        if body.name is not None:
            stripped = body.name.strip()
            if not stripped:
                raise HTTPException(status_code=400, detail="name is required")
            new_name = stripped

        new_parent_id = body.parent_id if "parent_id" in body.model_fields_set else existing["parent_id"]

        if is_root and (new_name != "root" or new_parent_id is not None):
            raise HTTPException(status_code=400, detail="Default 'root' group cannot be renamed or moved")

        if new_parent_id is not None:
            cur_p = await conn.execute("SELECT id FROM groups WHERE id = ?", (new_parent_id,))
            if not await cur_p.fetchone():
                raise HTTPException(status_code=404, detail="parent group not found")

            # Anti-circular reference check: block moving group into itself or any descendant
            cur_circ = await conn.execute(
                """
                WITH RECURSIVE descendants AS (
                    SELECT id FROM groups WHERE id = ?
                    UNION ALL
                    SELECT g.id FROM groups g JOIN descendants d ON g.parent_id = d.id
                )
                SELECT 1 FROM descendants WHERE id = ? LIMIT 1
                """,
                (group_id, new_parent_id),
            )
            if await cur_circ.fetchone():
                raise HTTPException(
                    status_code=400,
                    detail="Cannot move a group into itself or its own descendant",
                )

        try:
            await conn.execute(
                "UPDATE groups SET name = ?, parent_id = ? WHERE id = ?",
                (new_name, new_parent_id, group_id),
            )
            await conn.commit()
        except aiosqlite.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"group name already exists in this parent ({exc})")

    await record_audit_log(
        request,
        current_user,
        "group",
        "group.update",
        target=new_name,
        details=f"Updated group #{group_id} (parent_id={new_parent_id})",
    )
    return {"id": group_id, "name": new_name, "parent_id": new_parent_id}


@app.delete("/api/groups/{group_id}", status_code=204)
async def delete_group(
    group_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    dev_ids_to_reset: list[int] = []
    target_group_name = f"group#{group_id}"
    async with lock:
        if await _is_root_group(conn, group_id):
            msg = "Default 'root' group cannot be deleted"
            return JSONResponse(status_code=400, content={"detail": msg, "error": msg})

        cur_g = await conn.execute("SELECT name FROM groups WHERE id = ?", (group_id,))
        g_row = await cur_g.fetchone()
        if g_row:
            target_group_name = str(g_row["name"])

        subtree_ids = await _get_subtree_group_ids(conn, group_id)
        if not subtree_ids:
            return Response(status_code=204)

        placeholders = ",".join("?" for _ in subtree_ids)
        cur_devs = await conn.execute(
            f"SELECT id FROM devices WHERE group_id IN ({placeholders})",
            subtree_ids,
        )
        dev_ids_to_reset = [int(r["id"]) for r in await cur_devs.fetchall()]

        if dev_ids_to_reset:
            dev_ph = ",".join("?" for _ in dev_ids_to_reset)
            await conn.execute(f"DELETE FROM ping_logs WHERE device_id IN ({dev_ph})", dev_ids_to_reset)
            await conn.execute(f"DELETE FROM devices WHERE id IN ({dev_ph})", dev_ids_to_reset)

        # Delete deepest children first to satisfy FK even if PRAGMA foreign_keys behaves strictly
        for gid in reversed(subtree_ids):
            await conn.execute("DELETE FROM groups WHERE id = ?", (gid,))
        await conn.commit()

    for did in dev_ids_to_reset:
        reset_device_flap_counter(did)
    await record_audit_log(
        request,
        current_user,
        "group",
        "group.delete",
        target=target_group_name,
        details=f"Deleted group #{group_id} ({len(subtree_ids)} group(s), {len(dev_ids_to_reset)} device(s))",
    )
    return Response(status_code=204)


# --- DEVICES ---

@app.get("/api/devices")
async def get_devices(
    request: Request,
    group_id: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=""),
    current_user: AuthUserOut = Depends(require_permission("devices.view")),
):
    search = f"%{q or ''}%"
    cte_prefix = ""
    extra_filter = ""
    args: list[Any] = []

    if group_id and group_id.strip():
        try:
            gid = int(group_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid group_id")
        cte_prefix = """
            WITH RECURSIVE subtree(id) AS (
                SELECT ?
                UNION ALL
                SELECT g.id FROM groups g JOIN subtree s ON g.parent_id = s.id
            )
        """
        extra_filter = " AND d.group_id IN (SELECT id FROM subtree)"
        args.append(gid)

    args.extend([search, search])
    query = (
        cte_prefix
        + """
        SELECT d.id, d.group_id, COALESCE(g.name, 'root') AS group_name, d.name, d.ip_address,
            COALESCE(d.gateway_ip, '') AS gateway_ip,
            d.timeout_sec, d.packet_size_bytes, d.ping_method, d.ping_count,
            d.ping_delay_ms, d.notes, d.is_active, d.last_status,
            d.last_avg_ms, d.last_min_ms, d.last_max_ms, d.last_packet_loss,
            d.last_checked_at, d.latitude, d.longitude, d.created_at, d.chassis_config
        FROM devices d LEFT JOIN groups g ON g.id=d.group_id
        WHERE (d.name LIKE ? OR d.ip_address LIKE ?)
        """
        + extra_filter
        + " ORDER BY g.name, d.name"
    )

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(query, args)
        rows = await cur.fetchall()
        allowed_groups = get_effective_allowed_groups(current_user)
        if allowed_groups is not None:
            rows = [r for r in rows if str(r["group_name"] or "").strip().lower() in allowed_groups]
        cur_sc = await conn.execute(
            """
            SELECT device_id,
                   COUNT(*) AS total_cnt,
                   SUM(CASE WHEN is_active = 1 AND last_status = 'up' THEN 1 ELSE 0 END) AS up_cnt,
                   SUM(CASE WHEN is_active = 1 AND last_status = 'warning' THEN 1 ELSE 0 END) AS warn_cnt,
                   SUM(CASE WHEN is_active = 1 AND last_status = 'down' THEN 1 ELSE 0 END) AS down_cnt
            FROM snmp_sensors
            GROUP BY device_id
            """
        )
        snmp_counts = {
            int(sr["device_id"]): (
                int(sr["total_cnt"] or 0),
                int(sr["up_cnt"] or 0),
                int(sr["warn_cnt"] or 0),
                int(sr["down_cnt"] or 0),
            )
            for sr in await cur_sc.fetchall()
        }
        cur_gw = await conn.execute("SELECT ip, status, latency_ms FROM gateway_monitors")
        gw_monitors = {str(gr["ip"]): dict(gr) for gr in await cur_gw.fetchall()}

    def _dev_gw_fields(row: Any) -> dict[str, Any]:
        gw_ip = str(row["gateway_ip"] or "").strip()
        gw_row = gw_monitors.get(gw_ip) if gw_ip else None
        gw_status = str(gw_row["status"]) if gw_row else None
        gw_lat = float(gw_row["latency_ms"]) if gw_row and gw_row["latency_ms"] is not None else None
        dev_st = str(row["last_status"] or "UNKNOWN").upper()
        cause = None
        if dev_st == "DOWN":
            cause = "gateway_down" if (gw_ip and gw_status == "down") else "device_down"
        return {
            "gateway_ip": gw_ip,
            "gateway_status": gw_status,
            "gateway_latency_ms": gw_lat,
            "outage_cause": cause,
        }

    return [
        {
            "id": r["id"],
            "group_id": r["group_id"],
            "group_name": r["group_name"],
            "name": r["name"],
            "ip_address": r["ip_address"],
            **_dev_gw_fields(r),
            "timeout_sec": r["timeout_sec"],
            "packet_size_bytes": r["packet_size_bytes"],
            "ping_method": r["ping_method"],
            "ping_count": r["ping_count"],
            "ping_delay_ms": r["ping_delay_ms"],
            "notes": r["notes"] or "",
            "is_active": bool(r["is_active"]),
            "last_status": r["last_status"] or "UNKNOWN",
            "last_avg_ms": float(r["last_avg_ms"] or 0.0),
            "last_min_ms": float(r["last_min_ms"] or 0.0),
            "last_max_ms": float(r["last_max_ms"] or 0.0),
            "last_packet_loss": float(r["last_packet_loss"] or 0.0),
            "last_checked_at": to_utc_iso(r["last_checked_at"]),
            "latitude": float(r["latitude"]) if r["latitude"] is not None else None,
            "longitude": float(r["longitude"]) if r["longitude"] is not None else None,
            "created_at": to_utc_iso(r["created_at"]) or "",
            "snmp_sensor_count": snmp_counts.get(int(r["id"]), (0, 0, 0, 0))[0],
            "snmp_up_count": snmp_counts.get(int(r["id"]), (0, 0, 0, 0))[1],
            "snmp_warning_count": snmp_counts.get(int(r["id"]), (0, 0, 0, 0))[2],
            "snmp_down_count": snmp_counts.get(int(r["id"]), (0, 0, 0, 0))[3],
            "has_chassis": bool(r["chassis_config"]),
            "chassis_model": (
                (lambda raw: (json.loads(raw).get("model") if raw else None))(r["chassis_config"])
                if r["chassis_config"]
                else None
            ),
        }
        for r in rows
    ]


@app.get(
    "/api/maps/devices",
    response_model=MapDevicesResponse,
    dependencies=[Depends(require_permission("maps.view"))],
)
async def get_maps_devices(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_g = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, parent_id, full_path, depth
            FROM group_tree
            ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
            """
        )
        g_rows = await cur_g.fetchall()

        cur_d = await conn.execute(
            """
            SELECT id, group_id, name, ip_address, is_active,
                   COALESCE(last_status, 'UNKNOWN') AS last_status,
                   COALESCE(last_avg_ms, 0.0) AS last_avg_ms,
                   COALESCE(last_packet_loss, 0.0) AS last_packet_loss,
                   last_checked_at, latitude, longitude
            FROM devices
            WHERE latitude IS NOT NULL AND longitude IS NOT NULL
            ORDER BY LOWER(name) ASC, id ASC
            """
        )
        d_rows = await cur_d.fetchall()

        cur_unmapped = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM devices WHERE latitude IS NULL OR longitude IS NULL"
        )
        unmapped_row = await cur_unmapped.fetchone()
        unmapped_count = int(unmapped_row["cnt"]) if unmapped_row else 0

    path_by_id = {int(g["id"]): str(g["full_path"]) for g in g_rows}
    groups = [
        MapGroupItem(
            id=int(g["id"]),
            name=str(g["name"]),
            parent_id=int(g["parent_id"]) if g["parent_id"] is not None else None,
            full_path=str(g["full_path"]),
            depth=int(g["depth"]),
        )
        for g in g_rows
    ]
    devices = [
        MapDeviceItem(
            id=int(d["id"]),
            name=str(d["name"]),
            ip_address=str(d["ip_address"]),
            group_id=int(d["group_id"]),
            group_path=path_by_id.get(int(d["group_id"]), "root"),
            latitude=float(d["latitude"]),
            longitude=float(d["longitude"]),
            status="PAUSED" if not bool(d["is_active"]) else str(d["last_status"] or "UNKNOWN"),
            latency_ms=round(float(d["last_avg_ms"] or 0.0), 1),
            packet_loss_pct=round(float(d["last_packet_loss"] or 0.0), 1),
            is_active=bool(d["is_active"]),
            last_checked_at=to_utc_iso(d["last_checked_at"]) if d["last_checked_at"] else None,
        )
        for d in d_rows
    ]
    return MapDevicesResponse(groups=groups, devices=devices, unmapped_count=unmapped_count)


async def _resolve_group_id(conn: aiosqlite.Connection, group_id: Optional[int]) -> int:
    """Return a valid group_id, defaulting missing or invalid values to 'root'."""
    if group_id is not None and group_id > 0:
        cur = await conn.execute("SELECT id FROM groups WHERE id=?", (group_id,))
        if await cur.fetchone():
            return group_id
    return await ensure_root_group(conn)


@app.post("/api/devices", status_code=201)
async def create_device(
    body: DeviceCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.add_device")),
):
    name = body.name.strip()
    ip_address = body.ip_address.strip()
    gateway_ip = (body.gateway_ip or "").strip()
    if not name or not ip_address:
        raise HTTPException(status_code=400, detail="name and ip_address are required")

    try:
        validate_coordinate_bounds(body.latitude, body.longitude, require_pair=True)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    timeout_sec = body.timeout_sec if body.timeout_sec > 0 else 5
    packet_size_bytes = body.packet_size_bytes if body.packet_size_bytes > 0 else 32
    ping_method = body.ping_method or "multiple"
    ping_count = body.ping_count if body.ping_count > 0 else 5
    ping_delay_ms = body.ping_delay_ms if body.ping_delay_ms >= 0 else 5
    now_iso = utc_now_iso()

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        try:
            target_group_id = await _resolve_group_id(conn, body.group_id)
            cur = await conn.execute(
                """
                INSERT INTO devices(group_id, name, ip_address, gateway_ip, timeout_sec, packet_size_bytes,
                    ping_method, ping_count, ping_delay_ms, notes, latitude, longitude, created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    target_group_id,
                    name,
                    ip_address,
                    gateway_ip,
                    timeout_sec,
                    packet_size_bytes,
                    ping_method,
                    ping_count,
                    ping_delay_ms,
                    body.notes,
                    body.latitude,
                    body.longitude,
                    now_iso,
                ),
            )
            await conn.commit()
            dev_id = cur.lastrowid
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    await record_audit_log(
        request,
        current_user,
        "device",
        "device.create",
        target=f"{name} ({ip_address})",
        details=f"Created device #{dev_id} in group #{target_group_id}",
    )
    return {"id": dev_id}


@app.put("/api/devices/{device_id}")
async def update_device(
    device_id: int,
    body: DeviceUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT group_id, name, ip_address, COALESCE(gateway_ip, '') AS gateway_ip, timeout_sec, packet_size_bytes,
                ping_method, ping_count, ping_delay_ms, notes, latitude, longitude
            FROM devices WHERE id=?
            """,
            (device_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="device not found")

        requested_group_id = body.group_id if body.group_id is not None else existing["group_id"]
        group_id = await _resolve_group_id(conn, requested_group_id)
        name = body.name if body.name is not None else existing["name"]
        ip_address = body.ip_address if body.ip_address is not None else existing["ip_address"]
        gateway_ip = body.gateway_ip if body.gateway_ip is not None else existing["gateway_ip"]
        timeout_sec = body.timeout_sec if body.timeout_sec is not None else existing["timeout_sec"]
        packet_size_bytes = (
            body.packet_size_bytes
            if body.packet_size_bytes is not None
            else existing["packet_size_bytes"]
        )
        ping_method = body.ping_method if body.ping_method is not None else existing["ping_method"]
        ping_count = body.ping_count if body.ping_count is not None else existing["ping_count"]
        ping_delay_ms = body.ping_delay_ms if body.ping_delay_ms is not None else existing["ping_delay_ms"]
        notes = body.notes if body.notes is not None else existing["notes"]
        latitude = body.latitude if "latitude" in body.model_fields_set else existing["latitude"]
        longitude = body.longitude if "longitude" in body.model_fields_set else existing["longitude"]

        try:
            validate_coordinate_bounds(latitude, longitude, require_pair=True)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))

        await conn.execute(
            """
            UPDATE devices SET group_id=?, name=?, ip_address=?, gateway_ip=?, timeout_sec=?,
                packet_size_bytes=?, ping_method=?, ping_count=?, ping_delay_ms=?, notes=?,
                latitude=?, longitude=?
            WHERE id=?
            """,
            (
                group_id,
                name,
                ip_address,
                gateway_ip,
                timeout_sec,
                packet_size_bytes,
                ping_method,
                ping_count,
                ping_delay_ms,
                notes,
                latitude,
                longitude,
                device_id,
            ),
        )
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "device",
        "device.update",
        target=f"{name} ({ip_address})",
        details=f"Updated device #{device_id}",
    )
    return {"id": device_id}


@app.patch("/api/devices/{device_id}/toggle")
async def toggle_device(
    device_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    closed_sse = None
    async with lock:
        await conn.execute("UPDATE devices SET is_active = NOT is_active WHERE id=?", (device_id,))
        await conn.commit()
        cur = await conn.execute("SELECT name, ip_address, is_active FROM devices WHERE id=?", (device_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="device not found")
        active = bool(row["is_active"])
        dev_label = f"{row['name']} ({row['ip_address']})"
        if not active:
            closed_sse = await close_ongoing_incident_on_pause(conn, device_id)
            await close_ongoing_snmp_incidents_on_pause(conn, device_id=device_id)
    if closed_sse is not None:
        hub.broadcast("incident_update", closed_sse)
    await record_audit_log(
        request,
        current_user,
        "device",
        "device.resume" if active else "device.pause",
        target=dev_label,
        details=f"{'Resumed' if active else 'Paused'} monitoring for device #{device_id}",
    )
    return {"id": device_id, "is_active": active}


@app.delete("/api/devices/{device_id}", status_code=204)
async def delete_device(
    device_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    dev_label = f"device#{device_id}"
    async with lock:
        cur = await conn.execute("SELECT name, ip_address FROM devices WHERE id=?", (device_id,))
        row = await cur.fetchone()
        if row:
            dev_label = f"{row['name']} ({row['ip_address']})"
        await conn.execute("DELETE FROM devices WHERE id=?", (device_id,))
        await conn.commit()
    reset_device_flap_counter(device_id)
    reset_incident_streak(device_id)
    await record_audit_log(
        request,
        current_user,
        "device",
        "device.delete",
        target=dev_label,
        details=f"Deleted device #{device_id}",
    )
    return Response(status_code=204)


def _parse_history_bound(raw_val: Optional[str], default_dt: datetime, is_end: bool) -> str:
    """Normalize date (YYYY-MM-DD) or ISO-8601 timestamp into UTC ISO-8601 string."""
    if not raw_val or not raw_val.strip():
        return default_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    val = raw_val.strip()
    if len(val) == 10 and "-" in val and "T" not in val:
        return f"{val}T{'23:59:59' if is_end else '00:00:00'}Z"
    try:
        dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return default_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


HISTORY_RANGE_CONFIG: dict[str, tuple[int, int]] = {
    "1h": (3600, 0),
    "6h": (21600, 300),
    "24h": (86400, 900),
    "7d": (604800, 3600),
    "30d": (2592000, 14400),
}


def _epoch_to_utc_iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _make_gap_point(epoch: float, bucket_sec: int) -> DeviceHistoryPoint:
    ts_iso = _epoch_to_utc_iso(epoch)
    end_iso = _epoch_to_utc_iso(epoch + bucket_sec) if bucket_sec > 0 else ts_iso
    return DeviceHistoryPoint(
        timestamp=ts_iso,
        bucket_end=end_iso,
        latency_ms=None,
        avg_latency_ms=None,
        min_latency_ms=None,
        max_latency_ms=None,
        packet_loss_pct=None,
        sample_count=0,
        down_count=0,
    )


def _build_prtg_history_points(
    raw_rows: list[Any],
    bucket_sec: int,
    polling_interval_sec: int,
) -> tuple[int, list[DeviceHistoryPoint]]:
    """Aggregate raw ping_logs into PRTG-style time buckets with explicit gap points."""
    parsed: list[tuple[float, str, float, float, float, float]] = []
    for r in raw_rows:
        dt = _parse_utc_dt(r["checked_at"])
        if dt is None:
            continue
        parsed.append(
            (
                dt.timestamp(),
                str(r["status"] or "UNKNOWN"),
                float(r["min_ms"] or 0.0),
                float(r["avg_ms"] or 0.0),
                float(r["max_ms"] or 0.0),
                float(r["packet_loss"] or 0.0),
            )
        )

    if not parsed:
        return bucket_sec, []

    effective_bucket = bucket_sec
    if effective_bucket == 0 and len(parsed) > 120:
        effective_bucket = 60

    points: list[DeviceHistoryPoint] = []
    if effective_bucket == 0:
        gap_threshold = max(polling_interval_sec * 3, 45)
        prev_ts: Optional[float] = None
        for ts, status, min_v, avg_v, max_v, loss_v in parsed:
            if prev_ts is not None and (ts - prev_ts) > gap_threshold:
                points.append(_make_gap_point(prev_ts + polling_interval_sec, 0))
            is_down = status == "DOWN"
            avg_lat = None if is_down else round(avg_v, 2)
            min_lat = None if is_down else round(min_v, 2)
            max_lat = None if is_down else round(max_v, 2)
            ts_iso = _epoch_to_utc_iso(ts)
            points.append(
                DeviceHistoryPoint(
                    timestamp=ts_iso,
                    bucket_end=ts_iso,
                    latency_ms=avg_lat,
                    avg_latency_ms=avg_lat,
                    min_latency_ms=min_lat,
                    max_latency_ms=max_lat,
                    packet_loss_pct=100.0 if is_down else round(loss_v, 2),
                    sample_count=1,
                    down_count=1 if (is_down or loss_v >= 100.0) else 0,
                )
            )
            prev_ts = ts
        return 0, points

    buckets: dict[int, list[tuple[str, float, float, float, float]]] = {}
    for ts, status, min_v, avg_v, max_v, loss_v in parsed:
        b_epoch = (int(ts) // effective_bucket) * effective_bucket
        buckets.setdefault(b_epoch, []).append((status, min_v, avg_v, max_v, loss_v))

    sorted_epochs = sorted(buckets.keys())
    prev_epoch: Optional[int] = None
    for b_epoch in sorted_epochs:
        if prev_epoch is not None and (b_epoch - prev_epoch) > effective_bucket:
            points.append(_make_gap_point(prev_epoch + effective_bucket, effective_bucket))
            if (b_epoch - prev_epoch) > (2 * effective_bucket):
                points.append(_make_gap_point(b_epoch - effective_bucket, effective_bucket))

        samples = buckets[b_epoch]
        valid_lat = [s for s in samples if s[0] != "DOWN"]
        if valid_lat:
            avg_lat = round(sum(s[2] for s in valid_lat) / len(valid_lat), 2)
            min_lat = round(min(s[1] for s in valid_lat), 2)
            max_lat = round(max(s[3] for s in valid_lat), 2)
        else:
            avg_lat = min_lat = max_lat = None

        loss_pct = round(sum(100.0 if s[0] == "DOWN" else s[4] for s in samples) / len(samples), 2)
        down_cnt = sum(1 for s in samples if s[0] == "DOWN" or s[4] >= 100.0)
        points.append(
            DeviceHistoryPoint(
                timestamp=_epoch_to_utc_iso(b_epoch),
                bucket_end=_epoch_to_utc_iso(b_epoch + effective_bucket),
                latency_ms=avg_lat,
                avg_latency_ms=avg_lat,
                min_latency_ms=min_lat,
                max_latency_ms=max_lat,
                packet_loss_pct=loss_pct,
                sample_count=len(samples),
                down_count=down_cnt,
            )
        )
        prev_epoch = b_epoch

    return effective_bucket, points


@app.get("/api/devices/{device_id}/history", response_model=DeviceHistoryResponse, dependencies=[Depends(require_permission("device.view"))])
async def get_device_history(
    device_id: int,
    request: Request,
    time_range: Optional[str] = Query(default=None, alias="range"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
):
    utc_now = datetime.now(timezone.utc)
    if time_range is not None:
        normalized_range = time_range.strip().lower()
        if normalized_range not in HISTORY_RANGE_CONFIG:
            raise HTTPException(
                status_code=400,
                detail="range must be one of: 1h, 6h, 24h, 7d, 30d",
            )
    elif start_date is None and end_date is None:
        normalized_range = "1h"
    else:
        normalized_range = "7d"

    window_sec, configured_bucket_sec = HISTORY_RANGE_CONFIG[normalized_range]
    if time_range is not None or (start_date is None and end_date is None):
        range_start_dt = utc_now - timedelta(seconds=window_sec)
        range_end_dt = utc_now
        start_iso = range_start_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        end_iso = range_end_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    else:
        start_bound = _parse_history_bound(start_date, utc_now - timedelta(days=7), is_end=False)
        end_bound = _parse_history_bound(end_date, utc_now, is_end=True)
        start_iso = to_utc_iso(start_bound) or utc_now.strftime("%Y-%m-%dT%H:%M:%SZ")
        end_iso = to_utc_iso(end_bound) or utc_now.strftime("%Y-%m-%dT%H:%M:%SZ")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT d.id, d.name, d.ip_address, COALESCE(d.gateway_ip, '') AS gateway_ip, d.group_id,
                COALESCE(gt.name, g.name, 'root') AS group_name,
                COALESCE(gt.full_path, g.name, 'root') AS group_path,
                d.is_active, d.timeout_sec, d.packet_size_bytes,
                d.ping_method, d.ping_count, d.ping_delay_ms, d.notes,
                d.last_status, d.last_avg_ms, d.last_min_ms, d.last_max_ms,
                d.last_packet_loss, d.last_checked_at, d.created_at
            FROM devices d
            LEFT JOIN groups g ON g.id = d.group_id
            LEFT JOIN group_tree gt ON gt.id = d.group_id
            WHERE d.id = ?
            """,
            (device_id,),
        )
        dev_row = await cur.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="device not found")

        gw_ip_val = str(dev_row["gateway_ip"] or "").strip()
        gw_status_val: Optional[str] = None
        gw_latency_val: Optional[float] = None
        if gw_ip_val:
            cur_gw = await conn.execute(
                "SELECT status, latency_ms FROM gateway_monitors WHERE ip = ?",
                (gw_ip_val,),
            )
            gw_row = await cur_gw.fetchone()
            if gw_row:
                gw_status_val = str(gw_row["status"])
                gw_latency_val = float(gw_row["latency_ms"]) if gw_row["latency_ms"] is not None else None

        cur_sum = await conn.execute(
            """
            SELECT
                COUNT(*) AS total_checks,
                COALESCE(SUM(CASE WHEN status IN ('UP', 'WARN') THEN 1 ELSE 0 END), 0) AS online_checks,
                COALESCE(MIN(CASE WHEN status != 'DOWN' AND min_ms IS NOT NULL THEN min_ms END), 0.0) AS min_ms,
                COALESCE(AVG(CASE WHEN status != 'DOWN' AND avg_ms IS NOT NULL THEN avg_ms END), 0.0) AS avg_ms,
                COALESCE(MAX(CASE WHEN status != 'DOWN' AND max_ms IS NOT NULL THEN max_ms END), 0.0) AS max_ms,
                COALESCE(AVG(CASE WHEN status = 'DOWN' THEN 100.0 ELSE packet_loss END), 0.0) AS avg_packet_loss
            FROM ping_logs
            WHERE device_id = ?
              AND checked_at BETWEEN ? AND ?
            """,
            (device_id, start_iso, end_iso),
        )
        sum_row = await cur_sum.fetchone()

        cur_all = await conn.execute(
            """
            SELECT id, checked_at, status,
                COALESCE(min_ms, 0.0) AS min_ms,
                COALESCE(avg_ms, 0.0) AS avg_ms,
                COALESCE(max_ms, 0.0) AS max_ms,
                COALESCE(packet_loss, 0.0) AS packet_loss,
                COALESCE(packets_sent, 0) AS packets_sent,
                COALESCE(packets_recv, 0) AS packets_recv
            FROM ping_logs
            WHERE device_id = ?
              AND checked_at BETWEEN ? AND ?
            ORDER BY checked_at ASC, id ASC
            """,
            (device_id, start_iso, end_iso),
        )
        all_rows = await cur_all.fetchall()

    total_checks = int(sum_row["total_checks"] or 0) if sum_row else 0
    online_checks = int(sum_row["online_checks"] or 0) if sum_row else 0
    uptime_percent = round((online_checks / total_checks * 100.0), 2) if total_checks > 0 else 0.0
    min_ms_val = round(float(sum_row["min_ms"] or 0.0), 2) if sum_row else 0.0
    avg_ms_val = round(float(sum_row["avg_ms"] or 0.0), 2) if sum_row else 0.0
    max_ms_val = round(float(sum_row["max_ms"] or 0.0), 2) if sum_row else 0.0
    avg_loss_val = round(float(sum_row["avg_packet_loss"] or 0.0), 2) if sum_row else 0.0

    settings_dict = getattr(request.app.state, "settings", None) or {}
    polling_sec = int(settings_dict.get("polling_interval_sec", 15))
    effective_bucket_sec, points = _build_prtg_history_points(
        all_rows, configured_bucket_sec, polling_sec
    )

    recent_slice = all_rows[-limit:] if len(all_rows) > limit else all_rows
    chronological_logs = [
        DeviceHistoryLog(
            id=int(r["id"]),
            checked_at=to_utc_iso(r["checked_at"]) or "",
            status=str(r["status"] or "UNKNOWN"),
            min_ms=float(r["min_ms"] or 0.0),
            avg_ms=float(r["avg_ms"] or 0.0),
            max_ms=float(r["max_ms"] or 0.0),
            packet_loss=float(r["packet_loss"] or 0.0),
            packets_sent=int(r["packets_sent"] or 0),
            packets_recv=int(r["packets_recv"] or 0),
        )
        for r in recent_slice
    ]

    return DeviceHistoryResponse(
        range=normalized_range,  # type: ignore[arg-type]
        bucket_sec=effective_bucket_sec,
        range_start=start_iso,
        range_end=end_iso,
        device=DeviceHistoryDetail(
            id=int(dev_row["id"]),
            name=str(dev_row["name"]),
            ip_address=str(dev_row["ip_address"]),
            group_id=int(dev_row["group_id"]),
            group_name=str(dev_row["group_name"]),
            group_path=str(dev_row["group_path"]),
            is_active=bool(dev_row["is_active"]),
            timeout_sec=int(dev_row["timeout_sec"]),
            packet_size_bytes=int(dev_row["packet_size_bytes"]),
            ping_method=str(dev_row["ping_method"]),
            ping_count=int(dev_row["ping_count"]),
            ping_delay_ms=int(dev_row["ping_delay_ms"]),
            notes=str(dev_row["notes"] or ""),
            last_status=str(dev_row["last_status"] or "UNKNOWN"),
            last_avg_ms=float(dev_row["last_avg_ms"] or 0.0),
            last_min_ms=float(dev_row["last_min_ms"] or 0.0),
            last_max_ms=float(dev_row["last_max_ms"] or 0.0),
            last_packet_loss=float(dev_row["last_packet_loss"] or 0.0),
            last_checked_at=to_utc_iso(dev_row["last_checked_at"]),
            created_at=to_utc_iso(dev_row["created_at"]) or "",
            gateway_ip=gw_ip_val,
            gateway_status=gw_status_val,
            gateway_latency_ms=gw_latency_val,
            outage_cause=(
                ("gateway_down" if gw_ip_val and gw_status_val == "down" else "device_down")
                if str(dev_row["last_status"] or "").upper() == "DOWN"
                else None
            ),
        ),
        summary=DeviceHistorySummary(
            min_ms=min_ms_val,
            avg_ms=avg_ms_val,
            max_ms=max_ms_val,
            avg_packet_loss=avg_loss_val,
            uptime_percent=uptime_percent,
            total_checks=total_checks,
            min_latency_ms=min_ms_val,
            avg_latency_ms=avg_ms_val,
            max_latency_ms=max_ms_val,
            avg_packet_loss_pct=avg_loss_val,
            uptime_pct=uptime_percent,
            total_samples=total_checks,
        ),
        points=points,
        logs=chronological_logs,
    )


def _parse_local_date_bound(raw_val: str, tz_offset_min: int, is_end: bool) -> str:
    """Convert a YYYY-MM-DD local date or ISO-8601 timestamp into UTC ISO-8601 string."""
    val = raw_val.strip()
    if len(val) == 10:
        try:
            dt_local = datetime.strptime(val, "%Y-%m-%d")
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail="Invalid date format, expected YYYY-MM-DD",
            ) from exc
        if is_end:
            dt_local = dt_local + timedelta(hours=23, minutes=59, seconds=59)
        dt_utc = (dt_local + timedelta(minutes=tz_offset_min)).replace(tzinfo=timezone.utc)
        return dt_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    converted = to_utc_iso(val)
    if not converted or converted == val and "T" not in val:
        raise HTTPException(
            status_code=400,
            detail="Invalid date format, expected YYYY-MM-DD or ISO-8601",
        )
    return converted


@app.get(
    "/api/devices/{device_id}/ping-history",
    response_model=PingHistoryPageResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_device_ping_history(
    device_id: int,
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=10, le=100),
    date: Optional[str] = Query(default=None),
    date_from: Optional[str] = Query(default=None),
    date_to: Optional[str] = Query(default=None),
    tz_offset_min: int = Query(default=0, ge=-840, le=840),
    status: Optional[str] = Query(default=None),
):
    where_clauses = ["device_id = ?"]
    params: list[object] = [device_id]

    if date is not None and date.strip():
        start_iso = _parse_local_date_bound(date, tz_offset_min, is_end=False)
        end_iso = _parse_local_date_bound(date, tz_offset_min, is_end=True)
        where_clauses.append("checked_at >= ? AND checked_at <= ?")
        params.extend([start_iso, end_iso])
    else:
        if date_from is not None and date_from.strip():
            start_iso = _parse_local_date_bound(date_from, tz_offset_min, is_end=False)
            where_clauses.append("checked_at >= ?")
            params.append(start_iso)
        if date_to is not None and date_to.strip():
            end_iso = _parse_local_date_bound(date_to, tz_offset_min, is_end=True)
            where_clauses.append("checked_at <= ?")
            params.append(end_iso)

    if status is not None and status.strip():
        norm_status = status.strip().lower()
        if norm_status == "up":
            where_clauses.append("status = ?")
            params.append("UP")
        elif norm_status == "down":
            where_clauses.append("status = ?")
            params.append("DOWN")
        elif norm_status in ("degraded", "warn"):
            where_clauses.append("status = ?")
            params.append("WARN")
        elif norm_status != "all":
            raise HTTPException(
                status_code=400,
                detail="status must be one of: all, up, down, degraded",
            )

    where_sql = " AND ".join(where_clauses)
    offset = (page - 1) * page_size

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_dev = await conn.execute("SELECT id FROM devices WHERE id = ?", (device_id,))
        if not await cur_dev.fetchone():
            raise HTTPException(status_code=404, detail="Device not found")

        cur_count = await conn.execute(
            f"SELECT COUNT(*) AS cnt FROM ping_logs WHERE {where_sql}",
            tuple(params),
        )
        count_row = await cur_count.fetchone()
        total = int(count_row["cnt"] or 0) if count_row else 0

        cur_rows = await conn.execute(
            f"""
            SELECT id, checked_at, status, min_ms, avg_ms, max_ms,
                COALESCE(packet_loss, 0.0) AS packet_loss
            FROM ping_logs
            WHERE {where_sql}
            ORDER BY checked_at DESC, id DESC
            LIMIT ? OFFSET ?
            """,
            (*params, page_size, offset),
        )
        rows = await cur_rows.fetchall()

    total_pages = max(1, (total + page_size - 1) // page_size)
    items: list[PingHistoryItem] = []
    for r in rows:
        row_status = str(r["status"] or "UNKNOWN")
        is_down = row_status == "DOWN"
        avg_ms = r["avg_ms"]
        min_ms = r["min_ms"]
        max_ms = r["max_ms"]
        items.append(
            PingHistoryItem(
                id=int(r["id"]),
                checked_at=to_utc_iso(r["checked_at"]) or "",
                status=row_status,
                latency_ms=None if is_down or avg_ms is None else round(float(avg_ms), 2),
                min_ms=None if is_down or min_ms is None else round(float(min_ms), 2),
                max_ms=None if is_down or max_ms is None else round(float(max_ms), 2),
                packet_loss=round(float(r["packet_loss"] or 0.0), 2),
                error=None,
            )
        )

    return PingHistoryPageResponse(
        items=items,
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )


# --- SETTINGS ---

@app.get("/api/settings", response_model=AppSettings, dependencies=[Depends(get_current_user)])
async def get_settings(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        data = await load_settings_row(conn)
    request.app.state.settings = data
    return AppSettings(**data)


@app.put("/api/settings", response_model=AppSettings)
async def update_settings(
    body: AppSettingsUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    count = 1 if body.default_ping_method == "single" else body.default_ping_count
    delay = 0 if body.default_ping_method == "single" else body.default_ping_delay_ms

    now_iso = utc_now_iso()
    async with lock:
        await conn.execute(
            """
            UPDATE app_settings SET
                timezone = ?,
                time_format = ?,
                toast_ping_alerts = ?,
                polling_interval_sec = ?,
                warn_latency_ms = ?,
                flap_retries = ?,
                default_timeout_sec = ?,
                default_packet_size_bytes = ?,
                default_ping_method = ?,
                default_ping_count = ?,
                default_ping_delay_ms = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (
                body.timezone.strip(),
                body.time_format,
                1 if body.toast_ping_alerts else 0,
                body.polling_interval_sec,
                body.warn_latency_ms,
                body.flap_retries,
                body.default_timeout_sec,
                body.default_packet_size_bytes,
                body.default_ping_method,
                count,
                delay,
                now_iso,
            ),
        )
        await conn.commit()
        data = await load_settings_row(conn)

    request.app.state.settings = data
    update_runtime_config(
        polling_interval_sec=data["polling_interval_sec"],
        warn_latency_ms=data["warn_latency_ms"],
        flap_retries=data["flap_retries"],
    )
    await record_audit_log(
        request,
        current_user,
        "settings",
        "settings.update",
        target="app_settings",
        details=f"Updated settings (tz={data['timezone']}, interval={data['polling_interval_sec']}s, warn={data['warn_latency_ms']}ms)",
    )
    return AppSettings(**data)


async def _fetch_telegram_groups_and_routes(
    conn: aiosqlite.Connection,
) -> tuple[list[TelegramGroupOption], list[TelegramRouteOut]]:
    cur_g = await conn.execute(
        GROUP_TREE_CTE
        + """
        SELECT id, name, full_path
        FROM group_tree
        ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
        """
    )
    g_rows = await cur_g.fetchall()
    groups = [
        TelegramGroupOption(
            id=int(r["id"]),
            name=str(r["name"]),
            full_path=str(r["full_path"]),
        )
        for r in g_rows
    ]
    path_by_id = {g.id: g.full_path for g in groups}

    cur_r = await conn.execute(
        """
        SELECT id, name, chat_id, thread_id, group_scope, group_ids, is_active, created_at, updated_at
        FROM telegram_routes
        ORDER BY id ASC
        """
    )
    r_rows = await cur_r.fetchall()
    routes: list[TelegramRouteOut] = []
    for rr in r_rows:
        try:
            raw_ids = json.loads(str(rr["group_ids"] or "[]"))
            gids = [int(x) for x in raw_ids if isinstance(x, (int, str)) and str(x).isdigit()]
        except Exception:
            gids = []
        scope = str(rr["group_scope"] or "selected")
        if scope not in ("all", "selected"):
            scope = "selected"
        routes.append(
            TelegramRouteOut(
                id=int(rr["id"]),
                name=str(rr["name"]),
                chat_id=str(rr["chat_id"]),
                thread_id=int(rr["thread_id"]) if rr["thread_id"] is not None else None,
                group_scope="all" if scope == "all" else "selected",
                group_ids=gids,
                group_paths=[path_by_id[gid] for gid in gids if gid in path_by_id],
                is_active=bool(rr["is_active"]),
                created_at=to_utc_iso(rr["created_at"]) or str(rr["created_at"]),
                updated_at=to_utc_iso(rr["updated_at"]) or str(rr["updated_at"]),
            )
        )
    return groups, routes


def _mask_telegram_bot_token(token: Optional[str]) -> Optional[str]:
    t = str(token or "").strip()
    if not t:
        return None
    if len(t) > 4:
        return f"••••{t[-4:]}"
    return "••••••••"


@app.get(
    "/api/settings/telegram",
    response_model=TelegramSettingsOut,
)
async def get_telegram_settings(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        tg_cfg = await load_telegram_settings_row(conn)
        app_cfg = await load_settings_row(conn)
        groups, routes = await _fetch_telegram_groups_and_routes(conn)

    return TelegramSettingsOut(
        enabled=tg_cfg["enabled"],
        bot_token=None,
        bot_token_masked=_mask_telegram_bot_token(tg_cfg["bot_token"]),
        has_bot_token=bool(tg_cfg["bot_token"]),
        include_ip=tg_cfg["include_ip"],
        flap_threshold=tg_cfg["flap_threshold"],
        cooldown_minutes=tg_cfg["cooldown_minutes"],
        quiet_hours_enabled=tg_cfg["quiet_hours_enabled"],
        quiet_start=tg_cfg["quiet_start"],
        quiet_end=tg_cfg["quiet_end"],
        timezone=app_cfg["timezone"],
        time_format=app_cfg["time_format"],
        routes=routes,
        groups=groups,
    )


@app.put("/api/settings/telegram", response_model=TelegramSettingsOut)
async def update_telegram_settings(
    body: TelegramSettingsUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    token_touched = (
        ("bot_token" in body.model_fields_set and body.bot_token is not None)
        or body.clear_bot_token
    )
    if token_touched and not current_user.is_system_admin:
        raise HTTPException(
            status_code=403,
            detail="Only Super Admin can view or modify Telegram Bot Token",
        )

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        existing_cfg = await load_telegram_settings_row(conn)

        if current_user.is_system_admin:
            if body.clear_bot_token:
                next_token = ""
            elif body.bot_token is not None:
                candidate = body.bot_token.strip()
                if not candidate or candidate.startswith("••••"):
                    next_token = existing_cfg["bot_token"]
                else:
                    next_token = candidate
            else:
                next_token = existing_cfg["bot_token"]
        else:
            next_token = existing_cfg["bot_token"]

        await conn.execute(
            """
            UPDATE app_settings SET
                telegram_enabled = ?,
                telegram_bot_token = ?,
                telegram_include_ip = ?,
                telegram_flap_threshold = ?,
                telegram_cooldown_minutes = ?,
                telegram_quiet_hours_enabled = ?,
                telegram_quiet_start = ?,
                telegram_quiet_end = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (
                "true" if body.enabled else "false",
                next_token,
                "true" if body.include_ip else "false",
                str(body.flap_threshold),
                str(body.cooldown_minutes),
                "true" if body.quiet_hours_enabled else "false",
                body.quiet_start,
                body.quiet_end,
                utc_now_iso(),
            ),
        )
        await conn.commit()

        tg_cfg = await load_telegram_settings_row(conn)
        app_cfg = await load_settings_row(conn)
        groups, routes = await _fetch_telegram_groups_and_routes(conn)

    token_note = ", token_updated=true" if (current_user.is_system_admin and token_touched) else ""
    await record_audit_log(
        request,
        current_user,
        "settings",
        "telegram.update",
        target="telegram_settings",
        details=(
            f"Updated global Telegram settings (enabled={tg_cfg['enabled']}, "
            f"flap={tg_cfg['flap_threshold']}, cooldown={tg_cfg['cooldown_minutes']}m, "
            f"quiet={tg_cfg['quiet_hours_enabled']}{token_note})"
        ),
    )

    return TelegramSettingsOut(
        enabled=tg_cfg["enabled"],
        bot_token=None,
        bot_token_masked=_mask_telegram_bot_token(tg_cfg["bot_token"]),
        has_bot_token=bool(tg_cfg["bot_token"]),
        include_ip=tg_cfg["include_ip"],
        flap_threshold=tg_cfg["flap_threshold"],
        cooldown_minutes=tg_cfg["cooldown_minutes"],
        quiet_hours_enabled=tg_cfg["quiet_hours_enabled"],
        quiet_start=tg_cfg["quiet_start"],
        quiet_end=tg_cfg["quiet_end"],
        timezone=app_cfg["timezone"],
        time_format=app_cfg["time_format"],
        routes=routes,
        groups=groups,
    )


@app.post("/api/settings/telegram/routes", status_code=201, response_model=TelegramRouteOut)
async def create_telegram_route(
    body: TelegramRouteCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        groups, _ = await _fetch_telegram_groups_and_routes(conn)
        valid_group_ids = {g.id for g in groups}
        path_by_id = {g.id: g.full_path for g in groups}

        clean_gids: list[int] = []
        seen_gids: set[int] = set()
        if body.group_scope == "selected":
            for gid in body.group_ids:
                if gid not in valid_group_ids:
                    raise HTTPException(status_code=422, detail=f"Invalid group_id: {gid}")
                if gid not in seen_gids:
                    seen_gids.add(gid)
                    clean_gids.append(gid)

        cur = await conn.execute(
            """
            INSERT INTO telegram_routes (name, chat_id, thread_id, group_scope, group_ids, is_active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.name,
                body.chat_id,
                body.thread_id,
                body.group_scope,
                json.dumps(clean_gids),
                1 if body.is_active else 0,
                now_iso,
                now_iso,
            ),
        )
        route_id = int(cur.lastrowid)
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "settings",
        "telegram.route_create",
        target=body.name,
        details=f"Created Telegram route #{route_id} (chat_id={body.chat_id}, scope={body.group_scope}, groups={len(clean_gids)})",
    )
    return TelegramRouteOut(
        id=route_id,
        name=body.name,
        chat_id=body.chat_id,
        thread_id=body.thread_id,
        group_scope=body.group_scope,
        group_ids=clean_gids,
        group_paths=[path_by_id[gid] for gid in clean_gids if gid in path_by_id],
        is_active=body.is_active,
        created_at=now_iso,
        updated_at=now_iso,
    )


@app.put("/api/settings/telegram/routes/{route_id}", response_model=TelegramRouteOut)
async def update_telegram_route(
    route_id: int,
    body: TelegramRouteUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute(
            "SELECT id, name, chat_id, thread_id, group_scope, group_ids, is_active, created_at FROM telegram_routes WHERE id = ?",
            (route_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Telegram route not found")

        groups, _ = await _fetch_telegram_groups_and_routes(conn)
        valid_group_ids = {g.id for g in groups}
        path_by_id = {g.id: g.full_path for g in groups}

        new_name = body.name if body.name is not None else str(existing["name"])
        new_chat = body.chat_id if body.chat_id is not None else str(existing["chat_id"])
        new_thread = (
            body.thread_id
            if "thread_id" in body.model_fields_set
            else (int(existing["thread_id"]) if existing["thread_id"] is not None else None)
        )
        new_scope = body.group_scope if body.group_scope is not None else str(existing["group_scope"])
        if new_scope not in ("all", "selected"):
            new_scope = "selected"

        if body.group_ids is not None:
            raw_gids = body.group_ids
        else:
            try:
                raw_gids = [int(x) for x in json.loads(str(existing["group_ids"] or "[]"))]
            except Exception:
                raw_gids = []

        clean_gids: list[int] = []
        seen_gids: set[int] = set()
        if new_scope == "selected":
            for gid in raw_gids:
                if gid not in valid_group_ids:
                    raise HTTPException(status_code=422, detail=f"Invalid group_id: {gid}")
                if gid not in seen_gids:
                    seen_gids.add(gid)
                    clean_gids.append(gid)
            if len(clean_gids) == 0:
                raise HTTPException(
                    status_code=422,
                    detail="At least one group must be selected when group_scope is 'selected'",
                )

        new_active = body.is_active if body.is_active is not None else bool(existing["is_active"])

        await conn.execute(
            """
            UPDATE telegram_routes
            SET name = ?, chat_id = ?, thread_id = ?, group_scope = ?, group_ids = ?, is_active = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                new_name,
                new_chat,
                new_thread,
                new_scope,
                json.dumps(clean_gids),
                1 if new_active else 0,
                now_iso,
                route_id,
            ),
        )
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "settings",
        "telegram.route_update",
        target=new_name,
        details=f"Updated Telegram route #{route_id} (chat_id={new_chat}, scope={new_scope}, active={new_active})",
    )
    return TelegramRouteOut(
        id=route_id,
        name=new_name,
        chat_id=new_chat,
        thread_id=new_thread,
        group_scope="all" if new_scope == "all" else "selected",
        group_ids=clean_gids,
        group_paths=[path_by_id[gid] for gid in clean_gids if gid in path_by_id],
        is_active=new_active,
        created_at=to_utc_iso(existing["created_at"]) or str(existing["created_at"]),
        updated_at=now_iso,
    )


@app.delete("/api/settings/telegram/routes/{route_id}", status_code=204)
async def delete_telegram_route(
    route_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            "SELECT id, name, chat_id FROM telegram_routes WHERE id = ?",
            (route_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Telegram route not found")
        await conn.execute("DELETE FROM telegram_routes WHERE id = ?", (route_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "settings",
        "telegram.route_delete",
        target=str(existing["name"]),
        details=f"Deleted Telegram route #{route_id} (chat_id={existing['chat_id']})",
    )
    return Response(status_code=204)


@app.post("/api/settings/telegram/test", response_model=TelegramTestResponse)
async def test_telegram_settings(
    body: TelegramTestRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    if "bot_token" in body.model_fields_set and body.bot_token is not None and not current_user.is_system_admin:
        raise HTTPException(
            status_code=403,
            detail="Only Super Admin can view or modify Telegram Bot Token",
        )

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        tg_cfg = await load_telegram_settings_row(conn)
        app_cfg = await load_settings_row(conn)
        route_row = None
        if body.route_id is not None:
            cur_r = await conn.execute(
                "SELECT id, name, chat_id, thread_id FROM telegram_routes WHERE id = ?",
                (body.route_id,),
            )
            route_row = await cur_r.fetchone()
            if not route_row:
                raise HTTPException(status_code=404, detail="Telegram route not found")

    if current_user.is_system_admin and body.bot_token is not None and body.bot_token.strip():
        target_token = body.bot_token.strip()
    else:
        target_token = tg_cfg["bot_token"]

    if route_row is not None:
        target_chat = str(route_row["chat_id"]).strip()
        target_thread = int(route_row["thread_id"]) if route_row["thread_id"] is not None else None
        channel_name = str(route_row["name"])
    else:
        target_chat = (body.chat_id or "").strip()
        target_thread = body.thread_id
        channel_name = (body.channel_name or "").strip() or "Custom Route"

    if not target_token or not target_chat:
        raise HTTPException(
            status_code=400,
            detail="Bot Token and Chat ID are required to send a test message",
        )

    formatted_time = format_telegram_timestamp(
        datetime.now(timezone.utc),
        app_cfg["timezone"],
        app_cfg["time_format"],
    )
    html_text = build_test_message(
        channel_name=channel_name,
        sender_username=current_user.username,
        formatted_time=formatted_time,
        tz_name=app_cfg["timezone"],
        flap_threshold=tg_cfg["flap_threshold"],
        cooldown_minutes=tg_cfg["cooldown_minutes"],
        quiet_hours_enabled=tg_cfg["quiet_hours_enabled"],
        quiet_start=tg_cfg["quiet_start"],
        quiet_end=tg_cfg["quiet_end"],
    )

    ok, err_msg = await send_telegram_message(
        bot_token=target_token,
        chat_id=target_chat,
        html_text=html_text,
        thread_id=target_thread,
    )
    if not ok:
        raise HTTPException(status_code=400, detail=err_msg or "Failed to send Telegram test message")

    await record_audit_log(
        request,
        current_user,
        "settings",
        "telegram.test",
        target=channel_name,
        details=f"Sent Telegram test notification to {target_chat} (thread={target_thread or 'none'})",
    )
    return TelegramTestResponse(ok=True, message=f"Test notification sent to {channel_name}")


@app.post("/api/devices/{device_id}/ping", status_code=202, dependencies=[Depends(require_permission("device.actions"))])
async def trigger_ping_device(device_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT ip_address, timeout_sec, packet_size_bytes,
                ping_method, ping_count, ping_delay_ms
            FROM devices WHERE id=?
            """,
            (device_id,),
        )
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="device not found")

    _spawn_bg(
        request,
        ping_one_and_save(
            conn=conn,
            lock=lock,
            device_id=device_id,
            ip=row["ip_address"],
            timeout_sec=row["timeout_sec"],
            packet_size=row["packet_size_bytes"],
            method=row["ping_method"],
            count=row["ping_count"],
            delay_ms=row["ping_delay_ms"],
        ),
    )
    return {"status": "pinging"}


@app.post("/api/ping/all", status_code=202, dependencies=[Depends(require_permission("device.actions"))])
async def trigger_ping_all(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    _spawn_bg(request, ping_all(conn, lock))
    return {"status": "pinging all"}


# --- DASHBOARD SUMMARY ---

@app.get("/api/dashboard/summary", response_model=DashboardSummary, dependencies=[Depends(require_permission("device.view"))])
async def get_dashboard_summary(
    request: Request,
    group_id: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=""),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
):
    search = f"%{q or ''}%"
    utc_now = datetime.now(timezone.utc)
    if not start_date or not start_date.strip():
        start_date = (utc_now - timedelta(days=7)).strftime("%Y-%m-%d")
    if not end_date or not end_date.strip():
        end_date = utc_now.strftime("%Y-%m-%d")
    start_date_incl = f"{start_date.strip()}T00:00:00Z"
    end_date_incl = f"{end_date.strip()}T23:59:59Z"

    gid: Optional[int] = None
    if group_id and group_id.strip():
        try:
            gid = int(group_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid group_id")

    subtree_cte = ""
    dev_filter = ""
    dev_args: list[Any] = []
    if gid is not None:
        subtree_cte = """
            WITH RECURSIVE subtree(id) AS (
                SELECT ?
                UNION ALL
                SELECT g.id FROM groups g JOIN subtree s ON g.parent_id = s.id
            )
        """
        dev_filter = " AND d.group_id IN (SELECT id FROM subtree)"
        dev_args.append(gid)
    dev_args.extend([search, search])

    kpi_query = (
        subtree_cte
        + """
        SELECT
            COUNT(*) as total,
            COALESCE(SUM(CASE WHEN last_status='UP' THEN 1 ELSE 0 END), 0) as up_cnt,
            COALESCE(SUM(CASE WHEN last_status='WARN' THEN 1 ELSE 0 END), 0) as warn_cnt,
            COALESCE(SUM(CASE WHEN last_status='DOWN' THEN 1 ELSE 0 END), 0) as down_cnt,
            COALESCE(SUM(CASE WHEN last_status='UNKNOWN' THEN 1 ELSE 0 END), 0) as unknown_cnt,
            COALESCE(AVG(NULLIF(last_avg_ms, 0)), 0.0) as avg_lat,
            COALESCE(AVG(last_packet_loss), 0.0) as avg_loss
        FROM devices d
        WHERE (d.name LIKE ? OR d.ip_address LIKE ?)
        """
        + dev_filter
    )

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(kpi_query, dev_args)
        kpi = await cur.fetchone()

        cur = await conn.execute("SELECT COUNT(*) FROM groups")
        gcount_row = await cur.fetchone()
        total_groups = int(gcount_row[0]) if gcount_row else 0

        cur = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, parent_id, full_path, depth
            FROM group_tree
            ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
            """
        )
        gt_rows = await cur.fetchall()

        cur = await conn.execute("SELECT group_id, last_status, last_avg_ms FROM devices")
        all_dev_rows = await cur.fetchall()

        ts_filter = " AND d.group_id IN (SELECT id FROM subtree)" if gid is not None else ""
        ts_args: list[Any] = ([gid] if gid is not None else []) + [start_date_incl, end_date_incl]
        cur = await conn.execute(
            subtree_cte
            + """
            SELECT strftime('%Y-%m-%dT%H:00:00Z', pl.checked_at) as t,
                COALESCE(AVG(pl.avg_ms), 0.0) as avg_ms
            FROM ping_logs pl JOIN devices d ON d.id=pl.device_id
            WHERE pl.checked_at BETWEEN ? AND ?
            """
            + ts_filter
            + " GROUP BY t ORDER BY t",
            ts_args,
        )
        ts_rows = await cur.fetchall()

        rl_filter = " AND d.group_id IN (SELECT id FROM subtree)" if gid is not None else ""
        rl_args: list[Any] = ([gid] if gid is not None else []) + [
            start_date_incl,
            end_date_incl,
            search,
            search,
        ]
        cur = await conn.execute(
            subtree_cte
            + """
            SELECT d.id, d.name, d.ip_address, g.name as group_name,
                pl.status, COALESCE(pl.avg_ms, 0.0) as avg_ms,
                COALESCE(pl.min_ms, 0.0) as min_ms,
                COALESCE(pl.max_ms, 0.0) as max_ms,
                COALESCE(pl.packet_loss, 0.0) as packet_loss,
                pl.checked_at
            FROM ping_logs pl
            JOIN devices d ON d.id=pl.device_id
            JOIN groups g ON g.id=d.group_id
            WHERE pl.checked_at BETWEEN ? AND ?
                AND (d.name LIKE ? OR d.ip_address LIKE ?)
            """
            + rl_filter
            + " ORDER BY pl.checked_at DESC, pl.id DESC LIMIT 100",
            rl_args,
        )
        rl_rows = await cur.fetchall()

    # Roll up direct + nested descendant device metrics for each group
    children_map: dict[int, list[int]] = {}
    for gr in gt_rows:
        pid = gr["parent_id"]
        if pid is not None:
            children_map.setdefault(int(pid), []).append(int(gr["id"]))

    direct_devs: dict[int, list[tuple[str, float]]] = {}
    for dr in all_dev_rows:
        dgid = int(dr["group_id"])
        direct_devs.setdefault(dgid, []).append(
            (str(dr["last_status"] or "UNKNOWN"), float(dr["last_avg_ms"] or 0.0))
        )

    rollup_memo: dict[int, tuple[int, int, int, int, float, int]] = {}

    def _compute_group_rollup(target_gid: int) -> tuple[int, int, int, int, float, int]:
        if target_gid in rollup_memo:
            return rollup_memo[target_gid]
        tot = up_c = warn_c = down_c = lat_cnt = 0
        lat_sum = 0.0
        for st, avg_v in direct_devs.get(target_gid, []):
            tot += 1
            if st == "UP":
                up_c += 1
            elif st == "WARN":
                warn_c += 1
            elif st == "DOWN":
                down_c += 1
            if avg_v > 0:
                lat_sum += avg_v
                lat_cnt += 1
        for child_gid in children_map.get(target_gid, []):
            ct, cu, cw, cd, cls, clc = _compute_group_rollup(child_gid)
            tot += ct
            up_c += cu
            warn_c += cw
            down_c += cd
            lat_sum += cls
            lat_cnt += clc
        res = (tot, up_c, warn_c, down_c, lat_sum, lat_cnt)
        rollup_memo[target_gid] = res
        return res

    group_summaries = []
    for gr in gt_rows:
        grid = int(gr["id"])
        tot, up_c, warn_c, down_c, lat_sum, lat_cnt = _compute_group_rollup(grid)
        group_summaries.append(
            GroupSummary(
                group_id=grid,
                group_name=str(gr["name"]),
                parent_id=gr["parent_id"],
                full_path=str(gr["full_path"]),
                depth=int(gr["depth"]),
                total=tot,
                up=up_c,
                warn=warn_c,
                down=down_c,
                avg_ms=(lat_sum / lat_cnt) if lat_cnt > 0 else 0.0,
            )
        )

    return DashboardSummary(
        total_devices=int(kpi["total"] or 0),
        total_groups=total_groups,
        up=int(kpi["up_cnt"] or 0),
        warn=int(kpi["warn_cnt"] or 0),
        down=int(kpi["down_cnt"] or 0),
        unknown=int(kpi["unknown_cnt"] or 0),
        avg_latency_ms=float(kpi["avg_lat"] or 0.0),
        avg_packet_loss=float(kpi["avg_loss"] or 0.0),
        group_summaries=group_summaries,
        time_series=[
            TimePoint(t=str(r["t"]), avg_ms=float(r["avg_ms"] or 0.0))
            for r in ts_rows
            if r["t"] is not None
        ],
        recent_logs=[
            RecentLog(
                device_id=r["id"],
                device_name=r["name"],
                ip_address=r["ip_address"],
                group_name=r["group_name"],
                status=r["status"],
                avg_ms=float(r["avg_ms"] or 0.0),
                min_ms=float(r["min_ms"] or 0.0),
                max_ms=float(r["max_ms"] or 0.0),
                packet_loss=float(r["packet_loss"] or 0.0),
                checked_at=to_utc_iso(r["checked_at"]) or str(r["checked_at"]),
            )
            for r in rl_rows
        ],
    )


# --- EXPORT & IMPORT DATA ---


def _build_group_path_map(rows: list[Any]) -> dict[int, list[str]]:
    """Build id -> path-segments lookup cleanly from group rows."""
    raw: dict[int, tuple[str, Optional[int]]] = {
        int(r["id"]): (str(r["name"]), (int(r["parent_id"]) if r["parent_id"] is not None else None))
        for r in rows
    }
    paths: dict[int, list[str]] = {}

    def resolve(gid: int) -> list[str]:
        if gid in paths:
            return paths[gid]
        seen: set[int] = set()
        chain: list[str] = []
        curr: Optional[int] = gid
        while curr is not None and curr in raw and curr not in seen:
            seen.add(curr)
            name, pid = raw[curr]
            chain.append(name)
            curr = pid
        chain.reverse()
        paths[gid] = chain
        return chain

    for gid in raw:
        resolve(gid)
    return paths


@app.get("/api/data/export", response_model=ExportPayload)
async def export_data(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.export")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_g = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, parent_id, depth
            FROM group_tree
            ORDER BY depth ASC,
                     CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END,
                     LOWER(name) ASC
            """
        )
        g_rows = await cur_g.fetchall()

        cur_d = await conn.execute(
            """
            SELECT id, group_id, name, ip_address, timeout_sec, packet_size_bytes,
                ping_method, ping_count, ping_delay_ms, notes, is_active, latitude, longitude
            FROM devices
            ORDER BY id ASC
            """
        )
        d_rows = await cur_d.fetchall()

    path_map = _build_group_path_map(g_rows)
    export_groups = [ExportGroupItem(path=path_map[int(r["id"])]) for r in g_rows]

    export_devices = [
        ExportDeviceItem(
            name=str(d["name"]),
            ip_address=str(d["ip_address"]),
            group_path=path_map.get(int(d["group_id"]), ["root"]),
            timeout_sec=int(d["timeout_sec"]),
            packet_size_bytes=int(d["packet_size_bytes"]),
            ping_method=str(d["ping_method"] or "multiple"),
            ping_count=int(d["ping_count"]),
            ping_delay_ms=int(d["ping_delay_ms"]),
            notes=str(d["notes"] or ""),
            is_active=bool(d["is_active"]),
            latitude=float(d["latitude"]) if d["latitude"] is not None else None,
            longitude=float(d["longitude"]) if d["longitude"] is not None else None,
        )
        for d in d_rows
    ]

    await record_audit_log(
        request,
        current_user,
        "device",
        "data.export",
        target="json_export",
        details=f"Exported {len(export_groups)} group(s) and {len(export_devices)} device(s)",
    )
    return ExportPayload(
        app="nodium",
        version="1.0",
        exported_at=utc_now_iso(),
        groups=export_groups,
        devices=export_devices,
    )


@app.post("/api/data/import", response_model=ImportResponse)
async def import_data(
    body: ImportRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.import")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    groups_created = 0
    groups_skipped = 0
    devices_created = 0
    devices_skipped = 0
    deleted_dev_ids: list[int] = []

    async with lock:
        if conn.in_transaction:
            await conn.commit()
        await conn.execute("BEGIN")
        try:
            if body.mode == "replace":
                cur_del_devs = await conn.execute("SELECT id FROM devices")
                deleted_dev_ids = [int(r["id"]) for r in await cur_del_devs.fetchall()]

                await conn.execute("DELETE FROM ping_logs")
                await conn.execute("DELETE FROM devices")

                cur_non_root = await conn.execute(
                    GROUP_TREE_CTE
                    + """
                    SELECT id FROM group_tree
                    WHERE NOT (parent_id IS NULL AND LOWER(name) = 'root')
                    ORDER BY depth DESC
                    """
                )
                for r in await cur_non_root.fetchall():
                    await conn.execute("DELETE FROM groups WHERE id = ?", (r["id"],))
                await conn.execute(
                    "DELETE FROM groups WHERE NOT (parent_id IS NULL AND LOWER(name) = 'root')"
                )

            root_id = await ensure_root_group(conn)

            # Build existing group index: (parent_id, lower_name) -> id
            cur_existing_g = await conn.execute("SELECT id, name, parent_id FROM groups")
            existing_g_map: dict[tuple[Optional[int], str], int] = {}
            for r in await cur_existing_g.fetchall():
                pid = int(r["parent_id"]) if r["parent_id"] is not None else None
                existing_g_map[(pid, str(r["name"]).lower())] = int(r["id"])

            async def resolve_or_create_path(segments: list[str], track_leaf_skip: bool) -> int:
                nonlocal groups_created, groups_skipped
                cleaned_segs = [s.strip() for s in segments if isinstance(s, str) and s.strip()]
                if len(cleaned_segs) > 20:
                    raise HTTPException(status_code=400, detail="Group path depth must not exceed 20 levels")
                curr_parent: Optional[int] = None
                curr_gid = root_id
                last_idx = len(cleaned_segs) - 1

                for idx, seg in enumerate(cleaned_segs):
                    if len(seg) > 100:
                        raise HTTPException(status_code=400, detail="Group name must not exceed 100 characters")
                    if curr_parent is None and seg.lower() == "root":
                        curr_gid = root_id
                        curr_parent = root_id
                        if track_leaf_skip and idx == last_idx:
                            groups_skipped += 1
                        continue

                    key = (curr_parent, seg.lower())
                    if key in existing_g_map:
                        curr_gid = existing_g_map[key]
                        if track_leaf_skip and idx == last_idx:
                            groups_skipped += 1
                    else:
                        cur_ins = await conn.execute(
                            "INSERT INTO groups (name, parent_id, created_at) VALUES (?, ?, ?)",
                            (seg, curr_parent, now_iso),
                        )
                        curr_gid = int(cur_ins.lastrowid)
                        existing_g_map[key] = curr_gid
                        groups_created += 1

                    curr_parent = curr_gid

                return curr_gid

            # 1. Resolve explicit groups
            for g_item in body.data.groups:
                await resolve_or_create_path(g_item.path, track_leaf_skip=True)

            # 2. Load existing device keys for idempotent duplicate skip
            cur_existing_d = await conn.execute(
                "SELECT group_id, name, ip_address FROM devices"
            )
            existing_d_keys: set[tuple[int, str, str]] = {
                (int(r["group_id"]), str(r["name"]).strip().lower(), str(r["ip_address"]).strip().lower())
                for r in await cur_existing_d.fetchall()
            }

            # 3. Resolve device group paths & insert devices
            for d_item in body.data.devices:
                target_gid = await resolve_or_create_path(d_item.group_path, track_leaf_skip=False)
                d_key = (target_gid, d_item.name.lower(), d_item.ip_address.lower())
                if d_key in existing_d_keys:
                    devices_skipped += 1
                    continue

                ping_count = 1 if d_item.ping_method == "single" else d_item.ping_count
                ping_delay = 0 if d_item.ping_method == "single" else d_item.ping_delay_ms

                await conn.execute(
                    """
                    INSERT INTO devices (
                        group_id, name, ip_address, timeout_sec, packet_size_bytes,
                        ping_method, ping_count, ping_delay_ms, notes, is_active,
                        latitude, longitude, last_status, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNKNOWN', ?)
                    """,
                    (
                        target_gid,
                        d_item.name,
                        d_item.ip_address,
                        d_item.timeout_sec,
                        d_item.packet_size_bytes,
                        d_item.ping_method,
                        ping_count,
                        ping_delay,
                        d_item.notes,
                        1 if d_item.is_active else 0,
                        d_item.latitude,
                        d_item.longitude,
                        now_iso,
                    ),
                )
                existing_d_keys.add(d_key)
                devices_created += 1

            await conn.commit()
        except Exception:
            await conn.rollback()
            raise

    for did in deleted_dev_ids:
        reset_device_flap_counter(did)

    await record_audit_log(
        request,
        current_user,
        "device",
        "data.import",
        target=f"mode={body.mode}",
        details=f"Imported groups (+{groups_created}/skip {groups_skipped}) & devices (+{devices_created}/skip {devices_skipped})",
    )
    return ImportResponse(
        mode=body.mode,
        groups_created=groups_created,
        groups_skipped=groups_skipped,
        devices_created=devices_created,
        devices_skipped=devices_skipped,
    )


# --- SHAREABLE STATUS LINKS (AUTHENTICATED) & PUBLIC STATUS PAGE ---

PUBLIC_STATUS_RATE_MAX = 60
PUBLIC_STATUS_RATE_WINDOW = 60.0
_public_status_rate_buckets: dict[str, list[float]] = {}
_last_status_access_update: dict[int, float] = {}


def _check_public_status_rate_limit(client_ip: str) -> None:
    now_mono = time.monotonic()
    cutoff = now_mono - PUBLIC_STATUS_RATE_WINDOW
    bucket = [t for t in _public_status_rate_buckets.get(client_ip, []) if t > cutoff]
    if len(bucket) >= PUBLIC_STATUS_RATE_MAX:
        _public_status_rate_buckets[client_ip] = bucket
        raise HTTPException(status_code=429, detail="Too many requests. Please slow down.")
    bucket.append(now_mono)
    _public_status_rate_buckets[client_ip] = bucket


def _normalize_optional_expires_at(raw_val: Optional[str]) -> Optional[str]:
    if raw_val is None or not str(raw_val).strip():
        return None
    val = str(raw_val).strip()
    dt = _parse_utc_dt(val)
    if dt is None:
        raise HTTPException(status_code=400, detail="Invalid expires_at timestamp format")
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_int_list_json(raw: Any) -> list[int]:
    try:
        arr = json.loads(str(raw or "[]"))
        return [int(x) for x in arr if isinstance(x, (int, str)) and str(x).isdigit()]
    except Exception:
        return []


async def _fetch_status_link_out(conn: aiosqlite.Connection, link_id: int) -> Optional[StatusLinkOut]:
    cur = await conn.execute(
        GROUP_TREE_CTE
        + """
        SELECT sl.id, sl.token, sl.group_id, COALESCE(gt.name, 'root') AS group_name,
               COALESCE(gt.full_path, 'root') AS group_path,
               sl.title, sl.is_active, sl.show_ip_address, sl.show_map, COALESCE(sl.show_snmp, 0) AS show_snmp,
               COALESCE(sl.show_topology_map, 0) AS show_topology_map,
               COALESCE(sl.topology_group_filter, '') AS topology_group_filter,
               COALESCE(sl.topology_wallboard_default, 0) AS topology_wallboard_default,
               COALESCE(sl.show_widgets, 0) AS show_widgets,
               COALESCE(sl.widgets_wallboard_default, 0) AS widgets_wallboard_default,
               COALESCE(sl.synthetic_monitor_ids_json, '[]') AS synthetic_monitor_ids_json,
               sl.expires_at,
               sl.created_by, u.username AS created_by_username,
               sl.created_at, sl.last_accessed_at
        FROM status_links sl
        LEFT JOIN group_tree gt ON gt.id = sl.group_id
        LEFT JOIN users u ON u.id = sl.created_by
        WHERE sl.id = ?
        LIMIT 1
        """,
        (link_id,),
    )
    r = await cur.fetchone()
    if not r:
        return None
    return StatusLinkOut(
        id=int(r["id"]),
        token=str(r["token"]),
        group_id=int(r["group_id"]),
        group_name=str(r["group_name"]),
        group_path=str(r["group_path"]),
        title=str(r["title"]) if r["title"] is not None else None,
        is_active=bool(r["is_active"]),
        show_ip_address=bool(r["show_ip_address"]),
        show_map=bool(r["show_map"]),
        show_snmp=bool(r["show_snmp"]) if "show_snmp" in r.keys() else False,
        show_topology_map=bool(r["show_topology_map"]) if "show_topology_map" in r.keys() else False,
        topology_group_filter=str(r["topology_group_filter"] or "") if "topology_group_filter" in r.keys() else "",
        topology_wallboard_default=bool(r["topology_wallboard_default"]) if "topology_wallboard_default" in r.keys() else False,
        show_widgets=bool(r["show_widgets"]) if "show_widgets" in r.keys() else False,
        widgets_wallboard_default=bool(r["widgets_wallboard_default"]) if "widgets_wallboard_default" in r.keys() else False,
        synthetic_monitor_ids=_parse_int_list_json(r["synthetic_monitor_ids_json"]) if "synthetic_monitor_ids_json" in r.keys() else [],
        expires_at=to_utc_iso(r["expires_at"]) if r["expires_at"] else None,
        created_by=int(r["created_by"]) if r["created_by"] is not None else None,
        created_by_username=str(r["created_by_username"]) if r["created_by_username"] is not None else None,
        created_at=to_utc_iso(r["created_at"]) or str(r["created_at"]),
        last_accessed_at=to_utc_iso(r["last_accessed_at"]) if r["last_accessed_at"] else None,
    )


@app.get("/api/status-links", response_model=StatusLinkListResponse)
async def list_status_links(
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    allowed = get_allowed_status_group_ids(current_user)
    if allowed != "*" and len(allowed) == 0:
        raise HTTPException(status_code=403, detail="You do not have permission to manage status links")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_g = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, full_path
            FROM group_tree
            ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
            """
        )
        g_rows = await cur_g.fetchall()

        allowed_groups = [
            AllowedGroupOption(
                id=int(g["id"]),
                name=str(g["name"]),
                full_path=str(g["full_path"]),
            )
            for g in g_rows
            if allowed == "*" or int(g["id"]) in allowed
        ]

        if allowed == "*":
            cur_l = await conn.execute(
                GROUP_TREE_CTE
                + """
                SELECT sl.id, sl.token, sl.group_id, COALESCE(gt.name, 'root') AS group_name,
                       COALESCE(gt.full_path, 'root') AS group_path,
                       sl.title, sl.is_active, sl.show_ip_address, sl.show_map, COALESCE(sl.show_snmp, 0) AS show_snmp,
               COALESCE(sl.show_topology_map, 0) AS show_topology_map,
               COALESCE(sl.topology_group_filter, '') AS topology_group_filter,
               COALESCE(sl.topology_wallboard_default, 0) AS topology_wallboard_default,
               COALESCE(sl.show_widgets, 0) AS show_widgets,
               COALESCE(sl.widgets_wallboard_default, 0) AS widgets_wallboard_default,
               COALESCE(sl.synthetic_monitor_ids_json, '[]') AS synthetic_monitor_ids_json,
               sl.expires_at,
                       sl.created_by, u.username AS created_by_username,
                       sl.created_at, sl.last_accessed_at
                FROM status_links sl
                LEFT JOIN group_tree gt ON gt.id = sl.group_id
                LEFT JOIN users u ON u.id = sl.created_by
                ORDER BY sl.created_at DESC, sl.id DESC
                """
            )
            l_rows = await cur_l.fetchall()
        elif allowed_groups:
            ids = [g.id for g in allowed_groups]
            ph = ",".join("?" for _ in ids)
            cur_l = await conn.execute(
                GROUP_TREE_CTE
                + f"""
                SELECT sl.id, sl.token, sl.group_id, COALESCE(gt.name, 'root') AS group_name,
                       COALESCE(gt.full_path, 'root') AS group_path,
                       sl.title, sl.is_active, sl.show_ip_address, sl.show_map, COALESCE(sl.show_snmp, 0) AS show_snmp,
               COALESCE(sl.show_topology_map, 0) AS show_topology_map,
               COALESCE(sl.topology_group_filter, '') AS topology_group_filter,
               COALESCE(sl.topology_wallboard_default, 0) AS topology_wallboard_default,
               COALESCE(sl.show_widgets, 0) AS show_widgets,
               COALESCE(sl.widgets_wallboard_default, 0) AS widgets_wallboard_default,
               COALESCE(sl.synthetic_monitor_ids_json, '[]') AS synthetic_monitor_ids_json,
               sl.expires_at,
                       sl.created_by, u.username AS created_by_username,
                       sl.created_at, sl.last_accessed_at
                FROM status_links sl
                LEFT JOIN group_tree gt ON gt.id = sl.group_id
                LEFT JOIN users u ON u.id = sl.created_by
                WHERE sl.group_id IN ({ph})
                ORDER BY sl.created_at DESC, sl.id DESC
                """,
                ids,
            )
            l_rows = await cur_l.fetchall()
        else:
            l_rows = []

    items = [
        StatusLinkOut(
            id=int(r["id"]),
            token=str(r["token"]),
            group_id=int(r["group_id"]),
            group_name=str(r["group_name"]),
            group_path=str(r["group_path"]),
            title=str(r["title"]) if r["title"] is not None else None,
            is_active=bool(r["is_active"]),
            show_ip_address=bool(r["show_ip_address"]),
            show_map=bool(r["show_map"]),
            show_snmp=bool(r["show_snmp"]) if "show_snmp" in r.keys() else False,
            show_topology_map=bool(r["show_topology_map"]) if "show_topology_map" in r.keys() else False,
            topology_group_filter=str(r["topology_group_filter"] or "") if "topology_group_filter" in r.keys() else "",
            topology_wallboard_default=bool(r["topology_wallboard_default"]) if "topology_wallboard_default" in r.keys() else False,
            show_widgets=bool(r["show_widgets"]) if "show_widgets" in r.keys() else False,
            widgets_wallboard_default=bool(r["widgets_wallboard_default"]) if "widgets_wallboard_default" in r.keys() else False,
            synthetic_monitor_ids=_parse_int_list_json(r["synthetic_monitor_ids_json"]) if "synthetic_monitor_ids_json" in r.keys() else [],
            expires_at=to_utc_iso(r["expires_at"]) if r["expires_at"] else None,
            created_by=int(r["created_by"]) if r["created_by"] is not None else None,
            created_by_username=str(r["created_by_username"]) if r["created_by_username"] is not None else None,
            created_at=to_utc_iso(r["created_at"]) or str(r["created_at"]),
            last_accessed_at=to_utc_iso(r["last_accessed_at"]) if r["last_accessed_at"] else None,
        )
        for r in l_rows
    ]
    return StatusLinkListResponse(items=items, allowed_groups=allowed_groups)


@app.post("/api/status-links", status_code=201, response_model=StatusLinkOut)
async def create_status_link(
    body: StatusLinkCreate,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    allowed = get_allowed_status_group_ids(current_user)
    if allowed != "*" and body.group_id not in allowed:
        raise HTTPException(status_code=403, detail="You do not have permission to share this group")

    expires_iso = _normalize_optional_expires_at(body.expires_at)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    token = secrets.token_urlsafe(32)

    async with lock:
        cur_g = await conn.execute("SELECT id, name FROM groups WHERE id = ?", (body.group_id,))
        g_row = await cur_g.fetchone()
        if not g_row:
            raise HTTPException(status_code=404, detail="Group not found")

        cur_ins = await conn.execute(
            """
            INSERT INTO status_links (
                token, group_id, title, is_active, show_ip_address, show_map, show_snmp,
                show_topology_map, topology_group_filter, topology_wallboard_default,
                show_widgets, widgets_wallboard_default, synthetic_monitor_ids_json,
                expires_at, created_by, created_at
            )
            VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                token,
                body.group_id,
                body.title,
                1 if body.show_ip_address else 0,
                1 if body.show_map else 0,
                1 if body.show_snmp else 0,
                1 if body.show_topology_map else 0,
                (body.topology_group_filter or "").strip(),
                1 if body.topology_wallboard_default else 0,
                1 if body.show_widgets else 0,
                1 if body.widgets_wallboard_default else 0,
                json.dumps([int(x) for x in body.synthetic_monitor_ids]),
                expires_iso,
                current_user.id,
                now_iso,
            ),
        )
        link_id = int(cur_ins.lastrowid)
        await conn.commit()
        out = await _fetch_status_link_out(conn, link_id)

    if not out:
        raise HTTPException(status_code=500, detail="Failed to load created status link")

    await record_audit_log(
        request,
        current_user,
        "status_page",
        "status_link.create",
        target=out.group_path,
        details=f"Created shareable link #{link_id} (show_ip={out.show_ip_address}, show_map={out.show_map}, expires={out.expires_at or 'never'})",
    )
    return out


@app.patch("/api/status-links/{link_id}", response_model=StatusLinkOut)
async def update_status_link(
    link_id: int,
    body: StatusLinkUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur = await conn.execute(
            """
            SELECT id, group_id, title, is_active, show_ip_address, show_map,
                   COALESCE(show_snmp, 0) AS show_snmp,
                   COALESCE(show_topology_map, 0) AS show_topology_map,
                   COALESCE(topology_group_filter, '') AS topology_group_filter,
                   COALESCE(topology_wallboard_default, 0) AS topology_wallboard_default,
                   COALESCE(show_widgets, 0) AS show_widgets,
                   COALESCE(widgets_wallboard_default, 0) AS widgets_wallboard_default,
                   COALESCE(synthetic_monitor_ids_json, '[]') AS synthetic_monitor_ids_json,
                   expires_at
            FROM status_links WHERE id = ?
            """,
            (link_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Status link not found")

        if not await can_share_group(current_user, int(existing["group_id"])):
            raise HTTPException(status_code=403, detail="You do not have permission to manage this status link")

        new_title = body.title if "title" in body.model_fields_set else existing["title"]
        new_active = (1 if body.is_active else 0) if body.is_active is not None else int(existing["is_active"])
        new_show_ip = (
            (1 if body.show_ip_address else 0)
            if body.show_ip_address is not None
            else int(existing["show_ip_address"])
        )
        new_show_map = (
            (1 if body.show_map else 0)
            if body.show_map is not None
            else int(existing["show_map"])
        )
        new_show_snmp = (
            (1 if body.show_snmp else 0)
            if body.show_snmp is not None
            else int(existing["show_snmp"])
        )
        new_show_topology = (
            (1 if body.show_topology_map else 0)
            if body.show_topology_map is not None
            else int(existing["show_topology_map"])
        )
        new_topology_group = (
            body.topology_group_filter.strip()
            if body.topology_group_filter is not None
            else str(existing["topology_group_filter"] or "")
        )
        new_topology_wallboard = (
            (1 if body.topology_wallboard_default else 0)
            if body.topology_wallboard_default is not None
            else int(existing["topology_wallboard_default"])
        )
        new_show_widgets = (
            (1 if body.show_widgets else 0)
            if body.show_widgets is not None
            else int(existing["show_widgets"])
        )
        new_widgets_wallboard = (
            (1 if body.widgets_wallboard_default else 0)
            if body.widgets_wallboard_default is not None
            else int(existing["widgets_wallboard_default"])
        )
        new_synth_ids = (
            json.dumps([int(x) for x in body.synthetic_monitor_ids])
            if body.synthetic_monitor_ids is not None
            else str(existing["synthetic_monitor_ids_json"] or "[]")
        )
        new_expires = (
            _normalize_optional_expires_at(body.expires_at)
            if "expires_at" in body.model_fields_set
            else existing["expires_at"]
        )

        await conn.execute(
            """
            UPDATE status_links
            SET title = ?, is_active = ?, show_ip_address = ?, show_map = ?, show_snmp = ?,
                show_topology_map = ?, topology_group_filter = ?, topology_wallboard_default = ?,
                show_widgets = ?, widgets_wallboard_default = ?, synthetic_monitor_ids_json = ?, expires_at = ?
            WHERE id = ?
            """,
            (
                new_title,
                new_active,
                new_show_ip,
                new_show_map,
                new_show_snmp,
                new_show_topology,
                new_topology_group,
                new_topology_wallboard,
                new_show_widgets,
                new_widgets_wallboard,
                new_synth_ids,
                new_expires,
                link_id,
            ),
        )
        await conn.commit()
        out = await _fetch_status_link_out(conn, link_id)

    if not out:
        raise HTTPException(status_code=404, detail="Status link not found")

    await record_audit_log(
        request,
        current_user,
        "status_page",
        "status_link.update",
        target=out.group_path,
        details=f"Updated shareable link #{link_id} (active={out.is_active}, show_ip={out.show_ip_address}, show_map={out.show_map})",
    )
    return out


@app.post("/api/status-links/{link_id}/rotate-token", response_model=StatusLinkOut)
async def rotate_status_link_token(
    link_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    new_token = secrets.token_urlsafe(32)

    async with lock:
        cur = await conn.execute("SELECT id, group_id FROM status_links WHERE id = ?", (link_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Status link not found")
        if not await can_share_group(current_user, int(existing["group_id"])):
            raise HTTPException(status_code=403, detail="You do not have permission to manage this status link")

        await conn.execute("UPDATE status_links SET token = ? WHERE id = ?", (new_token, link_id))
        await conn.commit()
        out = await _fetch_status_link_out(conn, link_id)

    if not out:
        raise HTTPException(status_code=404, detail="Status link not found")

    await record_audit_log(
        request,
        current_user,
        "status_page",
        "status_link.rotate_token",
        target=out.group_path,
        details=f"Rotated secret token for shareable link #{link_id}",
    )
    return out


@app.delete("/api/status-links/{link_id}", status_code=204)
async def delete_status_link(
    link_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        out = await _fetch_status_link_out(conn, link_id)
        if not out:
            raise HTTPException(status_code=404, detail="Status link not found")
        if not await can_share_group(current_user, out.group_id):
            raise HTTPException(status_code=403, detail="You do not have permission to manage this status link")

        await conn.execute("DELETE FROM status_links WHERE id = ?", (link_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "status_page",
        "status_link.delete",
        target=out.group_path,
        details=f"Deleted shareable link #{link_id}",
    )
    return Response(status_code=204)


async def _resolve_valid_status_link(conn: aiosqlite.Connection, token: str) -> Any:
    clean_token = (token or "").strip()
    if not clean_token:
        raise HTTPException(status_code=404, detail="Status page not found or expired")
    cur = await conn.execute(
        """
        SELECT id, token, group_id, title, is_active, show_ip_address, show_map,
               COALESCE(show_snmp, 0) AS show_snmp,
               COALESCE(show_topology_map, 0) AS show_topology_map,
               COALESCE(topology_group_filter, '') AS topology_group_filter,
               COALESCE(topology_wallboard_default, 0) AS topology_wallboard_default,
               COALESCE(show_widgets, 0) AS show_widgets,
               COALESCE(widgets_wallboard_default, 0) AS widgets_wallboard_default,
               expires_at
        FROM status_links
        WHERE token = ?
        LIMIT 1
        """,
        (clean_token,),
    )
    row = await cur.fetchone()
    if not row or not bool(row["is_active"]):
        raise HTTPException(status_code=404, detail="Status page not found or expired")
    exp_iso = to_utc_iso(row["expires_at"]) if row["expires_at"] else None
    if exp_iso and exp_iso <= utc_now_iso():
        raise HTTPException(status_code=404, detail="Status page not found or expired")
    return row


@app.get("/api/public/status/{token}", response_model=PublicStatusResponse)
async def get_public_status_page(token: str, request: Request):
    _check_public_status_rate_limit(_get_client_ip(request))
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        link_row = await _resolve_valid_status_link(conn, token)
        link_id = int(link_row["id"])
        target_gid = int(link_row["group_id"])
        show_ip = bool(link_row["show_ip_address"])
        show_map = bool(link_row["show_map"])
        show_snmp = bool(link_row["show_snmp"]) if "show_snmp" in link_row.keys() else False
        show_topology_map = bool(link_row["show_topology_map"]) if "show_topology_map" in link_row.keys() else False
        topology_group_filter = str(link_row["topology_group_filter"] or "") if "topology_group_filter" in link_row.keys() else ""
        topology_wallboard_default = bool(link_row["topology_wallboard_default"]) if "topology_wallboard_default" in link_row.keys() else False
        show_widgets = bool(link_row["show_widgets"]) if "show_widgets" in link_row.keys() else False
        widgets_wallboard_default = bool(link_row["widgets_wallboard_default"]) if "widgets_wallboard_default" in link_row.keys() else False

        cur_gt = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, parent_id, full_path, depth
            FROM group_tree
            ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
            """
        )
        gt_rows = await cur_gt.fetchall()
        gt_by_id = {int(r["id"]): r for r in gt_rows}
        if target_gid not in gt_by_id:
            raise HTTPException(status_code=404, detail="Status page not found or expired")

        subtree_ids = await _get_subtree_group_ids(conn, target_gid)
        subtree_set = set(subtree_ids)
        ph = ",".join("?" for _ in subtree_ids)
        cur_devs = await conn.execute(
            f"""
            SELECT id, group_id, name, ip_address, is_active,
                   COALESCE(last_status, 'UNKNOWN') AS last_status,
                   COALESCE(last_avg_ms, 0.0) AS last_avg_ms,
                   COALESCE(last_packet_loss, 0.0) AS last_packet_loss,
                   last_checked_at, latitude, longitude
            FROM devices
            WHERE group_id IN ({ph})
            ORDER BY LOWER(name) ASC, id ASC
            """,
            subtree_ids,
        )
        dev_rows = await cur_devs.fetchall()

        snmp_by_device: dict[int, list[PublicSnmpSensorItem]] = {}
        if show_snmp and dev_rows:
            dev_ids = [int(d["id"]) for d in dev_rows]
            d_ph = ",".join("?" for _ in dev_ids)
            cur_sn = await conn.execute(
                f"""
                SELECT id, device_id, name, sensor_type, last_status, last_value_json, last_polled_at
                FROM snmp_sensors
                WHERE is_active = 1 AND device_id IN ({d_ph})
                ORDER BY id ASC
                """,
                dev_ids,
            )
            for sr in await cur_sn.fetchall():
                try:
                    lval = json.loads(str(sr["last_value_json"])) if sr["last_value_json"] else None
                except Exception:
                    lval = None
                snmp_by_device.setdefault(int(sr["device_id"]), []).append(
                    PublicSnmpSensorItem(
                        id=int(sr["id"]),
                        name=str(sr["name"]),
                        sensor_type=str(sr["sensor_type"]),
                        last_status=str(sr["last_status"] or "unknown"),
                        last_value=lval,
                        last_polled_at=to_utc_iso(sr["last_polled_at"]) if sr["last_polled_at"] else None,
                    )
                )

        settings_data = await load_settings_row(conn)

        now_mono = time.monotonic()
        if now_mono - _last_status_access_update.get(link_id, 0.0) >= 60.0:
            _last_status_access_update[link_id] = now_mono
            await conn.execute(
                "UPDATE status_links SET last_accessed_at = ? WHERE id = ?",
                (utc_now_iso(), link_id),
            )
            await conn.commit()

    # Reuse Group Summaries recursive rollup logic scoped to target_gid subtree
    children_map: dict[int, list[int]] = {}
    for gr in gt_rows:
        gid_val = int(gr["id"])
        pid = gr["parent_id"]
        if gid_val in subtree_set and pid is not None and int(pid) in subtree_set:
            children_map.setdefault(int(pid), []).append(gid_val)

    direct_devs: dict[int, list[tuple[str, float, bool]]] = {}
    for dr in dev_rows:
        dgid = int(dr["group_id"])
        direct_devs.setdefault(dgid, []).append(
            (str(dr["last_status"] or "UNKNOWN"), float(dr["last_avg_ms"] or 0.0), bool(dr["is_active"]))
        )

    rollup_memo: dict[int, tuple[int, int, int, int, int, float, int]] = {}

    def _compute_rollup(gid_key: int) -> tuple[int, int, int, int, int, float, int]:
        if gid_key in rollup_memo:
            return rollup_memo[gid_key]
        tot = up_c = warn_c = down_c = paused_c = lat_cnt = 0
        lat_sum = 0.0
        for st, avg_v, active_flag in direct_devs.get(gid_key, []):
            tot += 1
            if not active_flag:
                paused_c += 1
            elif st == "UP":
                up_c += 1
            elif st == "WARN":
                warn_c += 1
            elif st == "DOWN":
                down_c += 1
            if active_flag and avg_v > 0:
                lat_sum += avg_v
                lat_cnt += 1
        for child_gid in children_map.get(gid_key, []):
            ct, cu, cw, cd, cp, cls, clc = _compute_rollup(child_gid)
            tot += ct
            up_c += cu
            warn_c += cw
            down_c += cd
            paused_c += cp
            lat_sum += cls
            lat_cnt += clc
        res = (tot, up_c, warn_c, down_c, paused_c, lat_sum, lat_cnt)
        rollup_memo[gid_key] = res
        return res

    def _to_public_summary(gid_key: int) -> PublicGroupSummary:
        gr = gt_by_id[gid_key]
        tot, up_c, warn_c, down_c, paused_c, lat_sum, lat_cnt = _compute_rollup(gid_key)
        active_c = max(0, tot - paused_c)
        uptime_pct = round(((up_c + warn_c) / active_c) * 100.0, 1) if active_c > 0 else 0.0
        return PublicGroupSummary(
            group_id=gid_key,
            group_name=str(gr["name"]),
            group_path=str(gr["full_path"]),
            total_devices=tot,
            up_count=up_c,
            warn_count=warn_c,
            down_count=down_c,
            paused_count=paused_c,
            avg_latency_ms=round(lat_sum / lat_cnt, 1) if lat_cnt > 0 else 0.0,
            uptime_pct=uptime_pct,
        )

    main_summary = _to_public_summary(target_gid)
    sub_summaries = [
        _to_public_summary(int(gr["id"]))
        for gr in gt_rows
        if int(gr["id"]) in subtree_set and int(gr["id"]) != target_gid
    ]

    active_total = max(0, main_summary.total_devices - main_summary.paused_count)
    if main_summary.total_devices == 0 or active_total == 0:
        overall_status: Literal["operational", "degraded", "outage", "paused"] = "paused"
    elif main_summary.down_count >= active_total:
        overall_status = "outage"
    elif main_summary.down_count > 0 or main_summary.warn_count > 0:
        overall_status = "degraded"
    else:
        overall_status = "operational"

    target_row = gt_by_id[target_gid]
    path_segments = [seg.strip() for seg in str(target_row["full_path"]).split("/") if seg.strip()]

    public_devices = [
        PublicDeviceItem(
            id=int(d["id"]),
            name=str(d["name"]),
            group_id=int(d["group_id"]),
            group_path=str(gt_by_id[int(d["group_id"])]["full_path"]) if int(d["group_id"]) in gt_by_id else "",
            ip_address=str(d["ip_address"]) if show_ip else None,
            latitude=(
                float(d["latitude"])
                if show_map and d["latitude"] is not None and d["longitude"] is not None
                else None
            ),
            longitude=(
                float(d["longitude"])
                if show_map and d["latitude"] is not None and d["longitude"] is not None
                else None
            ),
            status="PAUSED" if not bool(d["is_active"]) else str(d["last_status"] or "UNKNOWN"),
            latency_ms=round(float(d["last_avg_ms"] or 0.0), 1),
            packet_loss_pct=round(float(d["last_packet_loss"] or 0.0), 1),
            is_active=bool(d["is_active"]),
            last_checked_at=to_utc_iso(d["last_checked_at"]) if d["last_checked_at"] else None,
            snmp_sensors=snmp_by_device.get(int(d["id"]), []) if show_snmp else [],
        )
        for d in dev_rows
    ]

    topology_map_payload = None
    if show_topology_map:
        topology_map_payload = await compute_topology_map_payload(
            conn,
            lock,
            ring_filter=topology_group_filter,
            include_internal=False,
        )

    widgets_payload = None
    if show_widgets:
        async with lock:
            cur_w = await conn.execute(
                "SELECT * FROM custom_widgets WHERE scope = 'shared' ORDER BY sort_order ASC, id ASC"
            )
            w_rows = await cur_w.fetchall()
            widgets_payload = [
                await resolve_widget_data(conn, wr, sanitize_public=True)
                for wr in w_rows
            ]

    public_synthetic_monitors: list[dict[str, Any]] = []
    synth_ids = _parse_int_list_json(link_row["synthetic_monitor_ids_json"]) if "synthetic_monitor_ids_json" in link_row.keys() else []
    if synth_ids:
        c24 = (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
        c7d = (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
        s_ph = ",".join("?" for _ in synth_ids)
        async with lock:
            cur_sm = await conn.execute(
                f"SELECT * FROM synthetic_monitors WHERE id IN ({s_ph}) ORDER BY LOWER(name) ASC",
                synth_ids,
            )
            sm_rows = await cur_sm.fetchall()
            for sm in sm_rows:
                sm_id = int(sm["id"])
                cur_24 = await conn.execute(
                    "SELECT COUNT(*) AS tot, SUM(CASE WHEN status IN ('up','warning') THEN 1 ELSE 0 END) AS ok_cnt FROM synthetic_monitor_logs WHERE monitor_id = ? AND checked_at >= ?",
                    (sm_id, c24),
                )
                r24 = await cur_24.fetchone()
                t24 = int(r24["tot"] or 0)
                u24 = round((int(r24["ok_cnt"] or 0) / t24) * 100.0, 2) if t24 > 0 else None
                cur_7d = await conn.execute(
                    "SELECT COUNT(*) AS tot, SUM(CASE WHEN status IN ('up','warning') THEN 1 ELSE 0 END) AS ok_cnt FROM synthetic_monitor_logs WHERE monitor_id = ? AND checked_at >= ?",
                    (sm_id, c7d),
                )
                r7d = await cur_7d.fetchone()
                t7d = int(r7d["tot"] or 0)
                u7d = round((int(r7d["ok_cnt"] or 0) / t7d) * 100.0, 2) if t7d > 0 else None
                public_synthetic_monitors.append(
                    {
                        "id": sm_id,
                        "name": str(sm["name"]),
                        "monitor_type": str(sm["monitor_type"]),
                        "target": str(sm["target"]) if show_ip else "",
                        "last_status": str(sm["last_status"] or "unknown"),
                        "last_latency_ms": sm["last_latency_ms"],
                        "last_ssl_days_remaining": sm["last_ssl_days_remaining"],
                        "last_checked_at": to_utc_iso(sm["last_checked_at"]) if sm["last_checked_at"] else None,
                        "uptime_24h": u24,
                        "uptime_7d": u7d,
                    }
                )

    return PublicStatusResponse(
        title=str(link_row["title"]) if link_row["title"] else str(target_row["name"]),
        group_id=target_gid,
        group_name=str(target_row["name"]),
        group_path=path_segments,
        generated_at=utc_now_iso(),
        display_settings=PublicDisplaySettings(
            timezone=str(settings_data.get("timezone", "Asia/Jakarta")),
            time_format=str(settings_data.get("time_format", "24h")),
        ),
        overall_status=overall_status,
        show_ip_address=show_ip,
        show_map=show_map,
        show_snmp=show_snmp,
        show_topology_map=show_topology_map,
        topology_group_filter=topology_group_filter,
        topology_wallboard_default=topology_wallboard_default,
        topology_map=topology_map_payload,
        show_widgets=show_widgets,
        widgets_wallboard_default=widgets_wallboard_default,
        widgets_data=widgets_payload,
        synthetic_monitors=public_synthetic_monitors,
        group_summary=main_summary,
        sub_group_summaries=sub_summaries,
        devices=public_devices,
    )


@app.get("/api/public/status/{token}/widgets")
async def get_public_status_widgets(token: str, request: Request):
    _check_public_status_rate_limit(_get_client_ip(request))
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        link_row = await _resolve_valid_status_link(conn, token)
        show_widgets = bool(link_row["show_widgets"]) if "show_widgets" in link_row.keys() else False
        if not show_widgets:
            raise HTTPException(status_code=404, detail="Widgets are not enabled on this status page")
        cur_w = await conn.execute(
            "SELECT * FROM custom_widgets WHERE scope = 'shared' ORDER BY sort_order ASC, id ASC"
        )
        w_rows = await cur_w.fetchall()
        items = [
            await resolve_widget_data(conn, wr, sanitize_public=True)
            for wr in w_rows
        ]
    return {"items": items, "generated_at": utc_now_iso()}


@app.get("/api/public/status/{token}/topology")
async def get_public_status_topology(token: str, request: Request):
    _check_public_status_rate_limit(_get_client_ip(request))
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        link_row = await _resolve_valid_status_link(conn, token)
        show_topology_map = bool(link_row["show_topology_map"]) if "show_topology_map" in link_row.keys() else False
        topology_group_filter = str(link_row["topology_group_filter"] or "") if "topology_group_filter" in link_row.keys() else ""

    if not show_topology_map:
        raise HTTPException(status_code=404, detail="Topology map is not enabled on this status page")

    return await compute_topology_map_payload(
        conn,
        lock,
        ring_filter=topology_group_filter,
        include_internal=False,
    )


@app.get("/api/public/status/{token}/events")
async def public_status_sse(token: str, request: Request):
    client_ip = _get_client_ip(request)
    _check_public_status_rate_limit(client_ip)
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        link_row = await _resolve_valid_status_link(conn, token)
        target_gid = int(link_row["group_id"])
        subtree_ids = await _get_subtree_group_ids(conn, target_gid)
        ph = ",".join("?" for _ in subtree_ids)
        cur_d = await conn.execute(f"SELECT id FROM devices WHERE group_id IN ({ph})", subtree_ids)
        allowed_device_ids = {int(r["id"]) for r in await cur_d.fetchall()}

    if not hub.can_subscribe(None, client_ip):
        raise HTTPException(status_code=429, detail="Too many active SSE connections")

    async def scoped_stream():
        nonlocal allowed_device_ids
        queue = hub.subscribe(None, client_ip)
        try:
            yield 'event: connected\ndata: {"status":"ok"}\n\n'
            while True:
                try:
                    raw_msg = await asyncio.wait_for(queue.get(), timeout=20.0)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue

                # Parse "event: <name>\ndata: <json>\n\n" and strictly filter by subtree
                event_name = ""
                data_line = ""
                for line in raw_msg.splitlines():
                    if line.startswith("event: "):
                        event_name = line[7:].strip()
                    elif line.startswith("data: "):
                        data_line = line[6:].strip()

                if event_name == "ping_update" and data_line:
                    try:
                        payload = json.loads(data_line)
                        dev_id = int(payload.get("device_id", -1))
                        if dev_id in allowed_device_ids:
                            yield raw_msg
                    except Exception:
                        continue
                elif event_name == "status_refresh":
                    async with lock:
                        try:
                            await _resolve_valid_status_link(conn, token)
                        except HTTPException:
                            break
                        new_subtree = await _get_subtree_group_ids(conn, target_gid)
                        new_ph = ",".join("?" for _ in new_subtree)
                        cur_nd = await conn.execute(
                            f"SELECT id FROM devices WHERE group_id IN ({new_ph})",
                            new_subtree,
                        )
                        allowed_device_ids = {int(r["id"]) for r in await cur_nd.fetchall()}
                    yield raw_msg
        finally:
            hub.unsubscribe(queue, None, client_ip)

    return StreamingResponse(
        scoped_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# --- INCIDENT & DOWNTIME LOG ---


def _range_to_cutoff_iso(range_val: str) -> Optional[str]:
    now_utc = datetime.now(timezone.utc)
    if range_val == "24h":
        dt = now_utc - timedelta(hours=24)
    elif range_val == "7d":
        dt = now_utc - timedelta(days=7)
    elif range_val == "30d":
        dt = now_utc - timedelta(days=30)
    elif range_val == "90d":
        dt = now_utc - timedelta(days=90)
    else:
        return None
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _compute_effective_duration_sec(row: Any, now_utc: datetime) -> int:
    if row["status"] == "resolved" and row["duration_sec"] is not None:
        return max(0, int(row["duration_sec"]))
    started_dt = _parse_utc_dt(row["started_at"])
    if started_dt is None:
        return 0
    return max(0, int((now_utc - started_dt).total_seconds()))


async def _query_incidents_data(
    conn: aiosqlite.Connection,
    *,
    status_filter: str = "all",
    range_filter: str = "30d",
    group_id: Optional[int] = None,
    device_id: Optional[int] = None,
    search: str = "",
    sort_by: str = "started_at",
    sort_dir: str = "desc",
) -> tuple[list[IncidentItem], IncidentSummary, list[IncidentGroupOption]]:
    cur_g = await conn.execute(
        GROUP_TREE_CTE
        + """
        SELECT id, name, full_path
        FROM group_tree
        ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
        """
    )
    g_rows = await cur_g.fetchall()
    groups = [
        IncidentGroupOption(id=int(r["id"]), name=str(r["name"]), full_path=str(r["full_path"]))
        for r in g_rows
    ]
    path_by_id = {g.id: g.full_path for g in groups}

    subtree_set: Optional[set[int]] = None
    if group_id is not None:
        subtree_ids = await _get_subtree_group_ids(conn, group_id)
        subtree_set = set(subtree_ids)

    cutoff_iso = _range_to_cutoff_iso(range_filter)
    where_clauses: list[str] = []
    args: list[Any] = []
    if cutoff_iso is not None:
        where_clauses.append("i.started_at >= ?")
        args.append(cutoff_iso)

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
    cur_i = await conn.execute(
        f"""
        SELECT i.id, i.device_id, i.device_name AS snap_name, i.ip_address AS snap_ip,
               i.group_id AS snap_group_id, i.group_path AS snap_group_path,
               i.started_at, i.resolved_at, i.duration_sec, i.status,
               i.root_cause, i.notes, i.updated_by, i.updated_at,
               i.sensor_id, i.sensor_name, COALESCE(i.sensor_type, 'ping') AS sensor_type,
               d.id AS live_device_id, d.name AS live_name, d.ip_address AS live_ip,
               d.group_id AS live_group_id
        FROM incidents i
        LEFT JOIN devices d ON d.id = i.device_id
        {where_sql}
        ORDER BY i.started_at DESC, i.id DESC
        """,
        args,
    )
    raw_rows = await cur_i.fetchall()
    now_utc = datetime.now(timezone.utc)

    # First pass: scope by (range + group_id) to compute repeat_count & summary
    scoped_rows: list[dict[str, Any]] = []
    repeat_counts: dict[tuple[str, Any], int] = {}
    device_meta: dict[tuple[str, Any], tuple[Optional[int], str, str]] = {}

    for r in raw_rows:
        dev_exists = r["live_device_id"] is not None
        eff_gid = (
            int(r["live_group_id"])
            if dev_exists and r["live_group_id"] is not None
            else (int(r["snap_group_id"]) if r["snap_group_id"] is not None else None)
        )
        if subtree_set is not None and (eff_gid is None or eff_gid not in subtree_set):
            continue

        eff_dev_id = int(r["device_id"]) if r["device_id"] is not None else None
        eff_name = str(r["live_name"]) if dev_exists and r["live_name"] else str(r["snap_name"])
        eff_ip = str(r["live_ip"]) if dev_exists and r["live_ip"] else str(r["snap_ip"] or "")
        eff_group_path = (
            path_by_id[eff_gid]
            if eff_gid is not None and eff_gid in path_by_id
            else (str(r["snap_group_path"]) or "root")
        )
        eff_dur = _compute_effective_duration_sec(r, now_utc)

        d_key: tuple[str, Any] = (
            ("id", eff_dev_id) if eff_dev_id is not None else ("name", eff_name.lower())
        )
        repeat_counts[d_key] = repeat_counts.get(d_key, 0) + 1
        if d_key not in device_meta:
            device_meta[d_key] = (eff_dev_id, eff_name, eff_group_path)

        scoped_rows.append(
            {
                "id": int(r["id"]),
                "device_id": eff_dev_id,
                "device_exists": dev_exists,
                "device_name": eff_name,
                "ip_address": eff_ip,
                "group_id": eff_gid,
                "group_path": eff_group_path,
                "started_at": to_utc_iso(r["started_at"]) or str(r["started_at"]),
                "resolved_at": to_utc_iso(r["resolved_at"]) if r["resolved_at"] else None,
                "duration_sec": eff_dur,
                "status": "ongoing" if r["status"] == "ongoing" else "resolved",
                "root_cause": str(r["root_cause"]) if r["root_cause"] else None,
                "notes": str(r["notes"]) if r["notes"] else None,
                "updated_by": str(r["updated_by"]) if r["updated_by"] else None,
                "updated_at": to_utc_iso(r["updated_at"]) if r["updated_at"] else None,
                "sensor_id": int(r["sensor_id"]) if r["sensor_id"] is not None else None,
                "sensor_name": str(r["sensor_name"]) if r["sensor_name"] else None,
                "sensor_type": str(r["sensor_type"] or "ping"),
                "d_key": d_key,
            }
        )

    ongoing_total = sum(1 for item in scoped_rows if item["status"] == "ongoing")
    resolved_total = len(scoped_rows) - ongoing_total
    total_downtime = sum(int(item["duration_sec"]) for item in scoped_rows)
    avg_dur = int(round(total_downtime / len(scoped_rows))) if scoped_rows else 0

    top_rec: Optional[IncidentTopRecurring] = None
    if repeat_counts:
        top_key, top_cnt = max(repeat_counts.items(), key=lambda kv: kv[1])
        t_did, t_name, t_gpath = device_meta[top_key]
        top_rec = IncidentTopRecurring(
            device_id=t_did,
            device_name=t_name,
            group_path=t_gpath,
            count=top_cnt,
        )

    summary = IncidentSummary(
        total_incidents=len(scoped_rows),
        ongoing_count=ongoing_total,
        resolved_count=resolved_total,
        total_downtime_sec=total_downtime,
        avg_duration_sec=avg_dur,
        top_recurring_device=top_rec,
    )

    # Second pass: apply status, device_id, search, and sorting
    q_lower = search.strip().lower()
    filtered_items: list[IncidentItem] = []
    for item in scoped_rows:
        if status_filter in ("ongoing", "resolved") and item["status"] != status_filter:
            continue
        if device_id is not None and item["device_id"] != device_id:
            continue
        if q_lower:
            hay = " ".join(
                [
                    item["device_name"],
                    item["ip_address"],
                    item["group_path"],
                    item["root_cause"] or "",
                    item["notes"] or "",
                ]
            ).lower()
            if q_lower not in hay:
                continue

        filtered_items.append(
            IncidentItem(
                id=item["id"],
                device_id=item["device_id"],
                device_exists=item["device_exists"],
                device_name=item["device_name"],
                ip_address=item["ip_address"],
                group_id=item["group_id"],
                group_path=item["group_path"],
                started_at=item["started_at"],
                resolved_at=item["resolved_at"],
                duration_sec=item["duration_sec"],
                status=item["status"],
                root_cause=item["root_cause"],
                notes=item["notes"],
                repeat_count=repeat_counts.get(item["d_key"], 1),
                updated_by=item["updated_by"],
                updated_at=item["updated_at"],
                sensor_id=item["sensor_id"],
                sensor_name=item["sensor_name"],
                sensor_type=item["sensor_type"],
            )
        )

    reverse_sort = sort_dir != "asc"
    if sort_by == "duration_sec":
        filtered_items.sort(key=lambda x: (x.duration_sec, x.started_at, x.id), reverse=reverse_sort)
    else:
        filtered_items.sort(key=lambda x: (x.started_at, x.id), reverse=reverse_sort)

    return filtered_items, summary, groups


@app.get(
    "/api/incidents",
    response_model=IncidentListResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def list_incidents(
    request: Request,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    status: Literal["all", "ongoing", "resolved"] = Query(default="all"),
    time_range: Literal["24h", "7d", "30d", "90d", "all"] = Query(default="30d", alias="range"),
    group_id: Optional[int] = Query(default=None),
    device_id: Optional[int] = Query(default=None),
    search: str = Query(default=""),
    sort_by: Literal["started_at", "duration_sec"] = Query(default="started_at"),
    sort_dir: Literal["desc", "asc"] = Query(default="desc"),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        items, summary, groups = await _query_incidents_data(
            conn,
            status_filter=status,
            range_filter=time_range,
            group_id=group_id,
            device_id=device_id,
            search=search,
            sort_by=sort_by,
            sort_dir=sort_dir,
        )

    total = len(items)
    total_pages = max(1, math.ceil(total / page_size))
    safe_page = min(page, total_pages)
    start_idx = (safe_page - 1) * page_size
    paginated = items[start_idx : start_idx + page_size]

    return IncidentListResponse(
        items=paginated,
        summary=summary,
        groups=groups,
        total=total,
        page=safe_page,
        page_size=page_size,
        total_pages=total_pages,
    )


@app.get(
    "/api/incidents/export",
    dependencies=[Depends(require_permission("device.view"))],
)
async def export_incidents_csv(
    request: Request,
    status: Literal["all", "ongoing", "resolved"] = Query(default="all"),
    time_range: Literal["24h", "7d", "30d", "90d", "all"] = Query(default="30d", alias="range"),
    group_id: Optional[int] = Query(default=None),
    device_id: Optional[int] = Query(default=None),
    search: str = Query(default=""),
    sort_by: Literal["started_at", "duration_sec"] = Query(default="started_at"),
    sort_dir: Literal["desc", "asc"] = Query(default="desc"),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        items, _, _ = await _query_incidents_data(
            conn,
            status_filter=status,
            range_filter=time_range,
            group_id=group_id,
            device_id=device_id,
            search=search,
            sort_by=sort_by,
            sort_dir=sort_dir,
        )
        app_cfg = await load_settings_row(conn)

    tz_name = str(app_cfg.get("timezone", "Asia/Jakarta"))
    time_fmt = str(app_cfg.get("time_format", "24h"))

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Status",
            "Device",
            "IP Address",
            "Group",
            "Down Since",
            "Resolved At",
            "Duration",
            "Duration (Seconds)",
            "Root Cause",
            "Notes",
        ]
    )

    for item in items:
        started_dt = _parse_utc_dt(item.started_at)
        started_fmt = (
            format_telegram_timestamp(started_dt, tz_name, time_fmt)
            if started_dt
            else item.started_at
        )
        if item.status == "resolved" and item.resolved_at:
            res_dt = _parse_utc_dt(item.resolved_at)
            resolved_fmt = (
                format_telegram_timestamp(res_dt, tz_name, time_fmt)
                if res_dt
                else item.resolved_at
            )
        else:
            resolved_fmt = "Still Down"

        writer.writerow(
            [
                "Ongoing" if item.status == "ongoing" else "Resolved",
                item.device_name,
                item.ip_address,
                item.group_path,
                started_fmt,
                resolved_fmt,
                format_downtime_duration(item.duration_sec),
                item.duration_sec,
                item.root_cause or "",
                item.notes or "",
            ]
        )

    csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
    ts_label = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8-sig",
        headers={
            "Content-Disposition": f'attachment; filename="nodium-incidents-{ts_label}.csv"'
        },
    )


@app.patch("/api/incidents/{incident_id}", response_model=IncidentItem)
async def update_incident_note(
    incident_id: int,
    body: IncidentNoteUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    if (
        not current_user.is_system_admin
        and "device.actions" not in current_user.permissions
    ):
        raise HTTPException(status_code=403, detail="Insufficient permissions to edit incident notes")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute("SELECT id, device_name FROM incidents WHERE id = ?", (incident_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Incident not found")

        await conn.execute(
            """
            UPDATE incidents
            SET root_cause = ?, notes = ?, updated_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (body.root_cause, body.notes, current_user.username, now_iso, incident_id),
        )
        await conn.commit()

        items, _, _ = await _query_incidents_data(
            conn,
            status_filter="all",
            range_filter="all",
        )

    updated = next((x for x in items if x.id == incident_id), None)
    if not updated:
        raise HTTPException(status_code=404, detail="Incident not found")

    await record_audit_log(
        request,
        current_user,
        "incident",
        "incident.update_note",
        target=f"{updated.device_name} (#{incident_id})",
        details=f"Updated incident note (root_cause={updated.root_cause or 'none'})",
    )
    return updated


# --- SNMP MONITORING (CREDENTIALS, INHERITANCE, DISCOVERY, SENSORS & HISTORY) ---


def _row_to_snmp_sensor_out(r: aiosqlite.Row) -> SnmpSensorOut:
    try:
        cfg = json.loads(str(r["config_json"] or "{}"))
    except Exception:
        cfg = {}
    try:
        thr = json.loads(str(r["thresholds_json"] or "{}"))
    except Exception:
        thr = {}
    try:
        lval = json.loads(str(r["last_value_json"])) if r["last_value_json"] else None
    except Exception:
        lval = None
    return SnmpSensorOut(
        id=int(r["id"]),
        device_id=int(r["device_id"]),
        name=str(r["name"]),
        sensor_type=str(r["sensor_type"]),  # type: ignore[arg-type]
        is_active=bool(r["is_active"]),
        poll_interval_sec=int(r["poll_interval_sec"] or 60),
        config=cfg if isinstance(cfg, dict) else {},
        thresholds=thr if isinstance(thr, dict) else {},
        last_status=str(r["last_status"] or "unknown"),
        last_value=lval if isinstance(lval, dict) else None,
        last_error=str(r["last_error"]) if r["last_error"] else None,
        last_polled_at=to_utc_iso(r["last_polled_at"]) if r["last_polled_at"] else None,
        created_at=to_utc_iso(r["created_at"]) or str(r["created_at"]),
        updated_at=to_utc_iso(r["updated_at"]) or str(r["updated_at"]),
    )


@app.get(
    "/api/groups/{group_id}/snmp-config",
    response_model=GroupSnmpConfigResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_group_snmp_config(group_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, parent_id, snmp_config FROM groups WHERE id = ?",
            (group_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Group not found")
        own_cfg = parse_snmp_config(row["snmp_config"])
        pid = int(row["parent_id"]) if row["parent_id"] is not None else None
        inh_cfg, inh_from = await resolve_group_inherited_snmp(conn, pid)
    return GroupSnmpConfigResponse(
        group_id=group_id,
        config=SnmpConfigMasked(**mask_snmp_config(own_cfg)) if own_cfg else None,
        inherited_config=SnmpConfigMasked(**mask_snmp_config(inh_cfg)) if inh_cfg else None,
        inherited_from=inh_from,
    )


@app.put("/api/groups/{group_id}/snmp-config", response_model=GroupSnmpConfigResponse)
async def update_group_snmp_config(
    group_id: int,
    body: SnmpConfigIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, name, parent_id, snmp_config FROM groups WHERE id = ?",
            (group_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Group not found")
        try:
            merged = merge_snmp_config(row["snmp_config"], body.model_dump())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        raw_save = json.dumps(merged) if merged is not None else None
        await conn.execute(
            "UPDATE groups SET snmp_config = ? WHERE id = ?",
            (raw_save, group_id),
        )
        await conn.commit()
        pid = int(row["parent_id"]) if row["parent_id"] is not None else None
        inh_cfg, inh_from = await resolve_group_inherited_snmp(conn, pid)
        gname = str(row["name"])

    await record_audit_log(
        request,
        current_user,
        "device",
        "group.snmp_config",
        target=gname,
        details=f"Updated SNMP credentials for group #{group_id} (version={merged['version'] if merged else 'none'})",
    )
    return GroupSnmpConfigResponse(
        group_id=group_id,
        config=SnmpConfigMasked(**mask_snmp_config(merged)) if merged else None,
        inherited_config=SnmpConfigMasked(**mask_snmp_config(inh_cfg)) if inh_cfg else None,
        inherited_from=inh_from,
    )


@app.get(
    "/api/devices/{device_id}/snmp-config",
    response_model=DeviceSnmpConfigResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_device_snmp_config(device_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, snmp_inherit, snmp_config FROM devices WHERE id = ?",
            (device_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        own_cfg = parse_snmp_config(row["snmp_config"])
        eff_cfg, eff_src, eff_name = await resolve_snmp_credentials(device_id, conn)
        inherit = bool(row["snmp_inherit"]) if row["snmp_inherit"] is not None else True
    return DeviceSnmpConfigResponse(
        device_id=device_id,
        snmp_inherit=inherit,
        config=SnmpConfigMasked(**mask_snmp_config(own_cfg)) if own_cfg else None,
        effective_config=SnmpConfigMasked(**mask_snmp_config(eff_cfg)) if eff_cfg else None,
        effective_source=eff_src,  # type: ignore[arg-type]
        effective_source_name=eff_name,
    )


@app.put("/api/devices/{device_id}/snmp-config", response_model=DeviceSnmpConfigResponse)
async def update_device_snmp_config(
    device_id: int,
    body: DeviceSnmpConfigUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, name, snmp_config FROM devices WHERE id = ?",
            (device_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")

        if body.snmp_inherit:
            merged = parse_snmp_config(row["snmp_config"])
            raw_save = row["snmp_config"]
        else:
            try:
                merged = merge_snmp_config(
                    row["snmp_config"],
                    body.config.model_dump() if body.config else None,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            raw_save = json.dumps(merged) if merged is not None else None

        await conn.execute(
            "UPDATE devices SET snmp_inherit = ?, snmp_config = ? WHERE id = ?",
            (1 if body.snmp_inherit else 0, raw_save, device_id),
        )
        await conn.commit()
        eff_cfg, eff_src, eff_name = await resolve_snmp_credentials(device_id, conn)
        dname = str(row["name"])

    await record_audit_log(
        request,
        current_user,
        "device",
        "device.snmp_config",
        target=dname,
        details=f"Updated SNMP config for device #{device_id} (inherit={body.snmp_inherit}, effective={eff_src})",
    )
    return DeviceSnmpConfigResponse(
        device_id=device_id,
        snmp_inherit=body.snmp_inherit,
        config=SnmpConfigMasked(**mask_snmp_config(merged)) if merged else None,
        effective_config=SnmpConfigMasked(**mask_snmp_config(eff_cfg)) if eff_cfg else None,
        effective_source=eff_src,  # type: ignore[arg-type]
        effective_source_name=eff_name,
    )


@app.post("/api/devices/{device_id}/snmp/test", response_model=SnmpTestResponse)
async def test_device_snmp(
    device_id: int,
    body: SnmpTestRequest,
    request: Request,
    _current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, ip_address, group_id, snmp_inherit, snmp_config FROM devices WHERE id = ?",
            (device_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        ip_address = str(row["ip_address"])
        gid = int(row["group_id"])
        if body.snmp_inherit is False and body.config is not None:
            try:
                cfg = merge_snmp_config(row["snmp_config"], body.config.model_dump())
            except ValueError as exc:
                return SnmpTestResponse(ok=False, error=str(exc))
        elif body.snmp_inherit is True:
            cfg, _ = await resolve_group_inherited_snmp(conn, gid)
        else:
            cfg, _, _ = await resolve_snmp_credentials(device_id, conn)

    if cfg is None:
        return SnmpTestResponse(ok=False, error="No SNMP credentials configured for this device or parent group")

    try:
        res = await test_snmp_connection(ip_address, cfg)
        return SnmpTestResponse(**res)
    except Exception as exc:
        return SnmpTestResponse(ok=False, error=sanitize_snmp_error(str(exc), cfg))


@app.post(
    "/api/devices/{device_id}/snmp/discover-interfaces",
    response_model=SnmpDiscoverInterfacesResponse,
)
async def discover_device_snmp_interfaces(
    device_id: int,
    request: Request,
    _current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, ip_address FROM devices WHERE id = ?", (device_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        ip_address = str(row["ip_address"])
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise HTTPException(
                status_code=400,
                detail="No SNMP credentials configured for this device or parent group",
            )
        cur_s = await conn.execute(
            "SELECT config_json FROM snmp_sensors WHERE device_id = ? AND sensor_type = 'traffic'",
            (device_id,),
        )
        existing_idxs: set[int] = set()
        for sr in await cur_s.fetchall():
            try:
                c = json.loads(str(sr["config_json"] or "{}"))
                if c.get("if_index") is not None:
                    existing_idxs.add(int(c["if_index"]))
            except Exception:
                pass

    try:
        ifaces = await snmp_discover_interfaces(ip_address, cfg, existing_idxs)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_snmp_error(str(exc), cfg)) from exc

    return SnmpDiscoverInterfacesResponse(
        device_id=device_id,
        interfaces=[SnmpDiscoveredInterface(**item) for item in ifaces],
    )


@app.post(
    "/api/devices/{device_id}/snmp/inspect-table",
    response_model=SnmpInspectTableResponse,
)
async def inspect_device_snmp_table(
    device_id: int,
    body: SnmpInspectTableRequest,
    request: Request,
    _current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, ip_address FROM devices WHERE id = ?", (device_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        ip_address = str(row["ip_address"])
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise HTTPException(
                status_code=400,
                detail="No SNMP credentials configured for this device or parent group",
            )

    try:
        res = await snmp_inspect_table_columns(ip_address, cfg, body.table_oid)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_snmp_error(str(exc), cfg)) from exc

    return SnmpInspectTableResponse(
        table_oid=res["table_oid"],
        columns=[SnmpTableColumnInfo(**c) for c in res["columns"]],
    )


@app.post(
    "/api/devices/{device_id}/snmp/discover-table",
    response_model=SnmpDiscoverTableResponse,
)
async def discover_device_snmp_table(
    device_id: int,
    body: SnmpDiscoverTableRequest,
    request: Request,
    _current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, ip_address FROM devices WHERE id = ?", (device_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        ip_address = str(row["ip_address"])
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise HTTPException(
                status_code=400,
                detail="No SNMP credentials configured for this device or parent group",
            )
        cur_s = await conn.execute(
            "SELECT config_json FROM snmp_sensors WHERE device_id = ? AND sensor_type = 'custom_table'",
            (device_id,),
        )
        existing_keys: set[tuple[str, str]] = set()
        for sr in await cur_s.fetchall():
            try:
                c = json.loads(str(sr["config_json"] or "{}"))
                t_oid = str(c.get("table_oid") or "").strip().strip(".")
                r_idx = str(c.get("row_index") or "").strip()
                r_ident = str(c.get("row_identifier") or "").strip()
                if t_oid and r_idx:
                    existing_keys.add((t_oid, r_idx))
                if t_oid and r_ident:
                    existing_keys.add((t_oid, f"id:{r_ident}"))
            except Exception:
                pass

    try:
        res = await snmp_discover_table_rows(
            ip_address,
            cfg,
            body.table_oid,
            body.identification_column,
            [c.model_dump() for c in body.channel_columns],
            existing_keys,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_snmp_error(str(exc), cfg)) from exc

    return SnmpDiscoverTableResponse(
        table_oid=res["table_oid"],
        identification_oid=res["identification_oid"],
        rows=[SnmpDiscoveredTableRow(**r) for r in res["rows"]],
    )


# --- PRTG-STYLE SNMP CUSTOM TABLE & TEMPLATES ---


@app.post("/api/devices/{device_id}/snmp/walk-table")
async def walk_device_snmp_table_endpoint(
    device_id: int,
    request: Request,
    _current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    body = await request.json()
    table_oid = str(body.get("table_oid") or "").strip()
    if not table_oid:
        raise HTTPException(status_code=422, detail="table_oid is required")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, ip_address FROM devices WHERE id = ?", (device_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        ip_address = str(row["ip_address"])
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise HTTPException(
                status_code=400,
                detail="No SNMP credentials configured for this device or parent group",
            )

    try:
        return await walk_snmp_table(ip_address, cfg, table_oid, timeout=15)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_snmp_error(str(exc), cfg)) from exc


@app.post("/api/devices/{device_id}/snmp/custom-table/bulk", status_code=201)
async def create_custom_table_bulk_endpoint(
    device_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    body = await request.json()
    table_oid = str(body.get("table_oid") or "").strip().strip(".")
    id_column_oid = str(body.get("id_column_oid") or "table_index").strip() or "table_index"
    name_prefix = str(body.get("name_prefix") or "").strip()
    poll_interval = max(10, min(3600, int(body.get("poll_interval_sec") or 60)))
    selected_rows = list(body.get("selected_rows") or [])
    channels = list(body.get("channels") or [])
    template_id = body.get("template_id")

    if not table_oid:
        raise HTTPException(status_code=422, detail="table_oid is required")
    if not selected_rows:
        raise HTTPException(status_code=422, detail="Select at least one table row")
    if not (1 <= len(channels) <= 10):
        raise HTTPException(status_code=422, detail="Between 1 and 10 channels are required")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    created_ids: list[int] = []

    async with lock:
        cur_d = await conn.execute("SELECT id, name FROM devices WHERE id = ?", (device_id,))
        dev_row = await cur_d.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="Device not found")
        dev_name = str(dev_row["name"])

        for sr in selected_rows:
            row_idx = str(sr.get("table_index") or "").strip()
            id_val = str(sr.get("id_value") or row_idx).strip()
            custom_name = str(sr.get("custom_name") or "").strip()
            if not row_idx:
                continue
            sensor_name = custom_name or (f"{name_prefix}: {id_val}" if name_prefix else id_val)

            legacy_cfg = {
                "table_oid": table_oid,
                "identification_column": id_column_oid,
                "index_mode": "static" if id_column_oid == "table_index" else "auto_match",
                "row_index": row_idx,
                "row_identifier": id_val,
            }
            cur = await conn.execute(
                """
                INSERT INTO snmp_sensors (
                    device_id, name, sensor_type, is_active, poll_interval_sec,
                    config_json, thresholds_json, last_status,
                    table_oid, id_column_oid, id_match_value, current_row_index, template_id,
                    created_at, updated_at
                )
                VALUES (?, ?, 'custom_table', 1, ?, ?, '{}', 'unknown', ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    device_id,
                    sensor_name,
                    poll_interval,
                    json.dumps(legacy_cfg),
                    table_oid,
                    id_column_oid,
                    id_val,
                    row_idx,
                    int(template_id) if template_id is not None else None,
                    now_iso,
                    now_iso,
                ),
            )
            sid = int(cur.lastrowid)
            created_ids.append(sid)

            for idx_c, ch in enumerate(channels[:10], start=1):
                col_oid = resolve_column_oid(table_oid, str(ch.get("column_oid") or ""))
                lookup_map = ch.get("lookup_map")
                lookup_json = json.dumps(lookup_map) if isinstance(lookup_map, list) else str(ch.get("lookup_map_json") or "")
                await conn.execute(
                    """
                    INSERT INTO snmp_sensor_channels (
                        sensor_id, channel_order, name, column_oid, value_type, unit,
                        custom_unit, lookup_map_json, upper_warning, upper_error,
                        lower_warning, lower_error
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        sid,
                        idx_c,
                        str(ch.get("name") or f"Channel {idx_c}").strip(),
                        col_oid,
                        str(ch.get("value_type") or "abs_float"),
                        str(ch.get("unit") or "Count"),
                        str(ch.get("custom_unit") or "").strip(),
                        lookup_json,
                        ch.get("upper_warning"),
                        ch.get("upper_error"),
                        ch.get("lower_warning"),
                        ch.get("lower_error"),
                    ),
                )

        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.custom_table.bulk_create",
        target=dev_name,
        details=f"Created {len(created_ids)} custom_table sensor(s) on {dev_name}",
    )

    for sid in created_ids:
        _spawn_bg(request.app, poll_single_sensor_by_id(conn, lock, sid))

    return {"created_ids": created_ids, "count": len(created_ids)}


@app.get(
    "/api/snmp/sensors/{sensor_id}/custom-table",
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_custom_table_sensor_detail(sensor_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (sensor_id,))
        s_row = await cur.fetchone()
        if not s_row or str(s_row["sensor_type"]) != "custom_table":
            raise HTTPException(status_code=404, detail="Custom table sensor not found")
        cur_ch = await conn.execute(
            """
            SELECT * FROM snmp_sensor_channels
            WHERE sensor_id = ?
            ORDER BY channel_order ASC, id ASC
            """,
            (sensor_id,),
        )
        ch_rows = await cur_ch.fetchall()

    try:
        legacy_cfg = json.loads(str(s_row["config_json"] or "{}"))
    except Exception:
        legacy_cfg = {}

    channels_out = []
    for c in ch_rows:
        try:
            lm = json.loads(str(c["lookup_map_json"] or "[]")) if c["lookup_map_json"] else []
        except Exception:
            lm = []
        channels_out.append(
            {
                "id": int(c["id"]),
                "channel_order": int(c["channel_order"]),
                "name": str(c["name"]),
                "column_oid": str(c["column_oid"]),
                "value_type": str(c["value_type"]),
                "unit": str(c["unit"]),
                "custom_unit": str(c["custom_unit"] or ""),
                "lookup_map": lm,
                "upper_warning": c["upper_warning"],
                "upper_error": c["upper_error"],
                "lower_warning": c["lower_warning"],
                "lower_error": c["lower_error"],
                "last_value": c["last_value"],
                "last_display_value": str(c["last_display_value"] or ""),
                "last_status": str(c["last_status"] or "unknown"),
            }
        )

    return {
        "id": int(s_row["id"]),
        "device_id": int(s_row["device_id"]),
        "name": str(s_row["name"]),
        "poll_interval_sec": int(s_row["poll_interval_sec"]),
        "table_oid": str(s_row["table_oid"] or legacy_cfg.get("table_oid") or ""),
        "id_column_oid": str(s_row["id_column_oid"] or legacy_cfg.get("identification_column") or "table_index"),
        "id_match_value": str(s_row["id_match_value"] or legacy_cfg.get("row_identifier") or ""),
        "current_row_index": str(s_row["current_row_index"] or legacy_cfg.get("row_index") or ""),
        "template_id": s_row["template_id"],
        "channels": channels_out,
    }


@app.put("/api/snmp/sensors/{sensor_id}/custom-table")
async def update_custom_table_sensor_endpoint(
    sensor_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    body = await request.json()
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (sensor_id,))
        s_row = await cur.fetchone()
        if not s_row or str(s_row["sensor_type"]) != "custom_table":
            raise HTTPException(status_code=404, detail="Custom table sensor not found")

        table_oid = str(body.get("table_oid") or s_row["table_oid"] or "").strip().strip(".")
        id_column_oid = str(body.get("id_column_oid") or s_row["id_column_oid"] or "table_index").strip()
        id_match_value = str(body.get("id_match_value") if body.get("id_match_value") is not None else (s_row["id_match_value"] or "")).strip()
        current_row_index = str(body.get("current_row_index") or s_row["current_row_index"] or "").strip()
        name = str(body.get("name") or s_row["name"]).strip()
        poll_interval = max(10, min(3600, int(body.get("poll_interval_sec") or s_row["poll_interval_sec"])))
        channels = list(body.get("channels") or [])
        if not (1 <= len(channels) <= 10):
            raise HTTPException(status_code=422, detail="Between 1 and 10 channels are required")

        legacy_cfg = {
            "table_oid": table_oid,
            "identification_column": id_column_oid,
            "index_mode": "static" if id_column_oid == "table_index" else "auto_match",
            "row_index": current_row_index,
            "row_identifier": id_match_value,
        }

        await conn.execute(
            """
            UPDATE snmp_sensors
            SET name = ?, poll_interval_sec = ?, table_oid = ?, id_column_oid = ?,
                id_match_value = ?, current_row_index = ?, config_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                poll_interval,
                table_oid,
                id_column_oid,
                id_match_value,
                current_row_index,
                json.dumps(legacy_cfg),
                now_iso,
                sensor_id,
            ),
        )

        # Preserve channel IDs for channels that still exist so snmp_channel_logs history stays intact
        cur_existing_ch = await conn.execute(
            "SELECT id FROM snmp_sensor_channels WHERE sensor_id = ?", (sensor_id,)
        )
        existing_ch_ids = {int(r["id"]) for r in await cur_existing_ch.fetchall()}
        kept_ch_ids: set[int] = set()

        for idx_c, ch in enumerate(channels[:10], start=1):
            col_oid = resolve_column_oid(table_oid, str(ch.get("column_oid") or ""))
            lookup_map = ch.get("lookup_map")
            lookup_json = json.dumps(lookup_map) if isinstance(lookup_map, list) else str(ch.get("lookup_map_json") or "")
            cid = ch.get("id")
            if cid is not None and int(cid) in existing_ch_ids:
                cid_int = int(cid)
                kept_ch_ids.add(cid_int)
                await conn.execute(
                    """
                    UPDATE snmp_sensor_channels
                    SET channel_order = ?, name = ?, column_oid = ?, value_type = ?, unit = ?,
                        custom_unit = ?, lookup_map_json = ?, upper_warning = ?, upper_error = ?,
                        lower_warning = ?, lower_error = ?
                    WHERE id = ? AND sensor_id = ?
                    """,
                    (
                        idx_c,
                        str(ch.get("name") or f"Channel {idx_c}").strip(),
                        col_oid,
                        str(ch.get("value_type") or "abs_float"),
                        str(ch.get("unit") or "Count"),
                        str(ch.get("custom_unit") or "").strip(),
                        lookup_json,
                        ch.get("upper_warning"),
                        ch.get("upper_error"),
                        ch.get("lower_warning"),
                        ch.get("lower_error"),
                        cid_int,
                        sensor_id,
                    ),
                )
            else:
                await conn.execute(
                    """
                    INSERT INTO snmp_sensor_channels (
                        sensor_id, channel_order, name, column_oid, value_type, unit,
                        custom_unit, lookup_map_json, upper_warning, upper_error,
                        lower_warning, lower_error
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        sensor_id,
                        idx_c,
                        str(ch.get("name") or f"Channel {idx_c}").strip(),
                        col_oid,
                        str(ch.get("value_type") or "abs_float"),
                        str(ch.get("unit") or "Count"),
                        str(ch.get("custom_unit") or "").strip(),
                        lookup_json,
                        ch.get("upper_warning"),
                        ch.get("upper_error"),
                        ch.get("lower_warning"),
                        ch.get("lower_error"),
                    ),
                )

        removed_ids = existing_ch_ids - kept_ch_ids
        for rid in removed_ids:
            await conn.execute("DELETE FROM snmp_sensor_channels WHERE id = ?", (rid,))

        await conn.commit()

    reset_sensor_baseline(sensor_id)
    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.custom_table.update",
        target=name,
        details=f"Updated custom_table sensor #{sensor_id}",
    )
    _spawn_bg(request.app, poll_single_sensor_by_id(conn, lock, sensor_id))
    return {"ok": True, "id": sensor_id}


@app.get(
    "/api/snmp/sensors/{sensor_id}/channels/history",
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_custom_table_channels_history(
    sensor_id: int,
    request: Request,
    time_range: str = Query("24h", alias="range"),
):
    range_hours = {"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}.get(time_range, 24)
    cutoff_iso = (datetime.now(timezone.utc) - timedelta(hours=range_hours)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_s = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (sensor_id,))
        s_row = await cur_s.fetchone()
        if not s_row:
            raise HTTPException(status_code=404, detail="SNMP sensor not found")
        cur_ch = await conn.execute(
            """
            SELECT * FROM snmp_sensor_channels
            WHERE sensor_id = ?
            ORDER BY channel_order ASC, id ASC
            """,
            (sensor_id,),
        )
        ch_rows = await cur_ch.fetchall()
        cur_logs = await conn.execute(
            """
            SELECT channel_id, value_num, display_value, status, polled_at
            FROM snmp_channel_logs
            WHERE sensor_id = ? AND polled_at >= ?
            ORDER BY polled_at ASC, id ASC
            """,
            (sensor_id, cutoff_iso),
        )
        log_rows = await cur_logs.fetchall()

    logs_by_ch: dict[int, list[dict[str, Any]]] = {}
    for lr in log_rows:
        cid = int(lr["channel_id"])
        logs_by_ch.setdefault(cid, []).append(
            {
                "t": to_utc_iso(lr["polled_at"]) or str(lr["polled_at"]),
                "v": float(lr["value_num"]) if lr["value_num"] is not None else None,
                "display_value": str(lr["display_value"] or ""),
                "status": str(lr["status"] or "up"),
            }
        )

    max_pts = 200
    channels_out: list[dict[str, Any]] = []
    for c in ch_rows:
        cid = int(c["id"])
        pts = logs_by_ch.get(cid, [])
        n_pts = len(pts)
        if n_pts > max_pts:
            step = (n_pts - 1) / (max_pts - 1)
            pts = [pts[int(round(i * step))] for i in range(max_pts - 1)] + [pts[-1]]

        nums = [p["v"] for p in pts if p["v"] is not None]
        unit = str(c["unit"] or "Count")
        custom_unit = str(c["custom_unit"] or "")
        try:
            lm = json.loads(str(c["lookup_map_json"] or "[]")) if c["lookup_map_json"] else []
        except Exception:
            lm = []

        channels_out.append(
            {
                "id": cid,
                "channel_order": int(c["channel_order"]),
                "name": str(c["name"]),
                "value_type": str(c["value_type"]),
                "unit": unit,
                "custom_unit": custom_unit,
                "unit_display": prtg_unit_display(unit, custom_unit),
                "unit_group": prtg_unit_group(unit, custom_unit),
                "lookup_map": lm,
                "upper_warning": c["upper_warning"],
                "upper_error": c["upper_error"],
                "lower_warning": c["lower_warning"],
                "lower_error": c["lower_error"],
                "last_value": c["last_value"],
                "last_display_value": str(c["last_display_value"] or ""),
                "last_status": str(c["last_status"] or "unknown"),
                "stats": {
                    "current": nums[-1] if nums else c["last_value"],
                    "min": round(min(nums), 3) if nums else None,
                    "avg": round(sum(nums) / len(nums), 3) if nums else None,
                    "max": round(max(nums), 3) if nums else None,
                },
                "points": pts,
            }
        )

    return {
        "sensor_id": sensor_id,
        "sensor_name": str(s_row["name"]),
        "range": time_range,
        "channels": channels_out,
    }


@app.get(
    "/api/snmp/table-templates",
    dependencies=[Depends(require_permission("device.view"))],
)
async def list_snmp_table_templates(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT * FROM snmp_table_templates ORDER BY LOWER(name) ASC, id ASC"
        )
        rows = await cur.fetchall()
    out = []
    for r in rows:
        try:
            chs = json.loads(str(r["channels_json"] or "[]"))
        except Exception:
            chs = []
        out.append(
            {
                "id": int(r["id"]),
                "name": str(r["name"]),
                "description": str(r["description"] or ""),
                "table_oid": str(r["table_oid"]),
                "id_column_oid": str(r["id_column_oid"] or "table_index"),
                "channels": chs,
                "created_at": str(r["created_at"]),
                "updated_at": str(r["updated_at"]),
            }
        )
    return out


@app.post("/api/snmp/table-templates", status_code=201)
async def create_snmp_table_template(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    body = await request.json()
    name = str(body.get("name") or "").strip()
    description = str(body.get("description") or "").strip()
    table_oid = str(body.get("table_oid") or "").strip().strip(".")
    id_column_oid = str(body.get("id_column_oid") or "table_index").strip() or "table_index"
    channels = list(body.get("channels") or [])

    if not name or not table_oid or not channels:
        raise HTTPException(status_code=422, detail="name, table_oid, and channels are required")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        try:
            cur = await conn.execute(
                """
                INSERT INTO snmp_table_templates (name, description, table_oid, id_column_oid, channels_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (name, description, table_oid, id_column_oid, json.dumps(channels[:10]), now_iso, now_iso),
            )
            tid = int(cur.lastrowid)
            await conn.commit()
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"Template '{name}' already exists") from exc

    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.table_template.create",
        target=name,
        details=f"Created SNMP table template #{tid}",
    )
    return {
        "id": tid,
        "name": name,
        "description": description,
        "table_oid": table_oid,
        "id_column_oid": id_column_oid,
        "channels": channels[:10],
        "created_at": now_iso,
        "updated_at": now_iso,
    }


@app.put("/api/snmp/table-templates/{template_id}")
async def update_snmp_table_template(
    template_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    body = await request.json()
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute("SELECT * FROM snmp_table_templates WHERE id = ?", (template_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Template not found")

        name = str(body.get("name") or row["name"]).strip()
        description = str(body.get("description") if body.get("description") is not None else row["description"]).strip()
        table_oid = str(body.get("table_oid") or row["table_oid"]).strip().strip(".")
        id_column_oid = str(body.get("id_column_oid") or row["id_column_oid"]).strip()
        channels = body.get("channels")
        channels_json = json.dumps(list(channels)[:10]) if isinstance(channels, list) else str(row["channels_json"])

        try:
            await conn.execute(
                """
                UPDATE snmp_table_templates
                SET name = ?, description = ?, table_oid = ?, id_column_oid = ?, channels_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (name, description, table_oid, id_column_oid, channels_json, now_iso, template_id),
            )
            await conn.commit()
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"Template '{name}' already exists") from exc

    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.table_template.update",
        target=name,
        details=f"Updated SNMP table template #{template_id}",
    )
    return {"ok": True, "id": template_id}


@app.delete("/api/snmp/table-templates/{template_id}")
async def delete_snmp_table_template(
    template_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT name FROM snmp_table_templates WHERE id = ?", (template_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Template not found")
        tname = str(row["name"])
        await conn.execute("DELETE FROM snmp_table_templates WHERE id = ?", (template_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.table_template.delete",
        target=tname,
        details=f"Deleted SNMP table template #{template_id}",
    )
    return {"ok": True}


@app.get(
    "/api/devices/{device_id}/snmp/sensors",
    response_model=list[SnmpSensorOut] | SnmpSensorsWithMetaResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def list_device_snmp_sensors(
    device_id: int,
    request: Request,
    include_meta: bool = False,
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_d = await conn.execute(
            "SELECT id, snmp_auto_discovery, snmp_last_discovery_at, snmp_ignored_interfaces FROM devices WHERE id = ?",
            (device_id,),
        )
        dev_row = await cur_d.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="Device not found")
        cur = await conn.execute(
            "SELECT * FROM snmp_sensors WHERE device_id = ? ORDER BY sensor_type ASC, id ASC",
            (device_id,),
        )
        rows = await cur.fetchall()
    sensors_out = [_row_to_snmp_sensor_out(r) for r in rows]
    if not include_meta:
        return sensors_out
    try:
        ignored_raw = json.loads(str(dev_row["snmp_ignored_interfaces"] or "[]"))
        ignored_cnt = len(ignored_raw) if isinstance(ignored_raw, list) else 0
    except Exception:
        ignored_cnt = 0
    return SnmpSensorsWithMetaResponse(
        sensors=sensors_out,
        snmp_auto_discovery=bool(dev_row["snmp_auto_discovery"]) if dev_row["snmp_auto_discovery"] is not None else True,
        snmp_last_discovery_at=to_utc_iso(dev_row["snmp_last_discovery_at"]) if dev_row["snmp_last_discovery_at"] else None,
        snmp_ignored_count=ignored_cnt,
    )


@app.post(
    "/api/devices/{device_id}/snmp/sensors",
    status_code=201,
    response_model=list[SnmpSensorOut],
)
async def create_device_snmp_sensors(
    device_id: int,
    body: SnmpSensorCreateRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    created_ids: list[int] = []

    async with lock:
        cur_d = await conn.execute("SELECT id, name FROM devices WHERE id = ?", (device_id,))
        dev = await cur_d.fetchone()
        if not dev:
            raise HTTPException(status_code=404, detail="Device not found")
        dname = str(dev["name"])

        cur_existing_tbl = await conn.execute(
            "SELECT config_json FROM snmp_sensors WHERE device_id = ? AND sensor_type = 'custom_table'",
            (device_id,),
        )
        existing_table_rows: set[tuple[str, str]] = set()
        for er in await cur_existing_tbl.fetchall():
            try:
                ec = json.loads(str(er["config_json"] or "{}"))
                t_oid = str(ec.get("table_oid") or "").strip().strip(".")
                r_idx = str(ec.get("row_index") or "").strip()
                if t_oid and r_idx:
                    existing_table_rows.add((t_oid, r_idx))
            except Exception:
                pass

        for item in body.sensors:
            if item.sensor_type == "custom_oid":
                oid = str(item.config.get("oid") or "").strip()
                if not oid or not all(p.isdigit() for p in oid.lstrip(".").split(".")):
                    raise HTTPException(status_code=400, detail="Invalid OID format")
                div = float(item.config.get("divider") if item.config.get("divider") is not None else 1.0)
                if div == 0:
                    raise HTTPException(status_code=400, detail="Divider cannot be 0")
            elif item.sensor_type == "custom_table":
                t_oid = str(item.config.get("table_oid") or "").strip().strip(".")
                r_idx = str(item.config.get("row_index") or "").strip()
                channels = list(item.config.get("channels") or [])
                if not t_oid or not r_idx or not (1 <= len(channels) <= 10):
                    raise HTTPException(
                        status_code=400,
                        detail="custom_table requires table_oid, row_index, and 1 to 10 channels",
                    )
                for ch in channels:
                    try:
                        resolve_column_oid(t_oid, str(ch.get("column_oid") or ""))
                    except ValueError as exc:
                        raise HTTPException(status_code=400, detail=str(exc)) from exc
                    c_div = float(ch.get("divider") if ch.get("divider") is not None else 1.0)
                    if c_div == 0:
                        raise HTTPException(status_code=400, detail="Channel divider cannot be 0")
                if (t_oid, r_idx) in existing_table_rows:
                    continue
                existing_table_rows.add((t_oid, r_idx))

            cur_ins = await conn.execute(
                """
                INSERT INTO snmp_sensors (
                    device_id, name, sensor_type, is_active, poll_interval_sec,
                    config_json, thresholds_json, last_status, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    device_id,
                    item.name.strip(),
                    item.sensor_type,
                    1 if item.is_active else 0,
                    item.poll_interval_sec,
                    json.dumps(item.config or {}),
                    json.dumps(item.thresholds or {}),
                    "paused" if not item.is_active else "unknown",
                    now_iso,
                    now_iso,
                ),
            )
            created_ids.append(int(cur_ins.lastrowid))

        # Remove manually added traffic interfaces from snmp_ignored_interfaces
        manual_tokens: set[str] = set()
        for item in body.sensors:
            if item.sensor_type == "traffic":
                cfg = item.config or {}
                if cfg.get("if_index") is not None:
                    manual_tokens.add(str(cfg["if_index"]).strip().lower())
                for k in ("if_name", "if_descr"):
                    val = str(cfg.get(k) or "").strip().lower()
                    if val:
                        manual_tokens.add(val)
        if manual_tokens:
            cur_ign = await conn.execute(
                "SELECT snmp_ignored_interfaces FROM devices WHERE id = ?",
                (device_id,),
            )
            ign_row = await cur_ign.fetchone()
            if ign_row:
                try:
                    ign_list = json.loads(str(ign_row["snmp_ignored_interfaces"] or "[]"))
                    if isinstance(ign_list, list):
                        filtered_ign = [x for x in ign_list if str(x).strip().lower() not in manual_tokens]
                        if len(filtered_ign) != len(ign_list):
                            await conn.execute(
                                "UPDATE devices SET snmp_ignored_interfaces = ? WHERE id = ?",
                                (json.dumps(filtered_ign), device_id),
                            )
                except Exception:
                    pass

        await conn.commit()

        if not created_ids:
            return []

        ph = ",".join("?" for _ in created_ids)
        cur_out = await conn.execute(
            f"SELECT * FROM snmp_sensors WHERE id IN ({ph}) ORDER BY id ASC",
            created_ids,
        )
        out_rows = await cur_out.fetchall()

    await record_audit_log(
        request,
        current_user,
        "device",
        "snmp_sensor.create",
        target=dname,
        details=f"Added {len(created_ids)} SNMP sensor(s) to device #{device_id}",
    )
    return [_row_to_snmp_sensor_out(r) for r in out_rows]


@app.put("/api/snmp/sensors/{sensor_id}", response_model=SnmpSensorOut)
async def update_snmp_sensor(
    sensor_id: int,
    body: SnmpSensorUpdateRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (sensor_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="SNMP sensor not found")

        new_name = body.name.strip() if body.name is not None else str(existing["name"])
        new_interval = (
            body.poll_interval_sec
            if body.poll_interval_sec is not None
            else int(existing["poll_interval_sec"])
        )
        new_active = body.is_active if body.is_active is not None else bool(existing["is_active"])
        new_cfg = json.dumps(body.config) if body.config is not None else str(existing["config_json"])
        new_thr = (
            json.dumps(body.thresholds)
            if body.thresholds is not None
            else str(existing["thresholds_json"])
        )
        new_status = str(existing["last_status"])
        if not new_active:
            new_status = "paused"
            await close_ongoing_snmp_incidents_on_pause(conn, sensor_id=sensor_id)
        elif str(existing["last_status"]) == "paused":
            new_status = "unknown"

        await conn.execute(
            """
            UPDATE snmp_sensors
            SET name = ?, poll_interval_sec = ?, is_active = ?,
                config_json = ?, thresholds_json = ?, last_status = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                new_name,
                new_interval,
                1 if new_active else 0,
                new_cfg,
                new_thr,
                new_status,
                now_iso,
                sensor_id,
            ),
        )
        await conn.commit()
        cur_u = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (sensor_id,))
        updated = await cur_u.fetchone()

    await record_audit_log(
        request,
        current_user,
        "device",
        "snmp_sensor.update",
        target=new_name,
        details=f"Updated SNMP sensor #{sensor_id} (active={new_active}, interval={new_interval}s)",
    )
    return _row_to_snmp_sensor_out(updated)


@app.delete("/api/snmp/sensors/{sensor_id}", status_code=204)
async def delete_snmp_sensor(
    sensor_id: int,
    request: Request,
    ignore_in_auto_discovery: bool = True,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, device_id, name, sensor_type, config_json FROM snmp_sensors WHERE id = ?",
            (sensor_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="SNMP sensor not found")
        sname = str(row["name"])
        s_dev_id = int(row["device_id"])
        s_type = str(row["sensor_type"] or "")
        s_cfg_raw = str(row["config_json"] or "{}")
        await close_ongoing_snmp_incidents_on_pause(conn, sensor_id=sensor_id)
        await conn.execute("DELETE FROM snmp_sensors WHERE id = ?", (sensor_id,))

        if ignore_in_auto_discovery and s_type == "traffic":
            try:
                scfg = json.loads(s_cfg_raw)
            except Exception:
                scfg = {}
            new_tokens: list[str] = []
            for key in ("if_name", "if_descr"):
                val = str(scfg.get(key) or "").strip()
                if val:
                    new_tokens.append(val)
            if scfg.get("if_index") is not None:
                new_tokens.append(str(scfg["if_index"]).strip())
            if new_tokens:
                cur_ign = await conn.execute(
                    "SELECT snmp_ignored_interfaces FROM devices WHERE id = ?",
                    (s_dev_id,),
                )
                ign_row = await cur_ign.fetchone()
                try:
                    ign_list = json.loads(str(ign_row["snmp_ignored_interfaces"] or "[]")) if ign_row else []
                    if not isinstance(ign_list, list):
                        ign_list = []
                except Exception:
                    ign_list = []
                existing_lower = {str(x).strip().lower() for x in ign_list}
                for tok in new_tokens:
                    if tok.lower() not in existing_lower:
                        ign_list.append(tok)
                        existing_lower.add(tok.lower())
                await conn.execute(
                    "UPDATE devices SET snmp_ignored_interfaces = ? WHERE id = ?",
                    (json.dumps(ign_list), s_dev_id),
                )

        # Clean up stale chassis port_mappings referencing this sensor
        cur_ch = await conn.execute(
            "SELECT chassis_config FROM devices WHERE id = ?",
            (s_dev_id,),
        )
        ch_row = await cur_ch.fetchone()
        if ch_row and ch_row["chassis_config"]:
            try:
                ch_data = json.loads(str(ch_row["chassis_config"]))
                pm = ch_data.get("port_mappings")
                if isinstance(pm, dict):
                    cleaned_pm = {
                        k: (None if v == sensor_id else v) for k, v in pm.items()
                    }
                    if cleaned_pm != pm:
                        ch_data["port_mappings"] = cleaned_pm
                        await conn.execute(
                            "UPDATE devices SET chassis_config = ? WHERE id = ?",
                            (json.dumps(ch_data), s_dev_id),
                        )
            except Exception:
                pass

        await conn.commit()
    reset_sensor_baseline(sensor_id)
    await record_audit_log(
        request,
        current_user,
        "device",
        "snmp_sensor.delete",
        target=sname,
        details=f"Deleted SNMP sensor #{sensor_id}",
    )
    return Response(status_code=204)


@app.post("/api/snmp/sensors/{sensor_id}/poll-now")
async def poll_snmp_sensor_now(
    sensor_id: int,
    request: Request,
    _current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT s.id, s.device_id, s.name, s.sensor_type, s.poll_interval_sec,
                   s.config_json, s.thresholds_json, s.last_polled_at,
                   d.name AS device_name, d.ip_address, d.group_id
            FROM snmp_sensors s
            JOIN devices d ON d.id = s.device_id
            WHERE s.id = ?
            """,
            (sensor_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="SNMP sensor not found")
        sensor_dict = dict(row)
    return await poll_single_sensor(conn, lock, sensor_dict)


@app.get(
    "/api/snmp/sensors/{sensor_id}/history",
    response_model=SnmpHistoryResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_snmp_sensor_history(
    sensor_id: int,
    request: Request,
    time_range: Literal["1h", "6h", "24h", "7d", "30d"] = Query(default="24h", alias="range"),
):
    range_hours = {"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}[time_range]
    cutoff_iso = (datetime.now(timezone.utc) - timedelta(hours=range_hours)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_s = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (sensor_id,))
        s_row = await cur_s.fetchone()
        if not s_row:
            raise HTTPException(status_code=404, detail="SNMP sensor not found")
        sensor_out = _row_to_snmp_sensor_out(s_row)

        cur_l = await conn.execute(
            """
            SELECT timestamp, status, value_1, value_2, value_3, meta_json
            FROM snmp_logs
            WHERE sensor_id = ? AND timestamp >= ?
            ORDER BY timestamp ASC, id ASC
            """,
            (sensor_id, cutoff_iso),
        )
        rows = await cur_l.fetchall()

    is_table = sensor_out.sensor_type == "custom_table"
    raw_points: list[SnmpHistoryPoint] = []
    for r in rows:
        ch_vals: Optional[dict[str, Optional[float]]] = None
        if is_table and r["meta_json"]:
            try:
                meta = json.loads(str(r["meta_json"]))
                if isinstance(meta, dict) and isinstance(meta.get("channels"), dict):
                    ch_vals = {
                        str(k): (float(v) if v is not None else None)
                        for k, v in meta["channels"].items()
                    }
            except Exception:
                ch_vals = None
        raw_points.append(
            SnmpHistoryPoint(
                timestamp=to_utc_iso(r["timestamp"]) or str(r["timestamp"]),
                is_gap=False,
                status=str(r["status"]),
                value_1=float(r["value_1"]) if r["value_1"] is not None else None,
                value_2=float(r["value_2"]) if r["value_2"] is not None else None,
                value_3=float(r["value_3"]) if r["value_3"] is not None else None,
                values=ch_vals,
            )
        )

    v1_vals = [p.value_1 for p in raw_points if p.value_1 is not None]
    v2_vals = [p.value_2 for p in raw_points if p.value_2 is not None]

    channels_meta: list[SnmpTableChannelMeta] = []
    if is_table:
        cfg_channels = list(sensor_out.config.get("channels") or [])
        for ch in cfg_channels:
            key = str(ch.get("key") or "")
            vals = [
                p.values[key]
                for p in raw_points
                if p.values is not None and key in p.values and p.values[key] is not None
            ]
            channels_meta.append(
                SnmpTableChannelMeta(
                    key=key,
                    name=str(ch.get("name") or key),
                    unit=str(ch.get("unit") or ""),
                    mode=str(ch.get("mode") or "gauge"),
                    stats=SnmpTableChannelStats(
                        current=vals[-1] if vals else None,
                        min=min(vals) if vals else None,
                        avg=round(sum(vals) / len(vals), 2) if vals else None,
                        max=max(vals) if vals else None,
                    ),
                )
            )

    # Downsample for 7d/30d if dense (> 300 points) to keep charts crisp and fast
    max_pts = 300
    if len(raw_points) > max_pts:
        step = len(raw_points) / max_pts
        sampled = [raw_points[int(i * step)] for i in range(max_pts - 1)]
        sampled.append(raw_points[-1])
        points = sampled
    else:
        points = raw_points

    summary = SnmpHistorySummary(
        current_v1=v1_vals[-1] if v1_vals else None,
        avg_v1=round(sum(v1_vals) / len(v1_vals), 2) if v1_vals else None,
        min_v1=min(v1_vals) if v1_vals else None,
        max_v1=max(v1_vals) if v1_vals else None,
        current_v2=v2_vals[-1] if v2_vals else None,
        avg_v2=round(sum(v2_vals) / len(v2_vals), 2) if v2_vals else None,
        min_v2=min(v2_vals) if v2_vals else None,
        max_v2=max(v2_vals) if v2_vals else None,
        total_points=len(raw_points),
    )

    return SnmpHistoryResponse(
        sensor=sensor_out,
        range=time_range,
        summary=summary,
        points=points,
        channels=channels_meta,
    )


# --- HARDWARE FRONT-PANEL SIMULATOR & VIRTUAL RACK VIEW ---


def _parse_clean_chassis_config(
    raw_json: Optional[str],
    valid_traffic_ids: set[int],
) -> Optional[ChassisConfigModel]:
    if not raw_json:
        return None
    try:
        parsed = json.loads(str(raw_json))
        if not isinstance(parsed, dict):
            return None
        pm = parsed.get("port_mappings")
        if isinstance(pm, dict):
            parsed["port_mappings"] = {
                str(k): (int(v) if isinstance(v, int) and v in valid_traffic_ids else None)
                for k, v in pm.items()
            }
        return ChassisConfigModel(**parsed)
    except Exception:
        return None


def _build_traffic_brief(r: aiosqlite.Row) -> ChassisTrafficSensorBrief:
    try:
        cfg = json.loads(str(r["config_json"] or "{}"))
    except Exception:
        cfg = {}
    try:
        lval = json.loads(str(r["last_value_json"])) if r["last_value_json"] else {}
    except Exception:
        lval = {}
    if not isinstance(lval, dict):
        lval = {}
    try:
        thr = json.loads(str(r["thresholds_json"])) if "thresholds_json" in r.keys() and r["thresholds_json"] else {}
    except Exception:
        thr = {}
    if not isinstance(thr, dict):
        thr = {}
    return ChassisTrafficSensorBrief(
        id=int(r["id"]),
        name=str(r["name"]),
        if_index=int(cfg["if_index"]) if cfg.get("if_index") is not None else None,
        if_descr=str(cfg.get("if_descr") or ""),
        if_name=str(cfg.get("if_name") or ""),
        if_alias=str(cfg.get("if_alias") or ""),
        if_speed_mbps=float(cfg.get("speed_mbps") or 0.0),
        is_active=bool(r["is_active"]),
        poll_interval_sec=int(r["poll_interval_sec"] or 60) if "poll_interval_sec" in r.keys() else 60,
        thresholds=thr,
        last_status=str(r["last_status"] or "unknown"),
        in_bps=float(lval.get("in_bps") or 0.0),
        out_bps=float(lval.get("out_bps") or 0.0),
        oper_status=int(lval["oper_status"]) if lval.get("oper_status") is not None else None,
        last_error=str(r["last_error"]) if r["last_error"] else None,
        last_polled_at=to_utc_iso(r["last_polled_at"]) if r["last_polled_at"] else None,
    )


def _build_health_brief(r: Optional[aiosqlite.Row]) -> Optional[ChassisHealthBrief]:
    if not r or not r["last_value_json"]:
        return None
    try:
        lval = json.loads(str(r["last_value_json"]))
        if not isinstance(lval, dict):
            return None
        return ChassisHealthBrief(
            cpu_pct=float(lval["cpu_pct"]) if lval.get("cpu_pct") is not None else None,
            mem_pct=float(lval["mem_pct"]) if lval.get("mem_pct") is not None else None,
            uptime_sec=float(lval["uptime_sec"]) if lval.get("uptime_sec") is not None else None,
        )
    except Exception:
        return None


@app.get(
    "/api/devices/{device_id}/chassis",
    response_model=DeviceChassisResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_device_chassis(device_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_d = await conn.execute(
            "SELECT id, chassis_config, snmp_auto_discovery, snmp_last_discovery_at, snmp_ignored_interfaces FROM devices WHERE id = ?",
            (device_id,),
        )
        dev_row = await cur_d.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="Device not found")

        cur_t = await conn.execute(
            """
            SELECT id, name, config_json, thresholds_json, poll_interval_sec, is_active, last_status, last_value_json, last_error, last_polled_at
            FROM snmp_sensors
            WHERE device_id = ? AND sensor_type = 'traffic'
            ORDER BY id ASC
            """,
            (device_id,),
        )
        t_rows = await cur_t.fetchall()

        cur_h = await conn.execute(
            """
            SELECT last_value_json
            FROM snmp_sensors
            WHERE device_id = ? AND sensor_type = 'system_health' AND is_active = 1
            ORDER BY id ASC LIMIT 1
            """,
            (device_id,),
        )
        h_row = await cur_h.fetchone()

    traffic_briefs = [_build_traffic_brief(r) for r in t_rows]
    valid_ids = {t.id for t in traffic_briefs}
    chassis_cfg = _parse_clean_chassis_config(dev_row["chassis_config"], valid_ids)
    health_brief = _build_health_brief(h_row)

    try:
        ign_raw = json.loads(str(dev_row["snmp_ignored_interfaces"] or "[]"))
        ign_cnt = len(ign_raw) if isinstance(ign_raw, list) else 0
    except Exception:
        ign_cnt = 0

    return DeviceChassisResponse(
        device_id=device_id,
        chassis_config=chassis_cfg,
        traffic_sensors=traffic_briefs,
        system_health=health_brief,
        snmp_auto_discovery=bool(dev_row["snmp_auto_discovery"]) if dev_row["snmp_auto_discovery"] is not None else True,
        snmp_last_discovery_at=to_utc_iso(dev_row["snmp_last_discovery_at"]) if dev_row["snmp_last_discovery_at"] else None,
        snmp_ignored_count=ign_cnt,
    )


@app.put("/api/devices/{device_id}/chassis", response_model=DeviceChassisResponse)
async def update_device_chassis(
    device_id: int,
    body: ChassisUpdateRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_d = await conn.execute(
            "SELECT id, name FROM devices WHERE id = ?",
            (device_id,),
        )
        dev_row = await cur_d.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="Device not found")
        dname = str(dev_row["name"])

        cur_t = await conn.execute(
            """
            SELECT id, name, config_json, thresholds_json, poll_interval_sec, is_active, last_status, last_value_json, last_error, last_polled_at
            FROM snmp_sensors
            WHERE device_id = ? AND sensor_type = 'traffic'
            ORDER BY id ASC
            """,
            (device_id,),
        )
        t_rows = await cur_t.fetchall()
        traffic_briefs = [_build_traffic_brief(r) for r in t_rows]
        valid_ids = {t.id for t in traffic_briefs}

        if body.chassis_config is None:
            await conn.execute(
                "UPDATE devices SET chassis_config = NULL WHERE id = ?",
                (device_id,),
            )
            await conn.commit()
            saved_cfg = None
            audit_detail = f"Reset chassis configuration for device #{device_id}"
        else:
            cfg_model = body.chassis_config
            for port_id, sid in cfg_model.port_mappings.items():
                if sid is not None and sid not in valid_ids:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Port '{port_id}' references invalid or non-traffic sensor #{sid}",
                    )
            raw_save = cfg_model.model_dump_json()
            await conn.execute(
                "UPDATE devices SET chassis_config = ? WHERE id = ?",
                (raw_save, device_id),
            )
            await conn.commit()
            saved_cfg = cfg_model
            audit_detail = f"Updated chassis config ({cfg_model.vendor}/{cfg_model.model}, show_in_rack={cfg_model.show_in_rack})"

        cur_h = await conn.execute(
            """
            SELECT last_value_json
            FROM snmp_sensors
            WHERE device_id = ? AND sensor_type = 'system_health' AND is_active = 1
            ORDER BY id ASC LIMIT 1
            """,
            (device_id,),
        )
        h_row = await cur_h.fetchone()

    await record_audit_log(
        request,
        current_user,
        "device",
        "device.chassis_update",
        target=dname,
        details=audit_detail,
    )

    return DeviceChassisResponse(
        device_id=device_id,
        chassis_config=saved_cfg,
        traffic_sensors=traffic_briefs,
        system_health=_build_health_brief(h_row),
    )


@app.get(
    "/api/rack-view",
    response_model=RackViewResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_rack_view(
    request: Request,
    group_id: Optional[int] = Query(default=None),
    vendor: Literal["all", "mikrotik", "fortigate", "cisco", "huawei", "juniper", "generic"] = Query(default="all"),
    search: str = Query(default=""),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_gt = await conn.execute(
            GROUP_TREE_CTE
            + """
            SELECT id, name, full_path, depth
            FROM group_tree
            ORDER BY CASE WHEN parent_id IS NULL AND LOWER(name) = 'root' THEN 0 ELSE 1 END, LOWER(full_path)
            """
        )
        gt_rows = await cur_gt.fetchall()
        path_by_id = {int(r["id"]): str(r["full_path"]) for r in gt_rows}
        name_by_id = {int(r["id"]): str(r["name"]) for r in gt_rows}

        subtree_set: Optional[set[int]] = None
        if group_id is not None and group_id > 0:
            subtree_ids = await _get_subtree_group_ids(conn, group_id)
            subtree_set = set(subtree_ids)

        cur_devs = await conn.execute(
            """
            SELECT id, group_id, name, ip_address, is_active,
                   COALESCE(last_status, 'UNKNOWN') AS last_status,
                   COALESCE(last_avg_ms, 0.0) AS last_avg_ms,
                   chassis_config
            FROM devices
            WHERE chassis_config IS NOT NULL AND TRIM(chassis_config) != ''
            ORDER BY LOWER(name) ASC, id ASC
            """
        )
        dev_rows = await cur_devs.fetchall()

        dev_ids = [int(d["id"]) for d in dev_rows]
        traffic_by_dev: dict[int, list[ChassisTrafficSensorBrief]] = {}
        health_by_dev: dict[int, ChassisHealthBrief] = {}

        if dev_ids:
            ph = ",".join("?" for _ in dev_ids)
            cur_t = await conn.execute(
                f"""
                SELECT id, device_id, name, config_json, thresholds_json, poll_interval_sec, is_active, last_status, last_value_json, last_error, last_polled_at
                FROM snmp_sensors
                WHERE device_id IN ({ph}) AND sensor_type = 'traffic'
                ORDER BY id ASC
                """,
                dev_ids,
            )
            for tr in await cur_t.fetchall():
                traffic_by_dev.setdefault(int(tr["device_id"]), []).append(_build_traffic_brief(tr))

            cur_h = await conn.execute(
                f"""
                SELECT device_id, last_value_json
                FROM snmp_sensors
                WHERE device_id IN ({ph}) AND sensor_type = 'system_health' AND is_active = 1
                ORDER BY id ASC
                """,
                dev_ids,
            )
            for hr in await cur_h.fetchall():
                did = int(hr["device_id"])
                if did not in health_by_dev:
                    hb = _build_health_brief(hr)
                    if hb is not None:
                        health_by_dev[did] = hb

        vlans_by_dev: dict[int, list[Any]] = {}
        vlan_members_by_dev: dict[int, dict[int, list[Any]]] = {}
        if dev_ids:
            ph = ",".join("?" for _ in dev_ids)
            cur_v = await conn.execute(
                f"""
                SELECT device_id, vlan_id, vlan_name, oper_status, subnets_json
                FROM device_vlans
                WHERE device_id IN ({ph})
                ORDER BY vlan_id ASC
                """,
                dev_ids,
            )
            for vr in await cur_v.fetchall():
                vlans_by_dev.setdefault(int(vr["device_id"]), []).append(vr)

            cur_vm = await conn.execute(
                f"""
                SELECT device_id, vlan_id, member_if_index, member_if_name, tagging_mode
                FROM device_vlan_members
                WHERE device_id IN ({ph})
                ORDER BY vlan_id ASC, member_if_index ASC
                """,
                dev_ids,
            )
            for mr in await cur_vm.fetchall():
                vlan_members_by_dev.setdefault(int(mr["device_id"]), {}).setdefault(
                    int(mr["vlan_id"]), []
                ).append(mr)

    q_lower = search.strip().lower()
    items: list[RackViewDeviceItem] = []

    for d in dev_rows:
        did = int(d["id"])
        gid = int(d["group_id"])
        if subtree_set is not None and gid not in subtree_set:
            continue

        t_briefs = traffic_by_dev.get(did, [])
        valid_ids = {t.id for t in t_briefs}
        ch_cfg = _parse_clean_chassis_config(d["chassis_config"], valid_ids)
        if not ch_cfg or not ch_cfg.show_in_rack:
            continue
        if vendor != "all" and ch_cfg.vendor != vendor:
            continue

        dname = str(d["name"])
        dip = str(d["ip_address"])
        gpath = path_by_id.get(gid, "root")
        if q_lower:
            hay = f"{dname} {dip} {gpath} {ch_cfg.vendor} {ch_cfg.model}".lower()
            if q_lower not in hay:
                continue

        # Build RackViewVlanBrief list for this device
        dev_vlans_out: list[RackViewVlanBrief] = []
        ch_dict = ch_cfg.model_dump()
        for vr in vlans_by_dev.get(did, []):
            vid = int(vr["vlan_id"])
            try:
                subnets = json.loads(str(vr["subnets_json"] or "[]"))
                if not isinstance(subnets, list):
                    subnets = []
            except Exception:
                subnets = []
            raw_mems = vlan_members_by_dev.get(did, {}).get(vid, [])
            mems_out: list[RackViewVlanMemberBrief] = []
            for mr in raw_mems:
                m_idx = int(mr["member_if_index"])
                m_name = str(mr["member_if_name"] or "")
                pid = _resolve_physical_port_id(m_idx, m_name, ch_dict, t_briefs)
                mode = "untagged" if str(mr["tagging_mode"]) == "untagged" else "tagged"
                mems_out.append(
                    RackViewVlanMemberBrief(
                        member_if_index=m_idx,
                        member_if_name=m_name,
                        physical_port_id=pid,
                        tagging_mode=mode,
                    )
                )
            dev_vlans_out.append(
                RackViewVlanBrief(
                    vlan_id=vid,
                    vlan_name=str(vr["vlan_name"] or f"VLAN {vid}"),
                    oper_status=str(vr["oper_status"] or "unknown"),
                    subnets=[str(s) for s in subnets],
                    members=mems_out,
                )
            )

        items.append(
            RackViewDeviceItem(
                device_id=did,
                name=dname,
                ip_address=dip,
                group_id=gid,
                group_name=name_by_id.get(gid, "root"),
                group_path=gpath,
                ping_status="PAUSED" if not bool(d["is_active"]) else str(d["last_status"] or "UNKNOWN"),
                ping_latency_ms=round(float(d["last_avg_ms"] or 0.0), 1),
                is_active=bool(d["is_active"]),
                chassis_config=ch_cfg,
                traffic_sensors=t_briefs,
                system_health=health_by_dev.get(did),
                vlans=dev_vlans_out,
            )
        )

    items.sort(key=lambda x: (x.chassis_config.rack_order, x.group_path.lower(), x.name.lower()))

    # Aggregate unique available_vlans across returned rack devices
    agg_vlans: dict[int, dict[str, Any]] = {}
    for item in items:
        for v in item.vlans:
            ent = agg_vlans.setdefault(
                v.vlan_id,
                {"names": [], "devices": set(), "port_count": 0},
            )
            if v.vlan_name and v.vlan_name not in ent["names"]:
                ent["names"].append(v.vlan_name)
            ent["devices"].add(item.device_id)
            ent["port_count"] += len(v.members)

    available_vlans = [
        RackViewAvailableVlan(
            vlan_id=vid,
            vlan_names=ent["names"],
            device_count=len(ent["devices"]),
            port_count=int(ent["port_count"]),
        )
        for vid, ent in sorted(agg_vlans.items())
    ]

    groups_out = [
        RackViewGroupOption(
            id=int(g["id"]),
            name=str(g["name"]),
            full_path=str(g["full_path"]),
            depth=int(g["depth"]),
        )
        for g in gt_rows
    ]
    return RackViewResponse(devices=items, groups=groups_out, available_vlans=available_vlans)


# --- SNMP AUTO-DISCOVERY SETTINGS & ENDPOINTS ---


@app.get(
    "/api/settings/snmp-auto-discovery",
    response_model=SnmpAutoDiscoverySettingsOut,
    dependencies=[Depends(require_permission("settings.view"))],
)
async def get_snmp_auto_discovery_settings(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cfg = await load_snmp_auto_discovery_settings_row(conn)
    return SnmpAutoDiscoverySettingsOut(**cfg)


@app.put("/api/settings/snmp-auto-discovery", response_model=SnmpAutoDiscoverySettingsOut)
async def update_snmp_auto_discovery_settings(
    body: SnmpAutoDiscoverySettingsUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    regex_str = (body.exclude_regex or "").strip()
    if regex_str:
        try:
            re.compile(regex_str, re.IGNORECASE)
        except re.error as exc:
            raise HTTPException(status_code=400, detail=f"Invalid exclude regex pattern: {exc}") from exc

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        await conn.execute(
            """
            UPDATE app_settings SET
                snmp_auto_discovery_enabled = ?,
                snmp_auto_discovery_interval_min = ?,
                snmp_auto_discovery_only_physical = ?,
                snmp_auto_discovery_exclude_regex = ?,
                snmp_auto_discovery_auto_map_chassis = ?,
                snmp_auto_discovery_notify_telegram = ?,
                snmp_auto_discovery_default_poll_sec = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (
                "true" if body.enabled else "false",
                str(body.interval_min),
                "true" if body.only_physical else "false",
                regex_str,
                "true" if body.auto_map_chassis else "false",
                "true" if body.notify_telegram else "false",
                str(body.default_poll_sec),
                utc_now_iso(),
            ),
        )
        await conn.commit()
        cfg = await load_snmp_auto_discovery_settings_row(conn)

    await record_audit_log(
        request,
        current_user,
        "settings",
        "snmp_auto_discovery.update",
        target="snmp_auto_discovery_settings",
        details=(
            f"Updated SNMP auto-discovery settings (enabled={cfg['enabled']}, "
            f"interval={cfg['interval_min']}m, only_physical={cfg['only_physical']}, "
            f"auto_map={cfg['auto_map_chassis']}, notify_tg={cfg['notify_telegram']})"
        ),
    )
    return SnmpAutoDiscoverySettingsOut(**cfg)


@app.post("/api/settings/snmp-auto-discovery/run-now")
async def run_snmp_auto_discovery_now(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("settings.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    eligible_ids = await get_eligible_discovery_device_ids(conn, lock, force_all=True)

    task = asyncio.create_task(
        run_global_snmp_auto_discovery(conn, lock, actor_username=current_user.username)
    )
    request.app.state.bg_tasks.add(task)
    task.add_done_callback(request.app.state.bg_tasks.discard)

    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.auto_discover.global_trigger",
        target="all_devices",
        details=f"Triggered global SNMP interface auto-discovery across {len(eligible_ids)} eligible device(s)",
    )
    return {"status": "started", "eligible_devices": len(eligible_ids)}


@app.patch("/api/devices/{device_id}/snmp-auto-discovery")
async def update_device_snmp_auto_discovery(
    device_id: int,
    body: DeviceSnmpAutoDiscoveryUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, name, snmp_auto_discovery, snmp_last_discovery_at, snmp_ignored_interfaces FROM devices WHERE id = ?",
            (device_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Device not found")
        dname = str(row["name"])
        next_enabled = (
            body.snmp_auto_discovery
            if body.snmp_auto_discovery is not None
            else bool(row["snmp_auto_discovery"])
        )
        if body.clear_ignored:
            next_ignored = "[]"
            ign_count = 0
        else:
            next_ignored = str(row["snmp_ignored_interfaces"] or "[]")
            try:
                parsed_ign = json.loads(next_ignored)
                ign_count = len(parsed_ign) if isinstance(parsed_ign, list) else 0
            except Exception:
                ign_count = 0

        await conn.execute(
            "UPDATE devices SET snmp_auto_discovery = ?, snmp_ignored_interfaces = ? WHERE id = ?",
            (1 if next_enabled else 0, next_ignored, device_id),
        )
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "device",
        "snmp_auto_discovery.device_update",
        target=dname,
        details=(
            f"Updated device #{device_id} SNMP auto-discovery "
            f"(enabled={next_enabled}, clear_ignored={body.clear_ignored})"
        ),
    )
    return {
        "device_id": device_id,
        "snmp_auto_discovery": next_enabled,
        "snmp_last_discovery_at": to_utc_iso(row["snmp_last_discovery_at"]) if row["snmp_last_discovery_at"] else None,
        "snmp_ignored_count": ign_count,
    }


@app.post(
    "/api/devices/{device_id}/snmp/auto-discover-now",
    response_model=SnmpAutoDiscoverNowResponse,
)
async def trigger_device_snmp_auto_discover_now(
    device_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id FROM devices WHERE id = ?", (device_id,))
        if not await cur.fetchone():
            raise HTTPException(status_code=404, detail="Device not found")
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise HTTPException(
                status_code=400,
                detail="No SNMP credentials configured for this device or parent group",
            )

    try:
        result = await discover_and_sync_device_interfaces(
            conn,
            lock,
            device_id,
            actor_username=current_user.username,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_snmp_error(str(exc), cfg)) from exc

    if result.get("error"):
        raise HTTPException(status_code=400, detail=str(result["error"]))

    return SnmpAutoDiscoverNowResponse(
        scanned_interfaces=int(result.get("scanned_interfaces") or 0),
        added_count=int(result.get("added_count") or 0),
        added_sensors=[
            SnmpAutoDiscoverAddedSensor(**s) for s in (result.get("added_sensors") or [])
        ],
        mapped_ports=[str(p) for p in (result.get("mapped_ports") or [])],
        last_discovery_at=result.get("last_discovery_at"),
    )


# --- MULTI-VENDOR SNMP VLAN DISCOVERY ENDPOINTS ---


def _resolve_physical_port_id(
    member_if_index: int,
    member_if_name: str,
    chassis_cfg: Optional[dict[str, Any]],
    traffic_sensors: list[ChassisTrafficSensorBrief],
) -> Optional[str]:
    if not isinstance(chassis_cfg, dict) or not (chassis_cfg.get("model_id") or chassis_cfg.get("model")):
        return None
    pm = chassis_cfg.get("port_mappings")
    if isinstance(pm, dict):
        sensor_ids_for_idx = {s.id for s in traffic_sensors if s.if_index == member_if_index}
        if sensor_ids_for_idx:
            for port_id, sid in pm.items():
                if sid is not None and int(sid) in sensor_ids_for_idx:
                    return str(port_id)

    norm_member = _norm_port_token(member_if_name)
    if not norm_member:
        return None
    aliases_list = _get_chassis_port_aliases(chassis_cfg)
    for port_id, aliases in aliases_list:
        for a in [port_id, *aliases]:
            if _norm_port_token(a) == norm_member:
                return port_id
    for port_id, aliases in aliases_list:
        for a in sorted([port_id, *aliases], key=len, reverse=True):
            na = _norm_port_token(a)
            if len(na) >= 2 and norm_member.startswith(na):
                rest = norm_member[len(na) :]
                if not rest or not rest[0].isdigit():
                    return port_id
    return None


async def _build_device_vlans_response(conn: aiosqlite.Connection, device_id: int) -> DeviceVlansResponse:
    cur_d = await conn.execute("SELECT id, chassis_config FROM devices WHERE id = ?", (device_id,))
    dev_row = await cur_d.fetchone()
    if not dev_row:
        raise HTTPException(status_code=404, detail="Device not found")

    cur_t = await conn.execute(
        """
        SELECT id, name, config_json, thresholds_json, poll_interval_sec, is_active, last_status, last_value_json, last_error, last_polled_at
        FROM snmp_sensors
        WHERE device_id = ? AND sensor_type = 'traffic'
        ORDER BY id ASC
        """,
        (device_id,),
    )
    t_rows = await cur_t.fetchall()
    t_briefs = [_build_traffic_brief(r) for r in t_rows]
    sensor_by_ifidx: dict[int, VlanTrafficSensorBrief] = {}
    for tb in t_briefs:
        if tb.if_index is not None and tb.if_index not in sensor_by_ifidx:
            sensor_by_ifidx[tb.if_index] = VlanTrafficSensorBrief(
                id=tb.id,
                name=tb.name,
                last_status=tb.last_status,
                in_bps=tb.in_bps,
                out_bps=tb.out_bps,
                if_speed_mbps=tb.if_speed_mbps,
                last_polled_at=tb.last_polled_at,
            )

    ch_dict: Optional[dict[str, Any]] = None
    if dev_row["chassis_config"]:
        try:
            parsed_ch = json.loads(str(dev_row["chassis_config"]))
            if isinstance(parsed_ch, dict):
                ch_dict = parsed_ch
        except Exception:
            ch_dict = None

    cur_v = await conn.execute(
        """
        SELECT vlan_id, vlan_name, source_mib, vlan_if_index, vlan_if_name, oper_status, subnets_json, last_discovered_at
        FROM device_vlans
        WHERE device_id = ?
        ORDER BY vlan_id ASC, id ASC
        """,
        (device_id,),
    )
    v_rows = await cur_v.fetchall()

    cur_m = await conn.execute(
        """
        SELECT vlan_id, member_if_index, member_if_name, tagging_mode, member_oper_status
        FROM device_vlan_members
        WHERE device_id = ?
        ORDER BY member_if_index ASC, vlan_id ASC
        """,
        (device_id,),
    )
    m_rows = await cur_m.fetchall()

    members_by_vid: dict[int, list[VlanMemberOut]] = {}
    port_info_by_idx: dict[int, tuple[str, Optional[str], str]] = {}
    for mr in m_rows:
        vid = int(mr["vlan_id"])
        m_idx = int(mr["member_if_index"])
        m_name = str(mr["member_if_name"] or f"if-{m_idx}")
        m_op = str(mr["member_oper_status"] or "unknown")
        mode = "untagged" if str(mr["tagging_mode"]) == "untagged" else "tagged"
        pid = _resolve_physical_port_id(m_idx, m_name, ch_dict, t_briefs)
        members_by_vid.setdefault(vid, []).append(
            VlanMemberOut(
                member_if_index=m_idx,
                member_if_name=m_name,
                physical_port_id=pid,
                tagging_mode=mode,
                oper_status=m_op,
            )
        )
        if m_idx not in port_info_by_idx:
            port_info_by_idx[m_idx] = (m_name, pid, m_op)

    vlans_out: list[DeviceVlanOut] = []
    vlan_meta_by_vid: dict[int, DeviceVlanOut] = {}
    latest_ts: Optional[str] = None
    for vr in v_rows:
        vid = int(vr["vlan_id"])
        v_if_idx = int(vr["vlan_if_index"]) if vr["vlan_if_index"] is not None else None
        try:
            subnets = json.loads(str(vr["subnets_json"] or "[]"))
            if not isinstance(subnets, list):
                subnets = []
        except Exception:
            subnets = []
        ts_iso = to_utc_iso(vr["last_discovered_at"]) if vr["last_discovered_at"] else utc_now_iso()
        if latest_ts is None or ts_iso > latest_ts:
            latest_ts = ts_iso
        tsensor = sensor_by_ifidx.get(v_if_idx) if v_if_idx is not None else None
        v_out = DeviceVlanOut(
            vlan_id=vid,
            vlan_name=str(vr["vlan_name"] or f"VLAN {vid}"),
            source_mib=str(vr["source_mib"] or "if-mib"),
            vlan_if_index=v_if_idx,
            vlan_if_name=str(vr["vlan_if_name"]) if vr["vlan_if_name"] else None,
            oper_status=str(vr["oper_status"] or "unknown"),
            subnets=[str(s) for s in subnets],
            last_discovered_at=ts_iso,
            members=members_by_vid.get(vid, []),
            traffic_sensor=tsensor,
        )
        vlans_out.append(v_out)
        if vid not in vlan_meta_by_vid:
            vlan_meta_by_vid[vid] = v_out

    # Build Port-to-VLAN Tree
    tree_map: dict[int, list[PortTreeVlanItem]] = {}
    seen_port_vlan: set[tuple[int, int]] = set()
    for mr in m_rows:
        vid = int(mr["vlan_id"])
        m_idx = int(mr["member_if_index"])
        if (m_idx, vid) in seen_port_vlan:
            continue
        seen_port_vlan.add((m_idx, vid))
        mode = "untagged" if str(mr["tagging_mode"]) == "untagged" else "tagged"
        v_meta = vlan_meta_by_vid.get(vid)
        tree_map.setdefault(m_idx, []).append(
            PortTreeVlanItem(
                vlan_id=vid,
                vlan_name=v_meta.vlan_name if v_meta else f"VLAN {vid}",
                tagging_mode=mode,
                oper_status=v_meta.oper_status if v_meta else "unknown",
                subnets=v_meta.subnets if v_meta else [],
                vlan_if_index=v_meta.vlan_if_index if v_meta else None,
                vlan_if_name=v_meta.vlan_if_name if v_meta else None,
                traffic_sensor=v_meta.traffic_sensor if v_meta else None,
            )
        )

    port_tree = [
        PortTreeNodeOut(
            member_if_index=m_idx,
            member_if_name=port_info_by_idx[m_idx][0],
            physical_port_id=port_info_by_idx[m_idx][1],
            oper_status=port_info_by_idx[m_idx][2],
            vlans=sorted(vlist, key=lambda x: x.vlan_id),
        )
        for m_idx, vlist in sorted(tree_map.items(), key=lambda kv: kv[0])
    ]

    return DeviceVlansResponse(
        device_id=device_id,
        last_discovered_at=latest_ts,
        vlans=vlans_out,
        port_tree=port_tree,
    )


@app.get(
    "/api/devices/{device_id}/vlans",
    response_model=DeviceVlansResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_device_vlans(device_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        return await _build_device_vlans_response(conn, device_id)


@app.post("/api/devices/{device_id}/vlans/scan", response_model=DeviceVlansResponse)
async def scan_device_vlans_now(
    device_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_d = await conn.execute("SELECT id, name FROM devices WHERE id = ?", (device_id,))
        dev_row = await cur_d.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="Device not found")
        dname = str(dev_row["name"])
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise HTTPException(
                status_code=400,
                detail="No SNMP credentials configured for this device or parent group",
            )

    try:
        scan_res = await discover_device_vlans(conn, lock, device_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=sanitize_snmp_error(str(exc), cfg)) from exc

    await record_audit_log(
        request,
        current_user,
        "snmp",
        "snmp.vlan_scan",
        target=dname,
        details=f"Scanned VLANs on device #{device_id}: discovered {scan_res.get('vlan_count', 0)} VLAN(s)",
    )
    async with lock:
        return await _build_device_vlans_response(conn, device_id)


@app.post(
    "/api/devices/{device_id}/vlans/{vlan_if_index}/monitor-traffic",
    response_model=SnmpSensorOut,
)
async def monitor_vlan_traffic_now(
    device_id: int,
    vlan_if_index: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        cur_d = await conn.execute(
            "SELECT id, name, ip_address, snmp_ignored_interfaces FROM devices WHERE id = ?",
            (device_id,),
        )
        dev_row = await cur_d.fetchone()
        if not dev_row:
            raise HTTPException(status_code=404, detail="Device not found")
        dname = str(dev_row["name"])
        ip_address = str(dev_row["ip_address"])

        # Return existing traffic sensor if already monitored for this vlan_if_index
        cur_s = await conn.execute(
            "SELECT * FROM snmp_sensors WHERE device_id = ? AND sensor_type = 'traffic'",
            (device_id,),
        )
        for sr in await cur_s.fetchall():
            try:
                sc = json.loads(str(sr["config_json"] or "{}"))
                if sc.get("if_index") is not None and int(sc["if_index"]) == vlan_if_index:
                    return _row_to_snmp_sensor_out(sr)
            except Exception:
                pass

        cur_v = await conn.execute(
            "SELECT vlan_id, vlan_name, vlan_if_name FROM device_vlans WHERE device_id = ? AND vlan_if_index = ? LIMIT 1",
            (device_id, vlan_if_index),
        )
        v_row = await cur_v.fetchone()
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)

    if_name = str(v_row["vlan_if_name"] or "") if v_row else ""
    if_descr = if_name
    if_alias = str(v_row["vlan_name"] or "") if v_row else ""
    speed_mbps = 0.0

    if cfg is not None:
        try:
            res = await snmp_get(
                ip_address,
                cfg,
                [
                    f"{OID_IF_NAME}.{vlan_if_index}",
                    f"{OID_IF_DESCR}.{vlan_if_index}",
                    f"{OID_IF_ALIAS}.{vlan_if_index}",
                    f"{OID_IF_HIGH_SPEED}.{vlan_if_index}",
                    f"{OID_IF_SPEED}.{vlan_if_index}",
                ],
            )
            if res.get(f"{OID_IF_NAME}.{vlan_if_index}"):
                if_name = str(res[f"{OID_IF_NAME}.{vlan_if_index}"]).strip()
            if res.get(f"{OID_IF_DESCR}.{vlan_if_index}"):
                if_descr = str(res[f"{OID_IF_DESCR}.{vlan_if_index}"]).strip()
            if res.get(f"{OID_IF_ALIAS}.{vlan_if_index}"):
                if_alias = str(res[f"{OID_IF_ALIAS}.{vlan_if_index}"]).strip()
            hs = res.get(f"{OID_IF_HIGH_SPEED}.{vlan_if_index}")
            sp = res.get(f"{OID_IF_SPEED}.{vlan_if_index}")
            if isinstance(hs, (int, float)) and hs > 0:
                speed_mbps = float(hs)
            elif isinstance(sp, (int, float)) and sp > 0:
                speed_mbps = round(float(sp) / 1_000_000.0, 2)
        except Exception:
            pass

    sensor_name = if_name or if_descr or f"VLAN-if{vlan_if_index}"
    now_iso = utc_now_iso()
    sensor_cfg = {
        "if_index": vlan_if_index,
        "if_descr": if_descr or sensor_name,
        "if_name": if_name or sensor_name,
        "if_alias": if_alias,
        "speed_mbps": speed_mbps,
    }
    thresholds_cfg = {"alert_on_oper_down": True}

    async with lock:
        cur_ins = await conn.execute(
            """
            INSERT INTO snmp_sensors (
                device_id, name, sensor_type, is_active, poll_interval_sec,
                config_json, thresholds_json, last_status, created_at, updated_at
            )
            VALUES (?, ?, 'traffic', 1, 60, ?, ?, 'unknown', ?, ?)
            """,
            (device_id, sensor_name, json.dumps(sensor_cfg), json.dumps(thresholds_cfg), now_iso, now_iso),
        )
        new_sid = int(cur_ins.lastrowid)

        # Remove from snmp_ignored_interfaces if present
        tokens = {str(vlan_if_index), sensor_name.lower(), (if_descr or "").lower()}
        try:
            ign_list = json.loads(str(dev_row["snmp_ignored_interfaces"] or "[]"))
            if isinstance(ign_list, list):
                filtered = [x for x in ign_list if str(x).strip().lower() not in tokens]
                if len(filtered) != len(ign_list):
                    await conn.execute(
                        "UPDATE devices SET snmp_ignored_interfaces = ? WHERE id = ?",
                        (json.dumps(filtered), device_id),
                    )
        except Exception:
            pass

        await conn.commit()
        cur_out = await conn.execute("SELECT * FROM snmp_sensors WHERE id = ?", (new_sid,))
        out_row = await cur_out.fetchone()

    _spawn_bg(request.app, poll_single_sensor_by_id(conn, lock, new_sid))
    await record_audit_log(
        request,
        current_user,
        "device",
        "snmp_sensor.create",
        target=dname,
        details=f"Added SNMP Traffic monitor for VLAN interface '{sensor_name}' (ifIndex {vlan_if_index})",
    )
    return _row_to_snmp_sensor_out(out_row)


# --- L2/L3 TOPOLOGY, PATCH LINKS, OPTICAL DDM, HARDWARE & BGP/IPSEC ---


async def _compute_port_links_out(conn: aiosqlite.Connection) -> list[PortLinkOut]:
    cur = await conn.execute(
        """
        SELECT l.*,
               sd.name AS source_device_name, sd.last_status AS source_dev_status, sd.is_active AS source_active,
               td.name AS target_device_name, td.last_status AS target_dev_status, td.is_active AS target_active
        FROM port_links l
        JOIN devices sd ON sd.id = l.source_device_id
        JOIN devices td ON td.id = l.target_device_id
        ORDER BY l.id DESC
        """
    )
    rows = await cur.fetchall()

    cur_opt = await conn.execute(
        "SELECT device_id, port_key, health_status FROM optical_ddm_metrics"
    )
    opt_map: dict[tuple[int, str], str] = {
        (int(r["device_id"]), str(r["port_key"])): str(r["health_status"])
        for r in await cur_opt.fetchall()
    }

    cur_traf = await conn.execute(
        "SELECT device_id, name, config_json, last_status FROM snmp_sensors WHERE sensor_type = 'traffic' AND is_active = 1"
    )
    traf_status_map: dict[tuple[int, str], str] = {}
    for sr in await cur_traf.fetchall():
        did = int(sr["device_id"])
        st = str(sr["last_status"] or "unknown").lower()
        traf_status_map[(did, str(sr["name"]).strip().lower())] = st
        try:
            sc = json.loads(str(sr["config_json"] or "{}"))
            for k in ("if_name", "if_descr"):
                v = str(sc.get(k) or "").strip().lower()
                if v:
                    traf_status_map[(did, v)] = st
        except Exception:
            pass

    out: list[PortLinkOut] = []
    for r in rows:
        sd, sp = int(r["source_device_id"]), str(r["source_port_key"])
        td, tp = int(r["target_device_id"]), str(r["target_port_key"])
        s_dev_st = str(r["source_dev_status"] or "UNKNOWN").upper()
        t_dev_st = str(r["target_dev_status"] or "UNKNOWN").upper()
        s_traf = traf_status_map.get((sd, sp.lower()), "up")
        t_traf = traf_status_map.get((td, tp.lower()), "up")
        s_opt = opt_map.get((sd, sp), "normal")
        t_opt = opt_map.get((td, tp), "normal")

        if s_dev_st == "DOWN" or t_dev_st == "DOWN" or s_traf == "down" or t_traf == "down" or s_opt == "los" or t_opt == "los":
            link_status = "down"
        elif s_opt in ("warning", "critical") or t_opt in ("warning", "critical") or s_dev_st == "WARN" or t_dev_st == "WARN" or s_traf == "warning" or t_traf == "warning":
            link_status = "warning"
        else:
            link_status = "up"

        out.append(
            PortLinkOut(
                id=int(r["id"]),
                source_device_id=sd,
                source_device_name=str(r["source_device_name"]),
                source_port_key=sp,
                target_device_id=td,
                target_device_name=str(r["target_device_name"]),
                target_port_key=tp,
                cable_type=str(r["cable_type"]),
                link_speed=str(r["link_speed"] or ""),
                discovery_source=str(r["discovery_source"]),
                notes=str(r["notes"] or ""),
                link_status=link_status,
                created_at=to_utc_iso(r["created_at"]) or "",
                updated_at=to_utc_iso(r["updated_at"]) or "",
            )
        )
    return out


@app.get(
    "/api/topology/links",
    response_model=list[PortLinkOut],
    dependencies=[Depends(require_permission("device.view"))],
)
async def list_topology_links(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        return await _compute_port_links_out(conn)


@app.post("/api/topology/links", status_code=201, response_model=PortLinkOut)
async def create_topology_link(
    body: PortLinkCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    if body.source_device_id == body.target_device_id and body.source_port_key.strip() == body.target_port_key.strip():
        raise HTTPException(status_code=400, detail="Self-loop on the same device port is not allowed")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur_sd = await conn.execute("SELECT id, name FROM devices WHERE id = ?", (body.source_device_id,))
        sd_row = await cur_sd.fetchone()
        cur_td = await conn.execute("SELECT id, name FROM devices WHERE id = ?", (body.target_device_id,))
        td_row = await cur_td.fetchone()
        if not sd_row or not td_row:
            raise HTTPException(status_code=404, detail="Source or target device not found")

        try:
            cur_ins = await conn.execute(
                """
                INSERT INTO port_links (
                    source_device_id, source_port_key, target_device_id, target_port_key,
                    cable_type, link_speed, discovery_source, notes, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    body.source_device_id,
                    body.source_port_key.strip(),
                    body.target_device_id,
                    body.target_port_key.strip(),
                    body.cable_type,
                    body.link_speed.strip(),
                    body.discovery_source,
                    body.notes.strip(),
                    now_iso,
                    now_iso,
                ),
            )
            new_id = int(cur_ins.lastrowid)
            await conn.commit()
        except Exception as exc:
            raise HTTPException(status_code=409, detail=f"Port already linked or conflict: {exc}")

        links = await _compute_port_links_out(conn)
        created = next((l for l in links if l.id == new_id), None)

    hub.broadcast("topology_update", {"action": "create", "link_id": new_id, "updated_at": now_iso})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "port_link.create",
        target=f"{sd_row['name']}:{body.source_port_key} -> {td_row['name']}:{body.target_port_key}",
        details=f"Cable: {body.cable_type}, Speed: {body.link_speed}",
    )
    if created is None:
        raise HTTPException(status_code=500, detail="Failed to load created link")
    return created


@app.delete("/api/topology/links/{link_id}", status_code=204)
async def delete_topology_link(
    link_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT * FROM port_links WHERE id = ?", (link_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Port link not found")
        await conn.execute("DELETE FROM port_links WHERE id = ?", (link_id,))
        await conn.commit()

    hub.broadcast("topology_update", {"action": "delete", "link_id": link_id, "updated_at": utc_now_iso()})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "port_link.delete",
        target=f"link #{link_id}",
        details=f"Removed link {row['source_device_id']}:{row['source_port_key']} <-> {row['target_device_id']}:{row['target_port_key']}",
    )
    return Response(status_code=204)


@app.post("/api/topology/discover", response_model=TopologyDiscoverResponse)
async def run_topology_discovery(
    body: TopologyDiscoverRequest,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    res = await discover_device_lldp_cdp(
        conn,
        lock,
        device_ids=body.device_ids,
        auto_approve=body.auto_approve,
    )
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology.discover",
        target=f"{res['scanned_devices']} device(s)",
        details=f"Found {len(res['candidates'])} neighbor candidate(s), auto_created={res['auto_created_count']}",
    )
    return TopologyDiscoverResponse(
        scanned_devices=res["scanned_devices"],
        candidates=[TopologyNeighborCandidate(**c) for c in res["candidates"]],
        auto_created_count=res["auto_created_count"],
    )


@app.get(
    "/api/devices/{device_id}/telemetry",
    response_model=DeviceTelemetryResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_device_telemetry(device_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_d = await conn.execute("SELECT id FROM devices WHERE id = ?", (device_id,))
        if not await cur_d.fetchone():
            raise HTTPException(status_code=404, detail="Device not found")
        cur_opt = await conn.execute(
            "SELECT * FROM optical_ddm_metrics WHERE device_id = ? ORDER BY port_key ASC",
            (device_id,),
        )
        opt_rows = await cur_opt.fetchall()
        cur_hw = await conn.execute(
            "SELECT * FROM device_hardware_sensors WHERE device_id = ? ORDER BY sensor_type ASC, label ASC",
            (device_id,),
        )
        hw_rows = await cur_hw.fetchall()

    return DeviceTelemetryResponse(
        device_id=device_id,
        optical_ddm=[
            OpticalDdmMetricOut(
                id=int(r["id"]),
                device_id=int(r["device_id"]),
                port_key=str(r["port_key"]),
                interface_name=str(r["interface_name"]),
                rx_power_dbm=r["rx_power_dbm"],
                tx_power_dbm=r["tx_power_dbm"],
                temperature_c=r["temperature_c"],
                voltage_v=r["voltage_v"],
                bias_current_ma=r["bias_current_ma"],
                health_status=str(r["health_status"]),
                updated_at=to_utc_iso(r["updated_at"]) or "",
            )
            for r in opt_rows
        ],
        hardware_sensors=[
            HardwareSensorOut(
                id=int(r["id"]),
                device_id=int(r["device_id"]),
                sensor_key=str(r["sensor_key"]),
                sensor_type=str(r["sensor_type"]),
                label=str(r["label"]),
                numeric_value=r["numeric_value"],
                unit=str(r["unit"] or ""),
                status=str(r["status"]),
                updated_at=to_utc_iso(r["updated_at"]) or "",
            )
            for r in hw_rows
        ],
    )


@app.get(
    "/api/devices/{device_id}/optical/{port_key:path}/history",
    response_model=OpticalHistoryResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_optical_port_history(
    device_id: int,
    port_key: str,
    request: Request,
    time_range: str = Query("24h", alias="range"),
):
    range_map = {"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}
    normalized_range = time_range.lower()
    hours = range_map.get(normalized_range, 24)
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            """
            SELECT recorded_at, rx_power_dbm, tx_power_dbm, temperature_c
            FROM optical_ddm_logs
            WHERE device_id = ? AND LOWER(port_key) = LOWER(?) AND recorded_at >= ?
            ORDER BY recorded_at ASC
            LIMIT 1000
            """,
            (device_id, port_key, cutoff),
        )
        rows = await cur.fetchall()

    return OpticalHistoryResponse(
        device_id=device_id,
        port_key=port_key,
        range_key=normalized_range,
        points=[
            OpticalHistoryPoint(
                recorded_at=to_utc_iso(r["recorded_at"]) or "",
                rx_power_dbm=r["rx_power_dbm"],
                tx_power_dbm=r["tx_power_dbm"],
                temperature_c=r["temperature_c"],
            )
            for r in rows
        ],
    )


@app.get(
    "/api/devices/{device_id}/routing-vpn",
    response_model=DeviceRoutingVpnResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_device_routing_vpn(device_id: int, request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_d = await conn.execute("SELECT id FROM devices WHERE id = ?", (device_id,))
        if not await cur_d.fetchone():
            raise HTTPException(status_code=404, detail="Device not found")
        cur_b = await conn.execute(
            "SELECT * FROM bgp_peers WHERE device_id = ? ORDER BY peer_ip ASC",
            (device_id,),
        )
        bgp_rows = await cur_b.fetchall()
        cur_t = await conn.execute(
            "SELECT * FROM ipsec_tunnels WHERE device_id = ? ORDER BY tunnel_name ASC, phase2_name ASC",
            (device_id,),
        )
        ipsec_rows = await cur_t.fetchall()

    return DeviceRoutingVpnResponse(
        device_id=device_id,
        bgp_peers=[
            BgpPeerOut(
                id=int(r["id"]),
                device_id=int(r["device_id"]),
                peer_ip=str(r["peer_ip"]),
                remote_asn=r["remote_asn"],
                peer_description=str(r["peer_description"] or ""),
                session_state=str(r["session_state"]),
                accepted_prefixes=int(r["accepted_prefixes"] or 0),
                uptime_seconds=int(r["uptime_seconds"] or 0),
                last_error=str(r["last_error"] or ""),
                updated_at=to_utc_iso(r["updated_at"]) or "",
            )
            for r in bgp_rows
        ],
        ipsec_tunnels=[
            IpsecTunnelOut(
                id=int(r["id"]),
                device_id=int(r["device_id"]),
                tunnel_name=str(r["tunnel_name"]),
                phase2_name=str(r["phase2_name"] or ""),
                local_gateway=str(r["local_gateway"] or ""),
                remote_gateway=str(r["remote_gateway"] or ""),
                status=str(r["status"]),
                rx_bytes=int(r["rx_bytes"] or 0),
                tx_bytes=int(r["tx_bytes"] or 0),
                uptime_seconds=int(r["uptime_seconds"] or 0),
                updated_at=to_utc_iso(r["updated_at"]) or "",
            )
            for r in ipsec_rows
        ],
    )


@app.get(
    "/api/network/routing-vpn-summary",
    response_model=RoutingVpnSummaryResponse,
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_network_routing_vpn_summary(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_b = await conn.execute(
            """
            SELECT b.device_id, d.name AS device_name, d.ip_address,
                   COUNT(*) AS total,
                   SUM(CASE WHEN b.session_state = 'established' THEN 1 ELSE 0 END) AS est
            FROM bgp_peers b
            JOIN devices d ON d.id = b.device_id
            GROUP BY b.device_id
            """
        )
        bgp_by_dev = {int(r["device_id"]): dict(r) for r in await cur_b.fetchall()}
        cur_t = await conn.execute(
            """
            SELECT t.device_id, d.name AS device_name, d.ip_address,
                   COUNT(*) AS total,
                   SUM(CASE WHEN t.status = 'up' THEN 1 ELSE 0 END) AS up_cnt
            FROM ipsec_tunnels t
            JOIN devices d ON d.id = t.device_id
            GROUP BY t.device_id
            """
        )
        ipsec_by_dev = {int(r["device_id"]): dict(r) for r in await cur_t.fetchall()}

    all_dids = sorted(set(bgp_by_dev.keys()) | set(ipsec_by_dev.keys()))
    devices_out: list[RoutingVpnSummaryDevice] = []
    bgp_total = bgp_est = ipsec_total = ipsec_up = 0

    for did in all_dids:
        b = bgp_by_dev.get(did)
        t = ipsec_by_dev.get(did)
        dname = str((b or t)["device_name"])
        ip_addr = str((b or t)["ip_address"])
        bt = int(b["total"]) if b else 0
        be = int(b["est"] or 0) if b else 0
        it = int(t["total"]) if t else 0
        iu = int(t["up_cnt"] or 0) if t else 0
        bgp_total += bt
        bgp_est += be
        ipsec_total += it
        ipsec_up += iu
        devices_out.append(
            RoutingVpnSummaryDevice(
                device_id=did,
                device_name=dname,
                ip_address=ip_addr,
                bgp_total=bt,
                bgp_established=be,
                ipsec_total=it,
                ipsec_up=iu,
            )
        )

    return RoutingVpnSummaryResponse(
        bgp_total=bgp_total,
        bgp_established=bgp_est,
        bgp_down=max(0, bgp_total - bgp_est),
        ipsec_total=ipsec_total,
        ipsec_up=ipsec_up,
        ipsec_down=max(0, ipsec_total - ipsec_up),
        devices=devices_out,
    )


# --- LIGHTWEIGHT HEALTH CHECK (ZERO DB LOCK) ---


@app.get("/api/health")
async def health_check():
    return JSONResponse(
        content={
            "status": "ok",
            "timestamp": datetime.now(timezone.utc).isoformat(),
        },
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate",
        },
    )


# --- WEB PUSH NOTIFICATIONS ---


@app.get("/api/push/vapid-public-key", response_model=PushVapidPublicKeyResponse)
async def get_push_vapid_public_key(current_user: AuthUserOut = Depends(get_current_user)):
    vapid = get_vapid_config()
    return PushVapidPublicKeyResponse(public_key=vapid["public_key"], enabled=True)


@app.post("/api/push/subscribe")
async def subscribe_push(
    body: PushSubscribeRequest,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    user_agent = (body.user_agent or request.headers.get("user-agent", ""))[:512]
    async with lock:
        await conn.execute(
            """
            INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at, last_used_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
            ON CONFLICT(endpoint) DO UPDATE SET
                user_id = excluded.user_id,
                p256dh = excluded.p256dh,
                auth = excluded.auth,
                user_agent = excluded.user_agent
            """,
            (
                current_user.id,
                body.endpoint.strip(),
                body.keys.p256dh.strip(),
                body.keys.auth.strip(),
                user_agent,
                now_iso,
            ),
        )
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "push",
        "push.subscribe",
        target=f"user#{current_user.id}",
        details="Registered Web Push subscription",
    )
    return {"ok": True}


@app.delete("/api/push/unsubscribe")
async def unsubscribe_push(
    body: PushUnsubscribeRequest,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?",
            (body.endpoint.strip(), current_user.id),
        )
        await conn.commit()
        deleted = int(cur.rowcount or 0)

    await record_audit_log(
        request,
        current_user,
        "push",
        "push.unsubscribe",
        target=f"user#{current_user.id}",
        details=f"Removed Web Push subscription (deleted={deleted})",
    )
    return {"ok": True, "deleted": deleted}


@app.post("/api/push/test", response_model=PushTestResponse)
async def test_push_notification(
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?",
            (current_user.id,),
        )
        row = await cur.fetchone()
        total = int(row["cnt"]) if row else 0

    sent = await send_web_push_alert(
        title="nodium Test Alert",
        body=f"Lock-screen push notifications are active for {current_user.username}.",
        tag="nodium-test-alert",
        url="/",
        severity="info",
        conn=conn,
        lock=lock,
        user_id=current_user.id,
    )
    return PushTestResponse(sent=sent, total_subscriptions=total)


# ---------------------------------------------------------------------------
# DWDM Schematic Map & PRTG API Token Endpoints
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Schematic IP <-> IP Gateway Topology Endpoints
# ---------------------------------------------------------------------------


@app.get(
    "/api/topology/map",
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_topology_map(
    request: Request,
    group: str = Query(default=""),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        return await compute_topology_map_payload(
            conn,
            group_filter=group,
            include_sensitive=True,
        )


@app.post("/api/topology/sync-now")
async def trigger_topology_sync_now(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    await poll_gateways_once(conn, lock)
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology.sync",
        target="gateway_monitors",
        details="Triggered manual gateway & topology ICMP poll",
    )
    return {"ok": True}


@app.post("/api/topology/nodes", status_code=201)
async def create_topology_manual_node(
    body: TopologyManualNodeCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    label = body.label.strip()
    ip_address = body.ip_address.strip()
    gateway_ip = (body.gateway_ip or "").strip()
    group_name = (body.group_name or "Default").strip() or "Default"

    async with lock:
        cur_dup = await conn.execute(
            "SELECT id FROM topology_manual_nodes WHERE ip_address = ?",
            (ip_address,),
        )
        if await cur_dup.fetchone():
            raise HTTPException(status_code=409, detail="A manual topology node with this IP already exists")
        cur = await conn.execute(
            """
            INSERT INTO topology_manual_nodes (label, ip_address, gateway_ip, group_name, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (label, ip_address, gateway_ip, group_name, body.notes.strip(), now_iso, now_iso),
        )
        node_id = int(cur.lastrowid)
        await conn.commit()

    _spawn_bg(poll_gateways_once(conn, lock))
    hub.broadcast("topology_update", {"updated_at": now_iso})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology_node.create",
        target=f"{label} ({ip_address})",
        details=f"Created manual topology node #{node_id}",
    )
    return {"id": node_id, "node_key": f"man:{node_id}"}


@app.put("/api/topology/nodes/{node_id}")
async def update_topology_manual_node(
    node_id: int,
    body: TopologyManualNodeUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute("SELECT * FROM topology_manual_nodes WHERE id = ?", (node_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Manual topology node not found")

        label = body.label.strip() if body.label is not None else str(existing["label"])
        ip_address = body.ip_address.strip() if body.ip_address is not None else str(existing["ip_address"])
        gateway_ip = body.gateway_ip.strip() if body.gateway_ip is not None else str(existing["gateway_ip"] or "")
        group_name = (body.group_name.strip() or "Default") if body.group_name is not None else str(existing["group_name"] or "Default")
        notes = body.notes.strip() if body.notes is not None else str(existing["notes"] or "")

        await conn.execute(
            """
            UPDATE topology_manual_nodes
            SET label = ?, ip_address = ?, gateway_ip = ?, group_name = ?, notes = ?, updated_at = ?
            WHERE id = ?
            """,
            (label, ip_address, gateway_ip, group_name, notes, now_iso, node_id),
        )
        await conn.commit()

    _spawn_bg(poll_gateways_once(conn, lock))
    hub.broadcast("topology_update", {"updated_at": now_iso})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology_node.update",
        target=f"{label} ({ip_address})",
        details=f"Updated manual topology node #{node_id}",
    )
    return {"ok": True}


@app.delete("/api/topology/nodes/{node_id}")
async def delete_topology_manual_node(
    node_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    node_key = f"man:{node_id}"
    async with lock:
        cur = await conn.execute("SELECT label, ip_address FROM topology_manual_nodes WHERE id = ?", (node_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Manual topology node not found")
        await conn.execute("DELETE FROM topology_manual_nodes WHERE id = ?", (node_id,))
        await conn.execute("DELETE FROM topology_custom_links WHERE source_key = ? OR target_key = ?", (node_key, node_key))
        await conn.execute("DELETE FROM topology_node_positions WHERE node_key = ?", (node_key,))
        await conn.commit()

    hub.broadcast("topology_update", {"updated_at": utc_now_iso()})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology_node.delete",
        target=f"{row['label']} ({row['ip_address']})",
        details=f"Deleted manual topology node #{node_id}",
    )
    return {"ok": True}


@app.post("/api/topology/links", status_code=201)
async def create_topology_custom_link(
    body: TopologyCustomLinkCreate,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.edit")),
):
    sk = body.source_key.strip()
    tk = body.target_key.strip()
    if sk == tk:
        raise HTTPException(status_code=400, detail="Source and target nodes must be different")
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        try:
            cur = await conn.execute(
                """
                INSERT INTO topology_custom_links (source_key, target_key, label, link_role, curve_offset, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (sk, tk, body.label.strip(), body.link_role, body.curve_offset, now_iso),
            )
            link_id = int(cur.lastrowid)
            await conn.commit()
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="This link already exists")

    hub.broadcast("topology_update", {"updated_at": now_iso})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology_link.create",
        target=f"{sk} -> {tk}",
        details=f"Created custom topology link #{link_id}",
    )
    return {"id": link_id}


@app.delete("/api/topology/links/{link_id}")
async def delete_topology_custom_link(
    link_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("DELETE FROM topology_custom_links WHERE id = ?", (link_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Custom topology link not found")
        await conn.commit()

    hub.broadcast("topology_update", {"updated_at": utc_now_iso()})
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology_link.delete",
        target=f"link #{link_id}",
        details=f"Deleted custom topology link #{link_id}",
    )
    return {"ok": True}


@app.put("/api/topology/positions")
async def save_topology_node_positions(
    body: TopologyNodePositionsBatch,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        for item in body.positions:
            await conn.execute(
                """
                INSERT INTO topology_node_positions (node_key, pos_x, pos_y, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(node_key) DO UPDATE SET
                    pos_x = excluded.pos_x,
                    pos_y = excluded.pos_y,
                    updated_at = excluded.updated_at
                """,
                (item.node_key.strip(), float(item.pos_x), float(item.pos_y), now_iso),
            )
        await conn.commit()
    hub.broadcast("topology_update", {"updated_at": now_iso})
    return {"ok": True, "updated": len(body.positions)}


@app.get(
    "/api/topology/logs",
    dependencies=[Depends(require_permission("device.view"))],
)
async def list_topology_event_logs(
    request: Request,
    event_type: str = Query(default="all"),
    group: str = Query(default=""),
    search: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    where_clauses: list[str] = []
    params: list[Any] = []
    ev = event_type.strip().lower()
    if ev in ("down", "degraded", "recovered"):
        where_clauses.append("event_type = ?")
        params.append(ev)
    if group.strip():
        where_clauses.append("group_name = ?")
        params.append(group.strip())
    if search.strip():
        q = f"%{search.strip()}%"
        where_clauses.append("(node_label LIKE ? OR ip_address LIKE ? OR gateway_ip LIKE ? OR details LIKE ?)")
        params.extend([q, q, q, q])

    where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_cnt = await conn.execute(
            f"SELECT COUNT(*) AS cnt FROM topology_event_logs {where_sql}",
            tuple(params),
        )
        total = int((await cur_cnt.fetchone())["cnt"] or 0)

        cur_types = await conn.execute(
            "SELECT event_type, COUNT(*) AS cnt FROM topology_event_logs GROUP BY event_type"
        )
        counts_map = {"down": 0, "degraded": 0, "recovered": 0}
        for cr in await cur_types.fetchall():
            k = str(cr["event_type"])
            if k in counts_map:
                counts_map[k] = int(cr["cnt"] or 0)

        cur_rows = await conn.execute(
            f"""
            SELECT * FROM topology_event_logs
            {where_sql}
            ORDER BY created_at DESC, id DESC
            LIMIT ? OFFSET ?
            """,
            (*params, limit, offset),
        )
        rows = await cur_rows.fetchall()

    return {
        "items": [
            {
                "id": int(r["id"]),
                "node_key": str(r["node_key"]),
                "node_label": str(r["node_label"]),
                "ip_address": str(r["ip_address"]),
                "gateway_ip": str(r["gateway_ip"] or ""),
                "group_name": str(r["group_name"] or ""),
                "event_type": str(r["event_type"]),
                "previous_state": str(r["previous_state"] or ""),
                "new_state": str(r["new_state"]),
                "latency_ms": r["latency_ms"],
                "packet_loss": r["packet_loss"],
                "details": str(r["details"] or ""),
                "duration_sec": r["duration_sec"],
                "created_at": to_utc_iso(r["created_at"]) or "",
            }
            for r in rows
        ],
        "total": total,
        "counts": {
            "all": counts_map["down"] + counts_map["degraded"] + counts_map["recovered"],
            "down": counts_map["down"],
            "degraded": counts_map["degraded"],
            "recovered": counts_map["recovered"],
        },
    }


@app.delete("/api/topology/logs")
async def clear_topology_event_logs(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("device.actions")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("DELETE FROM topology_event_logs")
        deleted = cur.rowcount
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "topology",
        "topology_logs.clear",
        target="topology_event_logs",
        details=f"Cleared {deleted} topology event log(s)",
    )
    return {"ok": True, "deleted": deleted}


# ---------------------------------------------------------------------------
# Customizable Widgets Endpoints (Hardware Health, Traffic, ICMP Latency)
# ---------------------------------------------------------------------------


def _serialize_widget_row(row: Any) -> dict[str, Any]:
    try:
        cfg = json.loads(str(row["config_json"] or "{}"))
    except Exception:
        cfg = {}
    return {
        "id": int(row["id"]),
        "scope": str(row["scope"]),
        "owner_user_id": int(row["owner_user_id"]) if row["owner_user_id"] is not None else None,
        "title": str(row["title"]),
        "category": str(row["category"]),
        "chart_type": str(row["chart_type"]),
        "time_range": str(row["time_range"]),
        "width_span": str(row["width_span"]),
        "sort_order": int(row["sort_order"] or 0),
        "config": cfg if isinstance(cfg, dict) else {},
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


def _can_manage_shared_widgets(user: AuthUserOut) -> bool:
    if user.is_system_admin:
        return True
    perms = set(user.permissions or [])
    return "device.actions" in perms or "device.edit" in perms


@app.get(
    "/api/widgets/catalog",
    dependencies=[Depends(require_permission("device.view"))],
)
async def get_widgets_catalog_endpoint(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        return await get_widget_metric_catalog(conn)


@app.get("/api/widgets")
async def list_widgets_endpoint(
    request: Request,
    scope: Literal["shared", "personal"] = Query(default="shared"),
    current_user: AuthUserOut = Depends(require_permission("device.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        if scope == "personal":
            cur = await conn.execute(
                """
                SELECT * FROM custom_widgets
                WHERE scope = 'personal' AND owner_user_id = ?
                ORDER BY sort_order ASC, id ASC
                """,
                (current_user.id,),
            )
        else:
            cur = await conn.execute(
                """
                SELECT * FROM custom_widgets
                WHERE scope = 'shared'
                ORDER BY sort_order ASC, id ASC
                """
            )
        rows = await cur.fetchall()
    return {"items": [_serialize_widget_row(r) for r in rows]}


@app.get("/api/widgets/data")
async def get_widgets_data_endpoint(
    request: Request,
    scope: Literal["shared", "personal"] = Query(default="shared"),
    current_user: AuthUserOut = Depends(require_permission("device.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        if scope == "personal":
            cur = await conn.execute(
                """
                SELECT * FROM custom_widgets
                WHERE scope = 'personal' AND owner_user_id = ?
                ORDER BY sort_order ASC, id ASC
                """,
                (current_user.id,),
            )
        else:
            cur = await conn.execute(
                """
                SELECT * FROM custom_widgets
                WHERE scope = 'shared'
                ORDER BY sort_order ASC, id ASC
                """
            )
        rows = await cur.fetchall()
        data_items = [await resolve_widget_data(conn, r, sanitize_public=False) for r in rows]
    return {"items": data_items, "generated_at": utc_now_iso()}


@app.get("/api/widgets/{widget_id}/data")
async def get_single_widget_data_endpoint(
    widget_id: int,
    request: Request,
    time_range: Optional[Literal["1h", "6h", "24h", "7d"]] = Query(default=None),
    current_user: AuthUserOut = Depends(require_permission("device.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT * FROM custom_widgets WHERE id = ?", (widget_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Widget not found")
        if str(row["scope"]) == "personal" and row["owner_user_id"] != current_user.id:
            raise HTTPException(status_code=403, detail="Access denied to this personal widget")
        return await resolve_widget_data(conn, row, time_range_override=time_range, sanitize_public=False)


@app.post("/api/widgets", status_code=201)
async def create_widget_endpoint(
    body: CustomWidgetCreate,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    if body.scope == "shared" and not _can_manage_shared_widgets(current_user):
        raise HTTPException(status_code=403, detail="Insufficient permissions to create Shared NOC widgets")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    owner_id = current_user.id if body.scope == "personal" else None
    cfg_json = json.dumps(body.config.model_dump())

    async with lock:
        if body.scope == "personal":
            cur_max = await conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) AS mx FROM custom_widgets WHERE scope = 'personal' AND owner_user_id = ?",
                (current_user.id,),
            )
        else:
            cur_max = await conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) AS mx FROM custom_widgets WHERE scope = 'shared'"
            )
        mx_row = await cur_max.fetchone()
        next_order = int(mx_row["mx"] or 0) + 1

        cur = await conn.execute(
            """
            INSERT INTO custom_widgets
                (scope, owner_user_id, title, category, chart_type, time_range, width_span, sort_order, config_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.scope,
                owner_id,
                body.title.strip(),
                body.category,
                body.chart_type,
                body.time_range,
                body.width_span,
                next_order,
                cfg_json,
                now_iso,
                now_iso,
            ),
        )
        wid = int(cur.lastrowid)
        await conn.commit()
        cur_row = await conn.execute("SELECT * FROM custom_widgets WHERE id = ?", (wid,))
        created_row = await cur_row.fetchone()

    await record_audit_log(
        request,
        current_user,
        "widgets",
        "widget.create",
        target=body.title.strip(),
        details=f"Created {body.scope} widget #{wid} ({body.category}/{body.chart_type})",
    )
    return _serialize_widget_row(created_row)


@app.put("/api/widgets/reorder")
async def reorder_widgets_endpoint(
    body: CustomWidgetReorderRequest,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    if body.scope == "shared" and not _can_manage_shared_widgets(current_user):
        raise HTTPException(status_code=403, detail="Insufficient permissions to reorder Shared NOC widgets")

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        for idx, wid in enumerate(body.ordered_ids):
            if body.scope == "personal":
                await conn.execute(
                    "UPDATE custom_widgets SET sort_order = ?, updated_at = ? WHERE id = ? AND scope = 'personal' AND owner_user_id = ?",
                    (idx, now_iso, int(wid), current_user.id),
                )
            else:
                await conn.execute(
                    "UPDATE custom_widgets SET sort_order = ?, updated_at = ? WHERE id = ? AND scope = 'shared'",
                    (idx, now_iso, int(wid)),
                )
        await conn.commit()
    return {"ok": True}


@app.put("/api/widgets/{widget_id}")
async def update_widget_endpoint(
    widget_id: int,
    body: CustomWidgetUpdate,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()

    async with lock:
        cur = await conn.execute("SELECT * FROM custom_widgets WHERE id = ?", (widget_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Widget not found")
        scope = str(existing["scope"])
        if scope == "shared" and not _can_manage_shared_widgets(current_user):
            raise HTTPException(status_code=403, detail="Insufficient permissions to edit Shared NOC widgets")
        if scope == "personal" and existing["owner_user_id"] != current_user.id:
            raise HTTPException(status_code=403, detail="Access denied to this personal widget")

        new_title = body.title.strip() if body.title is not None else str(existing["title"])
        new_cat = body.category if body.category is not None else str(existing["category"])
        new_chart = body.chart_type if body.chart_type is not None else str(existing["chart_type"])
        new_range = body.time_range if body.time_range is not None else str(existing["time_range"])
        new_width = body.width_span if body.width_span is not None else str(existing["width_span"])
        new_cfg = json.dumps(body.config.model_dump()) if body.config is not None else str(existing["config_json"])

        await conn.execute(
            """
            UPDATE custom_widgets
            SET title = ?, category = ?, chart_type = ?, time_range = ?, width_span = ?, config_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_title, new_cat, new_chart, new_range, new_width, new_cfg, now_iso, widget_id),
        )
        await conn.commit()
        cur_row = await conn.execute("SELECT * FROM custom_widgets WHERE id = ?", (widget_id,))
        updated_row = await cur_row.fetchone()

    await record_audit_log(
        request,
        current_user,
        "widgets",
        "widget.update",
        target=new_title,
        details=f"Updated {scope} widget #{widget_id}",
    )
    return _serialize_widget_row(updated_row)


@app.delete("/api/widgets/{widget_id}")
async def delete_widget_endpoint(
    widget_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, title, scope, owner_user_id FROM custom_widgets WHERE id = ?", (widget_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Widget not found")
        scope = str(existing["scope"])
        if scope == "shared" and not _can_manage_shared_widgets(current_user):
            raise HTTPException(status_code=403, detail="Insufficient permissions to delete Shared NOC widgets")
        if scope == "personal" and existing["owner_user_id"] != current_user.id:
            raise HTTPException(status_code=403, detail="Access denied to this personal widget")
        title = str(existing["title"])
        await conn.execute("DELETE FROM custom_widgets WHERE id = ?", (widget_id,))
        await conn.commit()

    await record_audit_log(
        request,
        current_user,
        "widgets",
        "widget.delete",
        target=title,
        details=f"Deleted {scope} widget #{widget_id}",
    )
    return {"ok": True}


# --- WEB IDENTITY & BRANDING ---


async def _load_branding_payload(conn: aiosqlite.Connection) -> dict[str, Any]:
    await conn.execute(
        "INSERT OR IGNORE INTO branding_settings (id, site_name, updated_at) VALUES (1, 'nodium', ?)",
        (utc_now_iso(),),
    )
    cur = await conn.execute(
        """
        SELECT site_name, page_title, footer_text, has_logo_light, has_logo_dark,
               has_collapsed_logo_light, has_collapsed_logo_dark,
               has_favicon, assets_version
        FROM branding_settings
        WHERE id = 1
        """
    )
    row = await cur.fetchone()
    if not row:
        return {
            "site_name": "nodium",
            "page_title": "",
            "footer_text": "",
            "has_custom_assets": False,
            "assets_version": "",
            "assets": {slot: None for slot in SLOT_ORDER},
        }

    site_name = str(row["site_name"] or "nodium").strip() or "nodium"
    page_title = str(row["page_title"] or "").strip()
    footer_text = str(row["footer_text"] or "").strip()
    version = str(row["assets_version"] or "")
    has_flags = {
        "logo_light": bool(row["has_logo_light"]) and get_branding_asset_path("logo_light") is not None,
        "logo_dark": bool(row["has_logo_dark"]) and get_branding_asset_path("logo_dark") is not None,
        "collapsed_logo_light": bool(row["has_collapsed_logo_light"]) and get_branding_asset_path("collapsed_logo_light") is not None,
        "collapsed_logo_dark": bool(row["has_collapsed_logo_dark"]) and get_branding_asset_path("collapsed_logo_dark") is not None,
        "favicon": bool(row["has_favicon"]) and get_branding_asset_path("favicon") is not None,
    }
    has_custom_assets = all(has_flags.values())
    if has_custom_assets:
        qs = f"?v={version}" if version else ""
        assets = {slot: f"/api/branding/assets/{slot}{qs}" for slot in SLOT_ORDER}
    else:
        assets = {slot: None for slot in SLOT_ORDER}

    return {
        "site_name": site_name,
        "page_title": page_title,
        "footer_text": footer_text,
        "has_custom_assets": has_custom_assets,
        "assets_version": version,
        "assets": assets,
    }


@app.get("/api/branding")
async def get_public_branding(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    return await _load_branding_payload(conn)


@app.get("/api/branding/assets/{slot}")
async def get_public_branding_asset(slot: str):
    if slot not in BRANDING_SLOTS:
        raise HTTPException(status_code=404, detail="Branding asset slot not found")
    asset_path = get_branding_asset_path(slot)
    if asset_path is None:
        raise HTTPException(status_code=404, detail="Branding asset not uploaded")
    svg_bytes = asset_path.read_bytes()
    return Response(
        content=svg_bytes,
        media_type="image/svg+xml",
        headers={
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    )


@app.post("/api/settings/branding")
async def update_branding_settings(
    request: Request,
    site_name: str = Form("nodium"),
    page_title: str = Form(""),
    footer_text: str = Form(""),
    logo_light: Optional[UploadFile] = File(None),
    logo_dark: Optional[UploadFile] = File(None),
    collapsed_logo_light: Optional[UploadFile] = File(None),
    collapsed_logo_dark: Optional[UploadFile] = File(None),
    favicon: Optional[UploadFile] = File(None),
    current_user: AuthUserOut = Depends(require_permission("branding.manage")),
):
    clean_site_name = site_name.strip()[:60] or "nodium"
    clean_page_title = page_title.strip()[:120]
    clean_footer_text = footer_text.strip()[:200]
    uploaded_files: dict[str, UploadFile | None] = {
        "logo_light": logo_light,
        "logo_dark": logo_dark,
        "collapsed_logo_light": collapsed_logo_light,
        "collapsed_logo_dark": collapsed_logo_dark,
        "favicon": favicon,
    }

    sanitized_uploads: dict[str, bytes] = {}
    for slot, upload in uploaded_files.items():
        if upload is None:
            continue
        filename = (upload.filename or "").strip().lower()
        if filename and not filename.endswith(".svg"):
            raise HTTPException(
                status_code=422,
                detail=f"{BRANDING_SLOTS[slot][1]} must be an .svg file.",
            )
        raw = await upload.read()
        try:
            sanitized_uploads[slot] = sanitize_svg_bytes(raw)
        except ValueError as exc:
            raise HTTPException(
                status_code=422,
                detail=f"{BRANDING_SLOTS[slot][1]}: {exc}",
            ) from exc

    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        await conn.execute(
            "INSERT OR IGNORE INTO branding_settings (id, site_name, updated_at) VALUES (1, 'nodium', ?)",
            (utc_now_iso(),),
        )
        cur = await conn.execute(
            """
            SELECT has_logo_light, has_logo_dark, has_collapsed_logo_light,
                   has_collapsed_logo_dark, has_favicon, assets_version
            FROM branding_settings WHERE id = 1
            """
        )
        existing = await cur.fetchone()
        existing_flags = {
            "logo_light": bool(existing and existing["has_logo_light"]) and get_branding_asset_path("logo_light") is not None,
            "logo_dark": bool(existing and existing["has_logo_dark"]) and get_branding_asset_path("logo_dark") is not None,
            "collapsed_logo_light": bool(existing and existing["has_collapsed_logo_light"]) and get_branding_asset_path("collapsed_logo_light") is not None,
            "collapsed_logo_dark": bool(existing and existing["has_collapsed_logo_dark"]) and get_branding_asset_path("collapsed_logo_dark") is not None,
            "favicon": bool(existing and existing["has_favicon"]) and get_branding_asset_path("favicon") is not None,
        }

        final_flags = {
            slot: (slot in sanitized_uploads) or existing_flags[slot]
            for slot in SLOT_ORDER
        }
        filled_count = sum(1 for v in final_flags.values() if v)
        if 0 < filled_count < 5:
            missing_labels = [BRANDING_SLOTS[slot][1] for slot in SLOT_ORDER if not final_flags[slot]]
            raise HTTPException(
                status_code=422,
                detail=f"All 5 SVG branding assets must be uploaded together. Missing: {', '.join(missing_labels)}.",
            )

        for slot, svg_bytes in sanitized_uploads.items():
            write_branding_asset(slot, svg_bytes)

        next_version = str(int(time.time())) if sanitized_uploads else str(existing["assets_version"] or "")
        now_iso = utc_now_iso()
        await conn.execute(
            """
            UPDATE branding_settings
            SET site_name = ?,
                page_title = ?,
                footer_text = ?,
                has_logo_light = ?,
                has_logo_dark = ?,
                has_collapsed_logo_light = ?,
                has_collapsed_logo_dark = ?,
                has_favicon = ?,
                assets_version = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (
                clean_site_name,
                clean_page_title,
                clean_footer_text,
                int(final_flags["logo_light"]),
                int(final_flags["logo_dark"]),
                int(final_flags["collapsed_logo_light"]),
                int(final_flags["collapsed_logo_dark"]),
                int(final_flags["favicon"]),
                next_version,
                now_iso,
            ),
        )
        await conn.commit()
        payload = await _load_branding_payload(conn)

    await record_audit_log(
        request,
        current_user,
        "settings",
        "branding.update",
        target=clean_site_name,
        details=(
            f"Updated web identity (site_name={clean_site_name}, "
            f"custom_title={bool(clean_page_title)}, custom_footer={bool(clean_footer_text)}, "
            f"custom_assets={payload['has_custom_assets']}, uploaded={len(sanitized_uploads)})"
        ),
    )
    return payload


@app.delete("/api/settings/branding/assets")
async def reset_branding_assets_endpoint(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("branding.manage")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock

    async with lock:
        delete_all_branding_assets()
        now_iso = utc_now_iso()
        next_version = str(int(time.time()))
        await conn.execute(
            """
            UPDATE branding_settings
            SET has_logo_light = 0,
                has_logo_dark = 0,
                has_collapsed_logo_light = 0,
                has_collapsed_logo_dark = 0,
                has_favicon = 0,
                assets_version = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (next_version, now_iso),
        )
        await conn.commit()
        payload = await _load_branding_payload(conn)

    await record_audit_log(
        request,
        current_user,
        "settings",
        "branding.reset",
        target=payload["site_name"],
        details="Reset all 5 custom SVG branding assets to default text mode",
    )
    return payload


@app.get("/favicon.svg")
@app.get("/favicon.ico")
async def serve_dynamic_favicon(request: Request):
    conn: aiosqlite.Connection = request.app.state.db
    cur = await conn.execute("SELECT has_favicon FROM branding_settings WHERE id = 1")
    row = await cur.fetchone()
    if row and bool(row["has_favicon"]):
        custom_path = get_branding_asset_path("favicon")
        if custom_path is not None:
            return Response(
                content=custom_path.read_bytes(),
                media_type="image/svg+xml",
                headers={
                    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
                    "X-Content-Type-Options": "nosniff",
                    "Cache-Control": "no-cache, must-revalidate",
                },
            )

    default_name = "favicon.ico" if request.url.path.endswith(".ico") else "favicon.svg"
    default_file = FRONTEND_DIST / default_name
    if default_file.is_file():
        return FileResponse(
            default_file,
            headers={"Cache-Control": "no-cache, must-revalidate"},
        )
    raise HTTPException(status_code=404, detail="favicon not found")


# --- NOTIFICATION CHANNELS & DELIVERY LOGS (MODULE 1/4) ---


class NotificationChannelIn(BaseModel):
    name: str
    channel_type: Literal["webhook", "smtp"]
    is_enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)
    group_filters: list[str] = Field(default_factory=list)
    event_types: list[str] = Field(default_factory=lambda: list(NOTIF_ALL_EVENT_TYPES))
    cooldown_sec: int = Field(default=300, ge=0, le=86400)


class NotificationChannelTestDraftIn(BaseModel):
    name: str = "Test Channel"
    channel_type: Literal["webhook", "smtp"]
    config: dict[str, Any] = Field(default_factory=dict)
    channel_id: Optional[int] = None


def _serialize_notification_channel(row: Any) -> dict[str, Any]:
    ch_type = str(row["channel_type"])
    try:
        raw_cfg = json.loads(str(row["config_json"] or "{}"))
    except Exception:
        raw_cfg = {}
    try:
        group_filters = json.loads(str(row["group_filters_json"] or "[]"))
    except Exception:
        group_filters = []
    try:
        event_types = json.loads(str(row["event_types_json"] or "[]"))
    except Exception:
        event_types = list(NOTIF_ALL_EVENT_TYPES)
    return {
        "id": int(row["id"]),
        "name": str(row["name"]),
        "channel_type": ch_type,
        "is_enabled": bool(row["is_enabled"]),
        "config": mask_channel_config(ch_type, raw_cfg),
        "group_filters": [str(x) for x in group_filters if str(x).strip()],
        "event_types": [str(x).upper() for x in event_types if str(x).strip()],
        "cooldown_sec": int(row["cooldown_sec"] or 0),
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


@app.get("/api/notifications/channels")
async def list_notification_channels(
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    cutoff_24h = (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    async with lock:
        cur = await conn.execute(
            "SELECT * FROM notification_channels ORDER BY id DESC"
        )
        rows = await cur.fetchall()
        cur_stats = await conn.execute(
            """
            SELECT status, COUNT(*) AS cnt
            FROM notification_delivery_logs
            WHERE created_at >= ?
            GROUP BY status
            """,
            (cutoff_24h,),
        )
        stat_rows = await cur_stats.fetchall()

    stats_map = {"success": 0, "failed": 0, "retrying": 0, "suppressed_cooldown": 0}
    for sr in stat_rows:
        st = str(sr["status"] or "")
        if st in stats_map:
            stats_map[st] = int(sr["cnt"] or 0)
    total_24h = stats_map["success"] + stats_map["failed"] + stats_map["retrying"]

    return {
        "items": [_serialize_notification_channel(r) for r in rows],
        "stats_24h": {
            "success": stats_map["success"],
            "failed": stats_map["failed"],
            "retrying": stats_map["retrying"],
            "total": total_24h,
        },
    }


@app.get("/api/notifications/channels/{channel_id}")
async def get_notification_channel(
    channel_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT * FROM notification_channels WHERE id = ?",
            (channel_id,),
        )
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Notification channel not found")
    return _serialize_notification_channel(row)


@app.post("/api/notifications/channels")
async def create_notification_channel(
    body: NotificationChannelIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.manage")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Channel name is required")
    enc_cfg = merge_and_encrypt_config(body.channel_type, body.config, None)
    now_iso = utc_now_iso()
    async with lock:
        cur = await conn.execute(
            """
            INSERT INTO notification_channels (
                name, channel_type, is_enabled, config_json,
                group_filters_json, event_types_json, cooldown_sec,
                created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                name,
                body.channel_type,
                1 if body.is_enabled else 0,
                json.dumps(enc_cfg),
                json.dumps([g.strip() for g in body.group_filters if g.strip()]),
                json.dumps([e.strip().upper() for e in body.event_types if e.strip()]),
                int(body.cooldown_sec),
                now_iso,
                now_iso,
            ),
        )
        new_id = int(cur.lastrowid or 0)
        cur_row = await conn.execute("SELECT * FROM notification_channels WHERE id = ?", (new_id,))
        row = await cur_row.fetchone()
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "notifications",
        "notification_channel.create",
        target=f"{name} ({body.channel_type})",
        details=f"Created notification channel #{new_id}",
    )
    return _serialize_notification_channel(row)


@app.put("/api/notifications/channels/{channel_id}")
async def update_notification_channel(
    channel_id: int,
    body: NotificationChannelIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.manage")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Channel name is required")
    now_iso = utc_now_iso()
    async with lock:
        cur = await conn.execute(
            "SELECT * FROM notification_channels WHERE id = ?",
            (channel_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Notification channel not found")
        try:
            old_cfg = json.loads(str(existing["config_json"] or "{}"))
        except Exception:
            old_cfg = {}
        enc_cfg = merge_and_encrypt_config(body.channel_type, body.config, old_cfg)
        await conn.execute(
            """
            UPDATE notification_channels
            SET name = ?, channel_type = ?, is_enabled = ?, config_json = ?,
                group_filters_json = ?, event_types_json = ?, cooldown_sec = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                body.channel_type,
                1 if body.is_enabled else 0,
                json.dumps(enc_cfg),
                json.dumps([g.strip() for g in body.group_filters if g.strip()]),
                json.dumps([e.strip().upper() for e in body.event_types if e.strip()]),
                int(body.cooldown_sec),
                now_iso,
                channel_id,
            ),
        )
        cur_row = await conn.execute("SELECT * FROM notification_channels WHERE id = ?", (channel_id,))
        row = await cur_row.fetchone()
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "notifications",
        "notification_channel.update",
        target=f"{name} ({body.channel_type})",
        details=f"Updated notification channel #{channel_id}",
    )
    return _serialize_notification_channel(row)


@app.delete("/api/notifications/channels/{channel_id}")
async def delete_notification_channel(
    channel_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.manage")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, name, channel_type FROM notification_channels WHERE id = ?",
            (channel_id,),
        )
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Notification channel not found")
        await conn.execute("DELETE FROM notification_channels WHERE id = ?", (channel_id,))
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "notifications",
        "notification_channel.delete",
        target=f"{existing['name']} ({existing['channel_type']})",
        details=f"Deleted notification channel #{channel_id}",
    )
    return {"ok": True}


@app.post("/api/notifications/channels/test-draft")
async def test_notification_channel_draft(
    body: NotificationChannelTestDraftIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.test")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    old_cfg: Optional[dict[str, Any]] = None
    if body.channel_id:
        async with lock:
            cur = await conn.execute(
                "SELECT config_json FROM notification_channels WHERE id = ?",
                (body.channel_id,),
            )
            row = await cur.fetchone()
        if row:
            try:
                old_cfg = json.loads(str(row["config_json"] or "{}"))
            except Exception:
                old_cfg = None
    merged_cfg = merge_and_encrypt_config(body.channel_type, body.config, old_cfg)
    return await test_notification_channel(body.channel_type, merged_cfg, channel_name=body.name)


@app.post("/api/notifications/channels/{channel_id}/test")
async def test_saved_notification_channel(
    channel_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("notifications.test")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT id, name, channel_type, config_json FROM notification_channels WHERE id = ?",
            (channel_id,),
        )
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Notification channel not found")
    try:
        cfg = json.loads(str(row["config_json"] or "{}"))
    except Exception:
        cfg = {}
    return await test_notification_channel(str(row["channel_type"]), cfg, channel_name=str(row["name"]))


@app.get("/api/notifications/logs")
async def list_notification_logs(
    request: Request,
    channel_id: Optional[int] = Query(None),
    status: str = Query(""),
    event_type: str = Query(""),
    search: str = Query(""),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    current_user: AuthUserOut = Depends(require_permission("notifications.logs.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    where_clauses: list[str] = []
    params: list[Any] = []
    if channel_id is not None:
        where_clauses.append("channel_id = ?")
        params.append(channel_id)
    if status.strip():
        where_clauses.append("status = ?")
        params.append(status.strip().lower())
    if event_type.strip():
        where_clauses.append("event_type = ?")
        params.append(event_type.strip().upper())
    if search.strip():
        q = f"%{search.strip()}%"
        where_clauses.append(
            "(channel_name LIKE ? OR target_name LIKE ? OR error_message LIKE ? OR response_snippet LIKE ?)"
        )
        params.extend([q, q, q, q])

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
    offset = (page - 1) * page_size

    async with lock:
        cur_cnt = await conn.execute(
            f"SELECT COUNT(*) AS cnt FROM notification_delivery_logs {where_sql}",
            tuple(params),
        )
        total = int((await cur_cnt.fetchone())["cnt"] or 0)
        cur_rows = await conn.execute(
            f"""
            SELECT * FROM notification_delivery_logs
            {where_sql}
            ORDER BY id DESC
            LIMIT ? OFFSET ?
            """,
            tuple(params + [page_size, offset]),
        )
        rows = await cur_rows.fetchall()

    items = [
        {
            "id": int(r["id"]),
            "channel_id": r["channel_id"],
            "channel_name": str(r["channel_name"]),
            "channel_type": str(r["channel_type"]),
            "event_type": str(r["event_type"]),
            "target_key": str(r["target_key"]),
            "target_name": str(r["target_name"]),
            "status": str(r["status"]),
            "attempt_count": int(r["attempt_count"] or 1),
            "http_status": r["http_status"],
            "latency_ms": r["latency_ms"],
            "response_snippet": str(r["response_snippet"] or ""),
            "error_message": str(r["error_message"] or ""),
            "payload_preview": str(r["payload_preview"] or ""),
            "created_at": str(r["created_at"]),
        }
        for r in rows
    ]
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, (total + page_size - 1) // page_size),
    }


# --- SYNTHETIC SERVICE MONITORING (MODULE 2/4) ---


class SyntheticMonitorIn(BaseModel):
    name: str
    monitor_type: Literal["tcp", "http", "ssl", "dns"]
    device_id: Optional[int] = None
    group_name: str = "Default"
    target: str
    config: dict[str, Any] = Field(default_factory=dict)
    interval_sec: int = Field(default=60, ge=10, le=86400)
    consecutive_failures_threshold: int = Field(default=2, ge=1, le=20)
    is_active: bool = True


_MONITOR_SECRET_MASK = "••••••••"
_MONITOR_SECRET_HEADERS = frozenset(
    {
        "authorization",
        "x-api-key",
        "api-key",
        "x-auth-token",
        "cookie",
        "proxy-authorization",
        "token",
        "secret",
        "password",
    }
)


def _is_sensitive_header_key(key: Any) -> bool:
    return str(key or "").strip().lower() in _MONITOR_SECRET_HEADERS


def _mask_monitor_config(cfg: dict[str, Any]) -> dict[str, Any]:
    masked = dict(cfg or {})
    raw_headers = masked.get("headers")
    if isinstance(raw_headers, list):
        clean_headers: list[dict[str, Any]] = []
        for h in raw_headers:
            if not isinstance(h, dict):
                continue
            k = str(h.get("key") or "")
            v = str(h.get("value") or "")
            if _is_sensitive_header_key(k) and v:
                clean_headers.append({**h, "key": k, "value": _MONITOR_SECRET_MASK})
            else:
                clean_headers.append({**h, "key": k, "value": v})
        masked["headers"] = clean_headers
    return masked


def _merge_monitor_config(new_cfg: dict[str, Any], existing_cfg: dict[str, Any]) -> dict[str, Any]:
    merged = dict(new_cfg or {})
    new_headers = merged.get("headers")
    old_headers = existing_cfg.get("headers") if isinstance(existing_cfg, dict) else None
    if isinstance(new_headers, list):
        old_by_key: dict[str, str] = {}
        if isinstance(old_headers, list):
            for oh in old_headers:
                if isinstance(oh, dict):
                    ok = str(oh.get("key") or "").strip().lower()
                    if ok:
                        old_by_key[ok] = str(oh.get("value") or "")
        out_headers: list[dict[str, Any]] = []
        for h in new_headers:
            if not isinstance(h, dict):
                continue
            k = str(h.get("key") or "")
            v = str(h.get("value") or "")
            if _is_sensitive_header_key(k) and v == _MONITOR_SECRET_MASK:
                v = old_by_key.get(k.strip().lower(), "")
            out_headers.append({**h, "key": k, "value": v})
        merged["headers"] = out_headers
    return merged


def _serialize_synthetic_monitor(row: Any, device_name: str = "") -> dict[str, Any]:
    try:
        cfg = json.loads(str(row["config_json"] or "{}"))
    except Exception:
        cfg = {}
    return {
        "id": int(row["id"]),
        "name": str(row["name"]),
        "monitor_type": str(row["monitor_type"]),
        "device_id": row["device_id"],
        "device_name": device_name,
        "group_name": str(row["group_name"] or "Default"),
        "target": str(row["target"]),
        "config": _mask_monitor_config(cfg),
        "interval_sec": int(row["interval_sec"] or 60),
        "consecutive_failures_threshold": int(row["consecutive_failures_threshold"] or 2),
        "current_consecutive_failures": int(row["current_consecutive_failures"] or 0),
        "is_active": bool(row["is_active"]),
        "last_status": str(row["last_status"] or "unknown"),
        "last_latency_ms": row["last_latency_ms"],
        "last_http_status": row["last_http_status"],
        "last_ssl_days_remaining": row["last_ssl_days_remaining"],
        "last_ssl_issuer": str(row["last_ssl_issuer"] or ""),
        "last_ssl_cn": str(row["last_ssl_cn"] or ""),
        "last_ssl_not_after": str(row["last_ssl_not_after"] or ""),
        "last_ssl_alert_level": str(row["last_ssl_alert_level"] or "none"),
        "last_message": str(row["last_message"] or ""),
        "last_checked_at": to_utc_iso(row["last_checked_at"]) if row["last_checked_at"] else None,
        "created_at": str(row["created_at"]),
        "updated_at": str(row["updated_at"]),
    }


@app.get("/api/monitors")
async def list_synthetic_monitors(
    request: Request,
    monitor_type: str = Query("", alias="type"),
    status: str = Query(""),
    group: str = Query(""),
    device_id: Optional[int] = Query(None),
    search: str = Query(""),
    current_user: AuthUserOut = Depends(require_permission("monitors.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    where: list[str] = []
    params: list[Any] = []
    if monitor_type.strip():
        where.append("m.monitor_type = ?")
        params.append(monitor_type.strip().lower())
    if status.strip():
        where.append("m.last_status = ?")
        params.append(status.strip().lower())
    if group.strip():
        where.append("m.group_name = ?")
        params.append(group.strip())
    if device_id is not None:
        where.append("m.device_id = ?")
        params.append(device_id)
    if search.strip():
        q = f"%{search.strip()}%"
        where.append("(m.name LIKE ? OR m.target LIKE ? OR m.last_message LIKE ?)")
        params.extend([q, q, q])

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    async with lock:
        cur = await conn.execute(
            f"""
            SELECT m.*, COALESCE(d.name, '') AS device_name
            FROM synthetic_monitors m
            LEFT JOIN devices d ON d.id = m.device_id
            {where_sql}
            ORDER BY LOWER(m.name) ASC, m.id ASC
            """,
            tuple(params),
        )
        rows = await cur.fetchall()
    allowed_groups = get_effective_allowed_groups(current_user)
    if allowed_groups is not None:
        rows = [r for r in rows if str(r["group_name"] or "").strip().lower() in allowed_groups]
    return {"items": [_serialize_synthetic_monitor(r, str(r["device_name"] or "")) for r in rows]}


@app.post("/api/monitors")
async def create_synthetic_monitor(
    body: SyntheticMonitorIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("monitors.create")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    name = body.name.strip()
    target = body.target.strip()
    if not name or not target:
        raise HTTPException(status_code=422, detail="Name and target are required")
    now_iso = utc_now_iso()
    group_name = body.group_name.strip() or "Default"
    async with lock:
        if body.device_id is not None:
            cur_d = await conn.execute(
                "SELECT d.id, COALESCE(g.name, 'Default') AS gname FROM devices d LEFT JOIN groups g ON g.id = d.group_id WHERE d.id = ?",
                (body.device_id,),
            )
            drow = await cur_d.fetchone()
            if not drow:
                raise HTTPException(status_code=404, detail="Linked device not found")
            if group_name == "Default":
                group_name = str(drow["gname"] or "Default")
        assert_group_access(current_user, group_name)

        cur = await conn.execute(
            """
            INSERT INTO synthetic_monitors (
                name, monitor_type, device_id, group_name, target, config_json,
                interval_sec, consecutive_failures_threshold, is_active, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                name,
                body.monitor_type,
                body.device_id,
                group_name,
                target,
                json.dumps(body.config),
                int(body.interval_sec),
                int(body.consecutive_failures_threshold),
                1 if body.is_active else 0,
                now_iso,
                now_iso,
            ),
        )
        new_id = int(cur.lastrowid or 0)
        cur_row = await conn.execute(
            "SELECT m.*, COALESCE(d.name, '') AS device_name FROM synthetic_monitors m LEFT JOIN devices d ON d.id = m.device_id WHERE m.id = ?",
            (new_id,),
        )
        row = await cur_row.fetchone()
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "synthetic",
        "synthetic_monitor.create",
        target=f"{name} ({body.monitor_type})",
        details=f"Created synthetic monitor #{new_id} -> {target}",
    )
    if row and bool(row["is_active"]):
        asyncio.create_task(check_and_save_monitor(conn, lock, dict(row)))
    return _serialize_synthetic_monitor(row, str(row["device_name"] or ""))


@app.get("/api/monitors/{monitor_id}")
async def get_synthetic_monitor(
    monitor_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("monitors.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute(
            "SELECT m.*, COALESCE(d.name, '') AS device_name FROM synthetic_monitors m LEFT JOIN devices d ON d.id = m.device_id WHERE m.id = ?",
            (monitor_id,),
        )
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Synthetic monitor not found")
    assert_group_access(current_user, str(row["group_name"] or ""))
    return _serialize_synthetic_monitor(row, str(row["device_name"] or ""))


@app.put("/api/monitors/{monitor_id}")
async def update_synthetic_monitor(
    monitor_id: int,
    body: SyntheticMonitorIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("monitors.edit")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    name = body.name.strip()
    target = body.target.strip()
    if not name or not target:
        raise HTTPException(status_code=422, detail="Name and target are required")
    now_iso = utc_now_iso()
    async with lock:
        cur = await conn.execute("SELECT id, config_json FROM synthetic_monitors WHERE id = ?", (monitor_id,))
        existing_row = await cur.fetchone()
        if not existing_row:
            raise HTTPException(status_code=404, detail="Synthetic monitor not found")
        try:
            existing_cfg = json.loads(str(existing_row["config_json"] or "{}"))
        except Exception:
            existing_cfg = {}
        merged_cfg = _merge_monitor_config(body.config, existing_cfg)
        await conn.execute(
            """
            UPDATE synthetic_monitors
            SET name = ?, monitor_type = ?, device_id = ?, group_name = ?, target = ?,
                config_json = ?, interval_sec = ?, consecutive_failures_threshold = ?,
                is_active = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                body.monitor_type,
                body.device_id,
                body.group_name.strip() or "Default",
                target,
                json.dumps(merged_cfg),
                int(body.interval_sec),
                int(body.consecutive_failures_threshold),
                1 if body.is_active else 0,
                now_iso,
                monitor_id,
            ),
        )
        cur_row = await conn.execute(
            "SELECT m.*, COALESCE(d.name, '') AS device_name FROM synthetic_monitors m LEFT JOIN devices d ON d.id = m.device_id WHERE m.id = ?",
            (monitor_id,),
        )
        row = await cur_row.fetchone()
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "synthetic",
        "synthetic_monitor.update",
        target=f"{name} ({body.monitor_type})",
        details=f"Updated synthetic monitor #{monitor_id}",
    )
    return _serialize_synthetic_monitor(row, str(row["device_name"] or ""))


@app.delete("/api/monitors/{monitor_id}")
async def delete_synthetic_monitor(
    monitor_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("monitors.delete")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT id, name, monitor_type FROM synthetic_monitors WHERE id = ?", (monitor_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Synthetic monitor not found")
        await conn.execute("DELETE FROM synthetic_monitors WHERE id = ?", (monitor_id,))
        await conn.commit()
    await record_audit_log(
        request,
        current_user,
        "synthetic",
        "synthetic_monitor.delete",
        target=f"{row['name']} ({row['monitor_type']})",
        details=f"Deleted synthetic monitor #{monitor_id}",
    )
    return {"ok": True}


@app.post("/api/monitors/{monitor_id}/check-now")
async def check_synthetic_monitor_now(
    monitor_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("monitors.check")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT * FROM synthetic_monitors WHERE id = ?", (monitor_id,))
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Synthetic monitor not found")
    await check_and_save_monitor(conn, lock, dict(row))
    async with lock:
        cur_updated = await conn.execute(
            "SELECT m.*, COALESCE(d.name, '') AS device_name FROM synthetic_monitors m LEFT JOIN devices d ON d.id = m.device_id WHERE m.id = ?",
            (monitor_id,),
        )
        updated = await cur_updated.fetchone()
    return _serialize_synthetic_monitor(updated, str(updated["device_name"] or ""))


@app.get("/api/monitors/{monitor_id}/history")
async def get_synthetic_monitor_history(
    monitor_id: int,
    request: Request,
    time_range: str = Query("24h", alias="range"),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=100),
    current_user: AuthUserOut = Depends(require_permission("monitors.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    range_hours = {"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}.get(time_range.lower(), 24)
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=range_hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
    offset = (page - 1) * page_size

    async with lock:
        cur_m = await conn.execute("SELECT id, name FROM synthetic_monitors WHERE id = ?", (monitor_id,))
        if not await cur_m.fetchone():
            raise HTTPException(status_code=404, detail="Synthetic monitor not found")

        cur_pts = await conn.execute(
            """
            SELECT checked_at, latency_ms, status, ssl_days_remaining
            FROM synthetic_monitor_logs
            WHERE monitor_id = ? AND checked_at >= ?
            ORDER BY checked_at ASC
            """,
            (monitor_id, cutoff),
        )
        raw_pts = await cur_pts.fetchall()

        cur_cnt = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM synthetic_monitor_logs WHERE monitor_id = ?",
            (monitor_id,),
        )
        total_logs = int((await cur_cnt.fetchone())["cnt"] or 0)

        cur_logs = await conn.execute(
            """
            SELECT id, status, latency_ms, http_status, ssl_days_remaining, message, checked_at
            FROM synthetic_monitor_logs
            WHERE monitor_id = ?
            ORDER BY id DESC
            LIMIT ? OFFSET ?
            """,
            (monitor_id, page_size, offset),
        )
        log_rows = await cur_logs.fetchall()

    # Downsample chart points to max 200
    pts = [
        {
            "t": to_utc_iso(r["checked_at"]) or str(r["checked_at"]),
            "v": round(float(r["latency_ms"]), 2) if r["latency_ms"] is not None else None,
            "status": str(r["status"]),
        }
        for r in raw_pts
    ]
    if len(pts) > 200:
        step = len(pts) / 200.0
        pts = [pts[int(i * step)] for i in range(200)]

    total_in_range = len(raw_pts)
    ok_in_range = sum(1 for r in raw_pts if str(r["status"]) in ("up", "warning"))
    lat_vals = [float(r["latency_ms"]) for r in raw_pts if r["latency_ms"] is not None]

    return {
        "monitor_id": monitor_id,
        "range": time_range,
        "uptime_pct": round((ok_in_range / total_in_range) * 100.0, 2) if total_in_range > 0 else None,
        "avg_latency_ms": round(sum(lat_vals) / len(lat_vals), 2) if lat_vals else None,
        "points": pts,
        "logs": [
            {
                "id": int(lr["id"]),
                "status": str(lr["status"]),
                "latency_ms": lr["latency_ms"],
                "http_status": lr["http_status"],
                "ssl_days_remaining": lr["ssl_days_remaining"],
                "message": str(lr["message"] or ""),
                "checked_at": to_utc_iso(lr["checked_at"]) or str(lr["checked_at"]),
            }
            for lr in log_rows
        ],
        "total_logs": total_logs,
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, (total_logs + page_size - 1) // page_size),
    }


# --- MTR PATH DIAGNOSTICS (MODULE 3/4) ---


class MtrRunIn(BaseModel):
    protocol: Literal["icmp", "tcp", "udp"] = "icmp"
    target: Literal["device", "gateway"] = "device"
    count: int = Field(default=5, ge=1, le=20)


def _serialize_mtr_trace(row: Any) -> dict[str, Any]:
    try:
        hops = json.loads(str(row["hops_json"] or "[]"))
    except Exception:
        hops = []
    return {
        "id": int(row["id"]),
        "device_id": row["device_id"],
        "target_ip": str(row["target_ip"]),
        "target_label": str(row["target_label"] or ""),
        "trigger_reason": str(row["trigger_reason"]),
        "protocol": str(row["protocol"] or "icmp"),
        "probe_count": int(row["probe_count"] or 5),
        "status": str(row["status"] or "completed"),
        "hop_count": int(row["hop_count"] or len(hops)),
        "problem_hop_summary": str(row["problem_hop_summary"] or ""),
        "hops": hops,
        "error_message": str(row["error_message"] or ""),
        "created_at": to_utc_iso(row["created_at"]) or str(row["created_at"]),
    }


@app.get("/api/devices/{device_id}/diagnostics/mtr")
async def list_device_mtr_diagnostics(
    device_id: int,
    request: Request,
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    current_user: AuthUserOut = Depends(require_permission("diagnostics.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_dev = await conn.execute(
            "SELECT d.id, d.name, d.ip_address, d.gateway_ip, COALESCE(g.name, '') AS group_name FROM devices d LEFT JOIN groups g ON g.id = d.group_id WHERE d.id = ? LIMIT 1",
            (device_id,),
        )
        dev = await cur_dev.fetchone()
        if not dev:
            raise HTTPException(status_code=404, detail="Device not found")
        assert_group_access(current_user, str(dev["group_name"] or ""))
        gw_ip = str(dev["gateway_ip"] or "").strip()

        if gw_ip:
            cur_cnt = await conn.execute(
                "SELECT COUNT(*) AS cnt FROM mtr_diagnostics WHERE device_id = ? OR (trigger_reason = 'gateway_down' AND target_ip = ?)",
                (device_id, gw_ip),
            )
            total = int((await cur_cnt.fetchone())["cnt"] or 0)
            cur_rows = await conn.execute(
                """
                SELECT * FROM mtr_diagnostics
                WHERE device_id = ? OR (trigger_reason = 'gateway_down' AND target_ip = ?)
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                """,
                (device_id, gw_ip, limit, offset),
            )
        else:
            cur_cnt = await conn.execute(
                "SELECT COUNT(*) AS cnt FROM mtr_diagnostics WHERE device_id = ?",
                (device_id,),
            )
            total = int((await cur_cnt.fetchone())["cnt"] or 0)
            cur_rows = await conn.execute(
                """
                SELECT * FROM mtr_diagnostics
                WHERE device_id = ?
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                """,
                (device_id, limit, offset),
            )
        rows = await cur_rows.fetchall()
    return {
        "items": [_serialize_mtr_trace(r) for r in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@app.post("/api/devices/{device_id}/diagnostics/mtr/run")
async def run_device_mtr_diagnostic(
    device_id: int,
    body: MtrRunIn,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("diagnostics.run")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur_dev = await conn.execute(
            "SELECT d.id, d.name, d.ip_address, d.gateway_ip, COALESCE(g.name, '') AS group_name FROM devices d LEFT JOIN groups g ON g.id = d.group_id WHERE d.id = ? LIMIT 1",
            (device_id,),
        )
        dev = await cur_dev.fetchone()
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    assert_group_access(current_user, str(dev["group_name"] or ""))

    if body.target == "gateway":
        target_ip = str(dev["gateway_ip"] or "").strip()
        if not target_ip:
            raise HTTPException(status_code=422, detail="This device has no Gateway IP configured")
        target_label = f"{dev['name']} Gateway"
    else:
        target_ip = str(dev["ip_address"] or "").strip()
        target_label = str(dev["name"])

    rec = await run_mtr_probe(
        conn,
        lock,
        target_ip=target_ip,
        target_label=target_label,
        protocol=body.protocol,
        count=body.count,
        device_id=device_id,
        trigger_reason="manual",
    )
    await record_audit_log(
        request,
        current_user,
        "diagnostics",
        "mtr.run",
        target=f"{target_label} ({target_ip})",
        details=f"Manual MTR ({body.protocol.upper()}, {body.count} probes) -> {rec.get('status')}",
    )
    return rec


@app.get("/api/diagnostics/mtr/{trace_id}/plain-text")
async def get_mtr_plain_text_report(
    trace_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(require_permission("diagnostics.view")),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    async with lock:
        cur = await conn.execute("SELECT * FROM mtr_diagnostics WHERE id = ? LIMIT 1", (trace_id,))
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="MTR trace not found")
    report_text = format_mtr_plain_text(dict(row))
    return Response(content=report_text, media_type="text/plain; charset=utf-8")


# --- IN-APP NOTIFICATION CENTER (TOPBAR) ---


class InAppReadAllIn(BaseModel):
    category: Optional[Literal["DOWN", "RECOVERED"]] = None


@app.get("/api/in-app-notifications")
async def list_in_app_notifications(
    request: Request,
    category: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    allowed_groups = get_effective_allowed_groups(current_user)

    async with lock:
        cur = await conn.execute(
            """
            SELECT n.*,
                   COALESCE(d.is_read, n.is_read, 0) AS user_is_read,
                   COALESCE(d.is_cleared, 0) AS user_is_cleared
            FROM in_app_notifications n
            LEFT JOIN in_app_notification_dismissals d
                ON d.notification_id = n.id AND d.user_id = ?
            WHERE COALESCE(d.is_cleared, 0) = 0
            ORDER BY n.id DESC
            LIMIT 500
            """,
            (current_user.id,),
        )
        rows = await cur.fetchall()

    visible_rows: list[dict[str, Any]] = []
    down_total = 0
    down_unread = 0
    recovered_total = 0
    recovered_unread = 0

    for r in rows:
        gname = str(r["group_name"] or "Default")
        if allowed_groups is not None and gname.strip().lower() not in allowed_groups:
            continue
        cat = str(r["category"])
        is_read = bool(r["user_is_read"])
        if cat == "DOWN":
            down_total += 1
            if not is_read:
                down_unread += 1
        else:
            recovered_total += 1
            if not is_read:
                recovered_unread += 1
        if category and category.strip().upper() in ("DOWN", "RECOVERED"):
            if cat != category.strip().upper():
                continue
        if len(visible_rows) < limit:
            visible_rows.append(
                {
                    "id": int(r["id"]),
                    "category": cat,
                    "source_type": str(r["source_type"]),
                    "target_id": r["target_id"],
                    "title": str(r["title"]),
                    "message": str(r["message"]),
                    "group_name": gname,
                    "target_url": str(r["target_url"]),
                    "is_read": is_read,
                    "created_at": to_utc_iso(r["created_at"]) or str(r["created_at"]),
                }
            )

    return {
        "items": visible_rows,
        "counts": {
            "down_total": down_total,
            "down_unread": down_unread,
            "recovered_total": recovered_total,
            "recovered_unread": recovered_unread,
            "total_unread": down_unread + recovered_unread,
        },
    }


@app.post("/api/in-app-notifications/{notification_id}/read")
async def mark_in_app_notification_read(
    notification_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        await conn.execute(
            """
            INSERT INTO in_app_notification_dismissals (user_id, notification_id, is_read, is_cleared, updated_at)
            VALUES (?, ?, 1, 0, ?)
            ON CONFLICT(user_id, notification_id) DO UPDATE SET
                is_read = 1,
                updated_at = excluded.updated_at
            """,
            (current_user.id, notification_id, now_iso),
        )
        await conn.commit()
    return {"ok": True}


@app.post("/api/in-app-notifications/read-all")
async def mark_all_in_app_notifications_read(
    body: InAppReadAllIn,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    allowed_groups = get_effective_allowed_groups(current_user)

    async with lock:
        cur = await conn.execute(
            "SELECT id, category, group_name FROM in_app_notifications"
            + (" WHERE category = ?" if body.category else ""),
            ((body.category,) if body.category else ()),
        )
        rows = await cur.fetchall()
        for r in rows:
            if allowed_groups is not None and str(r["group_name"] or "").strip().lower() not in allowed_groups:
                continue
            await conn.execute(
                """
                INSERT INTO in_app_notification_dismissals (user_id, notification_id, is_read, is_cleared, updated_at)
                VALUES (?, ?, 1, 0, ?)
                ON CONFLICT(user_id, notification_id) DO UPDATE SET
                    is_read = 1,
                    updated_at = excluded.updated_at
                """,
                (current_user.id, int(r["id"]), now_iso),
            )
        await conn.commit()
    return {"ok": True}


@app.delete("/api/in-app-notifications/{notification_id}")
async def clear_single_in_app_notification(
    notification_id: int,
    request: Request,
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    async with lock:
        await conn.execute(
            """
            INSERT INTO in_app_notification_dismissals (user_id, notification_id, is_read, is_cleared, updated_at)
            VALUES (?, ?, 1, 1, ?)
            ON CONFLICT(user_id, notification_id) DO UPDATE SET
                is_read = 1,
                is_cleared = 1,
                updated_at = excluded.updated_at
            """,
            (current_user.id, notification_id, now_iso),
        )
        await conn.commit()
    return {"ok": True}


@app.delete("/api/in-app-notifications")
async def clear_all_in_app_notifications(
    request: Request,
    category: Optional[str] = Query(None),
    current_user: AuthUserOut = Depends(get_current_user),
):
    conn: aiosqlite.Connection = request.app.state.db
    lock: asyncio.Lock = request.app.state.db_lock
    now_iso = utc_now_iso()
    allowed_groups = get_effective_allowed_groups(current_user)
    cat_filter = category.strip().upper() if category and category.strip().upper() in ("DOWN", "RECOVERED") else None

    async with lock:
        cur = await conn.execute(
            "SELECT id, category, group_name FROM in_app_notifications"
            + (" WHERE category = ?" if cat_filter else ""),
            ((cat_filter,) if cat_filter else ()),
        )
        rows = await cur.fetchall()
        for r in rows:
            if allowed_groups is not None and str(r["group_name"] or "").strip().lower() not in allowed_groups:
                continue
            await conn.execute(
                """
                INSERT INTO in_app_notification_dismissals (user_id, notification_id, is_read, is_cleared, updated_at)
                VALUES (?, ?, 1, 1, ?)
                ON CONFLICT(user_id, notification_id) DO UPDATE SET
                    is_read = 1,
                    is_cleared = 1,
                    updated_at = excluded.updated_at
                """,
                (current_user.id, int(r["id"]), now_iso),
            )
        await conn.commit()
    return {"ok": True}


# --- STATIC FRONTEND & SPA FALLBACK ---

if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    if full_path == "api" or full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="not found")
    if FRONTEND_DIST.is_dir():
        if full_path:
            candidate = (FRONTEND_DIST / full_path).resolve()
            try:
                candidate.relative_to(FRONTEND_DIST.resolve())
                if candidate.is_file():
                    if full_path == "sw.js":
                        return FileResponse(
                            candidate,
                            media_type="application/javascript",
                            headers={
                                "Cache-Control": "no-cache, no-store, must-revalidate",
                                "Service-Worker-Allowed": "/",
                            },
                        )
                    if full_path == "manifest.webmanifest":
                        return FileResponse(
                            candidate,
                            media_type="application/manifest+json",
                        )
                    if full_path.startswith("icons/") and candidate.suffix.lower() == ".png":
                        return FileResponse(candidate, media_type="image/png")
                    return FileResponse(candidate)
            except ValueError:
                pass
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            return FileResponse(index_file)
    raise HTTPException(status_code=404, detail="frontend dist not found")


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8080"))
    uvicorn.run("main:app", host="0.0.0.0", port=port)
