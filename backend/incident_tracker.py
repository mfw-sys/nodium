import asyncio
import logging
from datetime import datetime, timezone
from typing import Optional

import aiosqlite

from db import load_telegram_settings_row, to_utc_iso
from sse import hub

logger = logging.getLogger("pinger.incidents")

# In-memory streak tracker: device_id -> (consecutive_failures, first_failure_utc_iso)
_failure_streaks: dict[int, tuple[int, str]] = {}


def reset_incident_streak(device_id: int) -> None:
    _failure_streaks.pop(device_id, None)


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


async def _build_group_path(conn: aiosqlite.Connection, group_id: Optional[int]) -> str:
    if group_id is None:
        return "root"
    cur = await conn.execute("SELECT id, name, parent_id FROM groups")
    rows = await cur.fetchall()
    by_id = {
        int(r["id"]): (
            str(r["name"]),
            int(r["parent_id"]) if r["parent_id"] is not None else None,
        )
        for r in rows
    }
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


async def evaluate_incident_for_ping(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    device_id: int,
    ping_status: str,
    checked_at_utc: datetime,
) -> None:
    """Open or resolve device outage incidents based on consecutive failure threshold."""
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

    sse_payload: Optional[dict] = None

    try:
        async with lock:
            cur_dev = await conn.execute(
                "SELECT id, group_id, name, ip_address, is_active FROM devices WHERE id = ?",
                (device_id,),
            )
            dev_row = await cur_dev.fetchone()
            if not dev_row or not bool(dev_row["is_active"]):
                _failure_streaks.pop(device_id, None)
                return

            cur_inc = await conn.execute(
                """
                SELECT id, started_at
                FROM incidents
                WHERE device_id = ? AND status = 'ongoing'
                ORDER BY id DESC
                LIMIT 1
                """,
                (device_id,),
            )
            ongoing_row = await cur_inc.fetchone()

            if is_down:
                if ongoing_row is not None:
                    # Already has an ongoing incident; never duplicate
                    _failure_streaks.pop(device_id, None)
                    return

                tg_cfg = await load_telegram_settings_row(conn)
                threshold = max(1, int(tg_cfg.get("flap_threshold", 3) or 3))

                prev_count, first_fail_iso = _failure_streaks.get(device_id, (0, now_iso))
                next_count = prev_count + 1
                if prev_count == 0:
                    first_fail_iso = now_iso
                _failure_streaks[device_id] = (next_count, first_fail_iso)

                if next_count >= threshold:
                    dev_gid = int(dev_row["group_id"]) if dev_row["group_id"] is not None else None
                    group_path = await _build_group_path(conn, dev_gid)
                    cur_ins = await conn.execute(
                        """
                        INSERT INTO incidents (
                            device_id, device_name, ip_address, group_id, group_path,
                            started_at, resolved_at, duration_sec, status
                        )
                        VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'ongoing')
                        """,
                        (
                            device_id,
                            str(dev_row["name"]),
                            str(dev_row["ip_address"] or ""),
                            dev_gid,
                            group_path,
                            first_fail_iso,
                        ),
                    )
                    await conn.commit()
                    _failure_streaks.pop(device_id, None)
                    sse_payload = {
                        "action": "opened",
                        "incident_id": int(cur_ins.lastrowid),
                        "device_id": device_id,
                    }

            elif is_up:
                _failure_streaks.pop(device_id, None)
                if ongoing_row is not None:
                    inc_id = int(ongoing_row["id"])
                    started_dt = _parse_iso_utc(ongoing_row["started_at"])
                    duration_sec = (
                        max(0, int((now_utc - started_dt).total_seconds()))
                        if started_dt is not None
                        else 0
                    )
                    await conn.execute(
                        """
                        UPDATE incidents
                        SET status = 'resolved', resolved_at = ?, duration_sec = ?
                        WHERE id = ?
                        """,
                        (now_iso, duration_sec, inc_id),
                    )
                    await conn.commit()
                    sse_payload = {
                        "action": "resolved",
                        "incident_id": inc_id,
                        "device_id": device_id,
                    }

        if sse_payload is not None:
            hub.broadcast("incident_update", sse_payload)
    except Exception as exc:
        logger.warning("Incident evaluator error for device #%s: %s", device_id, exc)


async def close_ongoing_incident_on_pause(
    conn: aiosqlite.Connection,
    device_id: int,
) -> Optional[dict]:
    """Close any ongoing incident for a paused device (caller holds db_lock)."""
    _failure_streaks.pop(device_id, None)
    cur = await conn.execute(
        """
        SELECT id, started_at, notes
        FROM incidents
        WHERE device_id = ? AND status = 'ongoing'
        """,
        (device_id,),
    )
    rows = await cur.fetchall()
    if not rows:
        return None

    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    last_id: Optional[int] = None

    for row in rows:
        inc_id = int(row["id"])
        last_id = inc_id
        started_dt = _parse_iso_utc(row["started_at"])
        duration_sec = (
            max(0, int((now_utc - started_dt).total_seconds()))
            if started_dt is not None
            else 0
        )
        existing_notes = (row["notes"] or "").strip()
        next_notes = existing_notes if existing_notes else "Auto-closed: monitoring paused"
        await conn.execute(
            """
            UPDATE incidents
            SET status = 'resolved', resolved_at = ?, duration_sec = ?, notes = ?
            WHERE id = ?
            """,
            (now_iso, duration_sec, next_notes, inc_id),
        )

    await conn.commit()
    return {"action": "resolved", "incident_id": last_id, "device_id": device_id}
