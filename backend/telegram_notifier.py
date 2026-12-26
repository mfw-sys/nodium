import asyncio
import html
import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

import aiosqlite
import httpx

from db import load_settings_row, load_telegram_settings_row, to_utc_iso

logger = logging.getLogger("pinger.telegram")

_BOT_URL_RE = re.compile(r"bot[0-9A-Za-z:_-]+")


def sanitize_telegram_error(raw: str, bot_token: str = "") -> str:
    msg = str(raw or "Unknown Telegram error")
    if bot_token:
        msg = msg.replace(bot_token, "***")
    msg = _BOT_URL_RE.sub("bot***", msg)
    return msg


def _get_zoneinfo(tz_name: str) -> ZoneInfo:
    for candidate in (tz_name, "Asia/Jakarta", "UTC"):
        if not candidate:
            continue
        try:
            return ZoneInfo(candidate)
        except Exception:
            continue
    return ZoneInfo("UTC")


def format_telegram_timestamp(dt_utc: datetime, tz_name: str, time_format: str) -> str:
    if dt_utc.tzinfo is None:
        dt_utc = dt_utc.replace(tzinfo=timezone.utc)
    zi = _get_zoneinfo(tz_name)
    local_dt = dt_utc.astimezone(zi)
    if str(time_format).lower() == "12h":
        return local_dt.strftime("%Y-%m-%d %I:%M:%S %p")
    return local_dt.strftime("%Y-%m-%d %H:%M:%S")


def format_downtime_duration(total_seconds: float) -> str:
    secs = max(0, int(round(total_seconds)))
    days, rem = divmod(secs, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, seconds = divmod(rem, 60)

    parts: list[str] = []
    if days > 0:
        parts.append(f"{days}d")
    if hours > 0:
        parts.append(f"{hours}h")
    if minutes > 0:
        parts.append(f"{minutes}m")
    if seconds > 0 or not parts:
        parts.append(f"{seconds}s")
    return " ".join(parts)


def is_within_quiet_hours(
    now_utc: datetime,
    tz_name: str,
    quiet_start: str,
    quiet_end: str,
) -> bool:
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)
    zi = _get_zoneinfo(tz_name)
    now_hm = now_utc.astimezone(zi).strftime("%H:%M")
    if quiet_start <= quiet_end:
        return quiet_start <= now_hm < quiet_end
    return now_hm >= quiet_start or now_hm < quiet_end


