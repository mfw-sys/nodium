from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import socket
import ssl
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlparse

import aiosqlite
import dns.asyncresolver
import httpx
from cryptography import x509

from db import utc_now_iso
from notifier import build_notification_context, create_in_app_notification, dispatch_notification
from sse import hub

logger = logging.getLogger("pinger.synthetic")

MAX_HTTP_BODY_BYTES = 256 * 1024
SYNTHETIC_SEMAPHORE = asyncio.Semaphore(20)
_BLOCKED_HOSTS = {
    "169.254.169.254",
    "169.254.170.2",
    "fd00:ec2::254",
    "metadata.google.internal",
    "metadata.azure.internal",
}
_BLOCKED_IPS = {
    ipaddress.ip_address("169.254.169.254"),
    ipaddress.ip_address("169.254.170.2"),
    ipaddress.ip_address("fd00:ec2::254"),
}
_bg_tasks: set[asyncio.Task[Any]] = set()
_prune_counter = 0


def _spawn_bg(coro: Any) -> None:
    task = asyncio.create_task(coro)
    _bg_tasks.add(task)
    task.add_done_callback(_bg_tasks.discard)


def _extract_host_and_port(monitor_type: str, target: str, config: dict[str, Any]) -> tuple[str, Optional[int]]:
    t = (target or "").strip()
    if monitor_type == "http":
        parsed = urlparse(t if "://" in t else f"https://{t}")
        host = (parsed.hostname or "").strip()
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        return host, port
    if monitor_type in ("tcp", "ssl"):
        default_port = 443 if monitor_type == "ssl" else 80
        cfg_port = config.get("port")
        if "://" in t:
            parsed = urlparse(t)
            host = (parsed.hostname or "").strip()
            port = int(cfg_port or parsed.port or default_port)
            return host, port
        if t.startswith("[") and "]" in t:
            bracket_end = t.index("]")
            host = t[1:bracket_end]
            rest = t[bracket_end + 1 :]
            if rest.startswith(":") and rest[1:].isdigit():
                return host, int(cfg_port or rest[1:])
            return host, int(cfg_port or default_port)
        if t.count(":") == 1:
            h_part, p_part = t.split(":", 1)
            if p_part.isdigit():
                return h_part.strip(), int(cfg_port or p_part)
        return t, int(cfg_port or default_port)
    # dns
    if "://" in t:
        return (urlparse(t).hostname or t).strip(), None
    return t, None


async def validate_target_safety(host: str) -> None:
    h = (host or "").strip().lower().rstrip(".")
    if not h:
        raise ValueError("Target host is empty")
    if h in _BLOCKED_HOSTS:
        raise ValueError(f"Blocked cloud metadata target: {host}")
    try:
        ip_obj = ipaddress.ip_address(h)
        if ip_obj in _BLOCKED_IPS:
            raise ValueError(f"Blocked cloud metadata IP: {host}")
        return
    except ValueError:
        pass

    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, h, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
        for info in infos:
            addr_str = info[4][0].split("%")[0]
            try:
                resolved_ip = ipaddress.ip_address(addr_str)
                if resolved_ip in _BLOCKED_IPS:
                    raise ValueError(f"Target resolves to blocked metadata IP: {addr_str}")
            except ValueError as ve:
                if "blocked" in str(ve).lower():
                    raise
    except socket.gaierror:
        # Let the actual probe report DNS resolution failure
        return


def _match_http_status(status_code: int, expected_expr: str) -> bool:
    expr = (expected_expr or "200-299").strip()
    if not expr:
        return 200 <= status_code <= 299
    for part in expr.split(","):
        p = part.strip()
        if not p:
            continue
        if "-" in p:
            lo_s, hi_s = p.split("-", 1)
            if lo_s.strip().isdigit() and hi_s.strip().isdigit():
                if int(lo_s.strip()) <= status_code <= int(hi_s.strip()):
                    return True
        elif p.isdigit() and status_code == int(p):
            return True
    return False


