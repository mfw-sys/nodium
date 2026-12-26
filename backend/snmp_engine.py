import asyncio
import html
import ipaddress
import json
import logging
import math
import re
import time
from datetime import datetime, timezone
from typing import Any, Optional

import aiosqlite
from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData,
    ContextData,
    ObjectIdentity,
    ObjectType,
    SnmpEngine,
    Udp6TransportTarget,
    UdpTransportTarget,
    UsmUserData,
    bulk_cmd,
    get_cmd,
    next_cmd,
    usmAesCfb128Protocol,
    usmAesCfb256Protocol,
    usmDESPrivProtocol,
    usmHMAC192SHA256AuthProtocol,
    usmHMACMD5AuthProtocol,
    usmHMACSHAAuthProtocol,
)

from db import (
    load_settings_row,
    load_snmp_auto_discovery_settings_row,
    load_telegram_settings_row,
    utc_now_iso,
)
from schemas import resolve_and_validate_target
from sse import hub
from telegram_notifier import (
    _build_group_path_from_map,
    _get_ancestor_group_ids,
    _parse_iso_utc,
    format_downtime_duration,
    format_telegram_timestamp,
    is_within_quiet_hours,
    send_telegram_message,
)
from web_push import send_web_push_alert
from notifier import build_notification_context, create_in_app_notification, dispatch_notification

logger = logging.getLogger("pinger.snmp")

_SNMP_SEMAPHORE = asyncio.Semaphore(20)
_TELEMETRY_SEMAPHORE = asyncio.Semaphore(5)
_BG_TASKS: set[asyncio.Task] = set()
_OID_RE = re.compile(r"^\.?[0-9]+(\.[0-9]+)+$")