def _parse_iso_utc(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    norm = to_utc_iso(raw)
    if not norm:
        return None
    try:
        return datetime.fromisoformat(norm.replace("Z", "+00:00")).astimezone(timezone.utc)
    except Exception:
        return None


def build_down_message(
    *,
    device_name: str,
    group_path: str,
    ip_address: str,
    include_ip: bool,
    packet_loss_pct: float,
    formatted_time: str,
    tz_name: str,
) -> str:
    lines = [
        "🔴 <b>DEVICE DOWN</b>",
        "",
        f"<b>Device:</b> {html.escape(device_name)}",
        f"<b>Group:</b> {html.escape(group_path)}",
    ]
    if include_ip and ip_address:
        lines.append(f"<b>IP Address:</b> <code>{html.escape(ip_address)}</code>")
    lines.extend(
        [
            "<b>Latency:</b> Timeout / N/A",
            f"<b>Packet Loss:</b> {packet_loss_pct:.1f}%",
            f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
        ]
    )
    return "\n".join(lines)


def build_recovered_message(
    *,
    device_name: str,
    group_path: str,
    ip_address: str,
    include_ip: bool,
    latency_ms: float,
    packet_loss_pct: float,
    downtime_duration: str,
    formatted_time: str,
    tz_name: str,
) -> str:
    lines = [
        "🟢 <b>DEVICE RECOVERED</b>",
        "",
        f"<b>Device:</b> {html.escape(device_name)}",
        f"<b>Group:</b> {html.escape(group_path)}",
    ]
    if include_ip and ip_address:
        lines.append(f"<b>IP Address:</b> <code>{html.escape(ip_address)}</code>")
    lines.extend(
        [
            f"<b>Latency:</b> {latency_ms:.1f} ms",
            f"<b>Packet Loss:</b> {packet_loss_pct:.1f}%",
            f"<b>Downtime Duration:</b> {html.escape(downtime_duration)}",
            f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
        ]
    )
    return "\n".join(lines)


def build_test_message(
    *,
    channel_name: str,
    sender_username: str,
    formatted_time: str,
    tz_name: str,
    flap_threshold: int,
    cooldown_minutes: int,
    quiet_hours_enabled: bool,
    quiet_start: str,
    quiet_end: str,
) -> str:
    quiet_label = f"Enabled ({quiet_start}–{quiet_end})" if quiet_hours_enabled else "Disabled"
    lines = [
        "🧪 <b>NODIUM TEST NOTIFICATION</b>",
        "",
        f"<b>Channel:</b> {html.escape(channel_name or 'Custom Route')}",
        f"<b>Triggered by:</b> {html.escape(sender_username)}",
        f"<b>Flap Threshold:</b> {flap_threshold} consecutive failure(s)",
        f"<b>Cooldown:</b> {cooldown_minutes} minute(s)",
        f"<b>Quiet Hours:</b> {html.escape(quiet_label)}",
        f"<b>Time:</b> {html.escape(formatted_time)} ({html.escape(tz_name)})",
    ]
    return "\n".join(lines)


async def send_telegram_message(
    *,
    bot_token: str,
    chat_id: str,
    html_text: str,
    thread_id: Optional[int | str] = None,
) -> tuple[bool, Optional[str]]:
    clean_token = (bot_token or "").strip()
    clean_chat = (chat_id or "").strip()
    if not clean_token or not clean_chat:
        return False, "Bot token and Chat ID are required"

    payload: dict[str, Any] = {
        "chat_id": clean_chat,
        "text": html_text,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    if thread_id is not None and str(thread_id).strip():
        try:
            tid = int(str(thread_id).strip())
            if tid > 0:
                payload["message_thread_id"] = tid
        except ValueError:
            return False, "Invalid Topic / Thread ID"

    url = f"https://api.telegram.org/bot{clean_token}/sendMessage"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=payload)
        if resp.status_code == 200:
            data = resp.json()
            if data.get("ok"):
                return True, None
            desc = sanitize_telegram_error(str(data.get("description") or "Telegram API error"), clean_token)
            return False, desc

        try:
            err_data = resp.json()
            desc = str(err_data.get("description") or f"HTTP {resp.status_code}")
        except Exception:
            desc = f"HTTP {resp.status_code}"
        return False, sanitize_telegram_error(desc, clean_token)
    except Exception as exc:
        return False, sanitize_telegram_error(str(exc), clean_token)


def _get_ancestor_group_ids(
    device_group_id: int,
    parent_map: dict[int, Optional[int]],
) -> set[int]:
    ancestors: set[int] = set()
    curr: Optional[int] = device_group_id
    while curr is not None and curr not in ancestors:
        ancestors.add(curr)
        curr = parent_map.get(curr)
    return ancestors


def _build_group_path_from_map(
    group_id: int,
    by_id: dict[int, tuple[str, Optional[int]]],
) -> str:
    segments: list[str] = []
    seen: set[int] = set()
    curr: Optional[int] = group_id
    while curr is not None and curr not in seen and curr in by_id:
        seen.add(curr)
        name, pid = by_id[curr]
        segments.append(name)
        curr = pid
    segments.reverse()
    return " / ".join(segments) if segments else "root"


async def evaluate_telegram_alert(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
    ping_status: str,
    avg_ms: float,
    packet_loss: float,
    checked_at_utc: datetime,
) -> None:
    """Evaluate Telegram alert state for a ping result and dispatch to matching deduplicated routes."""
    message_to_send: Optional[str] = None
    bot_token = ""
    targets_to_send: list[tuple[str, Optional[int]]] = []

    now_utc = (
        checked_at_utc.astimezone(timezone.utc)
        if checked_at_utc.tzinfo is not None
        else checked_at_utc.replace(tzinfo=timezone.utc)
    )
    now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    status_norm = str(ping_status or "").upper()
    is_down = status_norm == "DOWN"
    is_up = status_norm in ("UP", "WARN")

    if not is_down and not is_up:
        return

    try:
        async with lock:
            tg_cfg = await load_telegram_settings_row(conn)
            if not tg_cfg["enabled"] or not tg_cfg["bot_token"]:
                return

            cur_dev = await conn.execute(
                "SELECT id, group_id, name, ip_address, is_active FROM devices WHERE id = ?",
                (device_id,),
            )
            dev_row = await cur_dev.fetchone()
            if not dev_row or not bool(dev_row["is_active"]):
                return

            dev_group_id = int(dev_row["group_id"])

            # Load groups hierarchy once for ancestor matching + group_path formatting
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
            ancestor_ids = _get_ancestor_group_ids(dev_group_id, parent_map)

            # Resolve matching active routes & deduplicate (chat_id, thread_id)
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
            matched_targets: list[tuple[str, Optional[int]]] = []

            for rr in route_rows:
                scope = str(rr["group_scope"] or "selected").strip().lower()
                matched = False
                if scope == "all":
                    matched = True
                else:
                    try:
                        raw_ids = json.loads(str(rr["group_ids"] or "[]"))
                        route_gids = {
                            int(x) for x in raw_ids if isinstance(x, (int, str)) and str(x).isdigit()
                        }
                    except Exception:
                        route_gids = set()
                    if ancestor_ids & route_gids:
                        matched = True

                if not matched:
                    continue

                cid = str(rr["chat_id"] or "").strip()
                if not cid:
                    continue
                tid = int(rr["thread_id"]) if rr["thread_id"] is not None else None
                key = (cid, tid)
                if key not in seen_targets:
                    seen_targets.add(key)
                    matched_targets.append(key)

            app_cfg = await load_settings_row(conn)
            tz_name = app_cfg["timezone"]
            time_format = app_cfg["time_format"]
            is_quiet = bool(tg_cfg["quiet_hours_enabled"]) and is_within_quiet_hours(
                now_utc, tz_name, tg_cfg["quiet_start"], tg_cfg["quiet_end"]
            )

            cur_st = await conn.execute(
                """
                SELECT alerted_status, consecutive_failures, consecutive_successes, down_since, last_alert_at
                FROM telegram_alert_states
                WHERE device_id = ?
                """,
                (device_id,),
            )
            st_row = await cur_st.fetchone()
            if st_row:
                alerted_status = str(st_row["alerted_status"] or "up")
                consec_fail = int(st_row["consecutive_failures"] or 0)
                consec_succ = int(st_row["consecutive_successes"] or 0)
                down_since_str = st_row["down_since"]
                last_alert_str = st_row["last_alert_at"]
            else:
                alerted_status = "up"
                consec_fail = 0
                consec_succ = 0
                down_since_str = None
                last_alert_str = None

            if is_down:
                consec_fail += 1
                consec_succ = 0

                if (
                    alerted_status != "down"
                    and consec_fail >= tg_cfg["flap_threshold"]
                    and len(matched_targets) > 0
                ):
                    cooldown_ok = True
                    if tg_cfg["cooldown_minutes"] > 0 and last_alert_str:
                        last_dt = _parse_iso_utc(last_alert_str)
                        if last_dt is not None:
                            elapsed_min = (now_utc - last_dt).total_seconds() / 60.0
                            if elapsed_min < tg_cfg["cooldown_minutes"]:
                                cooldown_ok = False

                    if not is_quiet and cooldown_ok:
                        alerted_status = "down"
                        down_since_str = now_iso
                        last_alert_str = now_iso
                        group_path = _build_group_path_from_map(dev_group_id, by_id)
                        formatted_time = format_telegram_timestamp(now_utc, tz_name, time_format)
                        message_to_send = build_down_message(
                            device_name=str(dev_row["name"]),
                            group_path=group_path,
                            ip_address=str(dev_row["ip_address"]),
                            include_ip=bool(tg_cfg["include_ip"]),
                            packet_loss_pct=float(packet_loss),
                            formatted_time=formatted_time,
                            tz_name=tz_name,
                        )
                        bot_token = tg_cfg["bot_token"]
                        targets_to_send = matched_targets
            elif is_up:
                consec_fail = 0
                consec_succ += 1

                if alerted_status == "down":
                    down_dt = _parse_iso_utc(down_since_str)
                    downtime_sec = (now_utc - down_dt).total_seconds() if down_dt else 0.0
                    downtime_str = format_downtime_duration(downtime_sec)

                    alerted_status = "up"
                    down_since_str = None
                    last_alert_str = now_iso

                    if not is_quiet and len(matched_targets) > 0:
                        group_path = _build_group_path_from_map(dev_group_id, by_id)
                        formatted_time = format_telegram_timestamp(now_utc, tz_name, time_format)
                        message_to_send = build_recovered_message(
                            device_name=str(dev_row["name"]),
                            group_path=group_path,
                            ip_address=str(dev_row["ip_address"]),
                            include_ip=bool(tg_cfg["include_ip"]),
                            latency_ms=float(avg_ms),
                            packet_loss_pct=float(packet_loss),
                            downtime_duration=downtime_str,
                            formatted_time=formatted_time,
                            tz_name=tz_name,
                        )
                        bot_token = tg_cfg["bot_token"]
                        targets_to_send = matched_targets

            await conn.execute(
                """
                INSERT INTO telegram_alert_states (
                    device_id, alerted_status, consecutive_failures, consecutive_successes, down_since, last_alert_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(device_id) DO UPDATE SET
                    alerted_status = excluded.alerted_status,
                    consecutive_failures = excluded.consecutive_failures,
                    consecutive_successes = excluded.consecutive_successes,
                    down_since = excluded.down_since,
                    last_alert_at = excluded.last_alert_at
                """,
                (device_id, alerted_status, consec_fail, consec_succ, down_since_str, last_alert_str),
            )
            await conn.commit()

        if message_to_send and targets_to_send:
            results = await asyncio.gather(
                *(
                    send_telegram_message(
                        bot_token=bot_token,
                        chat_id=cid,
                        html_text=message_to_send,
                        thread_id=tid,
                    )
                    for cid, tid in targets_to_send
                ),
                return_exceptions=True,
            )
            for idx, res_item in enumerate(results):
                cid, tid = targets_to_send[idx]
                if isinstance(res_item, Exception):
                    logger.warning(
                        "Telegram dispatch exception for device #%s -> %s (%s): %s",
                        device_id,
                        cid,
                        tid,
                        sanitize_telegram_error(str(res_item), bot_token),
                    )
                else:
                    ok, err_msg = res_item
                    if not ok:
                        logger.warning(
                            "Telegram alert failed for device #%s -> %s (%s): %s",
                            device_id,
                            cid,
                            tid,
                            err_msg,
                        )
    except Exception as exc:
        logger.warning(
            "Telegram evaluator error for device #%s: %s",
            device_id,
            sanitize_telegram_error(str(exc), bot_token),
        )
