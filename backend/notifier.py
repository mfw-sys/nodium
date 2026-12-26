from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import smtplib
import ssl
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Optional

import aiosqlite
import httpx
from cryptography.fernet import Fernet, InvalidToken

from db import DB_PATH, utc_now_iso
from sse import hub

logger = logging.getLogger("pinger.notifier")

SECRET_MASK = "••••••••"
MAX_RESPONSE_SNIPPET = 1000
MAX_PAYLOAD_PREVIEW = 2000
MAX_LOG_ROWS = 10000
LOG_RETENTION_DAYS = 60
RETRY_BACKOFF_SECONDS = (5, 20, 60)

ALL_EVENT_TYPES = (
    "DOWN",
    "WARNING",
    "RECOVERED",
    "GATEWAY_DOWN",
    "SNMP_ALERT",
    "SERVICE_DOWN",
    "SERVICE_RECOVERED",
    "SSL_EXPIRING",
)

TEMPLATE_VARIABLES = (
    "device_name",
    "ip_address",
    "gateway_ip",
    "group_name",
    "status",
    "event_type",
    "sensor_name",
    "metric_value",
    "outage_cause",
    "mtr_summary",
    "timestamp",
    "device_url",
)

DEFAULT_WEBHOOK_BODY_TEMPLATE = json.dumps(
    {
        "event": "{{event_type}}",
        "status": "{{status}}",
        "device_name": "{{device_name}}",
        "ip_address": "{{ip_address}}",
        "gateway_ip": "{{gateway_ip}}",
        "group_name": "{{group_name}}",
        "sensor_name": "{{sensor_name}}",
        "metric_value": "{{metric_value}}",
        "outage_cause": "{{outage_cause}}",
        "mtr_summary": "{{mtr_summary}}",
        "timestamp": "{{timestamp}}",
        "device_url": "{{device_url}}",
    },
    indent=2,
)

DEFAULT_SMTP_SUBJECT_TEMPLATE = "[nodium] {{event_type}}: {{device_name}} ({{status}})"
DEFAULT_SMTP_BODY_TEMPLATE = (
    "Event: {{event_type}}\n"
    "Status: {{status}}\n"
    "Target: {{device_name}} ({{ip_address}})\n"
    "Group: {{group_name}}\n"
    "Gateway: {{gateway_ip}}\n"
    "Sensor: {{sensor_name}}\n"
    "Metric: {{metric_value}}\n"
    "Cause: {{outage_cause}}\n"
    "MTR Summary: {{mtr_summary}}\n"
    "Timestamp: {{timestamp}}\n"
    "URL: {{device_url}}\n"
)

_VAR_PATTERN = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}")
_cooldown_cache: dict[tuple[int, str, str], float] = {}
_bg_tasks: set[asyncio.Task[Any]] = set()
_log_insert_counter = 0
_fernet_instance: Optional[Fernet] = None


def _get_fernet() -> Fernet:
    global _fernet_instance
    if _fernet_instance is not None:
        return _fernet_instance
    key_path = Path(DB_PATH).resolve().parent / ".notif_secret.key"
    key_bytes: Optional[bytes] = None
    if key_path.exists():
        try:
            raw = key_path.read_bytes().strip()
            if raw:
                Fernet(raw)
                key_bytes = raw
        except Exception:
            key_bytes = None
    if key_bytes is None:
        key_bytes = Fernet.generate_key()
        try:
            key_path.parent.mkdir(parents=True, exist_ok=True)
            key_path.write_bytes(key_bytes)
            try:
                os.chmod(key_path, 0o600)
            except Exception:
                pass
        except Exception as exc:
            logger.warning("Failed to persist notification secret key: %s", exc)
    _fernet_instance = Fernet(key_bytes)
    return _fernet_instance


def encrypt_secret(plaintext: str) -> str:
    val = str(plaintext or "")
    if not val:
        return ""
    if val.startswith("enc:v1:"):
        return val
    token = _get_fernet().encrypt(val.encode("utf-8")).decode("ascii")
    return f"enc:v1:{token}"


def decrypt_secret(stored: str) -> str:
    val = str(stored or "")
    if not val:
        return ""
    if not val.startswith("enc:v1:"):
        return val
    token = val[len("enc:v1:"):]
    try:
        return _get_fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken:
        logger.warning("Failed to decrypt notification secret (key mismatch)")
        return ""