def _spawn_bg(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _BG_TASKS.add(task)
    def _on_done(t: asyncio.Task) -> None:
        _BG_TASKS.discard(t)
        if not t.cancelled():
            exc = t.exception()
            if exc is not None:
                logger.warning("[snmp-bg] background task error: %s", exc)
    task.add_done_callback(_on_done)
    return task


def _safe_float(val: Any, default: Optional[float] = None) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return default
    try:
        f = float(val)
        if math.isfinite(f):
            return f
    except (TypeError, ValueError):
        pass
    return default


def _safe_int(val: Any, default: Optional[int] = None) -> Optional[int]:
    f = _safe_float(val)
    if f is None:
        return default
    try:
        return int(f)
    except (TypeError, ValueError, OverflowError):
        return default


def _to_idx_map(rows: Any, base: str) -> dict[int, Any]:
    if isinstance(rows, Exception) or not rows:
        return {}
    out: dict[int, Any] = {}
    prefix = base + "."
    for oid_str, val in rows:
        if oid_str.startswith(prefix):
            tail = oid_str[len(prefix) :]
            if tail.isdigit():
                out[int(tail)] = val
    return out


def _compute_counter_rate(
    curr_raw: float,
    prev_raw: float,
    delta_sec: float,
    uptime_ticks: Optional[int],
    prev_uptime: Optional[int],
    is_64bit: Optional[bool] = None,
) -> float:
    """Compute per-second delta rate with reboot detection and 32/64-bit wraparound."""
    rebooted = (
        uptime_ticks is not None
        and prev_uptime is not None
        and uptime_ticks < prev_uptime
    )
    if delta_sec <= 0.5 or rebooted:
        return 0.0
    if curr_raw >= prev_raw:
        delta = curr_raw - prev_raw
    else:
        use_64 = is_64bit if is_64bit is not None else (prev_raw >= 2**32)
        wrap = 2**64 if use_64 else 2**32
        delta = (wrap - prev_raw) + curr_raw
    return delta / delta_sec

# In-memory counter baselines for delta calculations:
# traffic: sensor_id -> (prev_in, prev_out, prev_mono_ts, prev_uptime_ticks, is_64bit)
_TRAFFIC_BASELINES: dict[int, tuple[int, int, float, Optional[int], bool]] = {}
# custom_oid counter: sensor_id -> (prev_raw, prev_mono_ts, prev_uptime_ticks)
_CUSTOM_BASELINES: dict[int, tuple[float, float, Optional[int]]] = {}
# custom_table counter: (sensor_id, channel_key) -> (prev_raw, prev_mono_ts, prev_uptime_ticks)
_CUSTOM_TABLE_BASELINES: dict[tuple[int, str], tuple[float, float, Optional[int]]] = {}

_SHARED_ENGINE: Optional[SnmpEngine] = None

# Standard MIB OIDs
OID_SYS_DESCR = "1.3.6.1.2.1.1.1.0"
OID_SYS_OBJECT_ID = "1.3.6.1.2.1.1.2.0"
OID_SYS_UPTIME = "1.3.6.1.2.1.1.3.0"
OID_SYS_NAME = "1.3.6.1.2.1.1.5.0"

OID_IF_DESCR = "1.3.6.1.2.1.2.2.1.2"
OID_IF_TYPE = "1.3.6.1.2.1.2.2.1.3"
OID_IF_SPEED = "1.3.6.1.2.1.2.2.1.5"
OID_IF_ADMIN_STATUS = "1.3.6.1.2.1.2.2.1.7"
OID_IF_OPER_STATUS = "1.3.6.1.2.1.2.2.1.8"
OID_IF_IN_OCTETS = "1.3.6.1.2.1.2.2.1.10"
OID_IF_OUT_OCTETS = "1.3.6.1.2.1.2.2.1.16"
OID_IF_NAME = "1.3.6.1.2.1.31.1.1.1.1"
OID_IF_HC_IN_OCTETS = "1.3.6.1.2.1.31.1.1.1.6"
OID_IF_HC_OUT_OCTETS = "1.3.6.1.2.1.31.1.1.1.10"
OID_IF_HIGH_SPEED = "1.3.6.1.2.1.31.1.1.1.15"
OID_IF_ALIAS = "1.3.6.1.2.1.31.1.1.1.18"

# HOST-RESOURCES-MIB
OID_HR_STORAGE_TYPE = "1.3.6.1.2.1.25.2.3.1.2"
OID_HR_STORAGE_DESCR = "1.3.6.1.2.1.25.2.3.1.3"
OID_HR_STORAGE_SIZE = "1.3.6.1.2.1.25.2.3.1.5"
OID_HR_STORAGE_USED = "1.3.6.1.2.1.25.2.3.1.6"
OID_HR_STORAGE_RAM_TYPE = "1.3.6.1.2.1.25.2.1.2"
OID_HR_PROCESSOR_LOAD = "1.3.6.1.2.1.25.3.3.1.2"


def _get_snmp_engine() -> SnmpEngine:
    global _SHARED_ENGINE
    if _SHARED_ENGINE is None:
        _SHARED_ENGINE = SnmpEngine()
    return _SHARED_ENGINE


def close_shared_snmp_engine() -> None:
    global _SHARED_ENGINE
    if _SHARED_ENGINE is not None:
        try:
            _SHARED_ENGINE.close_dispatcher()
        except Exception as exc:
            logger.debug("Error closing shared SNMP engine dispatcher: %s", exc)
        _SHARED_ENGINE = None


async def _create_transport_target(resolved_ip: str, port: int, timeout: float, retries: int):
    clean_ip = resolved_ip.split("%", 1)[0].strip()
    ip_obj = ipaddress.ip_address(clean_ip)
    if ip_obj.version == 6 and ip_obj.ipv4_mapped is not None:
        ip_obj = ip_obj.ipv4_mapped
        clean_ip = str(ip_obj)
    elif ip_obj.version == 6:
        return await Udp6TransportTarget.create((resolved_ip, port), timeout=timeout, retries=retries)
    return await UdpTransportTarget.create((clean_ip, port), timeout=timeout, retries=retries)


def reset_sensor_baseline(sensor_id: int) -> None:
    _TRAFFIC_BASELINES.pop(sensor_id, None)
    _CUSTOM_BASELINES.pop(sensor_id, None)
    for k in [key for key in _CUSTOM_TABLE_BASELINES if key[0] == sensor_id]:
        _CUSTOM_TABLE_BASELINES.pop(k, None)


def resolve_column_oid(table_oid: str, col_input: str) -> str:
    clean_table = (table_oid or "").strip().strip(".")
    if not is_valid_oid(clean_table):
        raise ValueError(f"Invalid Table OID: '{table_oid}'")
    clean_col = (col_input or "").strip().strip(".")
    if not clean_col:
        raise ValueError("Column OID cannot be empty")
    if clean_col.startswith("1.3.6.1.") or clean_col.startswith(clean_table + "."):
        resolved = clean_col
    else:
        resolved = f"{clean_table}.{clean_col}"
    if not is_valid_oid(resolved):
        raise ValueError(f"Invalid Column OID: '{col_input}'")
    return resolved


def is_valid_oid(oid: str) -> bool:
    return bool(_OID_RE.match((oid or "").strip()))


def normalize_oid(oid: str) -> str:
    return (oid or "").strip().lstrip(".")


def parse_snmp_config(raw: Optional[str]) -> Optional[dict[str, Any]]:
    if not raw:
        return None
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    version = str(data.get("version") or "").strip().lower()
    if version not in ("2c", "3"):
        return None
    return {
        "version": version,
        "port": max(1, min(65535, _safe_int(data.get("port"), 161) or 161)),
        "timeout_sec": max(1, min(15, _safe_int(data.get("timeout_sec"), 3) or 3)),
        "retries": max(0, min(3, _safe_int(data.get("retries"), 1) if data.get("retries") is not None else 1)),
        "community": str(data.get("community") or ""),
        "v3_username": str(data.get("v3_username") or ""),
        "v3_security_level": str(data.get("v3_security_level") or "authPriv"),
        "v3_auth_protocol": str(data.get("v3_auth_protocol") or "SHA").upper(),
        "v3_auth_password": str(data.get("v3_auth_password") or ""),
        "v3_priv_protocol": str(data.get("v3_priv_protocol") or "AES").upper(),
        "v3_priv_password": str(data.get("v3_priv_password") or ""),
    }


def mask_snmp_config(cfg: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not cfg:
        return None
    return {
        "version": cfg.get("version", "2c"),
        "port": int(cfg.get("port", 161)),
        "timeout_sec": int(cfg.get("timeout_sec", 3)),
        "retries": int(cfg.get("retries", 1)),
        "v3_username": str(cfg.get("v3_username") or ""),
        "v3_security_level": str(cfg.get("v3_security_level") or "authPriv"),
        "v3_auth_protocol": str(cfg.get("v3_auth_protocol") or "SHA"),
        "v3_priv_protocol": str(cfg.get("v3_priv_protocol") or "AES"),
        "has_community": bool(cfg.get("community")),
        "has_auth_password": bool(cfg.get("v3_auth_password")),
        "has_priv_password": bool(cfg.get("v3_priv_password")),
    }


def merge_snmp_config(
    existing_raw: Optional[str],
    incoming: Optional[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    if not incoming:
        return None
    version = str(incoming.get("version") or "none").strip().lower()
    if version in ("", "none", "disabled"):
        return None
    if version not in ("2c", "3"):
        raise ValueError("Invalid SNMP version; must be 'none', '2c', or '3'")

    existing = parse_snmp_config(existing_raw) or {}

    port = max(1, min(65535, _safe_int(incoming.get("port"), existing.get("port") or 161) or 161))
    timeout_sec = max(1, min(15, _safe_int(incoming.get("timeout_sec"), existing.get("timeout_sec") or 3) or 3))
    raw_retries = incoming["retries"] if incoming.get("retries") is not None else existing.get("retries", 1)
    retries = max(0, min(3, _safe_int(raw_retries, 1) if raw_retries is not None else 1))

    if version == "2c":
        new_comm = incoming.get("community")
        if incoming.get("clear_community"):
            community = ""
        elif new_comm is not None and str(new_comm) != "":
            community = str(new_comm)
        else:
            community = str(existing.get("community") or "")
        if not community:
            raise ValueError("SNMP v2c requires a community string")
        return {
            "version": "2c",
            "port": port,
            "timeout_sec": timeout_sec,
            "retries": retries,
            "community": community,
            "v3_username": "",
            "v3_security_level": "authPriv",
            "v3_auth_protocol": "SHA",
            "v3_auth_password": "",
            "v3_priv_protocol": "AES",
            "v3_priv_password": "",
        }

    # SNMP v3
    v3_username = str(incoming.get("v3_username") or existing.get("v3_username") or "").strip()
    if not v3_username:
        raise ValueError("SNMP v3 requires a username")
    sec_level = str(incoming.get("v3_security_level") or existing.get("v3_security_level") or "authPriv")
    if sec_level not in ("noAuthNoPriv", "authNoPriv", "authPriv"):
        raise ValueError("Invalid SNMP v3 security level")

    auth_proto = str(incoming.get("v3_auth_protocol") or existing.get("v3_auth_protocol") or "SHA").upper()
    if auth_proto not in ("SHA", "SHA256", "MD5"):
        auth_proto = "SHA"

    priv_proto = str(incoming.get("v3_priv_protocol") or existing.get("v3_priv_protocol") or "AES").upper()
    if priv_proto not in ("AES", "AES256", "DES"):
        priv_proto = "AES"

    new_auth_pw = incoming.get("v3_auth_password")
    if incoming.get("clear_auth_password") or sec_level == "noAuthNoPriv":
        auth_pw = ""
    elif new_auth_pw is not None and str(new_auth_pw) != "":
        auth_pw = str(new_auth_pw)
    else:
        auth_pw = str(existing.get("v3_auth_password") or "")

    new_priv_pw = incoming.get("v3_priv_password")
    if incoming.get("clear_priv_password") or sec_level != "authPriv":
        priv_pw = ""
    elif new_priv_pw is not None and str(new_priv_pw) != "":
        priv_pw = str(new_priv_pw)
    else:
        priv_pw = str(existing.get("v3_priv_password") or "")

    if sec_level in ("authNoPriv", "authPriv") and not auth_pw:
        raise ValueError("SNMP v3 authNoPriv/authPriv requires an auth password")
    if sec_level == "authPriv" and not priv_pw:
        raise ValueError("SNMP v3 authPriv requires a privacy password")

    return {
        "version": "3",
        "port": port,
        "timeout_sec": timeout_sec,
        "retries": retries,
        "community": "",
        "v3_username": v3_username,
        "v3_security_level": sec_level,
        "v3_auth_protocol": auth_proto,
        "v3_auth_password": auth_pw,
        "v3_priv_protocol": priv_proto,
        "v3_priv_password": priv_pw,
    }


def sanitize_snmp_error(raw_msg: str, cfg: Optional[dict[str, Any]] = None) -> str:
    msg = str(raw_msg or "SNMP error")
    if cfg:
        for secret_key in ("community", "v3_auth_password", "v3_priv_password"):
            sec = str(cfg.get(secret_key) or "")
            if sec and len(sec) >= 2:
                msg = msg.replace(sec, "***")
    return msg[:300]


async def resolve_group_inherited_snmp(
    conn: aiosqlite.Connection,
    group_id: Optional[int],
) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Walk up from group_id to find the nearest ancestor group with valid snmp_config."""
    if group_id is None:
        return None, None
    cur = await conn.execute("SELECT id, name, parent_id, snmp_config FROM groups")
    rows = await cur.fetchall()
    by_id = {
        int(r["id"]): (
            str(r["name"]),
            int(r["parent_id"]) if r["parent_id"] is not None else None,
            r["snmp_config"],
        )
        for r in rows
    }

    def _path_for(gid: int) -> str:
        segs: list[str] = []
        seen_p: set[int] = set()
        c: Optional[int] = gid
        while c is not None and c not in seen_p and c in by_id:
            seen_p.add(c)
            n, p, _ = by_id[c]
            segs.append(n)
            c = p
        segs.reverse()
        return " / ".join(segs)

    seen: set[int] = set()
    curr: Optional[int] = group_id
    while curr is not None and curr not in seen and curr in by_id:
        seen.add(curr)
        _, pid, raw_cfg = by_id[curr]
        parsed = parse_snmp_config(raw_cfg)
        if parsed is not None:
            return parsed, _path_for(curr)
        curr = pid
    return None, None


async def resolve_snmp_credentials(
    device_id: int,
    conn: aiosqlite.Connection,
) -> tuple[Optional[dict[str, Any]], str, Optional[str]]:
    """Resolve effective SNMP credentials for a device: (cfg, source, source_name)."""
    cur = await conn.execute(
        "SELECT id, group_id, snmp_inherit, snmp_config FROM devices WHERE id = ?",
        (device_id,),
    )
    row = await cur.fetchone()
    if not row:
        return None, "none", None

    inherit = bool(row["snmp_inherit"]) if row["snmp_inherit"] is not None else True
    if not inherit:
        dev_cfg = parse_snmp_config(row["snmp_config"])
        if dev_cfg is not None:
            return dev_cfg, "device", "Device Override"
        return None, "none", None

    gid = int(row["group_id"]) if row["group_id"] is not None else None
    grp_cfg, grp_path = await resolve_group_inherited_snmp(conn, gid)
    if grp_cfg is not None:
        return grp_cfg, "group", grp_path
    return None, "none", None


def _build_auth_data(cfg: dict[str, Any]):
    if cfg["version"] == "2c":
        return CommunityData(cfg["community"], mpModel=1)

    sec_level = cfg.get("v3_security_level", "authPriv")
    username = cfg.get("v3_username", "")
    auth_map = {
        "MD5": usmHMACMD5AuthProtocol,
        "SHA": usmHMACSHAAuthProtocol,
        "SHA256": usmHMAC192SHA256AuthProtocol,
    }
    priv_map = {
        "DES": usmDESPrivProtocol,
        "AES": usmAesCfb128Protocol,
        "AES256": usmAesCfb256Protocol,
    }
    if sec_level == "noAuthNoPriv":
        return UsmUserData(username)
    auth_proto = auth_map.get(str(cfg.get("v3_auth_protocol", "SHA")).upper(), usmHMACSHAAuthProtocol)
    if sec_level == "authNoPriv":
        return UsmUserData(username, cfg.get("v3_auth_password", ""), authProtocol=auth_proto)
    priv_proto = priv_map.get(str(cfg.get("v3_priv_protocol", "AES")).upper(), usmAesCfb128Protocol)
    return UsmUserData(
        username,
        cfg.get("v3_auth_password", ""),
        cfg.get("v3_priv_password", ""),
        authProtocol=auth_proto,
        privProtocol=priv_proto,
    )


def _decode_varbind_value(val: Any) -> Any:
    cls_name = type(val).__name__
    if cls_name in ("NoSuchObject", "NoSuchInstance", "EndOfMibView"):
        return None
    if cls_name in ("Integer", "Integer32", "Counter32", "Counter64", "Gauge32", "Unsigned32", "TimeTicks"):
        try:
            return int(val)
        except Exception:
            return None
    if cls_name == "ObjectIdentifier":
        return str(val).lstrip(".")
    try:
        return val.prettyPrint()
    except Exception:
        return str(val)


async def snmp_get(ip: str, cfg: dict[str, Any], oids: list[str]) -> dict[str, Any]:
    if not oids:
        return {}
    resolved_ip = await resolve_and_validate_target(ip)
    engine = _get_snmp_engine()
    auth = _build_auth_data(cfg)
    port = int(cfg.get("port", 161))
    timeout = float(cfg.get("timeout_sec", 3))
    retries = int(cfg.get("retries", 1))

    async with _SNMP_SEMAPHORE:
        target = await _create_transport_target(resolved_ip, port, timeout, retries)
        var_types = [ObjectType(ObjectIdentity(normalize_oid(o))) for o in oids]
        error_indication, error_status, error_index, var_binds = await get_cmd(
            engine,
            auth,
            target,
            ContextData(),
            *var_types,
            lookupMib=False,
        )

    if error_indication:
        raise RuntimeError(sanitize_snmp_error(str(error_indication), cfg))
    if error_status:
        raise RuntimeError(
            sanitize_snmp_error(f"{error_status.prettyPrint()} at index {error_index}", cfg)
        )

    out: dict[str, Any] = {}
    for vb in var_binds:
        oid_str = str(vb[0]).lstrip(".")
        out[oid_str] = _decode_varbind_value(vb[1])
    return out


async def snmp_walk(
    ip: str,
    cfg: dict[str, Any],
    base_oid: str,
    max_rows: int = 2000,
    raw_octets: bool = False,
) -> list[tuple[str, Any]]:
    resolved_ip = await resolve_and_validate_target(ip)
    engine = _get_snmp_engine()
    auth = _build_auth_data(cfg)
    port = int(cfg.get("port", 161))
    timeout = float(cfg.get("timeout_sec", 3))
    retries = int(cfg.get("retries", 1))
    base = normalize_oid(base_oid)
    prefix = base + "."

    results: list[tuple[str, Any]] = []
    current_oid = base

    async with _SNMP_SEMAPHORE:
        target = await _create_transport_target(resolved_ip, port, timeout, retries)
        while len(results) < max_rows:
            error_indication, error_status, _error_index, var_binds = await bulk_cmd(
                engine,
                auth,
                target,
                ContextData(),
                0,
                25,
                ObjectType(ObjectIdentity(current_oid)),
                lookupMib=False,
            )
            if error_indication:
                raise RuntimeError(sanitize_snmp_error(str(error_indication), cfg))
            if error_status:
                # Fallback to next_cmd if bulk_cmd fails on older agents
                error_indication, error_status, _error_index, var_binds = await next_cmd(
                    engine,
                    auth,
                    target,
                    ContextData(),
                    ObjectType(ObjectIdentity(current_oid)),
                    lookupMib=False,
                )
                if error_indication:
                    raise RuntimeError(sanitize_snmp_error(str(error_indication), cfg))
                if error_status:
                    break

            if not var_binds:
                break

            reached_end = False
            progressed = False
            for vb in var_binds:
                oid_str = str(vb[0]).lstrip(".")
                if raw_octets and hasattr(vb[1], "asOctets"):
                    cls_name = type(vb[1]).__name__
                    if cls_name in ("NoSuchObject", "NoSuchInstance", "EndOfMibView"):
                        val: Any = None
                    else:
                        try:
                            val = bytes(vb[1].asOctets())
                        except Exception:
                            val = _decode_varbind_value(vb[1])
                else:
                    val = _decode_varbind_value(vb[1])
                if val is None or not oid_str.startswith(prefix):
                    reached_end = True
                    break
                if oid_str == current_oid:
                    reached_end = True
                    break
                results.append((oid_str, val))
                current_oid = oid_str
                progressed = True
                if len(results) >= max_rows:
                    reached_end = True
                    break

            if reached_end or not progressed:
                break

    return results


async def test_snmp_connection(ip: str, cfg: dict[str, Any]) -> dict[str, Any]:
    res = await snmp_get(
        ip,
        cfg,
        [OID_SYS_NAME, OID_SYS_DESCR, OID_SYS_OBJECT_ID, OID_SYS_UPTIME],
    )
    uptime_ticks = res.get(OID_SYS_UPTIME)
    uptime_sec = round(float(uptime_ticks) / 100.0, 1) if isinstance(uptime_ticks, (int, float)) else None
    return {
        "ok": True,
        "sys_name": str(res.get(OID_SYS_NAME) or ""),
        "sys_descr": str(res.get(OID_SYS_DESCR) or ""),
        "sys_object_id": str(res.get(OID_SYS_OBJECT_ID) or ""),
        "uptime_sec": uptime_sec,
    }


async def discover_interfaces(
    ip: str,
    cfg: dict[str, Any],
    existing_if_indexes: set[int],
) -> list[dict[str, Any]]:
    """Walk IF-MIB tables and return discovered interfaces sorted by ifIndex."""
    descr_rows, type_rows, name_rows, alias_rows, admin_rows, oper_rows, high_speed_rows, speed_rows, hc_in_rows = (
        await asyncio.gather(
            snmp_walk(ip, cfg, OID_IF_DESCR),
            snmp_walk(ip, cfg, OID_IF_TYPE),
            snmp_walk(ip, cfg, OID_IF_NAME),
            snmp_walk(ip, cfg, OID_IF_ALIAS),
            snmp_walk(ip, cfg, OID_IF_ADMIN_STATUS),
            snmp_walk(ip, cfg, OID_IF_OPER_STATUS),
            snmp_walk(ip, cfg, OID_IF_HIGH_SPEED),
            snmp_walk(ip, cfg, OID_IF_SPEED),
            snmp_walk(ip, cfg, OID_IF_HC_IN_OCTETS),
            return_exceptions=True,
        )
    )

    if isinstance(descr_rows, Exception):
        raise descr_rows

    m_descr = _to_idx_map(descr_rows, OID_IF_DESCR)
    m_type = _to_idx_map(type_rows, OID_IF_TYPE)
    m_name = _to_idx_map(name_rows, OID_IF_NAME)
    m_alias = _to_idx_map(alias_rows, OID_IF_ALIAS)
    m_admin = _to_idx_map(admin_rows, OID_IF_ADMIN_STATUS)
    m_oper = _to_idx_map(oper_rows, OID_IF_OPER_STATUS)
    m_high = _to_idx_map(high_speed_rows, OID_IF_HIGH_SPEED)
    m_speed = _to_idx_map(speed_rows, OID_IF_SPEED)
    m_hc_in = _to_idx_map(hc_in_rows, OID_IF_HC_IN_OCTETS)

    interfaces: list[dict[str, Any]] = []
    for idx in sorted(m_descr.keys()):
        if_descr = str(m_descr.get(idx) or f"if-{idx}")
        if_name = str(m_name.get(idx) or if_descr)
        if_alias = str(m_alias.get(idx) or "")
        if_type = _safe_int(m_type.get(idx))
        admin_code = _safe_int(m_admin.get(idx), 0) or 0
        oper_code = _safe_int(m_oper.get(idx), 0) or 0
        high_sp = m_high.get(idx)
        raw_sp = m_speed.get(idx)
        if isinstance(high_sp, (int, float)) and high_sp > 0:
            speed_mbps = float(high_sp)
        elif isinstance(raw_sp, (int, float)) and raw_sp > 0:
            speed_mbps = round(float(raw_sp) / 1_000_000.0, 2)
        else:
            speed_mbps = 0.0

        interfaces.append(
            {
                "if_index": idx,
                "if_descr": if_descr,
                "if_name": if_name,
                "if_alias": if_alias,
                "if_type": if_type,
                "admin_status": "up" if admin_code == 1 else "down" if admin_code == 2 else "unknown",
                "admin_status_code": admin_code,
                "oper_status": "up" if oper_code == 1 else "down" if oper_code == 2 else "unknown",
                "oper_status_code": oper_code,
                "speed_mbps": speed_mbps,
                "supports_64bit": idx in m_hc_in,
                "already_added": idx in existing_if_indexes,
            }
        )
    return interfaces


async def _poll_traffic(
    ip: str,
    cfg: dict[str, Any],
    sensor_id: int,
    config: dict[str, Any],
    thresholds: dict[str, Any],
) -> tuple[str, Optional[float], Optional[float], Optional[float], dict[str, Any], str]:
    idx = int(config.get("if_index") or 0)
    if idx <= 0:
        raise RuntimeError("Missing if_index in traffic sensor configuration")

    oid_oper = f"{OID_IF_OPER_STATUS}.{idx}"
    oid_hc_in = f"{OID_IF_HC_IN_OCTETS}.{idx}"
    oid_hc_out = f"{OID_IF_HC_OUT_OCTETS}.{idx}"

    res = await snmp_get(ip, cfg, [OID_SYS_UPTIME, oid_oper, oid_hc_in, oid_hc_out])
    oper_raw = res.get(oid_oper)
    oper_code = int(oper_raw) if isinstance(oper_raw, (int, float)) else 2
    uptime_raw = res.get(OID_SYS_UPTIME)
    uptime_ticks = int(uptime_raw) if isinstance(uptime_raw, (int, float)) else None

    in_raw = res.get(oid_hc_in)
    out_raw = res.get(oid_hc_out)
    is_64bit = isinstance(in_raw, (int, float)) and isinstance(out_raw, (int, float))

    if not is_64bit:
        oid_in32 = f"{OID_IF_IN_OCTETS}.{idx}"
        oid_out32 = f"{OID_IF_OUT_OCTETS}.{idx}"
        res32 = await snmp_get(ip, cfg, [oid_in32, oid_out32])
        in_raw = res32.get(oid_in32)
        out_raw = res32.get(oid_out32)

    if not isinstance(in_raw, (int, float)) or not isinstance(out_raw, (int, float)):
        raise RuntimeError(f"Interface index {idx} counters unavailable")

    curr_in = int(in_raw)
    curr_out = int(out_raw)
    now_mono = time.monotonic()

    prev = _TRAFFIC_BASELINES.get(sensor_id)
    _TRAFFIC_BASELINES[sensor_id] = (curr_in, curr_out, now_mono, uptime_ticks, is_64bit)

    in_bps = 0.0
    out_bps = 0.0
    if prev is not None:
        prev_in, prev_out, prev_ts, prev_uptime, prev_64 = prev
        delta_sec = now_mono - prev_ts
        use_64 = is_64bit and prev_64
        in_bps = round(
            _compute_counter_rate(curr_in, prev_in, delta_sec, uptime_ticks, prev_uptime, use_64) * 8.0,
            2,
        )
        out_bps = round(
            _compute_counter_rate(curr_out, prev_out, delta_sec, uptime_ticks, prev_uptime, use_64) * 8.0,
            2,
        )

    alert_oper_down = bool(thresholds.get("alert_on_oper_down", True))
    speed_mbps = _safe_float(config.get("speed_mbps"), 0.0) or 0.0
    in_mbps = in_bps / 1_000_000.0
    out_mbps = out_bps / 1_000_000.0
    peak_mbps = max(in_mbps, out_mbps)

    status = "up"
    reason = f"In: {in_mbps:.2f} Mbps, Out: {out_mbps:.2f} Mbps"

    if alert_oper_down and oper_code != 1:
        status = "down"
        reason = f"Interface operStatus is DOWN (code {oper_code})"
    else:
        max_in = _safe_float(thresholds.get("max_in_mbps"))
        max_out = _safe_float(thresholds.get("max_out_mbps"))
        util_crit = _safe_float(thresholds.get("utilization_crit_pct"))
        util_warn = _safe_float(thresholds.get("utilization_warn_pct"))

        if (max_in is not None and in_mbps >= max_in) or (
            max_out is not None and out_mbps >= max_out
        ):
            status = "down"
            reason = f"Bandwidth limit exceeded (In {in_mbps:.2f} / Out {out_mbps:.2f} Mbps)"
        elif util_crit is not None and speed_mbps > 0 and (peak_mbps / speed_mbps) * 100.0 >= util_crit:
            status = "down"
            reason = f"Utilization critical ({(peak_mbps / speed_mbps) * 100.0:.1f}%)"
        elif util_warn is not None and speed_mbps > 0 and (peak_mbps / speed_mbps) * 100.0 >= util_warn:
            status = "warning"
            reason = f"Utilization warning ({(peak_mbps / speed_mbps) * 100.0:.1f}%)"

    val_dict = {
        "in_bps": in_bps,
        "out_bps": out_bps,
        "oper_status": oper_code,
        "speed_mbps": speed_mbps,
        "counter_bits": 64 if is_64bit else 32,
    }
    return status, in_bps, out_bps, float(oper_code), val_dict, reason


async def _poll_host_resources_cpu_mem(
    ip: str, cfg: dict[str, Any]
) -> tuple[Optional[float], Optional[float]]:
    cpu_pct: Optional[float] = None
    mem_pct: Optional[float] = None

    proc_rows, st_type_rows, st_size_rows, st_used_rows = await asyncio.gather(
        snmp_walk(ip, cfg, OID_HR_PROCESSOR_LOAD, max_rows=128),
        snmp_walk(ip, cfg, OID_HR_STORAGE_TYPE, max_rows=128),
        snmp_walk(ip, cfg, OID_HR_STORAGE_SIZE, max_rows=128),
        snmp_walk(ip, cfg, OID_HR_STORAGE_USED, max_rows=128),
        return_exceptions=True,
    )

    if not isinstance(proc_rows, Exception) and proc_rows:
        loads = [float(v) for _, v in proc_rows if isinstance(v, (int, float))]
        if loads:
            cpu_pct = round(sum(loads) / len(loads), 1)

    if (
        not isinstance(st_type_rows, Exception)
        and not isinstance(st_size_rows, Exception)
        and not isinstance(st_used_rows, Exception)
    ):
        size_map = {oid.split(".")[-1]: v for oid, v in st_size_rows}
        used_map = {oid.split(".")[-1]: v for oid, v in st_used_rows}
        ram_pcts: list[float] = []
        for oid, st_type in st_type_rows:
            if str(st_type).lstrip(".") == OID_HR_STORAGE_RAM_TYPE:
                idx = oid.split(".")[-1]
                sz = size_map.get(idx)
                us = used_map.get(idx)
                if isinstance(sz, (int, float)) and sz > 0 and isinstance(us, (int, float)):
                    ram_pcts.append((float(us) / float(sz)) * 100.0)
        if ram_pcts:
            mem_pct = round(max(ram_pcts), 1)

    return cpu_pct, mem_pct


async def _poll_system_health(
    ip: str,
    cfg: dict[str, Any],
    config: dict[str, Any],
    thresholds: dict[str, Any],
) -> tuple[str, Optional[float], Optional[float], Optional[float], dict[str, Any], str]:
    preset = str(config.get("vendor_preset") or "auto").strip().lower()
    sys_res = await snmp_get(ip, cfg, [OID_SYS_UPTIME, OID_SYS_OBJECT_ID])
    uptime_raw = sys_res.get(OID_SYS_UPTIME)
    uptime_sec = round(float(uptime_raw) / 100.0, 1) if isinstance(uptime_raw, (int, float)) else 0.0
    sys_oid = str(sys_res.get(OID_SYS_OBJECT_ID) or "")

    detected_vendor = preset
    if preset == "auto":
        if sys_oid.startswith("1.3.6.1.4.1.12356"):
            detected_vendor = "fortigate"
        elif sys_oid.startswith("1.3.6.1.4.1.14988"):
            detected_vendor = "mikrotik"
        elif sys_oid.startswith("1.3.6.1.4.1.2011"):
            detected_vendor = "huawei"
        elif sys_oid.startswith("1.3.6.1.4.1.9"):
            detected_vendor = "cisco"
        else:
            detected_vendor = "standard"

    cpu_pct: Optional[float] = None
    mem_pct: Optional[float] = None

    if detected_vendor == "fortigate":
        oid_cpu = "1.3.6.1.4.1.12356.101.4.1.3.0"
        oid_mem = "1.3.6.1.4.1.12356.101.4.1.4.0"
        fg = await snmp_get(ip, cfg, [oid_cpu, oid_mem])
        if isinstance(fg.get(oid_cpu), (int, float)):
            cpu_pct = round(float(fg[oid_cpu]), 1)
        if isinstance(fg.get(oid_mem), (int, float)):
            mem_pct = round(float(fg[oid_mem]), 1)

    elif detected_vendor == "huawei":
        hw_cpu, hw_mem = await asyncio.gather(
            snmp_walk(ip, cfg, "1.3.6.1.4.1.2011.5.25.31.1.1.1.1.5", max_rows=64),
            snmp_walk(ip, cfg, "1.3.6.1.4.1.2011.5.25.31.1.1.1.1.7", max_rows=64),
            return_exceptions=True,
        )
        if not isinstance(hw_cpu, Exception):
            vals = [float(v) for _, v in hw_cpu if isinstance(v, (int, float)) and 0 <= float(v) <= 100 and float(v) > 0]
            if vals:
                cpu_pct = round(max(vals), 1)
        if not isinstance(hw_mem, Exception):
            vals = [float(v) for _, v in hw_mem if isinstance(v, (int, float)) and 0 <= float(v) <= 100 and float(v) > 0]
            if vals:
                mem_pct = round(max(vals), 1)

    elif detected_vendor == "cisco":
        oid_c_cpu = "1.3.6.1.4.1.9.9.109.1.1.1.1.8.1"
        c_cpu, c_used, c_free = await asyncio.gather(
            snmp_get(ip, cfg, [oid_c_cpu]),
            snmp_walk(ip, cfg, "1.3.6.1.4.1.9.9.48.1.1.1.5", max_rows=32),
            snmp_walk(ip, cfg, "1.3.6.1.4.1.9.9.48.1.1.1.6", max_rows=32),
            return_exceptions=True,
        )
        if not isinstance(c_cpu, Exception) and isinstance(c_cpu.get(oid_c_cpu), (int, float)):
            cpu_pct = round(float(c_cpu[oid_c_cpu]), 1)
        if not isinstance(c_used, Exception) and not isinstance(c_free, Exception) and c_used and c_free:
            u_sum = sum(float(v) for _, v in c_used if isinstance(v, (int, float)))
            f_sum = sum(float(v) for _, v in c_free if isinstance(v, (int, float)))
            if u_sum + f_sum > 0:
                mem_pct = round((u_sum / (u_sum + f_sum)) * 100.0, 1)

    if cpu_pct is None or mem_pct is None:
        hr_cpu, hr_mem = await _poll_host_resources_cpu_mem(ip, cfg)
        if cpu_pct is None:
            cpu_pct = hr_cpu
        if mem_pct is None:
            mem_pct = hr_mem

    # Linux UCD-SNMP-MIB fallback if still missing
    if cpu_pct is None or mem_pct is None:
        oid_idle = "1.3.6.1.4.1.2021.11.11.0"
        oid_mem_tot = "1.3.6.1.4.1.2021.4.5.0"
        oid_mem_avail = "1.3.6.1.4.1.2021.4.6.0"
        try:
            ucd = await snmp_get(ip, cfg, [oid_idle, oid_mem_tot, oid_mem_avail])
            if cpu_pct is None and isinstance(ucd.get(oid_idle), (int, float)):
                cpu_pct = round(max(0.0, min(100.0, 100.0 - float(ucd[oid_idle]))), 1)
            if (
                mem_pct is None
                and isinstance(ucd.get(oid_mem_tot), (int, float))
                and float(ucd[oid_mem_tot]) > 0
                and isinstance(ucd.get(oid_mem_avail), (int, float))
            ):
                tot = float(ucd[oid_mem_tot])
                avail = float(ucd[oid_mem_avail])
                mem_pct = round(max(0.0, min(100.0, ((tot - avail) / tot) * 100.0)), 1)
        except Exception:
            pass

    cpu_val = cpu_pct if cpu_pct is not None else 0.0
    mem_val = mem_pct if mem_pct is not None else 0.0

    cpu_warn = float(thresholds.get("cpu_warn_pct", 80))
    cpu_crit = float(thresholds.get("cpu_crit_pct", 95))
    mem_warn = float(thresholds.get("mem_warn_pct", 85))
    mem_crit = float(thresholds.get("mem_crit_pct", 95))

    status = "up"
    reason = f"CPU: {cpu_val:.1f}%, Memory: {mem_val:.1f}%"
    if (cpu_pct is not None and cpu_val >= cpu_crit) or (mem_pct is not None and mem_val >= mem_crit):
        status = "down"
        reason = f"Critical threshold exceeded ({reason})"
    elif (cpu_pct is not None and cpu_val >= cpu_warn) or (mem_pct is not None and mem_val >= mem_warn):
        status = "warning"
        reason = f"Warning threshold exceeded ({reason})"

    val_dict = {
        "cpu_pct": cpu_pct,
        "mem_pct": mem_pct,
        "uptime_sec": uptime_sec,
        "vendor": detected_vendor,
    }
    return status, cpu_pct, mem_pct, uptime_sec, val_dict, reason


async def _poll_custom_oid(
    ip: str,
    cfg: dict[str, Any],
    sensor_id: int,
    config: dict[str, Any],
    thresholds: dict[str, Any],
) -> tuple[str, Optional[float], Optional[float], Optional[float], dict[str, Any], str]:
    oid = normalize_oid(str(config.get("oid") or ""))
    if not is_valid_oid(oid):
        raise RuntimeError("Invalid Custom OID")

    oid_mode = str(config.get("oid_mode") or "gauge").lower()
    unit = str(config.get("unit") or "").strip()
    multiplier = float(config.get("multiplier") if config.get("multiplier") is not None else 1.0)
    divider = float(config.get("divider") if config.get("divider") is not None else 1.0)
    if divider == 0:
        divider = 1.0

    res = await snmp_get(ip, cfg, [oid, OID_SYS_UPTIME])
    raw_val = res.get(oid)
    if raw_val is None:
        raise RuntimeError(f"OID {oid} returned noSuchInstance/noSuchObject")
    try:
        numeric_raw = float(raw_val)
    except (TypeError, ValueError) as exc:
        raise RuntimeError(f"OID {oid} value is not numeric: {raw_val}") from exc

    uptime_raw = res.get(OID_SYS_UPTIME)
    uptime_ticks = int(uptime_raw) if isinstance(uptime_raw, (int, float)) else None

    if oid_mode == "counter":
        now_mono = time.monotonic()
        prev = _CUSTOM_BASELINES.get(sensor_id)
        _CUSTOM_BASELINES[sensor_id] = (numeric_raw, now_mono, uptime_ticks)
        rate = 0.0
        if prev is not None:
            prev_raw, prev_ts, prev_uptime = prev
            rate = _compute_counter_rate(numeric_raw, prev_raw, now_mono - prev_ts, uptime_ticks, prev_uptime)
        computed = round((rate * multiplier) / divider, 3)
    else:
        computed = round((numeric_raw * multiplier) / divider, 3)

    status = "up"
    unit_suffix = f" {unit}" if unit else ""
    reason = f"Value: {computed}{unit_suffix}"

    crit_high = _safe_float(thresholds.get("crit_high"))
    crit_low = _safe_float(thresholds.get("crit_low"))
    warn_high = _safe_float(thresholds.get("warn_high"))
    warn_low = _safe_float(thresholds.get("warn_low"))

    if (crit_high is not None and computed >= crit_high) or (
        crit_low is not None and computed <= crit_low
    ):
        status = "down"
        reason = f"Critical threshold exceeded ({computed}{unit_suffix})"
    elif (warn_high is not None and computed >= warn_high) or (
        warn_low is not None and computed <= warn_low
    ):
        status = "warning"
        reason = f"Warning threshold exceeded ({computed}{unit_suffix})"

    val_dict = {"value": computed, "unit": unit, "mode": oid_mode}
    return status, computed, None, None, val_dict, reason


def _is_numeric_str(raw: Any) -> bool:
    if isinstance(raw, (int, float)):
        return True
    try:
        float(str(raw).strip())
        return True
    except (TypeError, ValueError):
        return False


PRTG_UNITS = (
    "BytesBandwidth",
    "BytesMemory",
    "BytesDisk",
    "Temperature",
    "Percent",
    "TimeResponse",
    "TimeSeconds",
    "TimeHours",
    "Count",
    "CPU",
    "BytesFile",
    "SpeedDisk",
    "SpeedNet",
    "Custom",
    "Lookup",
)

_SPEED_UNITS = frozenset({"BytesBandwidth", "SpeedDisk", "SpeedNet"})


def prtg_unit_display(unit: str, custom_unit: str = "") -> str:
    if unit == "Custom":
        return custom_unit.strip()
    if unit in ("Percent", "CPU"):
        return "%"
    if unit == "Temperature":
        return "°C"
    if unit == "TimeResponse":
        return "ms"
    if unit == "TimeSeconds":
        return "s"
    if unit == "TimeHours":
        return "h"
    if unit in ("BytesBandwidth", "SpeedNet"):
        return "bps"
    if unit == "SpeedDisk":
        return "B/s"
    if unit in ("BytesMemory", "BytesDisk", "BytesFile"):
        return "Bytes"
    return ""


def prtg_unit_group(unit: str, custom_unit: str = "") -> str:
    if unit == "TimeResponse":
        return "Time (ms)"
    if unit == "TimeSeconds":
        return "Time (s)"
    if unit == "TimeHours":
        return "Time (h)"
    if unit in ("Percent", "CPU"):
        return "Percent (%)"
    if unit == "Temperature":
        return "Temperature (°C)"
    if unit in ("BytesBandwidth", "SpeedNet"):
        return "Bandwidth (bps)"
    if unit in ("BytesMemory", "BytesDisk", "BytesFile"):
        return "Bytes"
    if unit == "SpeedDisk":
        return "Disk Speed (B/s)"
    if unit == "Lookup":
        return "Lookup"
    if unit == "Custom":
        cu = custom_unit.strip()
        return f"Custom ({cu})" if cu else "Custom"
    return "Count"


def format_prtg_display_value(
    value_num: Optional[float],
    unit: str,
    custom_unit: str = "",
    lookup_label: str = "",
) -> str:
    if unit == "Lookup" and lookup_label:
        return lookup_label
    if value_num is None:
        return "—"
    if unit in ("BytesBandwidth", "SpeedNet"):
        abs_v = abs(value_num)
        if abs_v >= 1_000_000_000:
            return f"{value_num / 1_000_000_000:.2f} Gbps"
        if abs_v >= 1_000_000:
            return f"{value_num / 1_000_000:.2f} Mbps"
        if abs_v >= 1_000:
            return f"{value_num / 1_000:.1f} Kbps"
        return f"{round(value_num)} bps"
    if unit in ("BytesMemory", "BytesDisk", "BytesFile"):
        abs_v = abs(value_num)
        if abs_v >= 1_073_741_824:
            return f"{value_num / 1_073_741_824:.2f} GB"
        if abs_v >= 1_048_576:
            return f"{value_num / 1_048_576:.2f} MB"
        if abs_v >= 1024:
            return f"{value_num / 1024:.1f} KB"
        return f"{round(value_num)} B"
    if unit == "SpeedDisk":
        abs_v = abs(value_num)
        if abs_v >= 1_048_576:
            return f"{value_num / 1_048_576:.2f} MB/s"
        if abs_v >= 1024:
            return f"{value_num / 1024:.1f} KB/s"
        return f"{round(value_num)} B/s"
    suffix = prtg_unit_display(unit, custom_unit)
    formatted_num = f"{value_num:.2f}".rstrip("0").rstrip(".") if abs(value_num - round(value_num)) > 1e-6 else str(int(round(value_num)))
    if suffix == "%":
        return f"{formatted_num}%"
    if suffix:
        return f"{formatted_num} {suffix}"
    return formatted_num


async def walk_snmp_table(
    ip: str,
    cfg: dict[str, Any],
    table_oid: str,
    timeout: int = 15,
) -> dict[str, Any]:
    """Live SNMP table walk returning relative & full column OIDs and grouped rows."""
    clean_table = (table_oid or "").strip().strip(".")
    if not is_valid_oid(clean_table):
        raise ValueError(f"Invalid Table OID: '{table_oid}'")

    # Temporarily override timeout if provided
    walk_cfg = {**cfg, "timeout_sec": max(int(cfg.get("timeout_sec") or 5), timeout)}
    raw_pairs = await snmp_walk(ip, walk_cfg, clean_table, max_rows=2000)
    prefix = clean_table + "."

    parsed_items: list[tuple[list[str], str]] = []
    first_segs: set[str] = set()
    for oid_str, val in raw_pairs:
        if not oid_str.startswith(prefix):
            continue
        tail = oid_str[len(prefix) :]
        parts = [p for p in tail.split(".") if p.isdigit()]
        if len(parts) < 2:
            continue
        first_segs.add(parts[0])
        val_str = str(val).strip() if val is not None else ""
        parsed_items.append((parts, val_str))

    # Detect standard <table>.<entry>.<col>.<row_index> vs <entry>.<col>.<row_index>
    has_entry_node = len(first_segs) == 1 and all(len(p) >= 3 for p, _ in parsed_items)

    columns_map: dict[str, dict[str, Any]] = {}
    rows_map: dict[str, dict[str, str]] = {}
    row_order: list[str] = []

    for parts, val_str in parsed_items:
        if has_entry_node:
            rel_oid = f"..{parts[0]}.{parts[1]}"
            full_oid = f"{clean_table}.{parts[0]}.{parts[1]}"
            row_idx = ".".join(parts[2:])
            sort_key = (int(parts[0]), int(parts[1]))
        else:
            rel_oid = f"..{parts[0]}"
            full_oid = f"{clean_table}.{parts[0]}"
            row_idx = ".".join(parts[1:])
            sort_key = (0, int(parts[0]))

        if not row_idx:
            continue

        col_entry = columns_map.get(rel_oid)
        if col_entry is None:
            col_entry = {
                "rel_oid": rel_oid,
                "full_oid": full_oid,
                "sample_values": [],
                "_sort": sort_key,
            }
            columns_map[rel_oid] = col_entry
        if len(col_entry["sample_values"]) < 3 and val_str not in col_entry["sample_values"]:
            col_entry["sample_values"].append(val_str)

        if row_idx not in rows_map:
            rows_map[row_idx] = {}
            row_order.append(row_idx)
        rows_map[row_idx][rel_oid] = val_str

    columns_sorted = sorted(columns_map.values(), key=lambda c: c["_sort"])
    columns_out = [
        {
            "rel_oid": c["rel_oid"],
            "full_oid": c["full_oid"],
            "sample_values": c["sample_values"],
        }
        for c in columns_sorted
    ]
    rows_out = [
        {"table_index": r_idx, "cells": rows_map[r_idx]}
        for r_idx in row_order
    ]

    return {
        "table_oid": clean_table,
        "columns": columns_out,
        "rows": rows_out,
        "row_count": len(rows_out),
    }


async def inspect_table_columns(
    ip: str,
    cfg: dict[str, Any],
    table_oid: str,
) -> dict[str, Any]:
    clean_table = (table_oid or "").strip().strip(".")
    if not is_valid_oid(clean_table):
        raise ValueError(f"Invalid Table OID: '{table_oid}'")
    rows = await snmp_walk(ip, cfg, clean_table, max_rows=300)
    prefix = clean_table + "."

    col_samples: dict[str, list[str]] = {}
    for oid_str, val in rows:
        if not oid_str.startswith(prefix):
            continue
        tail = oid_str[len(prefix) :]
        parts = tail.split(".")
        if not parts or not parts[0].isdigit():
            continue
        sub_id = parts[0]
        samples = col_samples.setdefault(sub_id, [])
        if len(samples) < 3:
            samples.append(str(val))

    columns: list[dict[str, Any]] = []
    for sub_id in sorted(col_samples.keys(), key=lambda s: int(s)):
        samples = col_samples[sub_id]
        detected_type = "numeric" if samples and all(_is_numeric_str(s) for s in samples) else "string"
        columns.append(
            {
                "sub_id": sub_id,
                "full_oid": f"{clean_table}.{sub_id}",
                "sample_values": samples,
                "detected_type": detected_type,
            }
        )
    return {"table_oid": clean_table, "columns": columns}


async def discover_table_rows(
    ip: str,
    cfg: dict[str, Any],
    table_oid: str,
    identification_column: str,
    channel_columns: list[dict[str, str]],
    existing_keys: set[tuple[str, str]],
) -> dict[str, Any]:
    clean_table = (table_oid or "").strip().strip(".")
    ident_oid = resolve_column_oid(clean_table, identification_column)
    resolved_channels: list[tuple[str, str, str]] = []
    for ch in channel_columns[:10]:
        key = str(ch.get("key") or "").strip()
        name = str(ch.get("name") or key).strip()
        col_oid = resolve_column_oid(clean_table, str(ch.get("column_oid") or ""))
        resolved_channels.append((key, name, col_oid))

    walk_tasks = [snmp_walk(ip, cfg, ident_oid, max_rows=500)] + [
        snmp_walk(ip, cfg, col_oid, max_rows=500) for _, _, col_oid in resolved_channels
    ]
    walk_results = await asyncio.gather(*walk_tasks, return_exceptions=True)

    ident_rows = walk_results[0]
    if isinstance(ident_rows, Exception):
        raise ident_rows

    def _extract_by_index(rows_data: Any, base_oid: str) -> dict[str, str]:
        if isinstance(rows_data, Exception) or not rows_data:
            return {}
        out: dict[str, str] = {}
        pref = base_oid + "."
        for oid_str, val in rows_data:
            if oid_str.startswith(pref):
                row_idx = oid_str[len(pref) :]
                if row_idx:
                    out[row_idx] = str(val).strip()
        return out

    ident_map = _extract_by_index(ident_rows, ident_oid)
    ch_maps: dict[str, dict[str, str]] = {}
    for idx_ch, (key, _name, col_oid) in enumerate(resolved_channels):
        ch_maps[key] = _extract_by_index(walk_results[idx_ch + 1], col_oid)

    ordered_indices: list[str] = list(ident_map.keys())
    seen_idx = set(ordered_indices)
    for m in ch_maps.values():
        for r_idx in m.keys():
            if r_idx not in seen_idx:
                seen_idx.add(r_idx)
                ordered_indices.append(r_idx)

    rows_out: list[dict[str, Any]] = []
    for row_idx in ordered_indices:
        ident_val = ident_map.get(row_idx, row_idx)
        preview = {key: ch_maps[key].get(row_idx, "") for key, _, _ in resolved_channels}
        already = (clean_table, row_idx) in existing_keys or (
            bool(ident_val) and (clean_table, f"id:{ident_val}") in existing_keys
        )
        rows_out.append(
            {
                "row_index": row_idx,
                "identifier": ident_val,
                "preview": preview,
                "already_added": already,
            }
        )

    return {
        "table_oid": clean_table,
        "identification_oid": ident_oid,
        "rows": rows_out,
    }


def _parse_prtg_value(
    raw_val: Any,
    value_type: str,
    unit: str,
    sensor_id: int,
    ch_key: str,
    now_mono: float,
    uptime_ticks: Optional[int],
    prev_raw_str: Optional[str],
) -> tuple[Optional[float], str]:
    """Parse raw SNMP value according to PRTG value_type (abs_uint, abs_int, abs_float, delta_counter)."""
    raw_str = str(raw_val).strip() if raw_val is not None else ""
    if raw_val is None or raw_str == "":
        raise RuntimeError("SNMP returned empty/missing value")

    if value_type == "abs_uint":
        num = float(int(float(raw_str)))
        if num < 0:
            num = 0.0
        return round(num, 3), raw_str
    if value_type == "abs_int":
        return round(float(int(float(raw_str))), 3), raw_str
    if value_type == "abs_float":
        return round(float(raw_str), 3), raw_str
    if value_type == "delta_counter":
        num_raw = float(raw_str)
        b_key = (sensor_id, ch_key)
        prev = _CUSTOM_TABLE_BASELINES.get(b_key)
        _CUSTOM_TABLE_BASELINES[b_key] = (num_raw, now_mono, uptime_ticks)
        if prev is None and prev_raw_str is None:
            # First poll: store baseline without recording a false spike
            return None, raw_str
        if prev is not None:
            prev_raw, prev_ts, prev_uptime = prev
            dt = max(1.0, now_mono - prev_ts)
            if unit in _SPEED_UNITS:
                rate = _compute_counter_rate(num_raw, prev_raw, dt, uptime_ticks, prev_uptime)
                return round(rate, 3), raw_str
            # Delta count with 32-bit / 64-bit wrap-around protection
            if num_raw >= prev_raw:
                delta = num_raw - prev_raw
            elif prev_raw <= 4_294_967_295:
                delta = (4_294_967_296 - prev_raw) + num_raw
            else:
                delta = (18_446_744_073_709_551_616 - prev_raw) + num_raw
            return round(delta, 3), raw_str
        return None, raw_str

    # Fallback: treat as float
    return round(float(raw_str), 3), raw_str


async def resolve_and_poll_custom_table_sensor(
    ip: str,
    cfg: dict[str, Any],
    sensor_id: int,
    table_oid: str,
    id_column_oid: str,
    id_match_value: str,
    current_row_index: str,
    db_channels: list[dict[str, Any]],
    legacy_config: dict[str, Any],
) -> tuple[
    str,
    Optional[float],
    Optional[float],
    Optional[float],
    dict[str, Any],
    dict[str, Any],
    str,
    Optional[str],
    list[dict[str, Any]],
]:
    """Poll a custom_table sensor with Smart Re-Index and 15 PRTG units."""
    clean_table = (table_oid or str(legacy_config.get("table_oid") or "")).strip().strip(".")
    eff_id_col = (id_column_oid or str(legacy_config.get("identification_column") or "table_index")).strip()
    eff_match = (id_match_value or str(legacy_config.get("row_identifier") or "")).strip()
    row_index = (current_row_index or str(legacy_config.get("row_index") or "")).strip()

    if not clean_table or not row_index or not db_channels:
        raise RuntimeError("Incomplete custom_table sensor configuration")

    ident_oid: Optional[str] = None
    if eff_id_col and eff_id_col != "table_index":
        ident_oid = resolve_column_oid(clean_table, eff_id_col)

    ch_oids: list[tuple[dict[str, Any], str]] = []
    for ch in db_channels[:10]:
        col_oid = resolve_column_oid(clean_table, str(ch.get("column_oid") or ""))
        ch_oids.append((ch, col_oid))

    async def _fetch_row_oids(target_idx: str) -> tuple[dict[str, Any], Optional[str]]:
        oid_list = [OID_SYS_UPTIME] + [f"{c_oid}.{target_idx}" for _, c_oid in ch_oids]
        target_ident_oid = f"{ident_oid}.{target_idx}" if ident_oid else None
        if target_ident_oid and eff_match:
            oid_list.append(target_ident_oid)
        res = await snmp_get(ip, cfg, oid_list)
        return res, target_ident_oid

    res, target_ident_oid = await _fetch_row_oids(row_index)
    shifted_row_index: Optional[str] = None

    missing_cell = any(res.get(f"{c_oid}.{row_index}") is None for _, c_oid in ch_oids)
    ident_mismatch = False
    if target_ident_oid and eff_match:
        live_ident = res.get(target_ident_oid)
        if live_ident is None or str(live_ident).strip() != eff_match:
            ident_mismatch = True

    if missing_cell or ident_mismatch:
        if ident_oid and eff_match:
            walk_rows = await snmp_walk(ip, cfg, ident_oid, max_rows=1000)
            pref = ident_oid + "."
            found_idx: Optional[str] = None
            for oid_str, val in walk_rows:
                if oid_str.startswith(pref) and str(val).strip() == eff_match:
                    found_idx = oid_str[len(pref) :]
                    break
            if not found_idx:
                raise RuntimeError(
                    f"Row not found for identifier '{eff_match}' in column {eff_id_col}"
                )
            if found_idx != row_index:
                row_index = found_idx
                shifted_row_index = found_idx
                reset_sensor_baseline(sensor_id)
            res, _ = await _fetch_row_oids(row_index)
            if any(res.get(f"{c_oid}.{row_index}") is None for _, c_oid in ch_oids):
                raise RuntimeError(
                    f"Row not found for identifier '{eff_match}' in column {eff_id_col}"
                )
        else:
            raise RuntimeError(
                f"Table row index '{row_index}' not found (identifier: '{eff_match or row_index}')"
            )

    uptime_raw = res.get(OID_SYS_UPTIME)
    uptime_ticks = int(uptime_raw) if isinstance(uptime_raw, (int, float)) else None
    now_mono = time.monotonic()

    severity_rank = {"up": 0, "warning": 1, "down": 2}
    overall_status = "up"
    trigger_reasons: list[str] = []

    channel_summaries: list[dict[str, Any]] = []
    channel_updates: list[dict[str, Any]] = []
    log_channels: dict[str, Optional[float]] = {}
    numeric_values: list[Optional[float]] = []

    for ch, c_oid in ch_oids:
        ch_id = ch.get("id")
        key = str(ch.get("key") or (f"ch_{ch_id}" if ch_id is not None else ch.get("channel_order", 1)))
        cname = str(ch.get("name") or key)
        value_type = str(ch.get("value_type") or "abs_float")
        unit = str(ch.get("unit") or "Count")
        custom_unit = str(ch.get("custom_unit") or "")

        lookup_map: list[dict[str, Any]] = []
        raw_lookup = ch.get("lookup_map_json")
        if isinstance(raw_lookup, str) and raw_lookup.strip():
            try:
                parsed_lm = json.loads(raw_lookup)
                if isinstance(parsed_lm, list):
                    lookup_map = parsed_lm
            except Exception:
                lookup_map = []
        elif isinstance(ch.get("lookup_map"), list):
            lookup_map = list(ch["lookup_map"])

        raw_val = res.get(f"{c_oid}.{row_index}")
        raw_str = str(raw_val).strip() if raw_val is not None else ""
        ch_status = "up"
        computed: Optional[float] = None
        display_value = ""
        reason_part: Optional[str] = None

        if unit == "Lookup":
            matched_entry = None
            for entry in lookup_map:
                if not isinstance(entry, dict):
                    continue
                v_cand = entry.get("value")
                if v_cand is None:
                    v_cand = entry.get("raw_value")
                e_val = str(v_cand if v_cand is not None else "").strip()
                if e_val == raw_str:
                    matched_entry = entry
                    break
            if matched_entry is None and _is_numeric_str(raw_val):
                int_str = str(int(float(raw_str)))
                for entry in lookup_map:
                    if not isinstance(entry, dict):
                        continue
                    v_cand = entry.get("value")
                    if v_cand is None:
                        v_cand = entry.get("raw_value")
                    e_val = str(v_cand if v_cand is not None else "").strip()
                    if e_val == int_str:
                        matched_entry = entry
                        break
            if matched_entry is not None:
                display_value = str(matched_entry.get("label") or raw_str)
                st = str(matched_entry.get("status") or "up").lower()
                ch_status = st if st in ("up", "warning", "down") else "up"
                if ch_status in ("warning", "down"):
                    reason_part = f"{cname}: {display_value}"
            else:
                display_value = raw_str
            if _is_numeric_str(raw_val):
                computed = round(float(raw_str), 3)
            else:
                computed = 1.0 if ch_status == "up" else 0.0
        else:
            try:
                computed, raw_str = _parse_prtg_value(
                    raw_val,
                    value_type,
                    unit,
                    sensor_id,
                    key,
                    now_mono,
                    uptime_ticks,
                    ch.get("last_raw_value"),
                )
            except (TypeError, ValueError) as exc:
                raise RuntimeError(f"Channel '{cname}' returned non-numeric value: {raw_str}") from exc

            display_value = format_prtg_display_value(computed, unit, custom_unit)

            if computed is not None:
                ue = _safe_float(ch.get("upper_error"))
                le = _safe_float(ch.get("lower_error"))
                uw = _safe_float(ch.get("upper_warning"))
                lw = _safe_float(ch.get("lower_warning"))

                if ue is not None and computed >= ue:
                    ch_status = "down"
                    reason_part = f"{cname}: {display_value} (>= Error {ue})"
                elif le is not None and computed <= le:
                    ch_status = "down"
                    reason_part = f"{cname}: {display_value} (<= Error {le})"
                elif uw is not None and computed >= uw:
                    ch_status = "warning"
                    reason_part = f"{cname}: {display_value} (>= Warn {uw})"
                elif lw is not None and computed <= lw:
                    ch_status = "warning"
                    reason_part = f"{cname}: {display_value} (<= Warn {lw})"

        if severity_rank[ch_status] > severity_rank[overall_status]:
            overall_status = ch_status
        if reason_part:
            trigger_reasons.append(reason_part)

        log_channels[key] = computed
        numeric_values.append(computed)
        channel_summaries.append(
            {
                "channel_id": ch_id,
                "key": key,
                "name": cname,
                "value": computed,
                "display_value": display_value,
                "raw_value": raw_str,
                "unit": unit,
                "custom_unit": custom_unit,
                "unit_display": prtg_unit_display(unit, custom_unit),
                "value_type": value_type,
                "status": ch_status,
            }
        )
        if ch_id is not None:
            channel_updates.append(
                {
                    "channel_id": int(ch_id),
                    "last_raw_value": raw_str,
                    "last_value": computed,
                    "last_display_value": display_value,
                    "last_status": ch_status,
                }
            )

    v1 = numeric_values[0] if len(numeric_values) > 0 else None
    v2 = numeric_values[1] if len(numeric_values) > 1 else None
    v3 = numeric_values[2] if len(numeric_values) > 2 else None

    trigger_reason = "; ".join(trigger_reasons) if trigger_reasons else None
    summary_text = trigger_reason or " · ".join(
        f"{c['name']}: {c['display_value']}" for c in channel_summaries[:3]
    )
    last_val_dict = {
        "row_index": row_index,
        "row_identifier": eff_match or row_index,
        "channels": channel_summaries,
        "trigger_reason": trigger_reason,
    }
    log_meta_dict = {
        "row_index": row_index,
        "channels": log_channels,
    }
    return (
        overall_status,
        v1,
        v2,
        v3,
        last_val_dict,
        log_meta_dict,
        summary_text,
        shifted_row_index,
        channel_updates,
    )


async def _poll_custom_table(
    ip: str,
    cfg: dict[str, Any],
    sensor_id: int,
    config: dict[str, Any],
) -> tuple[
    str,
    Optional[float],
    Optional[float],
    Optional[float],
    dict[str, Any],
    dict[str, Any],
    str,
    Optional[dict[str, Any]],
]:
    table_oid = str(config.get("table_oid") or "").strip().strip(".")
    ident_col = str(config.get("identification_column") or "").strip()
    row_index = str(config.get("row_index") or "").strip()
    row_identifier = str(config.get("row_identifier") or "").strip()
    index_mode = str(config.get("index_mode") or "static").strip().lower()
    channels = list(config.get("channels") or [])[:10]

    if not table_oid or not row_index or not channels:
        raise RuntimeError("Incomplete custom_table sensor configuration")

    ident_oid = resolve_column_oid(table_oid, ident_col) if ident_col else None
    ch_oids: list[tuple[dict[str, Any], str]] = []
    for ch in channels:
        col_oid = resolve_column_oid(table_oid, str(ch.get("column_oid") or ""))
        ch_oids.append((ch, col_oid))

    async def _fetch_row_oids(target_idx: str) -> tuple[dict[str, Any], Optional[str]]:
        oid_list = [OID_SYS_UPTIME] + [f"{c_oid}.{target_idx}" for _, c_oid in ch_oids]
        target_ident_oid = f"{ident_oid}.{target_idx}" if ident_oid else None
        if index_mode == "auto_match" and target_ident_oid:
            oid_list.append(target_ident_oid)
        res = await snmp_get(ip, cfg, oid_list)
        return res, target_ident_oid

    res, target_ident_oid = await _fetch_row_oids(row_index)
    updated_config: Optional[dict[str, Any]] = None

    missing_cell = any(res.get(f"{c_oid}.{row_index}") is None for _, c_oid in ch_oids)
    ident_mismatch = False
    if index_mode == "auto_match" and target_ident_oid and row_identifier:
        live_ident = res.get(target_ident_oid)
        if live_ident is None or str(live_ident).strip() != row_identifier:
            ident_mismatch = True

    if missing_cell or ident_mismatch:
        if index_mode == "auto_match" and ident_oid and row_identifier:
            walk_rows = await snmp_walk(ip, cfg, ident_oid, max_rows=500)
            pref = ident_oid + "."
            found_idx: Optional[str] = None
            for oid_str, val in walk_rows:
                if oid_str.startswith(pref) and str(val).strip() == row_identifier:
                    found_idx = oid_str[len(pref) :]
                    break
            if not found_idx:
                raise RuntimeError(
                    f"Table row not found for identifier '{row_identifier}' (last index: {row_index})"
                )
            if found_idx != row_index:
                row_index = found_idx
                updated_config = {**config, "row_index": found_idx}
                reset_sensor_baseline(sensor_id)
            res, _ = await _fetch_row_oids(row_index)
            if any(res.get(f"{c_oid}.{row_index}") is None for _, c_oid in ch_oids):
                raise RuntimeError(
                    f"Table row not found for identifier '{row_identifier}' (last index: {row_index})"
                )
        else:
            raise RuntimeError(
                f"Table row index '{row_index}' not found (identifier: '{row_identifier or row_index}')"
            )

    uptime_raw = res.get(OID_SYS_UPTIME)
    uptime_ticks = int(uptime_raw) if isinstance(uptime_raw, (int, float)) else None
    now_mono = time.monotonic()

    severity_rank = {"up": 0, "warning": 1, "down": 2}
    overall_status = "up"
    trigger_reasons: list[str] = []

    channel_summaries: list[dict[str, Any]] = []
    log_channels: dict[str, Optional[float]] = {}
    log_statuses: dict[str, str] = {}
    numeric_values: list[Optional[float]] = []

    for ch, c_oid in ch_oids:
        key = str(ch.get("key") or "")
        cname = str(ch.get("name") or key)
        mode = str(ch.get("mode") or "gauge").lower()
        unit = str(ch.get("unit") or "").strip()
        mult = float(ch.get("multiplier") if ch.get("multiplier") is not None else 1.0)
        div = float(ch.get("divider") if ch.get("divider") is not None else 1.0)
        if div == 0:
            div = 1.0

        raw_val = res.get(f"{c_oid}.{row_index}")
        raw_str = str(raw_val).strip() if raw_val is not None else ""
        ch_status = "up"
        computed: Optional[float] = None
        reason_part: Optional[str] = None
        unit_suffix = f" {unit}" if unit else ""

        if mode == "status":
            ok_vals = [str(x).strip() for x in (ch.get("expected_ok_values") or []) if str(x).strip() != ""]
            warn_vals = [str(x).strip() for x in (ch.get("warning_values") or []) if str(x).strip() != ""]
            if ok_vals and raw_str in ok_vals:
                ch_status = "up"
            elif warn_vals and raw_str in warn_vals:
                ch_status = "warning"
                reason_part = f"{cname}: {raw_str} (warning)"
            elif ok_vals:
                ch_status = "down"
                reason_part = f"{cname}: {raw_str} (expected: {', '.join(ok_vals)})"
            if _is_numeric_str(raw_val):
                computed = round(float(raw_str), 3)
            else:
                computed = 1.0 if ch_status == "up" else 0.0
        else:
            try:
                num_raw = float(raw_str)
            except (TypeError, ValueError) as exc:
                raise RuntimeError(f"Channel '{cname}' returned non-numeric value: {raw_str}") from exc

            if mode == "counter":
                b_key = (sensor_id, key)
                prev = _CUSTOM_TABLE_BASELINES.get(b_key)
                _CUSTOM_TABLE_BASELINES[b_key] = (num_raw, now_mono, uptime_ticks)
                rate = 0.0
                if prev is not None:
                    prev_raw, prev_ts, prev_uptime = prev
                    rate = _compute_counter_rate(num_raw, prev_raw, now_mono - prev_ts, uptime_ticks, prev_uptime)
                computed = round((rate * mult) / div, 3)
            else:
                computed = round((num_raw * mult) / div, 3)

            crit_high = _safe_float(ch.get("crit_high"))
            crit_low = _safe_float(ch.get("crit_low"))
            warn_high = _safe_float(ch.get("warn_high"))
            warn_low = _safe_float(ch.get("warn_low"))

            if crit_high is not None and computed >= crit_high:
                ch_status = "down"
                reason_part = f"{cname}: {computed}{unit_suffix} (>= Crit {crit_high}{unit_suffix})"
            elif crit_low is not None and computed <= crit_low:
                ch_status = "down"
                reason_part = f"{cname}: {computed}{unit_suffix} (<= Crit {crit_low}{unit_suffix})"
            elif warn_high is not None and computed >= warn_high:
                ch_status = "warning"
                reason_part = f"{cname}: {computed}{unit_suffix} (>= Warn {warn_high}{unit_suffix})"
            elif warn_low is not None and computed <= warn_low:
                ch_status = "warning"
                reason_part = f"{cname}: {computed}{unit_suffix} (<= Warn {warn_low}{unit_suffix})"

        if severity_rank[ch_status] > severity_rank[overall_status]:
            overall_status = ch_status
        if reason_part:
            trigger_reasons.append(reason_part)

        log_channels[key] = computed
        log_statuses[key] = ch_status
        numeric_values.append(computed)
        channel_summaries.append(
            {
                "key": key,
                "name": cname,
                "value": computed,
                "raw_value": raw_str,
                "unit": unit,
                "mode": mode,
                "status": ch_status,
            }
        )

    v1 = numeric_values[0] if len(numeric_values) > 0 else None
    v2 = numeric_values[1] if len(numeric_values) > 1 else None
    v3 = numeric_values[2] if len(numeric_values) > 2 else None

    trigger_reason = "; ".join(trigger_reasons) if trigger_reasons else None
    summary_text = trigger_reason or " · ".join(
        f"{c['name']}: {c['value']}{(' ' + c['unit']) if c['unit'] else ''}"
        for c in channel_summaries[:3]
    )
    last_val_dict = {
        "row_index": row_index,
        "row_identifier": row_identifier or row_index,
        "channels": channel_summaries,
        "trigger_reason": trigger_reason,
    }
    log_meta_dict = {
        "channels": log_channels,
        "channel_statuses": log_statuses,
    }
    return (
        overall_status,
        v1,
        v2,
        v3,
        last_val_dict,
        log_meta_dict,
        summary_text,
        updated_config,
    )


async def close_ongoing_snmp_incidents_on_pause(
    conn: aiosqlite.Connection,
    *,
    device_id: Optional[int] = None,
    sensor_id: Optional[int] = None,
) -> None:
    """Close ongoing SNMP incidents when a sensor or parent device is paused (caller holds lock)."""
    if sensor_id is not None:
        cur = await conn.execute(
            "SELECT id, started_at, notes FROM incidents WHERE sensor_id = ? AND status = 'ongoing'",
            (sensor_id,),
        )
    elif device_id is not None:
        cur = await conn.execute(
            """
            SELECT id, started_at, notes
            FROM incidents
            WHERE device_id = ? AND sensor_id IS NOT NULL AND status = 'ongoing'
            """,
            (device_id,),
        )
    else:
        return

    rows = await cur.fetchall()
    if not rows:
        return

    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    for row in rows:
        inc_id = int(row["id"])
        started_dt = _parse_iso_utc(row["started_at"])
        dur = max(0, int((now_utc - started_dt).total_seconds())) if started_dt else 0
        existing_notes = str(row["notes"] or "").strip()
        new_notes = (
            f"{existing_notes}\nAuto-closed: monitoring paused"
            if existing_notes
            else "Auto-closed: monitoring paused"
        )
        await conn.execute(
            """
            UPDATE incidents
            SET status = 'resolved', resolved_at = ?, duration_sec = ?, notes = ?, updated_at = ?
            WHERE id = ?
            """,
            (now_iso, dur, new_notes, now_iso, inc_id),
        )
    await conn.commit()
    hub.broadcast("incident_update", {"action": "resolved", "device_id": device_id, "sensor_id": sensor_id})


async def _evaluate_snmp_alerts_and_incident(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    sensor_id: int,
    sensor_name: str,
    sensor_type: str,
    device_id: int,
    device_name: str,
    ip_address: str,
    group_id: int,
    new_status: str,
    summary_text: str,
    checked_at_utc: datetime,
) -> None:
    now_iso = checked_at_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    message_to_send: Optional[str] = None
    bot_token = ""
    targets_to_send: list[tuple[str, Optional[int]]] = []
    sse_inc_payload: Optional[dict[str, Any]] = None

    async with lock:
        tg_cfg = await load_telegram_settings_row(conn)
        flap_threshold = max(1, int(tg_cfg.get("flap_threshold", 3) or 3))
        cooldown_min = int(tg_cfg.get("cooldown_minutes", 5) or 0)

        # Resolve group hierarchy & Telegram routes
        cur_g = await conn.execute("SELECT id, name, parent_id FROM groups")
        g_rows = await cur_g.fetchall()
        by_id = {
            int(r["id"]): (
                str(r["name"]),
                int(r["parent_id"]) if r["parent_id"] is not None else None,
            )
            for r in g_rows
        }
        parent_map = {gid: pid for gid, (_, pid) in by_id.items()}
        ancestor_ids = _get_ancestor_group_ids(group_id, parent_map)

        segs: list[str] = []
        seen_p: set[int] = set()
        c: Optional[int] = group_id
        while c is not None and c not in seen_p and c in by_id:
            seen_p.add(c)
            n, p = by_id[c]
            segs.append(n)
            c = p
        segs.reverse()
        group_path = " / ".join(segs) if segs else "root"

        cur_st = await conn.execute(
            """
            SELECT alerted_status, consecutive_failures, first_failure_at, down_since, last_alert_at
            FROM snmp_alert_states
            WHERE sensor_id = ?
            """,
            (sensor_id,),
        )
        st_row = await cur_st.fetchone()
        alerted_status = str(st_row["alerted_status"] or "up") if st_row else "up"
        consec_fail = int(st_row["consecutive_failures"] or 0) if st_row else 0
        first_fail_at = st_row["first_failure_at"] if st_row else None
        down_since_str = st_row["down_since"] if st_row else None
        last_alert_str = st_row["last_alert_at"] if st_row else None

        cur_inc = await conn.execute(
            "SELECT id, started_at FROM incidents WHERE sensor_id = ? AND status = 'ongoing' ORDER BY id DESC LIMIT 1",
            (sensor_id,),
        )
        ongoing_inc = await cur_inc.fetchone()

        app_cfg = await load_settings_row(conn)
        tz_name = app_cfg["timezone"]
        time_format = app_cfg["time_format"]
        is_quiet = bool(tg_cfg["quiet_hours_enabled"]) and is_within_quiet_hours(
            checked_at_utc, tz_name, tg_cfg["quiet_start"], tg_cfg["quiet_end"]
        )

        def _cooldown_ok() -> bool:
            if cooldown_min <= 0 or not last_alert_str:
                return True
            last_dt = _parse_iso_utc(last_alert_str)
            if not last_dt:
                return True
            return (checked_at_utc - last_dt).total_seconds() >= cooldown_min * 60

        formatted_time = format_telegram_timestamp(checked_at_utc, tz_name, time_format)
        include_ip = bool(tg_cfg.get("include_ip"))

        if new_status == "down":
            consec_fail += 1
            if consec_fail == 1 or not first_fail_at:
                first_fail_at = now_iso

            if consec_fail >= flap_threshold:
                if ongoing_inc is None:
                    cur_ins = await conn.execute(
                        """
                        INSERT INTO incidents (
                            device_id, device_name, ip_address, group_id, group_path,
                            started_at, resolved_at, duration_sec, status,
                            sensor_id, sensor_name, sensor_type
                        )
                        VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'ongoing', ?, ?, ?)
                        """,
                        (
                            device_id,
                            device_name,
                            ip_address,
                            group_id,
                            group_path,
                            first_fail_at,
                            sensor_id,
                            sensor_name,
                            sensor_type,
                        ),
                    )
                    sse_inc_payload = {
                        "action": "opened",
                        "incident_id": int(cur_ins.lastrowid),
                        "device_id": device_id,
                        "sensor_id": sensor_id,
                    }

                if alerted_status != "down" and not is_quiet and _cooldown_ok():
                    alerted_status = "down"
                    down_since_str = first_fail_at
                    last_alert_str = now_iso
                    lines = [
                        "🔴 <b>SNMP SENSOR DOWN</b>",
                        "",
                        f"<b>Device:</b> {html.escape(device_name)}",
                        f"<b>Sensor:</b> {html.escape(sensor_name)} ({html.escape(sensor_type)})",
                        f"<b>Group:</b> {html.escape(group_path)}",
                    ]
                    if include_ip and ip_address:
                        lines.append(f"<b>IP Address:</b> <code>{html.escape(ip_address)}</code>")
                    lines.extend(
                        [
                            f"<b>Detail:</b> {html.escape(summary_text)}",
                            f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
                        ]
                    )
                    message_to_send = "\n".join(lines)
                elif alerted_status != "down":
                    alerted_status = "down"
                    down_since_str = first_fail_at

        elif new_status == "warning":
            consec_fail = 0
            first_fail_at = None
            if alerted_status == "up" and not is_quiet and _cooldown_ok():
                alerted_status = "warning"
                last_alert_str = now_iso
                lines = [
                    "🟡 <b>SNMP SENSOR WARNING</b>",
                    "",
                    f"<b>Device:</b> {html.escape(device_name)}",
                    f"<b>Sensor:</b> {html.escape(sensor_name)} ({html.escape(sensor_type)})",
                    f"<b>Group:</b> {html.escape(group_path)}",
                ]
                if include_ip and ip_address:
                    lines.append(f"<b>IP Address:</b> <code>{html.escape(ip_address)}</code>")
                lines.extend(
                    [
                        f"<b>Detail:</b> {html.escape(summary_text)}",
                        f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
                    ]
                )
                message_to_send = "\n".join(lines)

        elif new_status == "up":
            was_down = alerted_status == "down"
            consec_fail = 0
            first_fail_at = None

            if ongoing_inc is not None:
                inc_id = int(ongoing_inc["id"])
                started_dt = _parse_iso_utc(ongoing_inc["started_at"])
                dur = max(0, int((checked_at_utc - started_dt).total_seconds())) if started_dt else 0
                await conn.execute(
                    """
                    UPDATE incidents
                    SET status = 'resolved', resolved_at = ?, duration_sec = ?
                    WHERE id = ?
                    """,
                    (now_iso, dur, inc_id),
                )
                sse_inc_payload = {
                    "action": "resolved",
                    "incident_id": inc_id,
                    "device_id": device_id,
                    "sensor_id": sensor_id,
                }

            if was_down and not is_quiet:
                down_dt = _parse_iso_utc(down_since_str)
                dur_str = (
                    format_downtime_duration((checked_at_utc - down_dt).total_seconds())
                    if down_dt
                    else "N/A"
                )
                lines = [
                    "🟢 <b>SNMP SENSOR RECOVERED</b>",
                    "",
                    f"<b>Device:</b> {html.escape(device_name)}",
                    f"<b>Sensor:</b> {html.escape(sensor_name)} ({html.escape(sensor_type)})",
                    f"<b>Group:</b> {html.escape(group_path)}",
                ]
                if include_ip and ip_address:
                    lines.append(f"<b>IP Address:</b> <code>{html.escape(ip_address)}</code>")
                lines.extend(
                    [
                        f"<b>Current:</b> {html.escape(summary_text)}",
                        f"<b>Downtime Duration:</b> {html.escape(dur_str)}",
                        f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
                    ]
                )
                message_to_send = "\n".join(lines)
                last_alert_str = now_iso

            alerted_status = "up"
            down_since_str = None

        await conn.execute(
            """
            INSERT INTO snmp_alert_states (
                sensor_id, alerted_status, consecutive_failures, first_failure_at, down_since, last_alert_at
            )
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(sensor_id) DO UPDATE SET
                alerted_status = excluded.alerted_status,
                consecutive_failures = excluded.consecutive_failures,
                first_failure_at = excluded.first_failure_at,
                down_since = excluded.down_since,
                last_alert_at = excluded.last_alert_at
            """,
            (sensor_id, alerted_status, consec_fail, first_fail_at, down_since_str, last_alert_str),
        )
        await conn.commit()

        if message_to_send and tg_cfg["enabled"] and tg_cfg["bot_token"]:
            bot_token = tg_cfg["bot_token"]
            cur_routes = await conn.execute(
                "SELECT chat_id, thread_id, group_scope, group_ids FROM telegram_routes WHERE is_active = 1 ORDER BY id ASC"
            )
            seen_targets: set[tuple[str, Optional[int]]] = set()
            for rr in await cur_routes.fetchall():
                scope = str(rr["group_scope"] or "selected").strip().lower()
                matched = scope == "all"
                if not matched:
                    try:
                        raw_ids = json.loads(str(rr["group_ids"] or "[]"))
                        route_gids = {
                            int(x) for x in raw_ids if isinstance(x, (int, str)) and str(x).isdigit()
                        }
                    except Exception:
                        route_gids = set()
                    matched = bool(ancestor_ids & route_gids)
                if not matched:
                    continue
                cid = str(rr["chat_id"] or "").strip()
                if not cid:
                    continue
                tid = int(rr["thread_id"]) if rr["thread_id"] is not None else None
                key = (cid, tid)
                if key not in seen_targets:
                    seen_targets.add(key)
                    targets_to_send.append(key)

    if sse_inc_payload is not None:
        hub.broadcast("incident_update", sse_inc_payload)

    if message_to_send and bot_token and targets_to_send:
        for cid, tid in targets_to_send:
            ok, err = await send_telegram_message(
                bot_token=bot_token,
                chat_id=cid,
                html_text=message_to_send,
                thread_id=tid,
            )
            if not ok:
                logger.warning("SNMP Telegram alert failed for chat %s: %s", cid, err)

    if new_status in ("down", "warning") and new_status != alerted_status:
        await dispatch_notification(
            conn,
            lock,
            event_type="SNMP_ALERT",
            target_key=f"snmp:{sensor_id}",
            target_name=f"{device_name} / {sensor_name}",
            group_name=group_path.split("/")[-1].strip() if group_path else "",
            context=build_notification_context(
                event_type="SNMP_ALERT",
                device_name=device_name,
                ip_address=ip_address,
                group_name=group_path,
                status=new_status.upper(),
                sensor_name=sensor_name,
                metric_value=summary_text,
                outage_cause=summary_text,
                device_url=f"/devices/{device_id}/snmp",
            ),
        )
        if new_status == "down":
            await create_in_app_notification(
                conn,
                lock,
                category="DOWN",
                source_type="snmp",
                target_id=sensor_id,
                title=f"{device_name} · {sensor_name}",
                message=summary_text or "SNMP sensor down",
                group_name=group_path.split("/")[-1].strip() if group_path else "Default",
                target_url=f"/devices/{device_id}/snmp",
            )
    elif new_status == "up" and alerted_status in ("down", "warning"):
        await dispatch_notification(
            conn,
            lock,
            event_type="RECOVERED",
            target_key=f"snmp:{sensor_id}",
            target_name=f"{device_name} / {sensor_name}",
            group_name=group_path.split("/")[-1].strip() if group_path else "",
            context=build_notification_context(
                event_type="RECOVERED",
                device_name=device_name,
                ip_address=ip_address,
                group_name=group_path,
                status="UP",
                sensor_name=sensor_name,
                metric_value=summary_text,
                outage_cause="",
                device_url=f"/devices/{device_id}/snmp",
            ),
        )
        if alerted_status == "down":
            await create_in_app_notification(
                conn,
                lock,
                category="RECOVERED",
                source_type="snmp",
                target_id=sensor_id,
                title=f"{device_name} · {sensor_name}",
                message=f"SNMP recovered: {summary_text}",
                group_name=group_path.split("/")[-1].strip() if group_path else "Default",
                target_url=f"/devices/{device_id}/snmp",
            )


async def poll_single_sensor(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    sensor_row: dict[str, Any],
    pre_resolved_cfg: Optional[dict[str, Any]] = None,
    has_pre_resolved_cfg: bool = False,
) -> dict[str, Any]:
    sensor_id = int(sensor_row["id"])
    device_id = int(sensor_row["device_id"])
    sensor_name = str(sensor_row["name"])
    sensor_type = str(sensor_row["sensor_type"])
    ip_address = str(sensor_row["ip_address"])
    device_name = str(sensor_row["device_name"])
    group_id = int(sensor_row["group_id"])

    try:
        config = json.loads(str(sensor_row["config_json"] or "{}"))
    except Exception:
        config = {}
    try:
        thresholds = json.loads(str(sensor_row["thresholds_json"] or "{}"))
    except Exception:
        thresholds = {}

    if has_pre_resolved_cfg:
        cfg = pre_resolved_cfg
    else:
        async with lock:
            cfg, _source, _source_name = await resolve_snmp_credentials(device_id, conn)

    db_table_channels: list[dict[str, Any]] = []
    table_oid_col = str(sensor_row.get("table_oid") or "").strip()
    id_col_oid_col = str(sensor_row.get("id_column_oid") or "table_index").strip()
    id_match_col = str(sensor_row.get("id_match_value") or "").strip()
    cur_row_idx_col = str(sensor_row.get("current_row_index") or "").strip()

    if sensor_type == "custom_table":
        async with lock:
            cur_ch = await conn.execute(
                """
                SELECT id, channel_order, name, column_oid, value_type, unit, custom_unit,
                       lookup_map_json, upper_warning, upper_error, lower_warning, lower_error,
                       last_raw_value
                FROM snmp_sensor_channels
                WHERE sensor_id = ?
                ORDER BY channel_order ASC, id ASC
                """,
                (sensor_id,),
            )
            db_table_channels = [dict(r) for r in await cur_ch.fetchall()]

    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    status = "down"
    v1: Optional[float] = None
    v2: Optional[float] = None
    v3: Optional[float] = None
    val_dict: dict[str, Any] = {}
    log_meta_dict: Optional[dict[str, Any]] = None
    updated_config: Optional[dict[str, Any]] = None
    shifted_row_index: Optional[str] = None
    channel_updates: list[dict[str, Any]] = []
    err_msg: Optional[str] = None
    summary_text = "SNMP credentials not configured"

    if cfg is None:
        err_msg = "SNMP credentials not configured"
        summary_text = err_msg
    else:
        try:
            if sensor_type == "traffic":
                status, v1, v2, v3, val_dict, summary_text = await _poll_traffic(
                    ip_address, cfg, sensor_id, config, thresholds
                )
            elif sensor_type == "system_health":
                status, v1, v2, v3, val_dict, summary_text = await _poll_system_health(
                    ip_address, cfg, config, thresholds
                )
            elif sensor_type == "custom_oid":
                status, v1, v2, v3, val_dict, summary_text = await _poll_custom_oid(
                    ip_address, cfg, sensor_id, config, thresholds
                )
            elif sensor_type == "custom_table":
                if db_table_channels:
                    (
                        status,
                        v1,
                        v2,
                        v3,
                        val_dict,
                        log_meta_dict,
                        summary_text,
                        shifted_row_index,
                        channel_updates,
                    ) = await resolve_and_poll_custom_table_sensor(
                        ip_address,
                        cfg,
                        sensor_id,
                        table_oid_col,
                        id_col_oid_col,
                        id_match_col,
                        cur_row_idx_col,
                        db_table_channels,
                        config,
                    )
                else:
                    (
                        status,
                        v1,
                        v2,
                        v3,
                        val_dict,
                        log_meta_dict,
                        summary_text,
                        updated_config,
                    ) = await _poll_custom_table(ip_address, cfg, sensor_id, config)
                if status in ("down", "warning") and val_dict.get("trigger_reason"):
                    err_msg = str(val_dict["trigger_reason"])
            else:
                raise RuntimeError(f"Unsupported sensor_type: {sensor_type}")
        except Exception as exc:
            status = "down"
            err_msg = sanitize_snmp_error(str(exc), cfg)
            summary_text = err_msg

    val_json = json.dumps(val_dict) if val_dict else None
    log_meta_json = json.dumps(log_meta_dict) if log_meta_dict is not None else val_json

    async with lock:
        if updated_config is not None:
            await conn.execute(
                """
                UPDATE snmp_sensors
                SET config_json = ?, current_row_index = ?, last_status = ?, last_value_json = ?, last_error = ?, last_polled_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    json.dumps(updated_config),
                    str(updated_config.get("row_index") or ""),
                    status,
                    val_json,
                    err_msg,
                    now_iso,
                    now_iso,
                    sensor_id,
                ),
            )
        elif shifted_row_index is not None:
            await conn.execute(
                """
                UPDATE snmp_sensors
                SET current_row_index = ?, last_status = ?, last_value_json = ?, last_error = ?, last_polled_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (shifted_row_index, status, val_json, err_msg, now_iso, now_iso, sensor_id),
            )
        else:
            await conn.execute(
                """
                UPDATE snmp_sensors
                SET last_status = ?, last_value_json = ?, last_error = ?, last_polled_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (status, val_json, err_msg, now_iso, now_iso, sensor_id),
            )

        for cu in channel_updates:
            await conn.execute(
                """
                UPDATE snmp_sensor_channels
                SET last_raw_value = ?, last_value = ?, last_display_value = ?, last_status = ?, last_polled_at = ?
                WHERE id = ?
                """,
                (
                    cu["last_raw_value"],
                    cu["last_value"],
                    cu["last_display_value"],
                    cu["last_status"],
                    now_iso,
                    cu["channel_id"],
                ),
            )
            await conn.execute(
                """
                INSERT INTO snmp_channel_logs (sensor_id, channel_id, value_num, display_value, status, polled_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    sensor_id,
                    cu["channel_id"],
                    cu["last_value"],
                    cu["last_display_value"],
                    cu["last_status"],
                    now_iso,
                ),
            )

        await conn.execute(
            """
            INSERT INTO snmp_logs (sensor_id, device_id, timestamp, status, value_1, value_2, value_3, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (sensor_id, device_id, now_iso, status, v1, v2, v3, log_meta_json),
        )
        await conn.commit()

    await _evaluate_snmp_alerts_and_incident(
        conn,
        lock,
        sensor_id=sensor_id,
        sensor_name=sensor_name,
        sensor_type=sensor_type,
        device_id=device_id,
        device_name=device_name,
        ip_address=ip_address,
        group_id=group_id,
        new_status=status,
        summary_text=summary_text,
        checked_at_utc=now_utc,
    )

    sse_data = {
        "device_id": device_id,
        "sensor_id": sensor_id,
        "last_status": status,
        "last_value": val_dict,
        "last_error": err_msg,
        "last_polled_at": now_iso,
    }
    hub.broadcast("snmp_update", sse_data)
    return sse_data


DEVICE_POLL_CYCLE_TIMEOUT = 30.0
_PER_DEVICE_POLL_CONCURRENCY = 4


async def _poll_device_sensors_batch(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
    sensor_rows: list[dict[str, Any]],
    cfg: Optional[dict[str, Any]],
) -> None:
    dev_sem = asyncio.Semaphore(_PER_DEVICE_POLL_CONCURRENCY)

    async def _run_one(row: dict[str, Any]) -> None:
        async with dev_sem:
            await poll_single_sensor(
                conn,
                lock,
                row,
                pre_resolved_cfg=cfg,
                has_pre_resolved_cfg=True,
            )

    try:
        await asyncio.wait_for(
            asyncio.gather(*(_run_one(r) for r in sensor_rows), return_exceptions=True),
            timeout=DEVICE_POLL_CYCLE_TIMEOUT,
        )
    except asyncio.TimeoutError:
        logger.warning(
            "[snmp-worker] device #%s polling batch timed out after %.0fs (%s sensors)",
            device_id,
            DEVICE_POLL_CYCLE_TIMEOUT,
            len(sensor_rows),
        )


async def snmp_polling_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    """Independent SNMP polling scheduler running every 5 seconds with per-device isolation."""
    await asyncio.sleep(3)
    while True:
        try:
            async with lock:
                cur = await conn.execute(
                    """
                    SELECT s.id, s.device_id, s.name, s.sensor_type, s.poll_interval_sec,
                           s.config_json, s.thresholds_json, s.last_polled_at,
                           s.table_oid, s.id_column_oid, s.id_match_value, s.current_row_index,
                           d.name AS device_name, d.ip_address, d.group_id
                    FROM snmp_sensors s
                    JOIN devices d ON d.id = s.device_id
                    WHERE s.is_active = 1 AND d.is_active = 1
                    """
                )
                rows = [dict(r) for r in await cur.fetchall()]

                now_utc = datetime.now(timezone.utc)
                due_by_device: dict[int, list[dict[str, Any]]] = {}
                for r in rows:
                    last_polled = _parse_iso_utc(r.get("last_polled_at"))
                    interval = max(10, min(3600, int(r.get("poll_interval_sec") or 60)))
                    if last_polled is None or (now_utc - last_polled).total_seconds() >= interval:
                        did = int(r["device_id"])
                        due_by_device.setdefault(did, []).append(r)

                cfg_by_device: dict[int, Optional[dict[str, Any]]] = {}
                for did in due_by_device:
                    cfg, _src, _src_name = await resolve_snmp_credentials(did, conn)
                    cfg_by_device[did] = cfg

            if due_by_device:
                await asyncio.gather(
                    *(
                        _poll_device_sensors_batch(conn, lock, did, dev_rows, cfg_by_device.get(did))
                        for did, dev_rows in due_by_device.items()
                    ),
                    return_exceptions=True,
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("[snmp-worker] error: %s", exc)

        await asyncio.sleep(5)


PHYSICAL_IF_TYPES = {6, 62, 69, 71, 117, 161}
_DISCOVERY_SEMAPHORE = asyncio.Semaphore(5)


def _norm_port_token(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (value or "").lower())


def _get_chassis_port_aliases(chassis_config: dict[str, Any]) -> list[tuple[str, list[str]]]:
    """Return ordered (port_id, aliases) pairs for a chassis model_id."""
    model_id = str(chassis_config.get("model_id") or chassis_config.get("model") or "").strip()
    ports: list[tuple[str, list[str]]] = []

    if model_id == "mikrotik_hex_rb750gr3":
        for n in range(1, 6):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
    elif model_id == "mikrotik_rb951ui_2hnd":
        for n in range(1, 6):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
        ports.append(("wlan1", ["wlan1", "wlan"]))
    elif model_id == "mikrotik_rb4011igs":
        for n in range(1, 11):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
        ports.append(("sfp-sfpplus1", ["sfp-sfpplus1", "sfpplus1", "sfp1"]))
    elif model_id == "mikrotik_ccr1009":
        ports.append(("combo1", ["combo1", "ether1-combo", "sfp-combo1"]))
        for n in range(1, 8):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
        ports.append(("sfp-sfpplus1", ["sfp-sfpplus1", "sfpplus1", "sfp1"]))
    elif model_id == "mikrotik_ccr1036_12g_4s":
        for n in range(1, 5):
            ports.append((f"sfp{n}", [f"sfp{n}"]))
        for n in range(1, 13):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
    elif model_id == "mikrotik_ccr2004_16g_2s":
        for n in range(1, 17):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
        ports.append(("sfp-sfpplus1", ["sfp-sfpplus1", "sfpplus1"]))
        ports.append(("sfp-sfpplus2", ["sfp-sfpplus2", "sfpplus2"]))
    elif model_id == "mikrotik_crs326_24g_2s":
        for n in range(1, 25):
            ports.append((f"ether{n}", [f"ether{n}", f"eth{n}"]))
        ports.append(("sfp-sfpplus1", ["sfp-sfpplus1", "sfpplus1"]))
        ports.append(("sfp-sfpplus2", ["sfp-sfpplus2", "sfpplus2"]))
    elif model_id == "fortigate_40f":
        ports.extend([("wan", ["wan", "wan1"]), ("a", ["a", "lan", "internal"]), ("1", ["1", "port1"]), ("2", ["2", "port2"]), ("3", ["3", "port3"])])
    elif model_id == "fortigate_60f":
        ports.extend([("wan1", ["wan1"]), ("wan2", ["wan2"]), ("dmz", ["dmz"]), ("a", ["a", "fortilink"]), ("b", ["b", "fortilink"])])
        for n in range(1, 6):
            ports.append((f"internal{n}", [f"internal{n}", f"port{n}"]))
    elif model_id == "fortigate_80f":
        ports.extend([("wan1", ["wan1"]), ("wan2", ["wan2"]), ("a", ["a", "fortilink"]), ("b", ["b", "fortilink"])])
        for n in range(1, 9):
            ports.append((f"internal{n}", [f"internal{n}", f"port{n}"]))
    elif model_id == "fortigate_100f":
        ports.extend([("mgmt", ["mgmt"]), ("ha1", ["ha1"]), ("ha2", ["ha2"]), ("wan1", ["wan1"]), ("wan2", ["wan2"]), ("dmz", ["dmz"])])
        for n in range(1, 13):
            ports.append((f"port{n}", [f"port{n}"]))
        for n in range(13, 17):
            ports.append((f"port{n}", [f"port{n}"]))
        ports.extend([("x1", ["x1", "fortilink1"]), ("x2", ["x2", "fortilink2"])])
    elif model_id == "fortigate_200f":
        ports.extend([("mgmt", ["mgmt"]), ("ha", ["ha"])])
        for n in range(1, 17):
            ports.append((f"port{n}", [f"port{n}"]))
        for n in range(17, 25):
            ports.append((f"port{n}", [f"port{n}"]))
        for n in range(1, 5):
            ports.append((f"x{n}", [f"x{n}"]))
    elif model_id == "cisco_isr4321":
        for n in range(0, 2):
            ports.append((f"gi0/0/{n}", [f"Gi0/0/{n}", f"GigabitEthernet0/0/{n}"]))
    elif model_id == "cisco_isr4331":
        ports.append(("mgmt", ["GigabitEthernet0", "Gi0", "mgmt"]))
        for n in range(0, 3):
            ports.append((f"gi0/0/{n}", [f"Gi0/0/{n}", f"GigabitEthernet0/0/{n}"]))
    elif model_id == "cisco_c2960x_24":
        for n in range(1, 25):
            ports.append((f"gi1/0/{n}", [f"Gi1/0/{n}", f"GigabitEthernet1/0/{n}"]))
        for n in range(1, 5):
            ports.append((f"gi1/0/{24 + n}", [f"Gi1/0/{24 + n}", f"GigabitEthernet1/0/{24 + n}", f"Te1/0/{n}", f"SFP{n}"]))
    elif model_id == "cisco_c9200l_24p_4x":
        for n in range(1, 25):
            ports.append((f"gi1/0/{n}", [f"Gi1/0/{n}", f"GigabitEthernet1/0/{n}"]))
        for n in range(1, 5):
            ports.append((f"te1/1/{n}", [f"Te1/1/{n}", f"TenGigabitEthernet1/1/{n}"]))
    elif model_id == "cisco_c9200l_48p_4x":
        for n in range(1, 49):
            ports.append((f"gi1/0/{n}", [f"Gi1/0/{n}", f"GigabitEthernet1/0/{n}"]))
        for n in range(1, 5):
            ports.append((f"te1/1/{n}", [f"Te1/1/{n}", f"TenGigabitEthernet1/1/{n}"]))
    elif model_id == "huawei_ne8000_m1d":
        ports.append(("meth0/0/0", ["MEth0/0/0", "MEth0", "mgmt"]))
        for n in range(0, 8):
            ports.append((f"ge0/2/{n}", [f"GE0/2/{n}", f"GigabitEthernet0/2/{n}", f"GE0/0/{16 + n}", f"GigabitEthernet0/0/{16 + n}"]))
        for n in range(0, 16):
            ports.append((f"ge0/1/{n}", [f"GE0/1/{n}", f"GigabitEthernet0/1/{n}", f"GE0/0/{n}", f"GigabitEthernet0/0/{n}"]))
        for n in range(0, 4):
            ports.append((f"10ge0/1/{n}", [f"10GE0/1/{n}", f"XGigabitEthernet0/1/{n}", f"10GE0/0/{n}", f"XGigabitEthernet0/0/{n}"]))
    elif model_id == "huawei_ne8000_m4":
        ports.append(("meth0/0/0", ["MEth0/0/0", "MEth0", "mgmt"]))
        for n in range(0, 8):
            ports.append((f"ge0/1/{n}", [f"GE0/1/{n}", f"GigabitEthernet0/1/{n}"]))
        for n in range(0, 8):
            ports.append((f"10ge0/1/{n}", [f"10GE0/1/{n}", f"XGigabitEthernet0/1/{n}"]))
        for n in range(0, 4):
            ports.append((f"25ge0/1/{n}", [f"25GE0/1/{n}", f"25GE0/2/{n}"]))
        for n in range(0, 2):
            ports.append((f"100ge0/1/{n}", [f"100GE0/1/{n}", f"100GE0/2/{n}"]))
    elif model_id == "juniper_mx204":
        ports.append(("fxp0", ["fxp0", "em0", "mgmt"]))
        for n in range(0, 4):
            ports.append((f"et-0/0/{n}", [f"et-0/0/{n}", f"xe-0/0/{n}"]))
        for n in range(0, 8):
            ports.append((f"xe-0/1/{n}", [f"xe-0/1/{n}", f"ge-0/1/{n}"]))
    elif model_id == "juniper_mx104":
        ports.append(("fxp0", ["fxp0", "em0", "mgmt"]))
        slots = chassis_config.get("slot_modules") if isinstance(chassis_config.get("slot_modules"), dict) else {}
        mic_defaults = {
            "mic_0_0": "mic_4x10ge_sfpp",
            "mic_0_1": "mic_20x1ge_sfp",
            "mic_1_0": "mic_10x1ge_2x10ge",
            "mic_1_1": "blank",
        }
        for slot_key, (fpc, pic) in (("mic_0_0", (0, 0)), ("mic_0_1", (0, 1)), ("mic_1_0", (1, 0)), ("mic_1_1", (1, 1))):
            mod = str(slots.get(slot_key) or mic_defaults[slot_key])
            if mod == "mic_20x1ge_sfp":
                for n in range(0, 20):
                    ports.append((f"ge-{fpc}/{pic}/{n}", [f"ge-{fpc}/{pic}/{n}"]))
            elif mod == "mic_4x10ge_sfpp":
                for n in range(0, 4):
                    ports.append((f"xe-{fpc}/{pic}/{n}", [f"xe-{fpc}/{pic}/{n}", f"ge-{fpc}/{pic}/{n}"]))
            elif mod == "mic_10x1ge_2x10ge":
                for n in range(0, 2):
                    ports.append((f"xe-{fpc}/{pic}/{n}", [f"xe-{fpc}/{pic}/{n}"]))
                for n in range(2, 12):
                    ports.append((f"ge-{fpc}/{pic}/{n}", [f"ge-{fpc}/{pic}/{n}"]))
        for n in range(0, 4):
            ports.append((f"xe-2/0/{n}", [f"xe-2/0/{n}", f"ge-2/0/{n}"]))
    elif model_id == "juniper_mx240":
        ports.append(("fxp0", ["fxp0", "em0", "mgmt"]))
        slots = chassis_config.get("slot_modules") if isinstance(chassis_config.get("slot_modules"), dict) else {}
        mpc_defaults = {"fpc1": "mpc_4x100ge_8x10ge", "fpc2": "mpc_20x10ge_sfpp"}
        for slot_key, fpc in (("fpc1", 1), ("fpc2", 2)):
            mod = str(slots.get(slot_key) or mpc_defaults[slot_key])
            if mod == "mpc_20x10ge_sfpp":
                for pic in (0, 1):
                    for n in range(0, 10):
                        ports.append((f"xe-{fpc}/{pic}/{n}", [f"xe-{fpc}/{pic}/{n}", f"ge-{fpc}/{pic}/{n}"]))
            elif mod == "mpc_4x100ge_8x10ge":
                for n in range(0, 4):
                    ports.append((f"et-{fpc}/0/{n}", [f"et-{fpc}/0/{n}", f"xe-{fpc}/0/{n}"]))
                for n in range(0, 8):
                    ports.append((f"xe-{fpc}/1/{n}", [f"xe-{fpc}/1/{n}", f"ge-{fpc}/1/{n}"]))
            elif mod == "mpc_24x1ge_4x10ge":
                for n in range(0, 24):
                    ports.append((f"ge-{fpc}/0/{n}", [f"ge-{fpc}/0/{n}"]))
                for n in range(0, 4):
                    ports.append((f"xe-{fpc}/1/{n}", [f"xe-{fpc}/1/{n}"]))
    elif model_id == "generic_custom":
        rj45_cnt = max(0, min(48, int(chassis_config.get("custom_rj45_count") or 8)))
        sfp_cnt = max(0, min(16, int(chassis_config.get("custom_sfp_count") or 2)))
        for n in range(1, rj45_cnt + 1):
            ports.append((f"port{n}", [f"port{n}", f"ether{n}", f"eth{n}", f"gi1/0/{n}", f"gigabitethernet1/0/{n}"]))
        for n in range(1, sfp_cnt + 1):
            ports.append((f"sfp{n}", [f"sfp{n}", f"sfp-sfpplus{n}", f"x{n}", f"te1/1/{n}"]))

    # Also include any keys already present in port_mappings that weren't in the static list
    pm = chassis_config.get("port_mappings")
    if isinstance(pm, dict):
        known = {p[0] for p in ports}
        for k in pm.keys():
            if k not in known:
                ports.append((str(k), [str(k)]))
    return ports


def _auto_map_sensors_to_chassis(
    chassis_config: dict[str, Any],
    new_sensors: list[dict[str, Any]],
) -> list[str]:
    """Map newly discovered traffic sensors into unassigned chassis ports. Returns mapped port IDs."""
    if not isinstance(chassis_config, dict) or not (chassis_config.get("model_id") or chassis_config.get("model")) or not new_sensors:
        return []

    pm = chassis_config.get("port_mappings")
    if not isinstance(pm, dict):
        pm = {}
        chassis_config["port_mappings"] = pm

    ports = _get_chassis_port_aliases(chassis_config)
    if not ports:
        return []

    mapped_ports: list[str] = []
    used_sensor_ids = {int(v) for v in pm.values() if v is not None}

    # Pass 1: exact normalized match
    for port_id, aliases in ports:
        if pm.get(port_id) is not None:
            continue
        norm_aliases = {_norm_port_token(a) for a in [port_id, *aliases] if _norm_port_token(a)}
        if not norm_aliases:
            continue
        for s in new_sensors:
            sid = int(s["id"])
            if sid in used_sensor_ids:
                continue
            tokens = {
                _norm_port_token(str(s.get("if_name") or "")),
                _norm_port_token(str(s.get("if_descr") or "")),
                _norm_port_token(str(s.get("name") or "")),
            }
            if tokens & norm_aliases:
                pm[port_id] = sid
                used_sensor_ids.add(sid)
                mapped_ports.append(port_id)
                break

    # Pass 2: prefix match (e.g. ether1-ISP -> ether1)
    for port_id, aliases in ports:
        if pm.get(port_id) is not None:
            continue
        norm_aliases = sorted(
            {_norm_port_token(a) for a in [port_id, *aliases] if len(_norm_port_token(a)) >= 2},
            key=len,
            reverse=True,
        )
        if not norm_aliases:
            continue
        for s in new_sensors:
            sid = int(s["id"])
            if sid in used_sensor_ids:
                continue
            cand_tokens = [
                _norm_port_token(str(s.get("if_name") or "")),
                _norm_port_token(str(s.get("if_descr") or "")),
                _norm_port_token(str(s.get("name") or "")),
            ]
            matched = False
            for tok in cand_tokens:
                if not tok:
                    continue
                for alias in norm_aliases:
                    if tok.startswith(alias):
                        # Avoid ether1 matching ether10
                        rest = tok[len(alias) :]
                        if not rest or not rest[0].isdigit():
                            matched = True
                            break
                if matched:
                    break
            if matched:
                pm[port_id] = sid
                used_sensor_ids.add(sid)
                mapped_ports.append(port_id)
                break

    return mapped_ports


async def poll_single_sensor_by_id(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    sensor_id: int,
) -> Optional[dict[str, Any]]:
    async with lock:
        cur = await conn.execute(
            """
            SELECT s.id, s.device_id, s.name, s.sensor_type, s.poll_interval_sec,
                   s.config_json, s.thresholds_json, s.last_polled_at,
                   d.name AS device_name, d.ip_address, d.group_id
            FROM snmp_sensors s
            JOIN devices d ON d.id = s.device_id
            WHERE s.id = ? AND s.is_active = 1 AND d.is_active = 1
            """,
            (sensor_id,),
        )
        row = await cur.fetchone()
    if not row:
        return None
    return await poll_single_sensor(conn, lock, dict(row))


async def discover_and_sync_device_interfaces(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
    *,
    actor_username: str = "system",
) -> dict[str, Any]:
    """Scan IF-MIB on a device, refresh existing traffic metadata, add newly UP interfaces, and auto-map chassis."""
    async with lock:
        disc_cfg = await load_snmp_auto_discovery_settings_row(conn)
        cur_d = await conn.execute(
            """
            SELECT id, name, ip_address, group_id, is_active, chassis_config, snmp_ignored_interfaces
            FROM devices WHERE id = ?
            """,
            (device_id,),
        )
        dev = await cur_d.fetchone()
        if not dev:
            return {"error": "Device not found", "scanned_interfaces": 0, "added_count": 0, "added_sensors": [], "mapped_ports": []}

        device_name = str(dev["name"])
        ip_address = str(dev["ip_address"])
        group_id = int(dev["group_id"])
        raw_chassis = dev["chassis_config"]
        try:
            ignored_list = json.loads(str(dev["snmp_ignored_interfaces"] or "[]"))
            if not isinstance(ignored_list, list):
                ignored_list = []
        except Exception:
            ignored_list = []
        ignored_set = {str(x).strip().lower() for x in ignored_list if str(x).strip()}

        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            return {
                "error": "No SNMP credentials configured",
                "scanned_interfaces": 0,
                "added_count": 0,
                "added_sensors": [],
                "mapped_ports": [],
            }

        cur_s = await conn.execute(
            "SELECT id, name, config_json FROM snmp_sensors WHERE device_id = ? AND sensor_type = 'traffic'",
            (device_id,),
        )
        existing_rows = await cur_s.fetchall()

    existing_by_idx: dict[int, tuple[int, dict[str, Any]]] = {}
    existing_norm_names: set[str] = set()
    for sr in existing_rows:
        sid = int(sr["id"])
        try:
            sc = json.loads(str(sr["config_json"] or "{}"))
        except Exception:
            sc = {}
        if sc.get("if_index") is not None:
            try:
                existing_by_idx[int(sc["if_index"])] = (sid, sc)
            except (TypeError, ValueError):
                pass
        for key in ("if_name", "if_descr"):
            val = str(sc.get(key) or "").strip().lower()
            if val:
                existing_norm_names.add(val)

    async with _DISCOVERY_SEMAPHORE:
        ifaces = await discover_interfaces(ip_address, cfg, set(existing_by_idx.keys()))

    exclude_pattern = None
    regex_str = str(disc_cfg.get("exclude_regex") or "").strip()
    if regex_str and len(regex_str) <= 256:
        try:
            exclude_pattern = re.compile(regex_str, re.IGNORECASE)
        except re.error:
            exclude_pattern = None

    only_physical = bool(disc_cfg.get("only_physical", True))
    default_poll_sec = max(10, min(3600, int(disc_cfg.get("default_poll_sec") or 60)))
    auto_map_chassis = bool(disc_cfg.get("auto_map_chassis", True))
    notify_telegram = bool(disc_cfg.get("notify_telegram", False))

    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    metadata_updates: list[tuple[str, int]] = []
    candidates: list[dict[str, Any]] = []

    for iface in ifaces:
        idx = int(iface["if_index"])
        if_name = str(iface.get("if_name") or "").strip()
        if_descr = str(iface.get("if_descr") or "").strip()
        if_alias = str(iface.get("if_alias") or "").strip()
        speed_mbps = float(iface.get("speed_mbps") or 0.0)
        if_type = iface.get("if_type")
        admin_code = int(iface.get("admin_status_code") or 0)
        oper_code = int(iface.get("oper_status_code") or 0)

        # Refresh metadata on existing traffic sensors
        if idx in existing_by_idx:
            esid, ecfg = existing_by_idx[idx]
            if ecfg.get("if_alias") != if_alias or float(ecfg.get("speed_mbps") or 0.0) != speed_mbps:
                ecfg["if_alias"] = if_alias
                ecfg["speed_mbps"] = speed_mbps
                metadata_updates.append((json.dumps(ecfg), esid))
            continue

        # 1. Must be Admin UP & Oper UP
        if admin_code != 1 or oper_code != 1:
            continue

        # 2. Must not duplicate an existing sensor by normalized name/descr
        if (if_name and if_name.lower() in existing_norm_names) or (
            if_descr and if_descr.lower() in existing_norm_names
        ):
            continue

        # 3. Must not be in ignored list
        if (
            str(idx) in ignored_set
            or (if_name and if_name.lower() in ignored_set)
            or (if_descr and if_descr.lower() in ignored_set)
        ):
            continue

        # 4. Exclude regex filter
        target_name = if_name or if_descr or f"if-{idx}"
        if exclude_pattern is not None:
            if exclude_pattern.search(target_name) or (if_descr and exclude_pattern.search(if_descr)):
                continue

        # 5. Physical / main interface filter
        if only_physical and if_type is not None and int(if_type) not in PHYSICAL_IF_TYPES:
            continue

        candidates.append(iface)

    added_sensors: list[dict[str, Any]] = []
    mapped_ports: list[str] = []

    async with lock:
        for upd_json, upd_sid in metadata_updates:
            await conn.execute(
                "UPDATE snmp_sensors SET config_json = ?, updated_at = ? WHERE id = ?",
                (upd_json, now_iso, upd_sid),
            )

        for cand in candidates:
            idx = int(cand["if_index"])
            if_name = str(cand.get("if_name") or "").strip()
            if_descr = str(cand.get("if_descr") or "").strip()
            if_alias = str(cand.get("if_alias") or "").strip()
            speed_mbps = float(cand.get("speed_mbps") or 0.0)
            sensor_name = if_name or if_descr or f"if-{idx}"

            sensor_cfg = {
                "if_index": idx,
                "if_descr": if_descr,
                "if_name": if_name,
                "if_alias": if_alias,
                "speed_mbps": speed_mbps,
                "auto_discovered": True,
            }
            thresholds_cfg = {"alert_on_oper_down": True}

            cur_ins = await conn.execute(
                """
                INSERT INTO snmp_sensors (
                    device_id, name, sensor_type, is_active, poll_interval_sec,
                    config_json, thresholds_json, last_status, created_at, updated_at
                )
                VALUES (?, ?, 'traffic', 1, ?, ?, ?, 'up', ?, ?)
                """,
                (
                    device_id,
                    sensor_name,
                    default_poll_sec,
                    json.dumps(sensor_cfg),
                    json.dumps(thresholds_cfg),
                    now_iso,
                    now_iso,
                ),
            )
            new_sid = int(cur_ins.lastrowid)
            added_sensors.append(
                {
                    "id": new_sid,
                    "name": sensor_name,
                    "if_name": if_name,
                    "if_descr": if_descr,
                    "if_alias": if_alias,
                    "if_speed_mbps": speed_mbps,
                }
            )

        if added_sensors and auto_map_chassis and raw_chassis:
            try:
                ch_data = json.loads(str(raw_chassis))
                if isinstance(ch_data, dict):
                    mapped_ports = _auto_map_sensors_to_chassis(ch_data, added_sensors)
                    if mapped_ports:
                        await conn.execute(
                            "UPDATE devices SET chassis_config = ? WHERE id = ?",
                            (json.dumps(ch_data), device_id),
                        )
            except Exception as exc:
                logger.warning("[snmp-discovery] auto-map chassis failed for device %s: %s", device_id, exc)

        await conn.execute(
            "UPDATE devices SET snmp_last_discovery_at = ? WHERE id = ?",
            (now_iso, device_id),
        )

        if added_sensors:
            iface_summary = ", ".join(s["name"] for s in added_sensors)
            await conn.execute(
                """
                INSERT INTO audit_logs (
                    timestamp, actor_user_id, actor_username, ip_address,
                    category, action, target, details
                )
                VALUES (?, NULL, ?, NULL, 'snmp', 'snmp.auto_discover', ?, ?)
                """,
                (
                    now_iso,
                    actor_username,
                    device_name,
                    f"Auto-discovered {len(added_sensors)} UP interface(s): {iface_summary}",
                ),
            )

        await conn.commit()

    # Kick off initial baseline poll for each newly created sensor
    for s in added_sensors:
        _spawn_bg(poll_single_sensor_by_id(conn, lock, int(s["id"])))

    if added_sensors:
        hub.broadcast(
            "snmp_discovery",
            {
                "device_id": device_id,
                "device_name": device_name,
                "added_sensors": [
                    {
                        "id": s["id"],
                        "name": s["name"],
                        "if_alias": s["if_alias"],
                        "if_speed_mbps": s["if_speed_mbps"],
                    }
                    for s in added_sensors
                ],
                "mapped_ports": mapped_ports,
                "last_discovery_at": now_iso,
            },
        )
        hub.broadcast(
            "snmp_update",
            {
                "device_id": device_id,
                "discovery_refresh": True,
            },
        )

        if notify_telegram:
            await _send_discovery_telegram_alert(
                conn,
                lock,
                device_id=device_id,
                device_name=device_name,
                group_id=group_id,
                added_sensors=added_sensors,
                now_utc=now_utc,
            )

    try:
        await discover_device_vlans(conn, lock, device_id)
    except Exception as exc:
        logger.warning("[snmp-vlan] background vlan sync failed for device %s: %s", device_id, exc)

    return {
        "scanned_interfaces": len(ifaces),
        "added_count": len(added_sensors),
        "added_sensors": [
            {
                "id": s["id"],
                "name": s["name"],
                "if_alias": s["if_alias"],
                "if_speed_mbps": s["if_speed_mbps"],
            }
            for s in added_sensors
        ],
        "mapped_ports": mapped_ports,
        "last_discovery_at": now_iso,
    }


async def _send_discovery_telegram_alert(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    device_id: int,
    device_name: str,
    group_id: int,
    added_sensors: list[dict[str, Any]],
    now_utc: datetime,
) -> None:
    targets_to_send: list[tuple[str, Optional[int]]] = []
    bot_token = ""
    group_path = "root"
    tz_name = "Asia/Jakarta"
    time_format = "24h"

    try:
        async with lock:
            tg_cfg = await load_telegram_settings_row(conn)
            if not tg_cfg["enabled"] or not tg_cfg["bot_token"]:
                return
            app_cfg = await load_settings_row(conn)
            tz_name = str(app_cfg.get("timezone") or "Asia/Jakarta")
            time_format = str(app_cfg.get("time_format") or "24h")
            if tg_cfg["quiet_hours_enabled"] and is_within_quiet_hours(
                now_utc,
                tz_name,
                tg_cfg["quiet_start"],
                tg_cfg["quiet_end"],
            ):
                return

            cur_g = await conn.execute("SELECT id, name, parent_id FROM groups")
            g_rows = await cur_g.fetchall()
            by_id = {
                int(r["id"]): (
                    str(r["name"]),
                    int(r["parent_id"]) if r["parent_id"] is not None else None,
                )
                for r in g_rows
            }
            parent_map = {gid: pid for gid, (_, pid) in by_id.items()}
            ancestor_ids = _get_ancestor_group_ids(group_id, parent_map)
            group_path = _build_group_path_from_map(group_id, by_id)

            cur_routes = await conn.execute(
                """
                SELECT chat_id, thread_id, group_scope, group_ids
                FROM telegram_routes
                WHERE is_active = 1
                ORDER BY id ASC
                """
            )
            route_rows = await cur_routes.fetchall()
            seen_targets: set[tuple[str, Optional[int]]] = set()
            for r in route_rows:
                scope = str(r["group_scope"] or "selected")
                matched = scope == "all"
                if not matched:
                    try:
                        r_gids = {int(x) for x in json.loads(str(r["group_ids"] or "[]"))}
                        matched = bool(r_gids & ancestor_ids)
                    except Exception:
                        matched = False
                if matched:
                    tid = int(r["thread_id"]) if r["thread_id"] is not None else None
                    key = (str(r["chat_id"]).strip(), tid)
                    if key[0] and key not in seen_targets:
                        seen_targets.add(key)
                        targets_to_send.append(key)

            bot_token = str(tg_cfg["bot_token"])

        if not targets_to_send or not bot_token:
            return

        iface_items: list[str] = []
        for s in added_sensors:
            sp = float(s.get("if_speed_mbps") or 0.0)
            sp_lbl = f" ({int(sp)} Mbps)" if sp >= 1 else ""
            iface_items.append(f"{html.escape(str(s['name']))}{sp_lbl}")
        formatted_time = format_telegram_timestamp(now_utc, tz_name, time_format)
        msg_html = "\n".join(
            [
                "🆕 <b>NEW INTERFACE AUTO-DISCOVERED (UP)</b>",
                "",
                f"<b>Device:</b> {html.escape(device_name)}",
                f"<b>Group:</b> {html.escape(group_path)}",
                f"<b>Interfaces:</b> {', '.join(iface_items)}",
                f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
            ]
        )
        for chat_id, thread_id in targets_to_send:
            await send_telegram_message(
                bot_token=bot_token,
                chat_id=chat_id,
                html_text=msg_html,
                thread_id=thread_id,
            )
    except Exception as exc:
        logger.warning("[snmp-discovery] telegram notification failed for device %s: %s", device_id, exc)


async def get_eligible_discovery_device_ids(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    force_all: bool = False,
    interval_min: int = 5,
) -> list[int]:
    async with lock:
        cur = await conn.execute(
            """
            SELECT d.id, d.snmp_last_discovery_at,
                   (SELECT pl.status FROM ping_logs pl WHERE pl.device_id = d.id ORDER BY pl.checked_at DESC LIMIT 1) AS last_ping_status
            FROM devices d
            WHERE d.is_active = 1 AND d.snmp_auto_discovery = 1
            """
        )
        rows = await cur.fetchall()

        now_utc = datetime.now(timezone.utc)
        eligible: list[int] = []
        for r in rows:
            did = int(r["id"])
            last_ping = str(r["last_ping_status"] or "").lower()
            if last_ping == "down":
                continue
            if not force_all:
                last_disc = _parse_iso_utc(r["snmp_last_discovery_at"])
                if last_disc is not None and (now_utc - last_disc).total_seconds() < interval_min * 60:
                    continue
            cfg, _, _ = await resolve_snmp_credentials(did, conn)
            if cfg is not None:
                eligible.append(did)
    return eligible


async def run_global_snmp_auto_discovery(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    actor_username: str = "system",
) -> None:
    device_ids = await get_eligible_discovery_device_ids(conn, lock, force_all=True)
    if not device_ids:
        return
    await asyncio.gather(
        *(discover_and_sync_device_interfaces(conn, lock, did, actor_username=actor_username) for did in device_ids),
        return_exceptions=True,
    )


async def snmp_auto_discovery_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    """Periodic SNMP IF-MIB auto-discovery scheduler for newly UP interfaces."""
    await asyncio.sleep(15)
    while True:
        try:
            async with lock:
                disc_cfg = await load_snmp_auto_discovery_settings_row(conn)

            if disc_cfg.get("enabled", True):
                interval_min = max(1, min(1440, int(disc_cfg.get("interval_min") or 5)))
                due_ids = await get_eligible_discovery_device_ids(
                    conn,
                    lock,
                    force_all=False,
                    interval_min=interval_min,
                )
                if due_ids:
                    await asyncio.gather(
                        *(
                            discover_and_sync_device_interfaces(conn, lock, did, actor_username="system")
                            for did in due_ids
                        ),
                        return_exceptions=True,
                    )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("[snmp-discovery] worker error: %s", exc)

        await asyncio.sleep(30)


# --- MULTI-MIB SNMP VLAN AUTO-DISCOVERY ENGINE ---

OID_IP_AD_ENT_IF_INDEX = "1.3.6.1.2.1.4.20.1.2"
OID_IP_AD_ENT_NETMASK = "1.3.6.1.2.1.4.20.1.3"
OID_IF_STACK_STATUS = "1.3.6.1.2.1.31.1.2.1.3"

OID_DOT1D_BASE_PORT_IF_INDEX = "1.3.6.1.2.1.17.1.4.1.2"
OID_DOT1Q_VLAN_CUR_EGRESS = "1.3.6.1.2.1.17.7.1.4.2.1.4"
OID_DOT1Q_VLAN_CUR_UNTAGGED = "1.3.6.1.2.1.17.7.1.4.2.1.5"
OID_DOT1Q_VLAN_STATIC_NAME = "1.3.6.1.2.1.17.7.1.4.3.1.1"
OID_DOT1Q_VLAN_STATIC_EGRESS = "1.3.6.1.2.1.17.7.1.4.3.1.2"
OID_DOT1Q_VLAN_STATIC_UNTAGGED = "1.3.6.1.2.1.17.7.1.4.3.1.4"
OID_DOT1Q_PVID = "1.3.6.1.2.1.17.7.1.4.5.1.1"

OID_VTP_VLAN_STATE = "1.3.6.1.4.1.9.9.46.1.3.1.1.2"
OID_VTP_VLAN_NAME = "1.3.6.1.4.1.9.9.46.1.3.1.1.4"
OID_VM_VLAN = "1.3.6.1.4.1.9.9.68.1.2.2.1.2"
OID_TRUNK_VLANS_ENABLED = "1.3.6.1.4.1.9.9.46.1.6.1.1.4"
OID_TRUNK_NATIVE_VLAN = "1.3.6.1.4.1.9.9.46.1.6.1.1.5"
OID_TRUNK_DYN_STATUS = "1.3.6.1.4.1.9.9.46.1.6.1.1.14"
OID_TRUNK_VLANS_2K = "1.3.6.1.4.1.9.9.46.1.6.1.1.17"
OID_TRUNK_VLANS_3K = "1.3.6.1.4.1.9.9.46.1.6.1.1.18"
OID_TRUNK_VLANS_4K = "1.3.6.1.4.1.9.9.46.1.6.1.1.19"


def _decode_bitmask_bytes(raw_val: Any) -> Optional[bytes]:
    if isinstance(raw_val, (bytes, bytearray)):
        return bytes(raw_val)
    if isinstance(raw_val, str):
        s = raw_val.strip()
        if s.startswith(("0x", "0X")):
            try:
                return bytes.fromhex(s[2:])
            except ValueError:
                return s.encode("latin-1", errors="ignore")
        return s.encode("latin-1", errors="ignore")
    return None


def _decode_portlist_bitmask(raw_val: Any) -> set[int]:
    """Decode RFC 2674 PortList octet string (MSB-first, 1-based port numbers)."""
    data = _decode_bitmask_bytes(raw_val)
    if not data:
        return set()
    ports: set[int] = set()
    for byte_idx, byte_val in enumerate(data):
        if byte_val == 0:
            continue
        for bit_pos in range(8):
            if byte_val & (1 << (7 - bit_pos)):
                ports.add(byte_idx * 8 + bit_pos + 1)
    return ports


def _decode_cisco_vlan_bitmask(raw_val: Any, offset: int = 0) -> set[int]:
    """Decode Cisco 1024-bit VLAN bitmask (0-based + offset)."""
    data = _decode_bitmask_bytes(raw_val)
    if not data:
        return set()
    vids: set[int] = set()
    for byte_idx, byte_val in enumerate(data):
        if byte_val == 0:
            continue
        for bit_pos in range(8):
            if byte_val & (1 << (7 - bit_pos)):
                vid = offset + byte_idx * 8 + bit_pos
                if 1 <= vid <= 4094:
                    vids.add(vid)
    return vids


def _extract_vlan_id_from_ifname(if_name: str, if_descr: str) -> Optional[int]:
    for candidate in (if_name, if_descr):
        s = (candidate or "").strip()
        if not s:
            continue
        # Sub-interface dot notation e.g. ether1.20, Gi0/0/0.50, port1.100
        m_dot = re.search(r"\.(\d{1,4})$", s)
        if m_dot:
            vid = int(m_dot.group(1))
            if 1 <= vid <= 4094:
                return vid
        # Explicit vlan name e.g. vlan10, vlan-100, Vlan10, vl_20
        m_vlan = re.search(r"(?:^|[^a-z0-9])(?:vlan|vl)[_-]?(\d{1,4})(?:$|[^0-9])", s, re.IGNORECASE)
        if m_vlan:
            vid = int(m_vlan.group(1))
            if 1 <= vid <= 4094:
                return vid
    return None


async def discover_device_vlans(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
) -> dict[str, Any]:
    """Walk IF-MIB, IP-MIB, Q-BRIDGE-MIB, and Cisco VTP/VM MIBs to persist device VLANs."""
    async with lock:
        cur_d = await conn.execute("SELECT id, ip_address FROM devices WHERE id = ?", (device_id,))
        dev = await cur_d.fetchone()
        if not dev:
            raise RuntimeError("Device not found")
        ip_address = str(dev["ip_address"])
        cfg, _, _ = await resolve_snmp_credentials(device_id, conn)
        if cfg is None:
            raise RuntimeError("No SNMP credentials configured for this device or parent group")

    # Step 1: Base IF-MIB, IP-MIB, ifStackTable, and sysObjectID
    async with _DISCOVERY_SEMAPHORE:
        sys_res, descr_rows, name_rows, type_rows, oper_rows, ip_idx_rows, ip_mask_rows, stack_rows = (
            await asyncio.gather(
                snmp_get(ip_address, cfg, [OID_SYS_OBJECT_ID]),
                snmp_walk(ip_address, cfg, OID_IF_DESCR),
                snmp_walk(ip_address, cfg, OID_IF_NAME),
                snmp_walk(ip_address, cfg, OID_IF_TYPE),
                snmp_walk(ip_address, cfg, OID_IF_OPER_STATUS),
                snmp_walk(ip_address, cfg, OID_IP_AD_ENT_IF_INDEX),
                snmp_walk(ip_address, cfg, OID_IP_AD_ENT_NETMASK),
                snmp_walk(ip_address, cfg, OID_IF_STACK_STATUS),
                return_exceptions=True,
            )
        )

    if isinstance(descr_rows, Exception):
        raise descr_rows

    sys_oid = ""
    if isinstance(sys_res, dict):
        sys_oid = str(sys_res.get(OID_SYS_OBJECT_ID) or "").lstrip(".")

    def _to_idx_map(rows: Any, base: str) -> dict[int, Any]:
        if isinstance(rows, Exception) or not rows:
            return {}
        out: dict[int, Any] = {}
        prefix = base + "."
        for oid_str, val in rows:
            if oid_str.startswith(prefix):
                tail = oid_str[len(prefix) :]
                if tail.isdigit():
                    out[int(tail)] = val
        return out

    m_descr = _to_idx_map(descr_rows, OID_IF_DESCR)
    m_name = _to_idx_map(name_rows, OID_IF_NAME)
    m_type = _to_idx_map(type_rows, OID_IF_TYPE)
    m_oper = _to_idx_map(oper_rows, OID_IF_OPER_STATUS)

    def _if_info(idx: int) -> tuple[str, str]:
        nm = str(m_name.get(idx) or m_descr.get(idx) or f"if-{idx}").strip()
        op_code = m_oper.get(idx)
        op_str = "up" if op_code == 1 else "down" if op_code == 2 else "unknown"
        return nm, op_str

    # IP-MIB subnets per ifIndex
    ip_to_ifidx: dict[str, int] = {}
    if not isinstance(ip_idx_rows, Exception) and ip_idx_rows:
        prefix = OID_IP_AD_ENT_IF_INDEX + "."
        for oid_str, val in ip_idx_rows:
            if oid_str.startswith(prefix) and isinstance(val, (int, float)):
                ip_to_ifidx[oid_str[len(prefix) :]] = int(val)

    ip_to_mask: dict[str, str] = {}
    if not isinstance(ip_mask_rows, Exception) and ip_mask_rows:
        prefix = OID_IP_AD_ENT_NETMASK + "."
        for oid_str, val in ip_mask_rows:
            if oid_str.startswith(prefix) and val is not None:
                ip_to_mask[oid_str[len(prefix) :]] = str(val).strip()

    subnets_by_ifidx: dict[int, list[str]] = {}
    for ip_str, if_idx in ip_to_ifidx.items():
        mask_str = ip_to_mask.get(ip_str, "255.255.255.255")
        try:
            prefix_len = ipaddress.IPv4Network(f"0.0.0.0/{mask_str}", strict=False).prefixlen
            cidr = f"{ip_str}/{prefix_len}"
            subnets_by_ifidx.setdefault(if_idx, [])
            if cidr not in subnets_by_ifidx[if_idx]:
                subnets_by_ifidx[if_idx].append(cidr)
        except Exception:
            pass

    # ifStackTable: higher_if_idx -> set(lower_if_idx)
    higher_to_lower: dict[int, set[int]] = {}
    if not isinstance(stack_rows, Exception) and stack_rows:
        prefix = OID_IF_STACK_STATUS + "."
        for oid_str, _val in stack_rows:
            if oid_str.startswith(prefix):
                parts = oid_str[len(prefix) :].split(".")
                if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                    hi, lo = int(parts[0]), int(parts[1])
                    if hi > 0 and lo > 0:
                        higher_to_lower.setdefault(hi, set()).add(lo)

    # Step 2: Walk Q-BRIDGE-MIB (and Cisco VTP/VM if Cisco sysObjectID)
    is_cisco = sys_oid.startswith("1.3.6.1.4.1.9")
    async with _DISCOVERY_SEMAPHORE:
        qbridge_calls = await asyncio.gather(
            snmp_walk(ip_address, cfg, OID_DOT1D_BASE_PORT_IF_INDEX),
            snmp_walk(ip_address, cfg, OID_DOT1Q_VLAN_STATIC_NAME),
            snmp_walk(ip_address, cfg, OID_DOT1Q_VLAN_CUR_EGRESS, raw_octets=True),
            snmp_walk(ip_address, cfg, OID_DOT1Q_VLAN_CUR_UNTAGGED, raw_octets=True),
            snmp_walk(ip_address, cfg, OID_DOT1Q_VLAN_STATIC_EGRESS, raw_octets=True),
            snmp_walk(ip_address, cfg, OID_DOT1Q_VLAN_STATIC_UNTAGGED, raw_octets=True),
            snmp_walk(ip_address, cfg, OID_DOT1Q_PVID),
            return_exceptions=True,
        )
        cisco_calls: list[Any] = []
        if is_cisco:
            cisco_calls = await asyncio.gather(
                snmp_walk(ip_address, cfg, OID_VTP_VLAN_STATE),
                snmp_walk(ip_address, cfg, OID_VTP_VLAN_NAME),
                snmp_walk(ip_address, cfg, OID_VM_VLAN),
                snmp_walk(ip_address, cfg, OID_TRUNK_DYN_STATUS),
                snmp_walk(ip_address, cfg, OID_TRUNK_NATIVE_VLAN),
                snmp_walk(ip_address, cfg, OID_TRUNK_VLANS_ENABLED, raw_octets=True),
                snmp_walk(ip_address, cfg, OID_TRUNK_VLANS_2K, raw_octets=True),
                snmp_walk(ip_address, cfg, OID_TRUNK_VLANS_3K, raw_octets=True),
                snmp_walk(ip_address, cfg, OID_TRUNK_VLANS_4K, raw_octets=True),
                return_exceptions=True,
            )

    (
        bp_ifidx_rows,
        q_name_rows,
        q_cur_egress_rows,
        q_cur_untagged_rows,
        q_stat_egress_rows,
        q_stat_untagged_rows,
        q_pvid_rows,
    ) = qbridge_calls

    # Consolidated VLAN map: vlan_id -> dict
    vlans_map: dict[int, dict[str, Any]] = {}
    # (vlan_id, member_if_index) -> tagging_mode ('untagged' takes precedence if explicit, else 'tagged')
    members_map: dict[tuple[int, int], str] = {}

    def _ensure_vlan(vid: int, source: str) -> dict[str, Any]:
        if vid not in vlans_map:
            vlans_map[vid] = {
                "vlan_id": vid,
                "vlan_name": f"VLAN {vid}",
                "sources": {source},
                "vlan_if_index": None,
                "vlan_if_name": None,
                "oper_status": "unknown",
                "subnets": [],
            }
        else:
            vlans_map[vid]["sources"].add(source)
        return vlans_map[vid]

    def _add_member(vid: int, member_if_idx: int, mode: str) -> None:
        key = (vid, member_if_idx)
        if key not in members_map:
            members_map[key] = mode
        elif mode == "untagged":
            # Prefer untagged when PVID/untagged explicitly marks access port
            members_map[key] = "untagged"

    # --- 2A. Q-BRIDGE-MIB ---
    bp_to_ifidx = _to_idx_map(bp_ifidx_rows, OID_DOT1D_BASE_PORT_IF_INDEX)
    q_names = _to_idx_map(q_name_rows, OID_DOT1Q_VLAN_STATIC_NAME)
    for vid, nm in q_names.items():
        if 1 <= vid <= 4094:
            entry = _ensure_vlan(vid, "q-bridge")
            clean_nm = str(nm or "").strip()
            if clean_nm:
                entry["vlan_name"] = clean_nm

    def _parse_q_portlist(rows: Any, base: str) -> dict[int, set[int]]:
        out: dict[int, set[int]] = {}
        if isinstance(rows, Exception) or not rows:
            return out
        prefix = base + "."
        for oid_str, val in rows:
            if oid_str.startswith(prefix):
                tail_parts = oid_str[len(prefix) :].split(".")
                if tail_parts and tail_parts[-1].isdigit():
                    vid = int(tail_parts[-1])
                    if 1 <= vid <= 4094:
                        out.setdefault(vid, set()).update(_decode_portlist_bitmask(val))
        return out

    egress_by_vid = _parse_q_portlist(q_cur_egress_rows, OID_DOT1Q_VLAN_CUR_EGRESS)
    untagged_by_vid = _parse_q_portlist(q_cur_untagged_rows, OID_DOT1Q_VLAN_CUR_UNTAGGED)
    if not egress_by_vid:
        egress_by_vid = _parse_q_portlist(q_stat_egress_rows, OID_DOT1Q_VLAN_STATIC_EGRESS)
        untagged_by_vid = _parse_q_portlist(q_stat_untagged_rows, OID_DOT1Q_VLAN_STATIC_UNTAGGED)

    for vid, egress_bps in egress_by_vid.items():
        _ensure_vlan(vid, "q-bridge")
        untagged_bps = untagged_by_vid.get(vid, set())
        for bp in egress_bps:
            if_idx = bp_to_ifidx.get(bp)
            if if_idx is None:
                continue
            mode = "untagged" if bp in untagged_bps else "tagged"
            _add_member(vid, int(if_idx), mode)

    if not egress_by_vid:
        pvid_map = _to_idx_map(q_pvid_rows, OID_DOT1Q_PVID)
        for bp, pvid_val in pvid_map.items():
            if isinstance(pvid_val, (int, float)) and 1 <= int(pvid_val) <= 4094:
                if_idx = bp_to_ifidx.get(bp)
                if if_idx is not None:
                    vid = int(pvid_val)
                    _ensure_vlan(vid, "q-bridge")
                    _add_member(vid, int(if_idx), "untagged")

    # --- 2B. CISCO-VTP & CISCO-VLAN-MEMBERSHIP ---
    if is_cisco and len(cisco_calls) == 9:
        (
            vtp_state_rows,
            vtp_name_rows,
            vm_vlan_rows,
            trunk_dyn_rows,
            trunk_native_rows,
            trunk_1k_rows,
            trunk_2k_rows,
            trunk_3k_rows,
            trunk_4k_rows,
        ) = cisco_calls

        def _parse_vtp_map(rows: Any, base: str) -> dict[int, Any]:
            out: dict[int, Any] = {}
            if isinstance(rows, Exception) or not rows:
                return out
            prefix = base + "."
            for oid_str, val in rows:
                if oid_str.startswith(prefix):
                    parts = oid_str[len(prefix) :].split(".")
                    if parts and parts[-1].isdigit():
                        out[int(parts[-1])] = val
            return out

        vtp_states = _parse_vtp_map(vtp_state_rows, OID_VTP_VLAN_STATE)
        vtp_names = _parse_vtp_map(vtp_name_rows, OID_VTP_VLAN_NAME)
        for vid, nm in vtp_names.items():
            if 1 <= vid <= 4094 and vid not in (1002, 1003, 1004, 1005):
                state = _safe_int(vtp_states.get(vid))
                if state is not None and state != 1:
                    continue
                entry = _ensure_vlan(vid, "cisco-vtp")
                clean_nm = str(nm or "").strip()
                if clean_nm:
                    entry["vlan_name"] = clean_nm

        vm_map = _to_idx_map(vm_vlan_rows, OID_VM_VLAN)
        for if_idx, vid_val in vm_map.items():
            if isinstance(vid_val, (int, float)) and 1 <= int(vid_val) <= 4094:
                vid = int(vid_val)
                _ensure_vlan(vid, "cisco-vtp")
                _add_member(vid, if_idx, "untagged")

        trunk_dyn = _to_idx_map(trunk_dyn_rows, OID_TRUNK_DYN_STATUS)
        trunk_native = _to_idx_map(trunk_native_rows, OID_TRUNK_NATIVE_VLAN)
        trunk_1k = _to_idx_map(trunk_1k_rows, OID_TRUNK_VLANS_ENABLED)
        trunk_2k = _to_idx_map(trunk_2k_rows, OID_TRUNK_VLANS_2K)
        trunk_3k = _to_idx_map(trunk_3k_rows, OID_TRUNK_VLANS_3K)
        trunk_4k = _to_idx_map(trunk_4k_rows, OID_TRUNK_VLANS_4K)

        for if_idx, dyn_status in trunk_dyn.items():
            if (_safe_int(dyn_status, 0) or 0) != 1:
                continue
            native_vid = _safe_int(trunk_native.get(if_idx), 0) or 0
            enabled_vids: set[int] = set()
            if if_idx in trunk_1k:
                enabled_vids.update(_decode_cisco_vlan_bitmask(trunk_1k[if_idx], 0))
            if if_idx in trunk_2k:
                enabled_vids.update(_decode_cisco_vlan_bitmask(trunk_2k[if_idx], 1024))
            if if_idx in trunk_3k:
                enabled_vids.update(_decode_cisco_vlan_bitmask(trunk_3k[if_idx], 2048))
            if if_idx in trunk_4k:
                enabled_vids.update(_decode_cisco_vlan_bitmask(trunk_4k[if_idx], 3072))

            if 1 <= native_vid <= 4094:
                _ensure_vlan(native_vid, "cisco-vtp")
                _add_member(native_vid, if_idx, "untagged")

            active_vids = set(vlans_map.keys())
            for vid in enabled_vids:
                if vid in (1002, 1003, 1004, 1005) or vid == native_vid:
                    continue
                if active_vids and vid not in active_vids:
                    continue
                _ensure_vlan(vid, "cisco-vtp")
                _add_member(vid, if_idx, "tagged")

    # --- 2C. IF-MIB Sub-Interface VLAN (l2vlan / SVI / Junos & Huawei dot1q) ---
    base_name_to_idx: dict[str, int] = {}
    for idx_k in sorted(m_descr.keys()):
        nm_k = str(m_name.get(idx_k) or "").strip().lower()
        ds_k = str(m_descr.get(idx_k) or "").strip().lower()
        if nm_k and "." not in nm_k:
            base_name_to_idx.setdefault(nm_k, idx_k)
        if ds_k and "." not in ds_k:
            base_name_to_idx.setdefault(ds_k, idx_k)

    for if_idx in sorted(m_descr.keys()):
        if_descr = str(m_descr.get(if_idx) or "").strip()
        if_name = str(m_name.get(if_idx) or if_descr).strip()
        if_type = m_type.get(if_idx)
        is_l2vlan = if_type == 135
        vid = _extract_vlan_id_from_ifname(if_name, if_descr)
        if vid is None:
            continue
        # Only treat non-l2vlan as VLAN SVI/sub-if if name clearly indicates vlan/sub-interface
        if not is_l2vlan and not re.search(r"(?:^vlan|^irb\.|vl\d|\.\d{1,4}$)", if_name, re.IGNORECASE):
            continue

        entry = _ensure_vlan(vid, "if-mib")
        if entry["vlan_if_index"] is None:
            entry["vlan_if_index"] = if_idx
            entry["vlan_if_name"] = if_name
        _, op_str = _if_info(if_idx)
        entry["oper_status"] = op_str
        if entry["vlan_name"] == f"VLAN {vid}" and if_name:
            entry["vlan_name"] = if_name
        for cidr in subnets_by_ifidx.get(if_idx, []):
            if cidr not in entry["subnets"]:
                entry["subnets"].append(cidr)

        # Link lower-layer physical ports via ifStackTable, or fallback to base interface prefix
        lower_set = higher_to_lower.get(if_idx, set())
        if lower_set:
            for lower_idx in lower_set:
                if lower_idx in m_descr:
                    _add_member(vid, lower_idx, "tagged")
        elif "." in if_name:
            base_part = if_name.rsplit(".", 1)[0].strip().lower()
            parent_idx = base_name_to_idx.get(base_part)
            if parent_idx is not None and parent_idx != if_idx:
                _add_member(vid, parent_idx, "tagged")

    # Step 3: Atomic Persistence
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    async with lock:
        await conn.execute("DELETE FROM device_vlan_members WHERE device_id = ?", (device_id,))
        await conn.execute("DELETE FROM device_vlans WHERE device_id = ?", (device_id,))

        for vid in sorted(vlans_map.keys()):
            v = vlans_map[vid]
            sources = v["sources"]
            source_mib = next(iter(sources)) if len(sources) == 1 else "mixed"
            await conn.execute(
                """
                INSERT INTO device_vlans (
                    device_id, vlan_id, vlan_name, source_mib,
                    vlan_if_index, vlan_if_name, oper_status, subnets_json, last_discovered_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    device_id,
                    vid,
                    v["vlan_name"],
                    source_mib,
                    v["vlan_if_index"],
                    v["vlan_if_name"],
                    v["oper_status"],
                    json.dumps(v["subnets"]),
                    now_iso,
                ),
            )

        for (vid, member_idx), mode in sorted(members_map.items()):
            m_name_str, m_op_str = _if_info(member_idx)
            v_if_idx = vlans_map[vid]["vlan_if_index"] if vid in vlans_map else None
            await conn.execute(
                """
                INSERT INTO device_vlan_members (
                    device_id, vlan_id, vlan_if_index,
                    member_if_index, member_if_name, tagging_mode, member_oper_status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (device_id, vid, v_if_idx, member_idx, m_name_str, mode, m_op_str),
            )

        await conn.commit()

    hub.broadcast(
        "vlan_update",
        {
            "device_id": device_id,
            "vlan_count": len(vlans_map),
            "last_discovered_at": now_iso,
        },
    )
    return {
        "device_id": device_id,
        "vlan_count": len(vlans_map),
        "last_discovered_at": now_iso,
    }


# =====================================================================
# LLDP / CDP NEIGHBOR AUTO-DISCOVERY, OPTICAL DDM, HARDWARE, BGP & IPSEC
# =====================================================================

_OPTICAL_FAIL_COUNTS: dict[tuple[int, str], int] = {}
_OPTICAL_ALERTED_STATE: dict[tuple[int, str], str] = {}
_HW_FAIL_COUNTS: dict[tuple[int, str], int] = {}
_HW_ALERTED_STATE: dict[tuple[int, str], str] = {}


def _normalize_dbm(raw: Any, unit_hint: str = "auto") -> Optional[float]:
    """Normalize vendor optical power value to standard dBm."""
    v = _safe_float(raw)
    if v is None:
        return None
    if unit_hint == "mw":
        dbm = round(10.0 * math.log10(v), 2) if v > 0 else -40.0
    elif unit_hint == "uw":
        dbm = round(10.0 * math.log10(v / 1000.0), 2) if v > 0 else -40.0
    elif unit_hint == "0.1uw":
        dbm = round(10.0 * math.log10(v / 10000.0), 2) if v > 0 else -40.0
    elif unit_hint == "0.01dbm":
        dbm = round(v / 100.0, 2)
    elif unit_hint == "0.001dbm":
        dbm = round(v / 1000.0, 2)
    elif unit_hint == "0.1dbm":
        dbm = round(v / 10.0, 2)
    else:
        # Auto-detect scale for dBm-encoded integers; 0 or 32-bit sentinels indicate no reading
        if v == 0 or abs(v) >= 2_000_000_000:
            return None
        if abs(v) > 5000:
            dbm = round(v / 1000.0, 2)
        elif abs(v) > 500:
            dbm = round(v / 100.0, 2)
        elif abs(v) > 60:
            dbm = round(v / 10.0, 2)
        else:
            dbm = round(v, 2)
    if dbm < -60.0 or dbm > 20.0:
        return None
    return dbm


def _evaluate_optical_health(rx_dbm: Optional[float], temp_c: Optional[float]) -> str:
    if rx_dbm is not None:
        if rx_dbm <= -35.0:
            return "los"
        if rx_dbm < -25.0:
            return "critical"
    if temp_c is not None and temp_c > 75.0:
        return "critical"
    if rx_dbm is not None and rx_dbm < -22.0:
        return "warning"
    if temp_c is not None and temp_c > 65.0:
        return "warning"
    return "normal"


def _map_port_name_to_chassis_key(port_name: str, chassis_config: Optional[dict[str, Any]]) -> str:
    """Resolve an interface/port name to a chassis port_key if configured, else return port_name."""
    cleaned = (port_name or "").strip()
    if not cleaned:
        return ""
    if not chassis_config:
        return cleaned
    norm_target = _norm_port_token(cleaned)
    aliases = _get_chassis_port_aliases(chassis_config)
    for port_id, candidate_tokens in aliases:
        for tok in candidate_tokens:
            if _norm_port_token(tok) == norm_target:
                return port_id
    return cleaned


async def _send_telemetry_telegram_alert(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
    device_name: str,
    ip_address: str,
    group_id: Optional[int],
    title: str,
    body_lines: list[str],
) -> None:
    try:
        now_utc = datetime.now(timezone.utc)
        async with lock:
            tg_cfg = await load_telegram_settings_row(conn)
            if not tg_cfg.get("enabled") or not tg_cfg.get("bot_token"):
                return
            app_cfg = await load_settings_row(conn)
            if tg_cfg.get("quiet_hours_enabled") and is_within_quiet_hours(
                now_utc,
                app_cfg.get("timezone", "Asia/Jakarta"),
                tg_cfg.get("quiet_start", "22:00"),
                tg_cfg.get("quiet_end", "06:00"),
            ):
                return

            cur_g = await conn.execute("SELECT id, name, parent_id FROM groups")
            g_rows = await cur_g.fetchall()
            g_map = {int(r["id"]): (str(r["name"]), r["parent_id"]) for r in g_rows}
            group_path = _build_group_path_from_map(group_id, g_map) if group_id else "Root"
            ancestors = _get_ancestor_group_ids(group_id, g_map) if group_id else set()

            cur_r = await conn.execute("SELECT * FROM telegram_routes WHERE is_active = 1")
            routes = await cur_r.fetchall()

        target_routes: list[tuple[str, Optional[int]]] = []
        for r in routes:
            scope = str(r["group_scope"] or "selected")
            if scope == "all":
                target_routes.append((str(r["chat_id"]), r["thread_id"]))
            else:
                try:
                    gids = set(int(x) for x in json.loads(str(r["group_ids"] or "[]")))
                except Exception:
                    gids = set()
                if gids & ancestors:
                    target_routes.append((str(r["chat_id"]), r["thread_id"]))

        if not target_routes:
            return

        ts_str = format_telegram_timestamp(
            now_utc,
            app_cfg.get("timezone", "Asia/Jakarta"),
            app_cfg.get("time_format", "24h"),
        )
        msg_lines = [
            f"<b>{html.escape(title)}</b>",
            "",
            f"<b>Device:</b> {html.escape(device_name)}",
            f"<b>Group:</b> {html.escape(group_path)}",
        ]
        if tg_cfg.get("include_ip") and ip_address:
            msg_lines.append(f"<b>IP Address:</b> <code>{html.escape(ip_address)}</code>")
        msg_lines.extend(body_lines)
        msg_lines.append(f"<b>Time:</b> {html.escape(ts_str)}")
        text = "\n".join(msg_lines)

        bot_token = str(tg_cfg["bot_token"])
        # External HTTP I/O runs AFTER releasing db_lock
        for chat_id, thread_id in target_routes:
            await send_telegram_message(bot_token, chat_id, text, thread_id=thread_id)
    except Exception as exc:
        logger.debug("[telemetry-tg] alert failed: %s", exc)


async def _safe_walk(
    ip: str,
    cfg: dict[str, Any],
    oid: str,
    timeout_sec: float = 8.0,
    max_rows: int = 500,
    raw_octets: bool = False,
) -> list[tuple[str, Any]]:
    try:
        return await asyncio.wait_for(
            snmp_walk(ip, cfg, oid, max_rows=max_rows, raw_octets=raw_octets),
            timeout=timeout_sec,
        )
    except Exception:
        return []


async def discover_device_lldp_cdp(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_ids: Optional[list[int]] = None,
    auto_approve: bool = False,
) -> dict[str, Any]:
    """Walk LLDP-MIB and CISCO-CDP-MIB across devices and match neighbors to Pinger devices."""
    async with lock:
        cur = await conn.execute(
            "SELECT id, name, ip_address, chassis_config, is_active FROM devices WHERE is_active = 1"
        )
        all_devs = [dict(r) for r in await cur.fetchall()]
        cur_links = await conn.execute(
            "SELECT source_device_id, source_port_key, target_device_id, target_port_key FROM port_links"
        )
        existing_links = [dict(r) for r in await cur_links.fetchall()]

    dev_by_id: dict[int, dict[str, Any]] = {}
    dev_by_ip: dict[str, dict[str, Any]] = {}
    dev_by_name: dict[str, dict[str, Any]] = {}
    chassis_by_id: dict[int, Optional[dict[str, Any]]] = {}

    for d in all_devs:
        did = int(d["id"])
        dev_by_id[did] = d
        ip_str = str(d["ip_address"] or "").strip().lower()
        if ip_str:
            dev_by_ip[ip_str] = d
        nm = str(d["name"] or "").strip().lower()
        if nm:
            dev_by_name[nm] = d
            dev_by_name[nm.split(".")[0]] = d
        raw_ch = d.get("chassis_config")
        if raw_ch:
            try:
                chassis_by_id[did] = json.loads(str(raw_ch))
            except Exception:
                chassis_by_id[did] = None
        else:
            chassis_by_id[did] = None

    linked_ports: set[tuple[int, str]] = set()
    linked_pairs: set[tuple[int, str, int, str]] = set()
    for lk in existing_links:
        sd, sp = int(lk["source_device_id"]), str(lk["source_port_key"])
        td, tp = int(lk["target_device_id"]), str(lk["target_port_key"])
        linked_ports.add((sd, sp))
        linked_ports.add((td, tp))
        linked_pairs.add((sd, sp, td, tp))
        linked_pairs.add((td, tp, sd, sp))

    target_devs = [
        d for d in all_devs if not device_ids or int(d["id"]) in set(device_ids)
    ]

    dev_cfgs: dict[int, dict[str, Any]] = {}
    async with lock:
        for d in target_devs:
            did = int(d["id"])
            cfg, _, _ = await resolve_snmp_credentials(did, conn)
            if cfg is not None:
                dev_cfgs[did] = cfg

    candidates: list[dict[str, Any]] = []
    seen_candidate_keys: set[tuple[int, str, str, str]] = set()

    async def _scan_one(dev: dict[str, Any]) -> None:
        did = int(dev["id"])
        cfg = dev_cfgs.get(did)
        if not cfg:
            return
        ip = str(dev["ip_address"])
        dname = str(dev["name"])

        # Local interface map for CDP & LLDP fallback
        if_names_raw, if_descrs_raw = await asyncio.gather(
            _safe_walk(ip, cfg, OID_IF_NAME, timeout_sec=6.0),
            _safe_walk(ip, cfg, OID_IF_DESCR, timeout_sec=6.0),
        )
        if_map: dict[str, str] = {}
        for oid_s, val in if_descrs_raw:
            idx = oid_s.rsplit(".", 1)[-1]
            if_map[idx] = str(val).strip()
        for oid_s, val in if_names_raw:
            idx = oid_s.rsplit(".", 1)[-1]
            if str(val).strip():
                if_map[idx] = str(val).strip()

        # 1. LLDP-MIB
        lldp_loc_id, lldp_loc_desc, lldp_rem_sys, lldp_rem_pid, lldp_rem_pdesc, lldp_rem_man = await asyncio.gather(
            _safe_walk(ip, cfg, "1.0.8802.1.1.2.1.3.7.1.3", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.0.8802.1.1.2.1.3.7.1.4", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.0.8802.1.1.2.1.4.1.1.9", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.0.8802.1.1.2.1.4.1.1.7", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.0.8802.1.1.2.1.4.1.1.8", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.0.8802.1.1.2.1.4.2.1.4", timeout_sec=6.0),
        )
        loc_port_map: dict[str, str] = {}
        for oid_s, val in lldp_loc_id:
            pnum = oid_s.rsplit(".", 1)[-1]
            loc_port_map[pnum] = str(val).strip()
        for oid_s, val in lldp_loc_desc:
            pnum = oid_s.rsplit(".", 1)[-1]
            if str(val).strip() and pnum not in loc_port_map:
                loc_port_map[pnum] = str(val).strip()

        # Parse LLDP remote entries keyed by (timeMark, locPortNum, remIndex)
        rem_entries: dict[tuple[str, str, str], dict[str, str]] = {}
        for oid_s, val in lldp_rem_sys:
            parts = oid_s.split(".")
            if len(parts) >= 3:
                key = (parts[-3], parts[-2], parts[-1])
                rem_entries.setdefault(key, {})["sys_name"] = str(val).strip()
        for oid_s, val in lldp_rem_pid:
            parts = oid_s.split(".")
            if len(parts) >= 3:
                key = (parts[-3], parts[-2], parts[-1])
                rem_entries.setdefault(key, {})["port_id"] = str(val).strip()
        for oid_s, val in lldp_rem_pdesc:
            parts = oid_s.split(".")
            if len(parts) >= 3:
                key = (parts[-3], parts[-2], parts[-1])
                rem_entries.setdefault(key, {})["port_desc"] = str(val).strip()
        for oid_s, _val in lldp_rem_man:
            # Suffix format: <timeMark>.<locPortNum>.<remIndex>.1.4.<a.b.c.d>
            parts = oid_s.split(".")
            if len(parts) >= 9 and parts[-6] == "1" and parts[-5] == "4":
                key = (parts[-9], parts[-8], parts[-7])
                mgmt_ip = ".".join(parts[-4:])
                rem_entries.setdefault(key, {})["mgmt_ip"] = mgmt_ip

        for (_tm, loc_pnum, _ridx), info in rem_entries.items():
            loc_port_raw = loc_port_map.get(loc_pnum) or if_map.get(loc_pnum) or f"port-{loc_pnum}"
            rem_sys = info.get("sys_name", "")
            rem_port_raw = info.get("port_id") or info.get("port_desc") or ""
            rem_ip = info.get("mgmt_ip", "")
            if not rem_port_raw or (not rem_sys and not rem_ip):
                continue

            matched = dev_by_ip.get(rem_ip.lower()) if rem_ip else None
            if not matched and rem_sys:
                matched = dev_by_name.get(rem_sys.lower()) or dev_by_name.get(rem_sys.lower().split(".")[0])

            src_pk = _map_port_name_to_chassis_key(loc_port_raw, chassis_by_id.get(did))
            tgt_id = int(matched["id"]) if matched else None
            tgt_name = str(matched["name"]) if matched else (rem_sys or rem_ip)
            tgt_pk = (
                _map_port_name_to_chassis_key(rem_port_raw, chassis_by_id.get(tgt_id))
                if tgt_id is not None
                else rem_port_raw
            )

            ckey = (did, src_pk, str(tgt_id or rem_sys), tgt_pk)
            if ckey in seen_candidate_keys:
                continue
            seen_candidate_keys.add(ckey)

            is_self_loop = tgt_id == did and src_pk == tgt_pk
            already = bool(
                tgt_id is not None
                and (
                    (did, src_pk, tgt_id, tgt_pk) in linked_pairs
                    or (did, src_pk) in linked_ports
                    or (tgt_id, tgt_pk) in linked_ports
                )
            )
            candidates.append(
                {
                    "source_device_id": did,
                    "source_device_name": dname,
                    "source_port_key": src_pk,
                    "target_device_id": tgt_id,
                    "target_device_name": tgt_name,
                    "target_port_key": tgt_pk,
                    "remote_sys_name": rem_sys,
                    "remote_mgmt_ip": rem_ip,
                    "discovery_source": "lldp",
                    "already_linked": already,
                    "can_link": bool(tgt_id is not None and not is_self_loop and not already),
                }
            )

        # 2. CISCO-CDP-MIB
        cdp_dev, cdp_port, cdp_addr = await asyncio.gather(
            _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.23.1.2.1.1.6", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.23.1.2.1.1.7", timeout_sec=6.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.23.1.2.1.1.4", timeout_sec=6.0, raw_octets=True),
        )
        cdp_entries: dict[tuple[str, str], dict[str, str]] = {}
        for oid_s, val in cdp_dev:
            parts = oid_s.split(".")
            if len(parts) >= 2:
                cdp_entries.setdefault((parts[-2], parts[-1]), {})["sys_name"] = str(val).strip()
        for oid_s, val in cdp_port:
            parts = oid_s.split(".")
            if len(parts) >= 2:
                cdp_entries.setdefault((parts[-2], parts[-1]), {})["port"] = str(val).strip()
        for oid_s, val in cdp_addr:
            parts = oid_s.split(".")
            if len(parts) >= 2 and isinstance(val, (bytes, bytearray)) and len(val) == 4:
                cdp_entries.setdefault((parts[-2], parts[-1]), {})["mgmt_ip"] = ".".join(str(b) for b in val)

        for (if_idx, _didx), info in cdp_entries.items():
            loc_port_raw = if_map.get(if_idx) or f"if-{if_idx}"
            rem_sys = info.get("sys_name", "")
            rem_port_raw = info.get("port", "")
            rem_ip = info.get("mgmt_ip", "")
            if not rem_port_raw or (not rem_sys and not rem_ip):
                continue

            matched = dev_by_ip.get(rem_ip.lower()) if rem_ip else None
            if not matched and rem_sys:
                matched = dev_by_name.get(rem_sys.lower()) or dev_by_name.get(rem_sys.lower().split(".")[0])

            src_pk = _map_port_name_to_chassis_key(loc_port_raw, chassis_by_id.get(did))
            tgt_id = int(matched["id"]) if matched else None
            tgt_name = str(matched["name"]) if matched else (rem_sys or rem_ip)
            tgt_pk = (
                _map_port_name_to_chassis_key(rem_port_raw, chassis_by_id.get(tgt_id))
                if tgt_id is not None
                else rem_port_raw
            )

            ckey = (did, src_pk, str(tgt_id or rem_sys), tgt_pk)
            if ckey in seen_candidate_keys:
                continue
            seen_candidate_keys.add(ckey)

            is_self_loop = tgt_id == did and src_pk == tgt_pk
            already = bool(
                tgt_id is not None
                and (
                    (did, src_pk, tgt_id, tgt_pk) in linked_pairs
                    or (did, src_pk) in linked_ports
                    or (tgt_id, tgt_pk) in linked_ports
                )
            )
            candidates.append(
                {
                    "source_device_id": did,
                    "source_device_name": dname,
                    "source_port_key": src_pk,
                    "target_device_id": tgt_id,
                    "target_device_name": tgt_name,
                    "target_port_key": tgt_pk,
                    "remote_sys_name": rem_sys,
                    "remote_mgmt_ip": rem_ip,
                    "discovery_source": "cdp",
                    "already_linked": already,
                    "can_link": bool(tgt_id is not None and not is_self_loop and not already),
                }
            )

    await asyncio.gather(*(_scan_one(d) for d in target_devs), return_exceptions=True)

    auto_created = 0
    if auto_approve and candidates:
        now_iso = utc_now_iso()
        async with lock:
            for c in candidates:
                if not c["can_link"] or c["target_device_id"] is None:
                    continue
                sd, sp = int(c["source_device_id"]), str(c["source_port_key"])
                td, tp = int(c["target_device_id"]), str(c["target_port_key"])
                if (sd, sp) in linked_ports or (td, tp) in linked_ports:
                    continue
                try:
                    await conn.execute(
                        """
                        INSERT INTO port_links (
                            source_device_id, source_port_key, target_device_id, target_port_key,
                            cable_type, link_speed, discovery_source, notes, created_at, updated_at
                        )
                        VALUES (?, ?, ?, ?, 'fiber_sm', '', ?, 'Auto-discovered', ?, ?)
                        """,
                        (sd, sp, td, tp, c["discovery_source"], now_iso, now_iso),
                    )
                    linked_ports.add((sd, sp))
                    linked_ports.add((td, tp))
                    c["already_linked"] = True
                    c["can_link"] = False
                    auto_created += 1
                except Exception:
                    pass
            if auto_created > 0:
                await conn.commit()
                hub.broadcast("topology_update", {"auto_created": auto_created, "updated_at": now_iso})

    return {
        "scanned_devices": len(target_devs),
        "candidates": candidates,
        "auto_created_count": auto_created,
    }


async def _collect_optical_and_hardware(
    ip: str,
    cfg: dict[str, Any],
    chassis_cfg: Optional[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Collect multi-vendor Optical DDM & Hardware Sensors (MikroTik, Huawei, Cisco, FortiGate)."""
    optical_rows: list[dict[str, Any]] = []
    hw_rows: list[dict[str, Any]] = []

    # MikroTik Optical Table (1.3.6.1.4.1.14988.1.1.19.1.1)
    mt_opt_names = await _safe_walk(ip, cfg, "1.3.6.1.4.1.14988.1.1.19.1.1.2", timeout_sec=5.0)
    if mt_opt_names:
        mt_temp, mt_volt, mt_bias, mt_tx, mt_rx = await asyncio.gather(
            _safe_walk(ip, cfg, "1.3.6.1.4.1.14988.1.1.19.1.1.3", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.14988.1.1.19.1.1.4", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.14988.1.1.19.1.1.5", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.14988.1.1.19.1.1.6", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.14988.1.1.19.1.1.7", timeout_sec=5.0),
        )
        t_map = {o.rsplit(".", 1)[-1]: _safe_float(v) for o, v in mt_temp}
        v_map = {o.rsplit(".", 1)[-1]: _safe_float(v) for o, v in mt_volt}
        b_map = {o.rsplit(".", 1)[-1]: _safe_float(v) for o, v in mt_bias}
        tx_map = {o.rsplit(".", 1)[-1]: _normalize_dbm(v) for o, v in mt_tx}
        rx_map = {o.rsplit(".", 1)[-1]: _normalize_dbm(v) for o, v in mt_rx}

        for oid_s, name_val in mt_opt_names:
            idx = oid_s.rsplit(".", 1)[-1]
            iface_name = str(name_val).strip()
            if not iface_name:
                continue
            rx_dbm = rx_map.get(idx)
            tx_dbm = tx_map.get(idx)
            temp_raw = t_map.get(idx)
            temp_c = round(temp_raw / 10.0, 1) if temp_raw is not None and abs(temp_raw) > 150 else temp_raw
            volt_raw = v_map.get(idx)
            volt_v = round(volt_raw / 1000.0, 2) if volt_raw is not None and volt_raw > 20 else volt_raw
            bias_ma = b_map.get(idx)
            pk = _map_port_name_to_chassis_key(iface_name, chassis_cfg)
            optical_rows.append(
                {
                    "port_key": pk,
                    "interface_name": iface_name,
                    "rx_power_dbm": rx_dbm,
                    "tx_power_dbm": tx_dbm,
                    "temperature_c": temp_c,
                    "voltage_v": volt_v,
                    "bias_current_ma": bias_ma,
                    "health_status": _evaluate_optical_health(rx_dbm, temp_c),
                }
            )

    # MikroTik Health (1.3.6.1.4.1.14988.1.1.3)
    mt_hl_res = None
    try:
        mt_hl_res = await asyncio.wait_for(
            snmp_get(
                ip,
                cfg,
                [
                    "1.3.6.1.4.1.14988.1.1.3.10.0",
                    "1.3.6.1.4.1.14988.1.1.3.11.0",
                    "1.3.6.1.4.1.14988.1.1.3.15.0",
                    "1.3.6.1.4.1.14988.1.1.3.16.0",
                    "1.3.6.1.4.1.14988.1.1.3.17.0",
                    "1.3.6.1.4.1.14988.1.1.3.18.0",
                ],
            ),
            timeout=4.0,
        )
    except Exception:
        mt_hl_res = None

    if mt_hl_res:
        t_val = _safe_float(mt_hl_res.get("1.3.6.1.4.1.14988.1.1.3.10.0"))
        if t_val is not None:
            tc = round(t_val / 10.0, 1) if abs(t_val) > 150 else round(t_val, 1)
            st = "critical" if tc > 75 else ("warning" if tc > 65 else "ok")
            hw_rows.append({"sensor_key": "chassis_temp", "sensor_type": "temperature", "label": "Chassis Temp", "numeric_value": tc, "unit": "°C", "status": st})
        for idx, oid_p in enumerate(["1.3.6.1.4.1.14988.1.1.3.15.0", "1.3.6.1.4.1.14988.1.1.3.16.0"], start=1):
            pv = mt_hl_res.get(oid_p)
            if pv is not None:
                p_ok = str(pv).strip().lower() in ("1", "ok", "true")
                hw_rows.append({"sensor_key": f"psu_{idx}", "sensor_type": "psu", "label": f"PSU {idx}", "numeric_value": 1.0 if p_ok else 0.0, "unit": "", "status": "ok" if p_ok else "critical"})
        for idx, oid_f in enumerate(["1.3.6.1.4.1.14988.1.1.3.17.0", "1.3.6.1.4.1.14988.1.1.3.18.0"], start=1):
            fv = _safe_float(mt_hl_res.get(oid_f))
            if fv is not None:
                hw_rows.append({"sensor_key": f"fan_{idx}", "sensor_type": "fan", "label": f"Fan {idx}", "numeric_value": round(fv, 0), "unit": "RPM", "status": "ok" if fv > 0 else "critical"})

    # Huawei VRP Optical & Entity Health (if no MikroTik optical found)
    if not optical_rows:
        hw_opt_rx = await _safe_walk(ip, cfg, "1.3.6.1.4.1.2011.5.25.31.1.1.3.1.4", timeout_sec=5.0)
        if hw_opt_rx:
            hw_opt_tx, hw_opt_temp, ent_names = await asyncio.gather(
                _safe_walk(ip, cfg, "1.3.6.1.4.1.2011.5.25.31.1.1.3.1.5", timeout_sec=5.0),
                _safe_walk(ip, cfg, "1.3.6.1.4.1.2011.5.25.31.1.1.3.1.1", timeout_sec=5.0),
                _safe_walk(ip, cfg, "1.3.6.1.2.1.47.1.1.1.1.7", timeout_sec=5.0),
            )
            ename_map = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in ent_names}
            tx_map = {o.rsplit(".", 1)[-1]: _normalize_dbm(v, "0.01dbm") for o, v in hw_opt_tx}
            t_map = {o.rsplit(".", 1)[-1]: _safe_float(v) for o, v in hw_opt_temp}
            for oid_s, rx_val in hw_opt_rx:
                idx = oid_s.rsplit(".", 1)[-1]
                iface_name = ename_map.get(idx) or f"Port-{idx}"
                rx_dbm = _normalize_dbm(rx_val, "0.01dbm")
                tx_dbm = tx_map.get(idx)
                temp_c = t_map.get(idx)
                pk = _map_port_name_to_chassis_key(iface_name, chassis_cfg)
                optical_rows.append(
                    {
                        "port_key": pk,
                        "interface_name": iface_name,
                        "rx_power_dbm": rx_dbm,
                        "tx_power_dbm": tx_dbm,
                        "temperature_c": temp_c,
                        "voltage_v": None,
                        "bias_current_ma": None,
                        "health_status": _evaluate_optical_health(rx_dbm, temp_c),
                    }
                )

    # FortiGate Hardware Sensors (1.3.6.1.4.1.12356.101.4.3.2.1)
    if not hw_rows:
        fg_names = await _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.4.3.2.1.2", timeout_sec=5.0)
        if fg_names:
            fg_vals, fg_alarms = await asyncio.gather(
                _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.4.3.2.1.3", timeout_sec=5.0),
                _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.4.3.2.1.4", timeout_sec=5.0),
            )
            val_map = {o.rsplit(".", 1)[-1]: _safe_float(v) for o, v in fg_vals}
            alm_map = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in fg_alarms}
            for oid_s, nval in fg_names:
                idx = oid_s.rsplit(".", 1)[-1]
                label = str(nval).strip()
                if not label:
                    continue
                low = label.lower()
                stype = "psu" if ("ps" in low or "power" in low) else ("fan" if "fan" in low else "temperature")
                unit = "°C" if stype == "temperature" else ("RPM" if stype == "fan" else "")
                alarm = alm_map.get(idx, "0")
                st = "critical" if alarm == "1" else "ok"
                hw_rows.append(
                    {
                        "sensor_key": f"fg_{idx}",
                        "sensor_type": stype,
                        "label": label,
                        "numeric_value": val_map.get(idx),
                        "unit": unit,
                        "status": st,
                    }
                )

    # Cisco ENVMON fallback
    if not hw_rows:
        c_temp_descr = await _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.13.1.3.1.2", timeout_sec=4.0)
        if c_temp_descr:
            c_temp_val, c_temp_st = await asyncio.gather(
                _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.13.1.3.1.3", timeout_sec=4.0),
                _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.13.1.3.1.6", timeout_sec=4.0),
            )
            vmap = {o.rsplit(".", 1)[-1]: _safe_float(v) for o, v in c_temp_val}
            smap = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in c_temp_st}
            for oid_s, lbl in c_temp_descr:
                idx = oid_s.rsplit(".", 1)[-1]
                st_code = smap.get(idx, "1")
                st = "critical" if st_code in ("3", "4") else ("warning" if st_code == "2" else "ok")
                hw_rows.append({"sensor_key": f"cisco_temp_{idx}", "sensor_type": "temperature", "label": str(lbl).strip(), "numeric_value": vmap.get(idx), "unit": "°C", "status": st})

        c_psu_descr = await _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.13.1.5.1.2", timeout_sec=4.0)
        if c_psu_descr:
            c_psu_st = await _safe_walk(ip, cfg, "1.3.6.1.4.1.9.9.13.1.5.1.3", timeout_sec=4.0)
            psmap = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in c_psu_st}
            for oid_s, lbl in c_psu_descr:
                idx = oid_s.rsplit(".", 1)[-1]
                st_code = psmap.get(idx, "1")
                st = "ok" if st_code == "1" else ("absent" if st_code == "5" else ("warning" if st_code == "2" else "critical"))
                hw_rows.append({"sensor_key": f"cisco_psu_{idx}", "sensor_type": "psu", "label": str(lbl).strip(), "numeric_value": 1.0 if st == "ok" else 0.0, "unit": "", "status": st})

    return optical_rows, hw_rows


_BGP_STATE_MAP = {
    "1": "idle",
    "2": "connect",
    "3": "active",
    "4": "opensent",
    "5": "openconfirm",
    "6": "established",
}


async def _collect_bgp_and_ipsec(
    ip: str,
    cfg: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Collect BGP4-MIB peers and multi-vendor IPSec Phase-2 tunnels."""
    bgp_rows: list[dict[str, Any]] = []
    ipsec_rows: list[dict[str, Any]] = []

    # 1. BGP4-MIB (1.3.6.1.2.1.15.3.1)
    bgp_states = await _safe_walk(ip, cfg, "1.3.6.1.2.1.15.3.1.2", timeout_sec=5.0)
    if bgp_states:
        bgp_asn, bgp_uptime, bgp_err = await asyncio.gather(
            _safe_walk(ip, cfg, "1.3.6.1.2.1.15.3.1.9", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.2.1.15.3.1.16", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.2.1.15.3.1.14", timeout_sec=5.0),
        )
        asn_map = {
            ".".join(o.split(".")[-4:]): iv
            for o, v in bgp_asn
            if (iv := _safe_int(v)) is not None
        }
        up_map = {
            ".".join(o.split(".")[-4:]): iv
            for o, v in bgp_uptime
            if (iv := _safe_int(v)) is not None
        }
        err_map = {".".join(o.split(".")[-4:]): str(v).strip() for o, v in bgp_err}

        for oid_s, st_val in bgp_states:
            parts = oid_s.split(".")
            if len(parts) < 4:
                continue
            peer_ip = ".".join(parts[-4:])
            state_str = _BGP_STATE_MAP.get(str(st_val).strip(), "idle")
            bgp_rows.append(
                {
                    "peer_ip": peer_ip,
                    "remote_asn": asn_map.get(peer_ip),
                    "peer_description": "",
                    "session_state": state_str,
                    "accepted_prefixes": 0,
                    "uptime_seconds": up_map.get(peer_ip, 0),
                    "last_error": err_map.get(peer_ip, ""),
                }
            )

    # 2. FortiGate IPSec (1.3.6.1.4.1.12356.101.12.2.2.1)
    fg_p1 = await _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.2", timeout_sec=5.0)
    if fg_p1:
        fg_p2, fg_rem, fg_loc, fg_rx, fg_tx, fg_st = await asyncio.gather(
            _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.3", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.4", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.6", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.18", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.19", timeout_sec=5.0),
            _safe_walk(ip, cfg, "1.3.6.1.4.1.12356.101.12.2.2.1.20", timeout_sec=5.0),
        )
        p2_map = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in fg_p2}
        rem_map = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in fg_rem}
        loc_map = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in fg_loc}
        rx_map = {o.rsplit(".", 1)[-1]: int(float(v)) for o, v in fg_rx if _safe_float(v) is not None}
        tx_map = {o.rsplit(".", 1)[-1]: int(float(v)) for o, v in fg_tx if _safe_float(v) is not None}
        st_map = {o.rsplit(".", 1)[-1]: str(v).strip() for o, v in fg_st}

        for oid_s, tname_val in fg_p1:
            idx = oid_s.rsplit(".", 1)[-1]
            tname = str(tname_val).strip()
            if not tname:
                continue
            st_val = st_map.get(idx, "1")
            ipsec_rows.append(
                {
                    "tunnel_name": tname,
                    "phase2_name": p2_map.get(idx, ""),
                    "local_gateway": loc_map.get(idx, ""),
                    "remote_gateway": rem_map.get(idx, ""),
                    "status": "up" if st_val == "2" else "down",
                    "rx_bytes": rx_map.get(idx, 0),
                    "tx_bytes": tx_map.get(idx, 0),
                    "uptime_seconds": 0,
                }
            )

    return bgp_rows, ipsec_rows


async def poll_device_telemetry(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device: dict[str, Any],
    cfg: dict[str, Any],
) -> None:
    """Poll optical DDM, hardware sensors, BGP peers, and IPSec tunnels for one device with isolation."""
    did = int(device["id"])
    dname = str(device["name"])
    ip = str(device["ip_address"])
    gid = device.get("group_id")
    chassis_cfg = None
    if device.get("chassis_config"):
        try:
            chassis_cfg = json.loads(str(device["chassis_config"]))
        except Exception:
            chassis_cfg = None

    try:
        (optical_rows, hw_rows), (bgp_rows, ipsec_rows) = await asyncio.wait_for(
            asyncio.gather(
                _collect_optical_and_hardware(ip, cfg, chassis_cfg),
                _collect_bgp_and_ipsec(ip, cfg),
            ),
            timeout=25.0,
        )
    except Exception:
        return

    now_iso = utc_now_iso()
    alerts_to_send: list[tuple[str, list[str]]] = []
    push_optical_alerts: list[tuple[str, str, str, str]] = []

    async with lock:
        # 1. Optical DDM
        if optical_rows:
            for o in optical_rows:
                pk = o["port_key"]
                await conn.execute(
                    """
                    INSERT INTO optical_ddm_metrics (
                        device_id, port_key, interface_name, rx_power_dbm, tx_power_dbm,
                        temperature_c, voltage_v, bias_current_ma, health_status, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(device_id, port_key) DO UPDATE SET
                        interface_name = excluded.interface_name,
                        rx_power_dbm = excluded.rx_power_dbm,
                        tx_power_dbm = excluded.tx_power_dbm,
                        temperature_c = excluded.temperature_c,
                        voltage_v = excluded.voltage_v,
                        bias_current_ma = excluded.bias_current_ma,
                        health_status = excluded.health_status,
                        updated_at = excluded.updated_at
                    """,
                    (
                        did,
                        pk,
                        o["interface_name"],
                        o["rx_power_dbm"],
                        o["tx_power_dbm"],
                        o["temperature_c"],
                        o["voltage_v"],
                        o["bias_current_ma"],
                        o["health_status"],
                        now_iso,
                    ),
                )
                await conn.execute(
                    """
                    INSERT INTO optical_ddm_logs (
                        device_id, port_key, rx_power_dbm, tx_power_dbm, temperature_c, recorded_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (did, pk, o["rx_power_dbm"], o["tx_power_dbm"], o["temperature_c"], now_iso),
                )
                # Anti-flap 2-cycle threshold counter
                key = (did, pk)
                st = o["health_status"]
                if st in ("warning", "critical", "los"):
                    cnt = _OPTICAL_FAIL_COUNTS.get(key, 0) + 1
                    _OPTICAL_FAIL_COUNTS[key] = cnt
                    if cnt >= 2 and _OPTICAL_ALERTED_STATE.get(key) != st:
                        _OPTICAL_ALERTED_STATE[key] = st
                        rx_disp = f"{o['rx_power_dbm']} dBm" if o.get("rx_power_dbm") is not None else "N/A"
                        push_optical_alerts.append(
                            (
                                f"Optical {st.upper()}: {dname}",
                                f"Optical Alert: {dname} [{o['interface_name']}] Rx {rx_disp}",
                                f"optical-{did}-{pk}",
                                "warning" if st == "warning" else "critical",
                            )
                        )
                        alerts_to_send.append(
                            (
                                f"OPTICAL {st.upper()} — {o['interface_name']}",
                                [
                                    f"<b>Port:</b> {html.escape(o['interface_name'])}",
                                    f"<b>Rx Power:</b> {o['rx_power_dbm']} dBm",
                                    f"<b>Tx Power:</b> {o['tx_power_dbm']} dBm",
                                    f"<b>Temp:</b> {o['temperature_c']} °C",
                                ],
                            )
                        )
                else:
                    _OPTICAL_FAIL_COUNTS[key] = 0
                    _OPTICAL_ALERTED_STATE.pop(key, None)

        # 2. Hardware Sensors
        if hw_rows:
            for h in hw_rows:
                sk = h["sensor_key"]
                await conn.execute(
                    """
                    INSERT INTO device_hardware_sensors (
                        device_id, sensor_key, sensor_type, label, numeric_value, unit, status, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(device_id, sensor_key) DO UPDATE SET
                        sensor_type = excluded.sensor_type,
                        label = excluded.label,
                        numeric_value = excluded.numeric_value,
                        unit = excluded.unit,
                        status = excluded.status,
                        updated_at = excluded.updated_at
                    """,
                    (did, sk, h["sensor_type"], h["label"], h["numeric_value"], h["unit"], h["status"], now_iso),
                )
                key = (did, sk)
                st = h["status"]
                if st in ("warning", "critical", "absent"):
                    cnt = _HW_FAIL_COUNTS.get(key, 0) + 1
                    _HW_FAIL_COUNTS[key] = cnt
                    if cnt >= 2 and _HW_ALERTED_STATE.get(key) != st:
                        _HW_ALERTED_STATE[key] = st
                        alerts_to_send.append(
                            (
                                f"HARDWARE {st.upper()} — {h['label']}",
                                [
                                    f"<b>Sensor:</b> {html.escape(h['label'])} ({h['sensor_type']})",
                                    f"<b>Value:</b> {h['numeric_value']} {h['unit']}",
                                ],
                            )
                        )
                else:
                    _HW_FAIL_COUNTS[key] = 0
                    _HW_ALERTED_STATE.pop(key, None)

        # 3. BGP Peers
        if bgp_rows:
            cur_prev_bgp = await conn.execute(
                "SELECT peer_ip, session_state FROM bgp_peers WHERE device_id = ?",
                (did,),
            )
            prev_bgp_map = {str(r["peer_ip"]): str(r["session_state"]) for r in await cur_prev_bgp.fetchall()}
            for b in bgp_rows:
                prev_st = prev_bgp_map.get(b["peer_ip"])
                await conn.execute(
                    """
                    INSERT INTO bgp_peers (
                        device_id, peer_ip, remote_asn, peer_description, session_state,
                        accepted_prefixes, uptime_seconds, last_error, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(device_id, peer_ip) DO UPDATE SET
                        remote_asn = excluded.remote_asn,
                        peer_description = excluded.peer_description,
                        session_state = excluded.session_state,
                        accepted_prefixes = excluded.accepted_prefixes,
                        uptime_seconds = excluded.uptime_seconds,
                        last_error = excluded.last_error,
                        updated_at = excluded.updated_at
                    """,
                    (
                        did,
                        b["peer_ip"],
                        b["remote_asn"],
                        b["peer_description"],
                        b["session_state"],
                        b["accepted_prefixes"],
                        b["uptime_seconds"],
                        b["last_error"],
                        now_iso,
                    ),
                )
                if prev_st == "established" and b["session_state"] != "established":
                    alerts_to_send.append(
                        (
                            f"BGP PEER DOWN — {b['peer_ip']}",
                            [
                                f"<b>Peer IP:</b> <code>{html.escape(b['peer_ip'])}</code>",
                                f"<b>Remote AS:</b> {b['remote_asn']}",
                                f"<b>State:</b> {b['session_state']}",
                            ],
                        )
                    )

        # 4. IPSec Tunnels
        if ipsec_rows:
            cur_prev_ipsec = await conn.execute(
                "SELECT tunnel_name, phase2_name, status FROM ipsec_tunnels WHERE device_id = ?",
                (did,),
            )
            prev_ipsec_map = {
                (str(r["tunnel_name"]), str(r["phase2_name"])): str(r["status"])
                for r in await cur_prev_ipsec.fetchall()
            }
            for t in ipsec_rows:
                prev_st = prev_ipsec_map.get((t["tunnel_name"], t["phase2_name"]))
                await conn.execute(
                    """
                    INSERT INTO ipsec_tunnels (
                        device_id, tunnel_name, phase2_name, local_gateway, remote_gateway,
                        status, rx_bytes, tx_bytes, uptime_seconds, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(device_id, tunnel_name, phase2_name) DO UPDATE SET
                        local_gateway = excluded.local_gateway,
                        remote_gateway = excluded.remote_gateway,
                        status = excluded.status,
                        rx_bytes = excluded.rx_bytes,
                        tx_bytes = excluded.tx_bytes,
                        uptime_seconds = excluded.uptime_seconds,
                        updated_at = excluded.updated_at
                    """,
                    (
                        did,
                        t["tunnel_name"],
                        t["phase2_name"],
                        t["local_gateway"],
                        t["remote_gateway"],
                        t["status"],
                        t["rx_bytes"],
                        t["tx_bytes"],
                        t["uptime_seconds"],
                        now_iso,
                    ),
                )
                if prev_st == "up" and t["status"] == "down":
                    alerts_to_send.append(
                        (
                            f"IPSEC TUNNEL DOWN — {t['tunnel_name']}",
                            [
                                f"<b>Tunnel:</b> {html.escape(t['tunnel_name'])}",
                                f"<b>Remote GW:</b> <code>{html.escape(t['remote_gateway'])}</code>",
                            ],
                        )
                    )

        if optical_rows or hw_rows or bgp_rows or ipsec_rows:
            await conn.commit()

    if optical_rows:
        hub.broadcast("optical_update", {"device_id": did, "updated_at": now_iso})
    if hw_rows:
        hub.broadcast("hardware_update", {"device_id": did, "updated_at": now_iso})
    if bgp_rows or ipsec_rows:
        hub.broadcast("bgp_vpn_update", {"device_id": did, "updated_at": now_iso})

    for title, body_lines in alerts_to_send:
        await _send_telemetry_telegram_alert(conn, lock, did, dname, ip, gid, title, body_lines)

    for p_title, p_body, p_tag, p_sev in push_optical_alerts:
        _spawn_bg(
            send_web_push_alert(
                title=p_title,
                body=p_body,
                tag=p_tag,
                url=f"/devices/{did}",
                severity=p_sev,
                conn=conn,
                lock=lock,
            )
        )


async def _poll_device_telemetry_bounded(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    d: dict[str, Any],
    cfg: dict[str, Any],
) -> None:
    async with _TELEMETRY_SEMAPHORE:
        await poll_device_telemetry(conn, lock, d, cfg)


async def telemetry_polling_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    """Background loop polling Optical DDM, Hardware Sensors, BGP, and IPSec every 60 seconds."""
    await asyncio.sleep(10)
    while True:
        try:
            async with lock:
                cur = await conn.execute(
                    "SELECT id, name, ip_address, group_id, chassis_config FROM devices WHERE is_active = 1"
                )
                devs = [dict(r) for r in await cur.fetchall()]
                dev_cfgs: list[tuple[dict[str, Any], dict[str, Any]]] = []
                for d in devs:
                    cfg, _, _ = await resolve_snmp_credentials(int(d["id"]), conn)
                    if cfg is not None:
                        dev_cfgs.append((d, cfg))

            if dev_cfgs:
                await asyncio.gather(
                    *(_poll_device_telemetry_bounded(conn, lock, d, cfg) for d, cfg in dev_cfgs),
                    return_exceptions=True,
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("[telemetry-worker] error: %s", exc)
        await asyncio.sleep(60)