def _extract_json_path(data: Any, dot_path: str) -> Any:
    cur = data
    for seg in dot_path.split("."):
        s = seg.strip()
        if not s:
            continue
        if isinstance(cur, dict) and s in cur:
            cur = cur[s]
        elif isinstance(cur, list) and s.isdigit() and 0 <= int(s) < len(cur):
            cur = cur[int(s)]
        else:
            return None
    return cur


def _inspect_tls_cert_sync(host: str, port: int, sni_host: str, timeout_sec: float) -> dict[str, Any]:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    with socket.create_connection((host, port), timeout=timeout_sec) as sock:
        with ctx.wrap_socket(sock, server_hostname=sni_host or host) as ssock:
            der_bytes = ssock.getpeercert(binary_form=True)
    if not der_bytes:
        raise ValueError("Server did not present a TLS certificate")
    cert = x509.load_der_x509_certificate(der_bytes)
    not_after = getattr(cert, "not_valid_after_utc", None)
    if not_after is None:
        not_after = cert.not_valid_after.replace(tzinfo=timezone.utc)
    now_utc = datetime.now(timezone.utc)
    days_remaining = int((not_after - now_utc).total_seconds() // 86400)

    cn = ""
    for attr in cert.subject.get_attributes_for_oid(x509.NameOID.COMMON_NAME):
        cn = str(attr.value)
        break
    if not cn:
        try:
            san = cert.extensions.get_extension_for_oid(x509.ExtensionOID.SUBJECT_ALTERNATIVE_NAME)
            names = san.value.get_values_for_type(x509.DNSName)
            if names:
                cn = str(names[0])
        except Exception:
            pass

    issuer_parts = []
    for attr in cert.issuer.get_attributes_for_oid(x509.NameOID.COMMON_NAME):
        issuer_parts.append(str(attr.value))
    if not issuer_parts:
        for attr in cert.issuer.get_attributes_for_oid(x509.NameOID.ORGANIZATION_NAME):
            issuer_parts.append(str(attr.value))
    issuer = ", ".join(issuer_parts) or "Unknown Issuer"
    return {
        "days_remaining": days_remaining,
        "issuer": issuer,
        "cn": cn or host,
        "not_after": not_after.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


async def _run_tcp_probe(host: str, port: int, timeout_sec: float) -> dict[str, Any]:
    t0 = time.perf_counter()
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout_sec)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
        return {
            "ok": True,
            "latency_ms": latency_ms,
            "http_status": None,
            "ssl": None,
            "message": f"TCP {host}:{port} connected in {latency_ms} ms",
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "http_status": None,
            "ssl": None,
            "message": f"TCP {host}:{port} failed: {exc or exc.__class__.__name__}",
        }


async def _run_http_probe(target: str, config: dict[str, Any]) -> dict[str, Any]:
    url = target.strip()
    if "://" not in url:
        url = f"https://{url}"
    parsed = urlparse(url)
    host = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    method = str(config.get("method") or "GET").upper()
    if method not in ("GET", "HEAD", "POST"):
        method = "GET"
    timeout_sec = max(1.0, min(60.0, float(config.get("timeout_sec") or 10)))
    follow_redirects = bool(config.get("follow_redirects", True))
    ignore_tls_errors = bool(config.get("ignore_tls_errors", False))
    expected_status = str(config.get("expected_status") or "200-299")
    keyword_expect = str(config.get("keyword_expect") or "").strip()
    keyword_absent = str(config.get("keyword_absent") or "").strip()
    json_key_path = str(config.get("json_key_path") or "").strip()
    json_expected_value = str(config.get("json_expected_value") or "").strip()
    check_ssl = bool(config.get("check_ssl", True)) and parsed.scheme == "https"

    headers: dict[str, str] = {"User-Agent": "nodium-synthetic/1.0"}
    for h in config.get("headers") or []:
        if isinstance(h, dict) and str(h.get("key") or "").strip():
            headers[str(h["key"]).strip()] = str(h.get("value") or "")
    req_body = str(config.get("request_body") or "")

    t0 = time.perf_counter()
    http_status: Optional[int] = None
    ssl_info: Optional[dict[str, Any]] = None
    try:
        async with httpx.AsyncClient(
            timeout=timeout_sec,
            follow_redirects=follow_redirects,
            verify=not ignore_tls_errors,
        ) as client:
            async with client.stream(
                method,
                url,
                headers=headers,
                content=req_body.encode("utf-8") if method == "POST" and req_body else None,
            ) as resp:
                http_status = resp.status_code
                chunks: list[bytes] = []
                total_read = 0
                async for chunk in resp.aiter_bytes():
                    remaining = MAX_HTTP_BODY_BYTES - total_read
                    if remaining <= 0:
                        break
                    chunks.append(chunk[:remaining])
                    total_read += min(len(chunk), remaining)
                body_text = b"".join(chunks).decode("utf-8", errors="replace")
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        if check_ssl and host:
            try:
                ssl_info = await asyncio.to_thread(
                    _inspect_tls_cert_sync, host, port, host, min(timeout_sec, 8.0)
                )
            except Exception:
                ssl_info = None

        if not _match_http_status(http_status, expected_status):
            return {
                "ok": False,
                "latency_ms": latency_ms,
                "http_status": http_status,
                "ssl": ssl_info,
                "message": f"Unexpected HTTP {http_status} (expected {expected_status})",
            }
        if keyword_expect and keyword_expect not in body_text:
            return {
                "ok": False,
                "latency_ms": latency_ms,
                "http_status": http_status,
                "ssl": ssl_info,
                "message": f"Expected keyword '{keyword_expect}' not found",
            }
        if keyword_absent and keyword_absent in body_text:
            return {
                "ok": False,
                "latency_ms": latency_ms,
                "http_status": http_status,
                "ssl": ssl_info,
                "message": f"Forbidden keyword '{keyword_absent}' detected",
            }
        if json_key_path:
            try:
                parsed_json = json.loads(body_text)
                actual_val = _extract_json_path(parsed_json, json_key_path)
                if actual_val is None or (json_expected_value and str(actual_val) != json_expected_value):
                    return {
                        "ok": False,
                        "latency_ms": latency_ms,
                        "http_status": http_status,
                        "ssl": ssl_info,
                        "message": f"JSON assertion failed for '{json_key_path}' (got {actual_val!r})",
                    }
            except Exception as exc:
                return {
                    "ok": False,
                    "latency_ms": latency_ms,
                    "http_status": http_status,
                    "ssl": ssl_info,
                    "message": f"Invalid JSON response: {exc}",
                }

        return {
            "ok": True,
            "latency_ms": latency_ms,
            "http_status": http_status,
            "ssl": ssl_info,
            "message": f"HTTP {http_status} OK ({latency_ms} ms)",
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "http_status": http_status,
            "ssl": ssl_info,
            "message": f"HTTP check failed: {exc or exc.__class__.__name__}",
        }


async def _run_ssl_probe(host: str, port: int, config: dict[str, Any]) -> dict[str, Any]:
    sni_host = str(config.get("sni_host") or host).strip()
    timeout_sec = max(1.0, min(60.0, float(config.get("timeout_sec") or 10)))
    t0 = time.perf_counter()
    try:
        ssl_info = await asyncio.to_thread(_inspect_tls_cert_sync, host, port, sni_host, timeout_sec)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        days = int(ssl_info["days_remaining"])
        return {
            "ok": days >= 0,
            "latency_ms": latency_ms,
            "http_status": None,
            "ssl": ssl_info,
            "message": (
                f"Certificate valid ({days}d remaining, CN={ssl_info['cn']})"
                if days >= 0
                else f"Certificate EXPIRED ({abs(days)}d ago, CN={ssl_info['cn']})"
            ),
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "http_status": None,
            "ssl": None,
            "message": f"TLS handshake failed: {exc or exc.__class__.__name__}",
        }


async def _run_dns_probe(host: str, config: dict[str, Any]) -> dict[str, Any]:
    record_type = str(config.get("record_type") or "A").upper()
    if record_type not in ("A", "AAAA", "CNAME", "MX", "TXT", "NS"):
        record_type = "A"
    nameserver = str(config.get("nameserver") or "").strip()
    expected_answer = str(config.get("expected_answer") or "").strip()
    timeout_sec = max(1.0, min(30.0, float(config.get("timeout_sec") or 5)))

    resolver = dns.asyncresolver.Resolver()
    if nameserver:
        resolver.nameservers = [nameserver]
    resolver.lifetime = timeout_sec

    t0 = time.perf_counter()
    try:
        answers = await resolver.resolve(host, record_type)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        ans_list = [r.to_text().strip('"') for r in answers]
        joined = ", ".join(ans_list)
        if expected_answer and not any(expected_answer.lower() in a.lower() for a in ans_list):
            return {
                "ok": False,
                "latency_ms": latency_ms,
                "http_status": None,
                "ssl": None,
                "message": f"DNS {record_type} answer [{joined}] did not match '{expected_answer}'",
            }
        return {
            "ok": True,
            "latency_ms": latency_ms,
            "http_status": None,
            "ssl": None,
            "message": f"DNS {record_type}: {joined} ({latency_ms} ms)",
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "http_status": None,
            "ssl": None,
            "message": f"DNS {record_type} failed: {exc or exc.__class__.__name__}",
        }


async def run_synthetic_probe(monitor_row: dict[str, Any]) -> dict[str, Any]:
    mtype = str(monitor_row["monitor_type"]).lower()
    target = str(monitor_row["target"])
    try:
        config = json.loads(str(monitor_row.get("config_json") or "{}"))
    except Exception:
        config = {}

    host, port = _extract_host_and_port(mtype, target, config)
    try:
        await validate_target_safety(host)
        if mtype == "dns" and config.get("nameserver"):
            await validate_target_safety(str(config["nameserver"]))
    except ValueError as exc:
        return {
            "ok": False,
            "latency_ms": None,
            "http_status": None,
            "ssl": None,
            "message": str(exc),
        }

    if mtype == "tcp":
        return await _run_tcp_probe(host, int(port or 80), float(config.get("timeout_sec") or 5))
    if mtype == "http":
        return await _run_http_probe(target, config)
    if mtype == "ssl":
        return await _run_ssl_probe(host, int(port or 443), config)
    if mtype == "dns":
        return await _run_dns_probe(host, config)
    return {
        "ok": False,
        "latency_ms": None,
        "http_status": None,
        "ssl": None,
        "message": f"Unsupported monitor_type: {mtype}",
    }


async def check_and_save_monitor(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    monitor_row: dict[str, Any],
) -> dict[str, Any]:
    global _prune_counter
    mid = int(monitor_row["id"])
    mname = str(monitor_row["name"])
    mtype = str(monitor_row["monitor_type"])
    target = str(monitor_row["target"])
    group_name = str(monitor_row.get("group_name") or "Default")
    prev_status = str(monitor_row.get("last_status") or "unknown").lower()
    prev_consec = int(monitor_row.get("current_consecutive_failures") or 0)
    threshold = max(1, int(monitor_row.get("consecutive_failures_threshold") or 2))
    prev_ssl_level = str(monitor_row.get("last_ssl_alert_level") or "none").lower()

    try:
        config = json.loads(str(monitor_row.get("config_json") or "{}"))
    except Exception:
        config = {}

    warn_days = int(config.get("warn_days") or config.get("ssl_warn_days") or 30)
    crit_days = int(config.get("crit_days") or config.get("ssl_crit_days") or 7)

    # Run probe completely outside db_lock
    res = await run_synthetic_probe(monitor_row)
    now_iso = utc_now_iso()

    ssl_info = res.get("ssl")
    ssl_days = int(ssl_info["days_remaining"]) if ssl_info else None
    ssl_issuer = str(ssl_info["issuer"]) if ssl_info else str(monitor_row.get("last_ssl_issuer") or "")
    ssl_cn = str(ssl_info["cn"]) if ssl_info else str(monitor_row.get("last_ssl_cn") or "")
    ssl_not_after = str(ssl_info["not_after"]) if ssl_info else str(monitor_row.get("last_ssl_not_after") or "")

    new_ssl_level = "none"
    if ssl_days is not None:
        if ssl_days <= crit_days:
            new_ssl_level = "critical"
        elif ssl_days <= warn_days:
            new_ssl_level = "warning"

    if res["ok"]:
        new_consec = 0
        if mtype == "ssl":
            new_status = "down" if new_ssl_level == "critical" and ssl_days is not None and ssl_days < 0 else (
                "warning" if new_ssl_level in ("warning", "critical") else "up"
            )
        elif new_ssl_level in ("warning", "critical"):
            new_status = "warning"
        else:
            new_status = "up"
    else:
        new_consec = prev_consec + 1
        if new_consec >= threshold:
            new_status = "down"
        else:
            new_status = prev_status if prev_status in ("up", "warning", "down") else "warning"

    async with lock:
        await conn.execute(
            """
            UPDATE synthetic_monitors
            SET current_consecutive_failures = ?,
                last_status = ?,
                last_latency_ms = ?,
                last_http_status = ?,
                last_ssl_days_remaining = ?,
                last_ssl_issuer = ?,
                last_ssl_cn = ?,
                last_ssl_not_after = ?,
                last_ssl_alert_level = ?,
                last_message = ?,
                last_checked_at = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                new_consec,
                new_status,
                res.get("latency_ms"),
                res.get("http_status"),
                ssl_days,
                ssl_issuer,
                ssl_cn,
                ssl_not_after,
                new_ssl_level,
                str(res.get("message") or ""),
                now_iso,
                now_iso,
                mid,
            ),
        )
        await conn.execute(
            """
            INSERT INTO synthetic_monitor_logs (
                monitor_id, status, latency_ms, http_status, ssl_days_remaining, message, checked_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mid,
                new_status,
                res.get("latency_ms"),
                res.get("http_status"),
                ssl_days,
                str(res.get("message") or ""),
                now_iso,
            ),
        )
        _prune_counter += 1
        if _prune_counter >= 100:
            _prune_counter = 0
            cutoff = (datetime.now(timezone.utc) - timedelta(days=60)).strftime("%Y-%m-%dT%H:%M:%SZ")
            await conn.execute("DELETE FROM synthetic_monitor_logs WHERE checked_at < ?", (cutoff,))
        await conn.commit()

    payload = {
        "monitor_id": mid,
        "device_id": monitor_row.get("device_id"),
        "last_status": new_status,
        "last_latency_ms": res.get("latency_ms"),
        "last_http_status": res.get("http_status"),
        "last_ssl_days_remaining": ssl_days,
        "last_message": str(res.get("message") or ""),
        "last_checked_at": now_iso,
    }
    hub.broadcast("monitor_update", payload)

    # Dispatch Module 1 notifications on state transitions
    if new_status == "down" and prev_status != "down":
        _spawn_bg(
            dispatch_notification(
                conn,
                lock,
                event_type="SERVICE_DOWN",
                target_key=f"monitor:{mid}",
                target_name=mname,
                group_name=group_name,
                context=build_notification_context(
                    event_type="SERVICE_DOWN",
                    device_name=mname,
                    ip_address=target,
                    group_name=group_name,
                    status="DOWN",
                    sensor_name=f"Synthetic {mtype.upper()}",
                    metric_value=f"{res.get('latency_ms')} ms" if res.get("latency_ms") is not None else "N/A",
                    outage_cause=str(res.get("message") or ""),
                    timestamp=now_iso,
                    device_url=f"/monitors/{mid}",
                ),
            )
        )
        _spawn_bg(
            create_in_app_notification(
                conn,
                lock,
                category="DOWN",
                source_type="monitor",
                target_id=mid,
                title=mname,
                message=str(res.get("message") or f"{mtype.upper()} check failed"),
                group_name=group_name or "Default",
                target_url=f"/monitors/{mid}",
            )
        )
    elif new_status in ("up", "warning") and prev_status == "down":
        _spawn_bg(
            dispatch_notification(
                conn,
                lock,
                event_type="SERVICE_RECOVERED",
                target_key=f"monitor:{mid}",
                target_name=mname,
                group_name=group_name,
                context=build_notification_context(
                    event_type="SERVICE_RECOVERED",
                    device_name=mname,
                    ip_address=target,
                    group_name=group_name,
                    status=new_status.upper(),
                    sensor_name=f"Synthetic {mtype.upper()}",
                    metric_value=f"{res.get('latency_ms')} ms" if res.get("latency_ms") is not None else "OK",
                    outage_cause="",
                    timestamp=now_iso,
                    device_url=f"/monitors/{mid}",
                ),
            )
        )
        _spawn_bg(
            create_in_app_notification(
                conn,
                lock,
                category="RECOVERED",
                source_type="monitor",
                target_id=mid,
                title=mname,
                message=str(res.get("message") or f"{mtype.upper()} service recovered"),
                group_name=group_name or "Default",
                target_url=f"/monitors/{mid}",
            )
        )

    ssl_rank = {"none": 0, "warning": 1, "critical": 2}
    if ssl_days is not None and ssl_rank.get(new_ssl_level, 0) > ssl_rank.get(prev_ssl_level, 0):
        _spawn_bg(
            dispatch_notification(
                conn,
                lock,
                event_type="SSL_EXPIRING",
                target_key=f"monitor:{mid}:ssl",
                target_name=mname,
                group_name=group_name,
                context=build_notification_context(
                    event_type="SSL_EXPIRING",
                    device_name=mname,
                    ip_address=target,
                    group_name=group_name,
                    status=new_ssl_level.upper(),
                    sensor_name="TLS/SSL Certificate",
                    metric_value=f"{ssl_days} days remaining",
                    outage_cause=f"Certificate for {ssl_cn} expires on {ssl_not_after}",
                    timestamp=now_iso,
                    device_url=f"/monitors/{mid}",
                ),
            )
        )

    return payload


async def _bounded_check(conn: aiosqlite.Connection, lock: asyncio.Lock, row: dict[str, Any]) -> None:
    async with SYNTHETIC_SEMAPHORE:
        await check_and_save_monitor(conn, lock, row)


async def synthetic_polling_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    await asyncio.sleep(8)
    while True:
        try:
            async with lock:
                cur = await conn.execute(
                    "SELECT * FROM synthetic_monitors WHERE is_active = 1 ORDER BY id ASC"
                )
                rows = [dict(r) for r in await cur.fetchall()]

            now_dt = datetime.now(timezone.utc)
            due_rows: list[dict[str, Any]] = []
            for r in rows:
                interval = max(10, int(r.get("interval_sec") or 60))
                last_chk = r.get("last_checked_at")
                if not last_chk:
                    due_rows.append(r)
                    continue
                try:
                    last_dt = datetime.fromisoformat(str(last_chk).replace("Z", "+00:00"))
                    if (now_dt - last_dt).total_seconds() >= interval:
                        due_rows.append(r)
                except Exception:
                    due_rows.append(r)

            if due_rows:
                await asyncio.gather(*(_bounded_check(conn, lock, r) for r in due_rows), return_exceptions=True)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("synthetic_polling_loop error: %s", exc)
        await asyncio.sleep(5)
