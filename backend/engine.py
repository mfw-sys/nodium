import asyncio
from collections import deque
import logging
import os
import random
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

import aiosqlite
from icmplib import ICMPLibError, SocketPermissionError, async_ping

from sse import hub
from incident_tracker import evaluate_incident_for_ping
from schemas import resolve_and_validate_target
from telegram_notifier import evaluate_telegram_alert
from web_push import send_web_push_alert
from notifier import build_notification_context, create_in_app_notification, dispatch_notification
from mtr_engine import trigger_auto_mtr

logger = logging.getLogger("pinger.engine")

MAX_WORKERS = 20


@dataclass
class RuntimeConfig:
    polling_interval_sec: int = 15
    warn_latency_ms: int = 150
    flap_retries: int = 1


runtime_config = RuntimeConfig()
_config_changed_event = asyncio.Event()
_fail_counts: dict[int, int] = {}
_BG_TASKS: set[asyncio.Task] = set()


def _spawn_bg(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _BG_TASKS.add(task)
    task.add_done_callback(_BG_TASKS.discard)
    return task
_cycle_durations_ms: deque[float] = deque(maxlen=20)
_last_cycle_duration_ms: float = 0.0
_devices_polled_last_cycle: int = 0
_last_cycle_at: Optional[datetime] = None
_last_scheduler_error: Optional[str] = None


def get_engine_health() -> dict:
    """Return lightweight in-process polling worker & scheduler diagnostics."""
    avg_ms = (
        round(sum(_cycle_durations_ms) / len(_cycle_durations_ms), 2)
        if _cycle_durations_ms
        else 0.0
    )
    return {
        "last_cycle_duration_ms": round(_last_cycle_duration_ms, 2),
        "avg_cycle_duration_ms": avg_ms,
        "devices_polled_last_cycle": _devices_polled_last_cycle,
        "polling_interval_seconds": runtime_config.polling_interval_sec,
        "last_cycle_at": _last_cycle_at,
        "last_error": _last_scheduler_error,
    }


def update_runtime_config(
    polling_interval_sec: int,
    warn_latency_ms: int,
    flap_retries: int,
) -> None:
    prev_interval = runtime_config.polling_interval_sec
    runtime_config.polling_interval_sec = max(5, min(300, int(polling_interval_sec)))
    runtime_config.warn_latency_ms = max(10, min(5000, int(warn_latency_ms)))
    runtime_config.flap_retries = max(1, min(5, int(flap_retries)))
    if runtime_config.polling_interval_sec != prev_interval:
        _config_changed_event.set()


@dataclass
class PingResult:
    device_id: int
    status: str
    min_ms: float
    avg_ms: float
    max_ms: float
    packet_loss: float
    packets_sent: int
    packets_recv: int
    checked_at: datetime


def classify(
    packet_loss: float,
    avg_ms: float,
    is_alive: bool = True,
    warn_latency_ms: Optional[int] = None,
) -> str:
    threshold = warn_latency_ms if warn_latency_ms is not None else runtime_config.warn_latency_ms
    if not is_alive or packet_loss >= 100.0:
        return "DOWN"
    if packet_loss > 0.0 or avg_ms > float(threshold):
        return "WARN"
    return "UP"


def apply_flap_protection(res: PingResult) -> PingResult:
    """Apply consecutive-failure flap protection before declaring DOWN."""
    if res.status == "DOWN":
        fails = _fail_counts.get(res.device_id, 0) + 1
        _fail_counts[res.device_id] = fails
        if fails < runtime_config.flap_retries:
            res.status = "WARN"
    else:
        _fail_counts[res.device_id] = 0
    return res


def reset_device_flap_counter(device_id: int) -> None:
    _fail_counts.pop(device_id, None)


async def tcp_probe(device_id: int, ip: str, timeout_sec: int) -> PingResult:
    now = datetime.now(timezone.utc)
    try:
        resolved_ip = await resolve_and_validate_target(ip)
    except ValueError as exc:
        logger.warning("[engine] blocked TCP probe for %s: %s", ip, exc)
        return PingResult(
            device_id=device_id,
            status="DOWN",
            min_ms=0.0,
            avg_ms=0.0,
            max_ms=0.0,
            packet_loss=100.0,
            packets_sent=1,
            packets_recv=0,
            checked_at=now,
        )
    effective_timeout = max(1, min(int(timeout_sec), 120))
    for port in (80, 443):
        start = time.perf_counter()
        try:
            conn_coro = asyncio.open_connection(resolved_ip, port)
            reader, writer = await asyncio.wait_for(conn_coro, timeout=float(effective_timeout))
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
            return PingResult(
                device_id=device_id,
                status=classify(0.0, elapsed_ms, True),
                min_ms=round(elapsed_ms, 2),
                avg_ms=round(elapsed_ms, 2),
                max_ms=round(elapsed_ms, 2),
                packet_loss=0.0,
                packets_sent=1,
                packets_recv=1,
                checked_at=now,
            )
        except Exception:
            continue

    return PingResult(
        device_id=device_id,
        status="DOWN",
        min_ms=0.0,
        avg_ms=0.0,
        max_ms=0.0,
        packet_loss=100.0,
        packets_sent=1,
        packets_recv=0,
        checked_at=now,
    )


def simulate_ping(device_id: int, count: int) -> PingResult:
    now = datetime.now(timezone.utc)
    sent = max(count, 1)
    avg_ms = round(random.uniform(2.0, 18.0), 2)
    min_ms = round(max(0.5, avg_ms - random.uniform(0.5, 2.0)), 2)
    max_ms = round(avg_ms + random.uniform(1.0, 5.0), 2)
    return PingResult(
        device_id=device_id,
        status=classify(0.0, avg_ms, True),
        min_ms=min_ms,
        avg_ms=avg_ms,
        max_ms=max_ms,
        packet_loss=0.0,
        packets_sent=sent,
        packets_recv=sent,
        checked_at=now,
    )


async def ping_device(
    device_id: int,
    ip: str,
    timeout_sec: int,
    packet_size: int,
    method: str,
    count: int,
    delay_ms: int,
) -> PingResult:
    now = datetime.now(timezone.utc)
    effective_timeout = max(1, min(int(timeout_sec), 120))
    effective_size = max(8, min(int(packet_size), 65500))
    if method == "single":
        effective_count = 1
        effective_interval = 0.005
    else:
        effective_count = max(1, min(int(count), 100))
        clamped_delay_ms = max(0, min(int(delay_ms), 10000))
        effective_interval = max(clamped_delay_ms / 1000.0, 0.001)

    if os.getenv("PING_FALLBACK_MODE", "").lower() == "true":
        return simulate_ping(device_id, effective_count)

    try:
        resolved_ip = await resolve_and_validate_target(ip)
    except ValueError as exc:
        logger.warning("[engine] blocked ping for %s: %s", ip, exc)
        return PingResult(
            device_id=device_id,
            status="DOWN",
            min_ms=0.0,
            avg_ms=0.0,
            max_ms=0.0,
            packet_loss=100.0,
            packets_sent=effective_count,
            packets_recv=0,
            checked_at=now,
        )

    host = None
    try:
        host = await async_ping(
            address=resolved_ip,
            count=effective_count,
            interval=effective_interval,
            timeout=effective_timeout,
            payload_size=effective_size,
            privileged=True,
        )
    except SocketPermissionError:
        try:
            host = await async_ping(
                address=resolved_ip,
                count=effective_count,
                interval=effective_interval,
                timeout=effective_timeout,
                payload_size=effective_size,
                privileged=False,
            )
        except (SocketPermissionError, ICMPLibError, OSError) as exc:
            logger.warning("[engine] unprivileged ping failed for %s: %s — using TCP fallback", ip, exc)
            return await tcp_probe(device_id, ip, effective_timeout)
    except (ICMPLibError, OSError) as exc:
        logger.warning("[engine] ping failed for %s: %s — using TCP fallback", ip, exc)
        return await tcp_probe(device_id, ip, effective_timeout)
    except Exception as exc:
        logger.warning("[engine] unexpected ping error for %s: %s — using TCP fallback", ip, exc)
        return await tcp_probe(device_id, ip, effective_timeout)

    sent = host.packets_sent
    recv = host.packets_received
    if sent > 0:
        loss_pct = round((1.0 - (recv / sent)) * 100.0, 2)
    else:
        loss_pct = 100.0

    is_alive = host.is_alive and recv > 0
    avg_ms = round(float(host.avg_rtt), 2) if is_alive else 0.0
    min_ms = round(float(host.min_rtt), 2) if is_alive else 0.0
    max_ms = round(float(host.max_rtt), 2) if is_alive else 0.0

    return PingResult(
        device_id=device_id,
        status=classify(loss_pct, avg_ms, is_alive),
        min_ms=min_ms,
        avg_ms=avg_ms,
        max_ms=max_ms,
        packet_loss=loss_pct,
        packets_sent=sent,
        packets_recv=recv,
        checked_at=now,
    )


async def save_result(conn: aiosqlite.Connection, lock: asyncio.Lock, res: PingResult) -> None:
    res = apply_flap_protection(res)
    utc_iso = res.checked_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    prev_status = ""
    dev_name = f"Device #{res.device_id}"
    dev_ip = ""
    dev_gw = ""
    dev_group = ""
    async with lock:
        cur_dev = await conn.execute(
            """
            SELECT d.name, d.ip_address, d.gateway_ip, d.last_status, COALESCE(g.name, '') AS group_name
            FROM devices d
            LEFT JOIN groups g ON g.id = d.group_id
            WHERE d.id = ?
            """,
            (res.device_id,),
        )
        dev_row = await cur_dev.fetchone()
        if dev_row:
            dev_name = str(dev_row["name"] or dev_name)
            dev_ip = str(dev_row["ip_address"] or "")
            dev_gw = str(dev_row["gateway_ip"] or "")
            dev_group = str(dev_row["group_name"] or "")
            prev_status = str(dev_row["last_status"] or "").upper()

        await conn.execute(
            """
            INSERT INTO ping_logs(device_id, status, min_ms, avg_ms, max_ms,
                packet_loss, packets_sent, packets_recv, checked_at)
            VALUES(?,?,?,?,?,?,?,?,?)
            """,
            (
                res.device_id,
                res.status,
                res.min_ms,
                res.avg_ms,
                res.max_ms,
                res.packet_loss,
                res.packets_sent,
                res.packets_recv,
                utc_iso,
            ),
        )
        await conn.execute(
            """
            UPDATE devices SET
                last_status=?, last_avg_ms=?, last_min_ms=?, last_max_ms=?,
                last_packet_loss=?, last_checked_at=?
            WHERE id=?
            """,
            (
                res.status,
                res.avg_ms,
                res.min_ms,
                res.max_ms,
                res.packet_loss,
                utc_iso,
                res.device_id,
            ),
        )
        await conn.commit()

    if res.status == "DOWN" and prev_status != "DOWN":
        _spawn_bg(
            send_web_push_alert(
                title=f"Device Down: {dev_name}",
                body=f"{dev_name} ({dev_ip}) is unreachable (100% packet loss)",
                tag=f"device-{res.device_id}",
                url=f"/devices/{res.device_id}",
                severity="critical",
                conn=conn,
                lock=lock,
            )
        )
        _spawn_bg(
            create_in_app_notification(
                conn,
                lock,
                category="RECOVERED",
                source_type="device",
                target_id=res.device_id,
                title=dev_name,
                message=f"Device recovered ({dev_ip} · {res.avg_ms:.1f} ms)",
                group_name=dev_group or "Default",
                target_url=f"/devices/{res.device_id}/icmp",
            )
        )
        async def _down_mtr_and_notify() -> None:
            mtr_sum = ""
            try:
                mtr_sum = await asyncio.wait_for(
                    trigger_auto_mtr(
                        conn,
                        lock,
                        device_id=res.device_id,
                        device_ip=dev_ip,
                        device_name=dev_name,
                        gateway_ip=dev_gw,
                        trigger_reason="down",
                    ),
                    timeout=10.0,
                )
            except Exception:
                mtr_sum = ""
            await dispatch_notification(
                conn,
                lock,
                event_type="DOWN",
                target_key=f"device:{res.device_id}",
                target_name=dev_name,
                group_name=dev_group,
                context=build_notification_context(
                    event_type="DOWN",
                    device_name=dev_name,
                    ip_address=dev_ip,
                    gateway_ip=dev_gw,
                    group_name=dev_group,
                    status="DOWN",
                    sensor_name="ICMP Ping",
                    metric_value=f"{res.packet_loss:.1f}% loss",
                    outage_cause="100% packet loss (host unreachable)",
                    mtr_summary=mtr_sum,
                    timestamp=utc_iso,
                    device_url=f"/devices/{res.device_id}/icmp",
                ),
            )
        _spawn_bg(_down_mtr_and_notify())
        _spawn_bg(
            create_in_app_notification(
                conn,
                lock,
                category="DOWN",
                source_type="device",
                target_id=res.device_id,
                title=dev_name,
                message=f"Host unreachable ({dev_ip} · 100% packet loss)",
                group_name=dev_group or "Default",
                target_url=f"/devices/{res.device_id}/icmp",
            )
        )
    elif res.status == "WARN" and prev_status not in ("WARN", "DOWN"):
        warn_reason = "packet_loss" if res.packet_loss > 0 else "high_latency"
        async def _warn_mtr_and_notify() -> None:
            mtr_sum = ""
            try:
                mtr_sum = await asyncio.wait_for(
                    trigger_auto_mtr(
                        conn,
                        lock,
                        device_id=res.device_id,
                        device_ip=dev_ip,
                        device_name=dev_name,
                        gateway_ip=dev_gw,
                        trigger_reason=warn_reason,
                    ),
                    timeout=10.0,
                )
            except Exception:
                mtr_sum = ""
            await dispatch_notification(
                conn,
                lock,
                event_type="WARNING",
                target_key=f"device:{res.device_id}",
                target_name=dev_name,
                group_name=dev_group,
                context=build_notification_context(
                    event_type="WARNING",
                    device_name=dev_name,
                    ip_address=dev_ip,
                    gateway_ip=dev_gw,
                    group_name=dev_group,
                    status="WARNING",
                    sensor_name="ICMP Ping",
                    metric_value=f"{res.avg_ms:.1f} ms ({res.packet_loss:.1f}% loss)",
                    outage_cause="High latency or partial packet loss",
                    mtr_summary=mtr_sum,
                    timestamp=utc_iso,
                    device_url=f"/devices/{res.device_id}/icmp",
                ),
            )
        _spawn_bg(_warn_mtr_and_notify())
    elif res.status in ("UP", "WARN") and prev_status == "DOWN":
        _spawn_bg(
            send_web_push_alert(
                title=f"Device Recovered: {dev_name}",
                body=f"{dev_name} ({dev_ip}) is back {res.status} ({res.avg_ms:.1f} ms)",
                tag=f"device-{res.device_id}",
                url=f"/devices/{res.device_id}",
                severity="recovered",
                conn=conn,
                lock=lock,
            )
        )
        _spawn_bg(
            create_in_app_notification(
                conn,
                lock,
                category="RECOVERED",
                source_type="device",
                target_id=res.device_id,
                title=dev_name,
                message=f"Device recovered ({dev_ip} · {res.avg_ms:.1f} ms)",
                group_name=dev_group or "Default",
                target_url=f"/devices/{res.device_id}/icmp",
            )
        )
        _spawn_bg(
            dispatch_notification(
                conn,
                lock,
                event_type="RECOVERED",
                target_key=f"device:{res.device_id}",
                target_name=dev_name,
                group_name=dev_group,
                context=build_notification_context(
                    event_type="RECOVERED",
                    device_name=dev_name,
                    ip_address=dev_ip,
                    gateway_ip=dev_gw,
                    group_name=dev_group,
                    status=res.status,
                    sensor_name="ICMP Ping",
                    metric_value=f"{res.avg_ms:.1f} ms ({res.packet_loss:.1f}% loss)",
                    outage_cause="",
                    timestamp=utc_iso,
                    device_url=f"/devices/{res.device_id}/icmp",
                ),
            )
        )
        _spawn_bg(
            create_in_app_notification(
                conn,
                lock,
                category="RECOVERED",
                source_type="device",
                target_id=res.device_id,
                title=dev_name,
                message=f"Device recovered ({dev_ip} · {res.avg_ms:.1f} ms)",
                group_name=dev_group or "Default",
                target_url=f"/devices/{res.device_id}/icmp",
            )
        )

    hub.broadcast(
        "ping_update",
        {
            "device_id": res.device_id,
            "status": res.status,
            "avg_ms": res.avg_ms,
            "min_ms": res.min_ms,
            "max_ms": res.max_ms,
            "packet_loss": res.packet_loss,
            "last_checked_at": utc_iso,
        },
    )

    _spawn_bg(
        evaluate_telegram_alert(
            conn=conn,
            lock=lock,
            device_id=res.device_id,
            ping_status=res.status,
            avg_ms=res.avg_ms,
            packet_loss=res.packet_loss,
            checked_at_utc=res.checked_at,
        )
    )

    _spawn_bg(
        evaluate_incident_for_ping(
            conn=conn,
            lock=lock,
            device_id=res.device_id,
            ping_status=res.status,
            checked_at_utc=res.checked_at,
        )
    )


async def ping_one_and_save(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
    ip: str,
    timeout_sec: int,
    packet_size: int,
    method: str,
    count: int,
    delay_ms: int,
    semaphore: Optional[asyncio.Semaphore] = None,
) -> None:
    if semaphore is not None:
        async with semaphore:
            res = await ping_device(device_id, ip, timeout_sec, packet_size, method, count, delay_ms)
    else:
        res = await ping_device(device_id, ip, timeout_sec, packet_size, method, count, delay_ms)
    await save_result(conn, lock, res)


async def ping_all(conn: aiosqlite.Connection, lock: asyncio.Lock) -> int:
    async with lock:
        cursor = await conn.execute(
            """
            SELECT id, ip_address, timeout_sec, packet_size_bytes,
                ping_method, ping_count, ping_delay_ms
            FROM devices WHERE is_active=1
            """
        )
        rows = await cursor.fetchall()

    if not rows:
        return 0

    semaphore = asyncio.Semaphore(MAX_WORKERS)
    tasks = [
        ping_one_and_save(
            conn=conn,
            lock=lock,
            device_id=row["id"],
            ip=row["ip_address"],
            timeout_sec=row["timeout_sec"],
            packet_size=row["packet_size_bytes"],
            method=row["ping_method"],
            count=row["ping_count"],
            delay_ms=row["ping_delay_ms"],
            semaphore=semaphore,
        )
        for row in rows
    ]
    await asyncio.gather(*tasks, return_exceptions=True)
    return len(rows)


async def scheduler_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    global _last_cycle_duration_ms, _devices_polled_last_cycle, _last_cycle_at, _last_scheduler_error
    logger.info(
        "[engine] scheduler started (interval: %ss, warn_threshold: %sms, flap_retries: %s)",
        runtime_config.polling_interval_sec,
        runtime_config.warn_latency_ms,
        runtime_config.flap_retries,
    )
    await asyncio.sleep(3)
    while True:
        start_perf = time.perf_counter()
        try:
            polled_count = await ping_all(conn, lock)
            elapsed_ms = round((time.perf_counter() - start_perf) * 1000.0, 2)
            _last_cycle_duration_ms = elapsed_ms
            _cycle_durations_ms.append(elapsed_ms)
            _devices_polled_last_cycle = polled_count
            _last_cycle_at = datetime.now(timezone.utc)
            _last_scheduler_error = None
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            _last_scheduler_error = str(exc)
            logger.error("[engine] scheduler iteration error: %s", exc)

        interval = runtime_config.polling_interval_sec
        _config_changed_event.clear()
        try:
            await asyncio.wait_for(_config_changed_event.wait(), timeout=float(interval))
        except asyncio.TimeoutError:
            pass