def _is_masked_or_empty(val: Any) -> bool:
    s = str(val or "").strip()
    return s == "" or s == SECRET_MASK


def mask_channel_config(channel_type: str, config: dict[str, Any]) -> dict[str, Any]:
    cfg = dict(config or {})
    if channel_type == "webhook":
        if cfg.get("auth_token"):
            cfg["auth_token"] = SECRET_MASK
        if cfg.get("signing_secret"):
            cfg["signing_secret"] = SECRET_MASK
        masked_headers: list[dict[str, Any]] = []
        for h in cfg.get("headers") or []:
            if not isinstance(h, dict):
                continue
            item = {
                "key": str(h.get("key") or ""),
                "value": str(h.get("value") or ""),
                "is_secret": bool(h.get("is_secret", False)),
            }
            if item["is_secret"] and item["value"]:
                item["value"] = SECRET_MASK
            masked_headers.append(item)
        cfg["headers"] = masked_headers
    elif channel_type == "smtp":
        if cfg.get("password"):
            cfg["password"] = SECRET_MASK
    return cfg


def merge_and_encrypt_config(
    channel_type: str,
    new_cfg: dict[str, Any],
    existing_cfg: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    old = dict(existing_cfg or {})
    cfg = dict(new_cfg or {})

    if channel_type == "webhook":
        for secret_field in ("auth_token", "signing_secret"):
            incoming = str(cfg.get(secret_field) or "")
            if _is_masked_or_empty(incoming):
                cfg[secret_field] = str(old.get(secret_field) or "")
            else:
                cfg[secret_field] = encrypt_secret(incoming)

        old_headers = {
            str(h.get("key") or "").strip().lower(): str(h.get("value") or "")
            for h in (old.get("headers") or [])
            if isinstance(h, dict) and str(h.get("key") or "").strip()
        }
        clean_headers: list[dict[str, Any]] = []
        for h in cfg.get("headers") or []:
            if not isinstance(h, dict):
                continue
            k = str(h.get("key") or "").strip()
            if not k:
                continue
            v = str(h.get("value") or "")
            is_secret = bool(h.get("is_secret", False))
            if is_secret:
                if _is_masked_or_empty(v):
                    v = old_headers.get(k.lower(), "")
                else:
                    v = encrypt_secret(v)
            clean_headers.append({"key": k, "value": v, "is_secret": is_secret})
        cfg["headers"] = clean_headers
        cfg["method"] = str(cfg.get("method") or "POST").upper()
        if cfg["method"] not in ("POST", "PUT"):
            cfg["method"] = "POST"
        cfg["auth_type"] = str(cfg.get("auth_type") or "none").lower()
        if cfg["auth_type"] not in ("none", "bearer", "basic"):
            cfg["auth_type"] = "none"
        cfg["timeout_sec"] = max(2, min(60, int(cfg.get("timeout_sec") or 10)))
    elif channel_type == "smtp":
        incoming_pw = str(cfg.get("password") or "")
        if _is_masked_or_empty(incoming_pw):
            cfg["password"] = str(old.get("password") or "")
        else:
            cfg["password"] = encrypt_secret(incoming_pw)
        cfg["port"] = max(1, min(65535, int(cfg.get("port") or 587)))
        sec = str(cfg.get("security") or "starttls").lower()
        if sec not in ("starttls", "ssl", "none"):
            sec = "starttls"
        cfg["security"] = sec
        to_list = cfg.get("to_addresses") or []
        if isinstance(to_list, str):
            to_list = [x.strip() for x in to_list.split(",") if x.strip()]
        cfg["to_addresses"] = [str(x).strip() for x in to_list if str(x).strip()]
    return cfg


def build_notification_context(
    *,
    event_type: str,
    device_name: str = "",
    ip_address: str = "",
    gateway_ip: str = "",
    group_name: str = "",
    status: str = "",
    sensor_name: str = "",
    metric_value: str = "",
    outage_cause: str = "",
    mtr_summary: str = "",
    timestamp: Optional[str] = None,
    device_url: str = "",
) -> dict[str, str]:
    return {
        "device_name": str(device_name or ""),
        "ip_address": str(ip_address or ""),
        "gateway_ip": str(gateway_ip or ""),
        "group_name": str(group_name or ""),
        "status": str(status or ""),
        "event_type": str(event_type or ""),
        "sensor_name": str(sensor_name or ""),
        "metric_value": str(metric_value or ""),
        "outage_cause": str(outage_cause or ""),
        "mtr_summary": str(mtr_summary or ""),
        "timestamp": str(timestamp or utc_now_iso()),
        "device_url": str(device_url or ""),
    }


def render_text_template(template: str, context: dict[str, str]) -> str:
    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        return str(context.get(key, ""))

    return _VAR_PATTERN.sub(_replace, template or "")


def render_webhook_json_template(template: str, context: dict[str, str]) -> str:
    tpl = (template or "").strip()
    if not tpl:
        tpl = DEFAULT_WEBHOOK_BODY_TEMPLATE

    def _replace_json_escaped(match: re.Match[str]) -> str:
        key = match.group(1)
        val = str(context.get(key, ""))
        # json.dumps wraps in quotes and escapes newlines, quotes, backslashes, control chars
        return json.dumps(val, ensure_ascii=False)[1:-1]

    rendered = _VAR_PATTERN.sub(_replace_json_escaped, tpl)
    try:
        parsed = json.loads(rendered)
        return json.dumps(parsed, ensure_ascii=False)
    except Exception:
        return rendered


def _redact_preview(text: str) -> str:
    if len(text) <= MAX_PAYLOAD_PREVIEW:
        return text
    return text[: MAX_PAYLOAD_PREVIEW - 3] + "..."


def _snippet(text: str) -> str:
    s = (text or "").strip()
    if len(s) <= MAX_RESPONSE_SNIPPET:
        return s
    return s[: MAX_RESPONSE_SNIPPET - 3] + "..."


async def send_webhook_once(
    config: dict[str, Any],
    context: dict[str, str],
) -> tuple[bool, bool, Optional[int], float, str, str, str]:
    """Send a single webhook HTTP request.

    Returns:
        (ok, retryable, http_status, latency_ms, response_snippet, error_message, payload_preview)
    """
    url = str(config.get("url") or "").strip()
    if not url or not (url.startswith("http://") or url.startswith("https://")):
        return False, False, None, 0.0, "", "Invalid webhook URL (must start with http:// or https://)", ""

    method = str(config.get("method") or "POST").upper()
    if method not in ("POST", "PUT"):
        method = "POST"
    timeout_sec = max(2.0, min(60.0, float(config.get("timeout_sec") or 10)))

    body_str = render_webhook_json_template(str(config.get("body_template") or ""), context)
    body_bytes = body_str.encode("utf-8")
    payload_preview = _redact_preview(body_str)

    headers: dict[str, str] = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "nodium-notifier/1.0",
    }

    auth_type = str(config.get("auth_type") or "none").lower()
    auth_token = decrypt_secret(str(config.get("auth_token") or ""))
    auth_username = str(config.get("auth_username") or "")
    if auth_type == "bearer" and auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"
    elif auth_type == "basic" and (auth_username or auth_token):
        raw_creds = f"{auth_username}:{auth_token}".encode("utf-8")
        headers["Authorization"] = f"Basic {base64.b64encode(raw_creds).decode('ascii')}"

    for h in config.get("headers") or []:
        if not isinstance(h, dict):
            continue
        k = str(h.get("key") or "").strip()
        if not k:
            continue
        v = str(h.get("value") or "")
        if h.get("is_secret"):
            v = decrypt_secret(v)
        headers[k] = v

    signing_secret = decrypt_secret(str(config.get("signing_secret") or ""))
    if signing_secret:
        sig = hmac.new(signing_secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()
        headers["X-Nodium-Signature"] = f"sha256={sig}"

    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=timeout_sec, follow_redirects=True) as client:
            resp = await client.request(method, url, content=body_bytes, headers=headers)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        resp_snip = _snippet(resp.text)
        if 200 <= resp.status_code < 300:
            return True, False, resp.status_code, latency_ms, resp_snip, "", payload_preview
        retryable = resp.status_code >= 500 or resp.status_code == 429
        return (
            False,
            retryable,
            resp.status_code,
            latency_ms,
            resp_snip,
            f"HTTP {resp.status_code}",
            payload_preview,
        )
    except (httpx.TimeoutException, httpx.TransportError) as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, True, None, latency_ms, "", str(exc) or exc.__class__.__name__, payload_preview
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, False, None, latency_ms, "", str(exc) or exc.__class__.__name__, payload_preview


def _send_smtp_sync(config: dict[str, Any], subject: str, body: str) -> str:
    host = str(config.get("host") or "").strip()
    if not host:
        raise ValueError("SMTP host is required")
    port = max(1, min(65535, int(config.get("port") or 587)))
    security = str(config.get("security") or "starttls").lower()
    username = str(config.get("username") or "").strip()
    password = decrypt_secret(str(config.get("password") or ""))
    from_addr = str(config.get("from_address") or "").strip()
    from_name = str(config.get("from_name") or "").strip()
    to_addrs = [str(x).strip() for x in (config.get("to_addresses") or []) if str(x).strip()]
    if not from_addr:
        raise ValueError("SMTP From address is required")
    if not to_addrs:
        raise ValueError("At least one SMTP recipient address is required")

    msg = EmailMessage()
    msg["From"] = f"{from_name} <{from_addr}>" if from_name else from_addr
    msg["To"] = ", ".join(to_addrs)
    msg["Subject"] = subject
    msg.set_content(body, subtype="plain", charset="utf-8")

    if security == "ssl":
        ctx = ssl.create_default_context()
        with smtplib.SMTP_SSL(host, port, timeout=15, context=ctx) as server:
            if username or password:
                server.login(username, password)
            server.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=15) as server:
            server.ehlo()
            if security == "starttls":
                ctx = ssl.create_default_context()
                server.starttls(context=ctx)
                server.ehlo()
            if username or password:
                server.login(username, password)
            server.send_message(msg)
    return f"Delivered to {len(to_addrs)} recipient(s): {', '.join(to_addrs)}"


async def send_smtp_once(
    config: dict[str, Any],
    context: dict[str, str],
) -> tuple[bool, bool, Optional[int], float, str, str, str]:
    subject_tpl = str(config.get("subject_template") or DEFAULT_SMTP_SUBJECT_TEMPLATE)
    body_tpl = str(config.get("body_template") or DEFAULT_SMTP_BODY_TEMPLATE)
    subject = render_text_template(subject_tpl, context)
    body = render_text_template(body_tpl, context)
    payload_preview = _redact_preview(f"Subject: {subject}\n\n{body}")

    t0 = time.perf_counter()
    try:
        info = await asyncio.to_thread(_send_smtp_sync, config, subject, body)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return True, False, None, latency_ms, _snippet(info), "", payload_preview
    except ValueError as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, False, None, latency_ms, "", str(exc), payload_preview
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, True, None, latency_ms, "", str(exc) or exc.__class__.__name__, payload_preview


async def _send_channel_once(
    channel_type: str,
    config: dict[str, Any],
    context: dict[str, str],
) -> tuple[bool, bool, Optional[int], float, str, str, str]:
    if channel_type == "webhook":
        return await send_webhook_once(config, context)
    if channel_type == "smtp":
        return await send_smtp_once(config, context)
    return False, False, None, 0.0, "", f"Unsupported channel_type: {channel_type}", ""


async def test_notification_channel(
    channel_type: str,
    config: dict[str, Any],
    channel_name: str = "Test Channel",
) -> dict[str, Any]:
    context = build_notification_context(
        event_type="DOWN",
        device_name="Core-Router-01",
        ip_address="10.10.1.1",
        gateway_ip="10.10.1.254",
        group_name="Core Network",
        status="DOWN",
        sensor_name="ICMP Ping",
        metric_value="100% packet loss",
        outage_cause="Upstream link unreachable (test event)",
        mtr_summary="Hop 1: 10.10.1.254 (1.2 ms) -> Hop 2: * * * (100% loss)",
        device_url="/devices/1/icmp",
    )
    ok, _retryable, http_status, latency_ms, resp_snip, err_msg, payload_preview = await _send_channel_once(
        channel_type, config, context
    )
    return {
        "ok": ok,
        "channel_name": channel_name,
        "http_status": http_status,
        "latency_ms": latency_ms,
        "response_body": resp_snip,
        "error": err_msg or None,
        "payload_preview": payload_preview,
    }


async def _prune_delivery_logs_locked(conn: aiosqlite.Connection) -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(days=LOG_RETENTION_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    await conn.execute("DELETE FROM notification_delivery_logs WHERE created_at < ?", (cutoff,))
    await conn.execute(
        """
        DELETE FROM notification_delivery_logs
        WHERE id NOT IN (
            SELECT id FROM notification_delivery_logs ORDER BY id DESC LIMIT ?
        )
        """,
        (MAX_LOG_ROWS,),
    )


async def _insert_log(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    channel_id: Optional[int],
    channel_name: str,
    channel_type: str,
    event_type: str,
    target_key: str,
    target_name: str,
    status: str,
    attempt_count: int,
    http_status: Optional[int],
    latency_ms: Optional[float],
    response_snippet: str,
    error_message: str,
    payload_preview: str,
) -> int:
    global _log_insert_counter
    now_iso = utc_now_iso()
    async with lock:
        cur = await conn.execute(
            """
            INSERT INTO notification_delivery_logs (
                channel_id, channel_name, channel_type, event_type,
                target_key, target_name, status, attempt_count,
                http_status, latency_ms, response_snippet, error_message,
                payload_preview, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                channel_id,
                channel_name,
                channel_type,
                event_type,
                target_key,
                target_name,
                status,
                attempt_count,
                http_status,
                latency_ms,
                response_snippet,
                error_message,
                payload_preview,
                now_iso,
            ),
        )
        row_id = int(cur.lastrowid or 0)
        _log_insert_counter += 1
        if _log_insert_counter >= 50:
            _log_insert_counter = 0
            await _prune_delivery_logs_locked(conn)
        await conn.commit()
    return row_id


async def _update_log(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    log_id: int,
    *,
    status: str,
    attempt_count: int,
    http_status: Optional[int],
    latency_ms: Optional[float],
    response_snippet: str,
    error_message: str,
    payload_preview: str,
) -> None:
    if log_id <= 0:
        return
    async with lock:
        await conn.execute(
            """
            UPDATE notification_delivery_logs
            SET status = ?, attempt_count = ?, http_status = ?, latency_ms = ?,
                response_snippet = ?, error_message = ?, payload_preview = ?
            WHERE id = ?
            """,
            (
                status,
                attempt_count,
                http_status,
                latency_ms,
                response_snippet,
                error_message,
                payload_preview,
                log_id,
            ),
        )
        await conn.commit()


async def _deliver_with_retries(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    channel_id: int,
    channel_name: str,
    channel_type: str,
    config: dict[str, Any],
    event_type: str,
    target_key: str,
    target_name: str,
    context: dict[str, str],
) -> None:
    log_id = 0
    max_attempts = 1 + len(RETRY_BACKOFF_SECONDS)
    for attempt in range(1, max_attempts + 1):
        ok, retryable, http_status, latency_ms, resp_snip, err_msg, payload_preview = await _send_channel_once(
            channel_type, config, context
        )
        if ok:
            if log_id == 0:
                await _insert_log(
                    conn,
                    lock,
                    channel_id=channel_id,
                    channel_name=channel_name,
                    channel_type=channel_type,
                    event_type=event_type,
                    target_key=target_key,
                    target_name=target_name,
                    status="success",
                    attempt_count=attempt,
                    http_status=http_status,
                    latency_ms=latency_ms,
                    response_snippet=resp_snip,
                    error_message="",
                    payload_preview=payload_preview,
                )
            else:
                await _update_log(
                    conn,
                    lock,
                    log_id,
                    status="success",
                    attempt_count=attempt,
                    http_status=http_status,
                    latency_ms=latency_ms,
                    response_snippet=resp_snip,
                    error_message="",
                    payload_preview=payload_preview,
                )
            return

        has_more = retryable and attempt < max_attempts
        next_status = "retrying" if has_more else "failed"
        if log_id == 0:
            log_id = await _insert_log(
                conn,
                lock,
                channel_id=channel_id,
                channel_name=channel_name,
                channel_type=channel_type,
                event_type=event_type,
                target_key=target_key,
                target_name=target_name,
                status=next_status,
                attempt_count=attempt,
                http_status=http_status,
                latency_ms=latency_ms,
                response_snippet=resp_snip,
                error_message=err_msg,
                payload_preview=payload_preview,
            )
        else:
            await _update_log(
                conn,
                lock,
                log_id,
                status=next_status,
                attempt_count=attempt,
                http_status=http_status,
                latency_ms=latency_ms,
                response_snippet=resp_snip,
                error_message=err_msg,
                payload_preview=payload_preview,
            )

        if not has_more:
            return

        delay = RETRY_BACKOFF_SECONDS[attempt - 1]
        await asyncio.sleep(delay)


def _spawn_bg(coro: Any) -> None:
    task = asyncio.create_task(coro)
    _bg_tasks.add(task)
    task.add_done_callback(_bg_tasks.discard)


async def dispatch_notification(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    event_type: str,
    target_key: str,
    target_name: str,
    group_name: str = "",
    context: Optional[dict[str, str]] = None,
) -> None:
    """Route an event to all matching enabled notification channels asynchronously."""
    evt = str(event_type or "").upper()
    ctx = dict(context or {})
    ctx.setdefault("event_type", evt)
    ctx.setdefault("device_name", target_name)
    ctx.setdefault("group_name", group_name)
    ctx.setdefault("timestamp", utc_now_iso())

    async with lock:
        cur = await conn.execute(
            """
            SELECT id, name, channel_type, config_json, group_filters_json, event_types_json, cooldown_sec
            FROM notification_channels
            WHERE is_enabled = 1
            ORDER BY id ASC
            """
        )
        rows = await cur.fetchall()

    if not rows:
        return

    now_mono = time.monotonic()
    is_recovery = evt in ("RECOVERED", "SERVICE_RECOVERED")

    for r in rows:
        ch_id = int(r["id"])
        ch_name = str(r["name"])
        ch_type = str(r["channel_type"])
        cooldown_sec = max(0, int(r["cooldown_sec"] or 0))

        try:
            event_types = [str(x).upper() for x in json.loads(str(r["event_types_json"] or "[]"))]
        except Exception:
            event_types = list(ALL_EVENT_TYPES)
        if evt not in event_types:
            continue

        try:
            group_filters = [str(x).strip().lower() for x in json.loads(str(r["group_filters_json"] or "[]")) if str(x).strip()]
        except Exception:
            group_filters = []
        if group_filters and str(group_name or "").strip().lower() not in group_filters:
            continue

        cache_key = (ch_id, target_key, evt)
        if not is_recovery and cooldown_sec > 0:
            last_sent = _cooldown_cache.get(cache_key)
            if last_sent is not None and (now_mono - last_sent) < cooldown_sec:
                continue
            # Also check DB if cache cold (e.g. after server restart)
            if last_sent is None:
                cutoff_iso = (datetime.now(timezone.utc) - timedelta(seconds=cooldown_sec)).strftime("%Y-%m-%dT%H:%M:%SZ")
                async with lock:
                    c_chk = await conn.execute(
                        """
                        SELECT 1 FROM notification_delivery_logs
                        WHERE channel_id = ? AND target_key = ? AND event_type = ?
                          AND status = 'success' AND created_at >= ?
                        LIMIT 1
                        """,
                        (ch_id, target_key, evt, cutoff_iso),
                    )
                    recent = await c_chk.fetchone()
                if recent:
                    _cooldown_cache[cache_key] = now_mono
                    continue

        try:
            cfg = json.loads(str(r["config_json"] or "{}"))
        except Exception:
            cfg = {}

        if not is_recovery and cooldown_sec > 0:
            _cooldown_cache[cache_key] = now_mono

        _spawn_bg(
            _deliver_with_retries(
                conn,
                lock,
                channel_id=ch_id,
                channel_name=ch_name,
                channel_type=ch_type,
                config=cfg,
                event_type=evt,
                target_key=target_key,
                target_name=target_name,
                context=ctx,
            )
        )


async def create_in_app_notification(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    category: str,
    source_type: str,
    target_id: Optional[int],
    title: str,
    message: str,
    group_name: str = "Default",
    target_url: str = "/devices",
) -> dict[str, Any]:
    """Persist an in-app notification (max 500 newest rows) and broadcast via SSE."""
    cat = "DOWN" if str(category).upper() == "DOWN" else "RECOVERED"
    now_iso = utc_now_iso()
    gname = (group_name or "Default").strip() or "Default"
    async with lock:
        cur = await conn.execute(
            """
            INSERT INTO in_app_notifications (
                category, source_type, target_id, title, message, group_name, target_url, is_read, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (cat, source_type, target_id, title, message, gname, target_url, now_iso),
        )
        new_id = int(cur.lastrowid or 0)
        await conn.execute(
            """
            DELETE FROM in_app_notifications
            WHERE id NOT IN (SELECT id FROM in_app_notifications ORDER BY id DESC LIMIT 500)
            """
        )
        await conn.commit()

    payload = {
        "id": new_id,
        "category": cat,
        "source_type": source_type,
        "target_id": target_id,
        "title": title,
        "message": message,
        "group_name": gname,
        "target_url": target_url,
        "is_read": False,
        "created_at": now_iso,
    }
    hub.broadcast("in_app_notification", payload)
    return payload
