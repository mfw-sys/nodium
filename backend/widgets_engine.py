import json
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import aiosqlite

from db import to_utc_iso
from snmp_engine import prtg_unit_display

_RANGE_DELTAS: dict[str, timedelta] = {
    "1h": timedelta(hours=1),
    "6h": timedelta(hours=6),
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
}

_DEFAULT_COLORS = [
    "#635BFF",
    "#30B130",
    "#0EA5E9",
    "#FFBB00",
    "#DF1B41",
    "#A259FF",
]

MAX_CHART_POINTS = 180


def _cutoff_iso(time_range: str) -> str:
    delta = _RANGE_DELTAS.get(time_range, timedelta(hours=24))
    return (datetime.now(timezone.utc) - delta).strftime("%Y-%m-%dT%H:%M:%SZ")


def _downsample_points(points: list[dict[str, Any]], max_points: int = MAX_CHART_POINTS) -> list[dict[str, Any]]:
    n = len(points)
    if n <= max_points or max_points < 3:
        return points
    step = (n - 1) / (max_points - 1)
    out = [points[int(round(i * step))] for i in range(max_points - 1)]
    out.append(points[-1])
    return out


def _compute_stats(points: list[dict[str, Any]]) -> tuple[Optional[float], Optional[float], Optional[float], Optional[float]]:
    vals = [float(p["v"]) for p in points if p.get("v") is not None]
    if not vals:
        return None, None, None, None
    current = vals[-1]
    mn = min(vals)
    mx = max(vals)
    avg = sum(vals) / len(vals)
    return round(current, 3), round(mn, 3), round(mx, 3), round(avg, 3)


def _infer_unit(source_type: str, metric_field: str, unit_override: str = "") -> str:
    if unit_override:
        return unit_override
    if source_type == "snmp_traffic":
        return "bps"
    if source_type == "icmp_ping":
        return "ms"
    if source_type == "snmp_health":
        if metric_field == "temperature":
            return "°C"
        return "%"
    if source_type == "optical_ddm":
        if metric_field == "temperature":
            return "°C"
        return "dBm"
    return ""


async def get_widget_metric_catalog(conn: aiosqlite.Connection) -> dict[str, Any]:
    """Return active devices and real metric sources from pinger.db for widget builder."""
    cur_dev = await conn.execute(
        """
        SELECT id, name, ip_address, COALESCE(last_status, 'UNKNOWN') AS last_status,
               COALESCE(last_avg_ms, 0.0) AS last_avg_ms, is_active
        FROM devices
        WHERE is_active = 1
        ORDER BY LOWER(name) ASC, id ASC
        """
    )
    dev_rows = await cur_dev.fetchall()
    dev_by_id = {int(r["id"]): r for r in dev_rows}

    devices = [
        {
            "id": int(r["id"]),
            "name": str(r["name"]),
            "ip_address": str(r["ip_address"]),
            "status": str(r["last_status"]),
            "avg_ms": round(float(r["last_avg_ms"] or 0.0), 1),
        }
        for r in dev_rows
    ]

    hw_sources: list[dict[str, Any]] = []
    traffic_sources: list[dict[str, Any]] = []
    icmp_sources: list[dict[str, Any]] = [
        {
            "device_id": int(r["id"]),
            "device_name": str(r["name"]),
            "source_type": "icmp_ping",
            "metric_field": "latency_ms",
            "label": f"{r['name']} — ICMP Latency",
            "unit": "ms",
        }
        for r in dev_rows
    ]

    # SNMP sensors (traffic & system_health)
    cur_snmp = await conn.execute(
        """
        SELECT id, device_id, name, sensor_type, config_json, last_status
        FROM snmp_sensors
        WHERE is_active = 1 AND sensor_type IN ('traffic', 'system_health')
        ORDER BY device_id ASC, LOWER(name) ASC
        """
    )
    for sr in await cur_snmp.fetchall():
        did = int(sr["device_id"])
        if did not in dev_by_id:
            continue
        dname = str(dev_by_id[did]["name"])
        sid = int(sr["id"])
        sname = str(sr["name"])
        stype = str(sr["sensor_type"])
        if stype == "traffic":
            try:
                cfg = json.loads(str(sr["config_json"] or "{}"))
            except Exception:
                cfg = {}
            if_alias = str(cfg.get("if_alias") or "").strip()
            display = f"{sname} ({if_alias})" if if_alias else sname
            traffic_sources.append(
                {
                    "device_id": did,
                    "device_name": dname,
                    "source_type": "snmp_traffic",
                    "sensor_id": sid,
                    "metric_field": "in_out",
                    "label": f"{dname} · {display}",
                    "unit": "bps",
                }
            )
        elif stype == "system_health":
            for mf, mlabel, unit in (
                ("cpu", "CPU Utilization", "%"),
                ("memory", "Memory Utilization", "%"),
                ("temperature", "System Temperature", "°C"),
            ):
                hw_sources.append(
                    {
                        "device_id": did,
                        "device_name": dname,
                        "source_type": "snmp_health",
                        "sensor_id": sid,
                        "metric_field": mf,
                        "label": f"{dname} · {sname} ({mlabel})",
                        "unit": unit,
                    }
                )

    # Device Hardware Sensors (Chassis Temp, Fan RPM, PSU Status)
    cur_hw = await conn.execute(
        """
        SELECT device_id, sensor_key, sensor_type, label, unit, status
        FROM device_hardware_sensors
        ORDER BY device_id ASC, LOWER(label) ASC
        """
    )
    for hr in await cur_hw.fetchall():
        did = int(hr["device_id"])
        if did not in dev_by_id:
            continue
        dname = str(dev_by_id[did]["name"])
        stype = str(hr["sensor_type"] or "temperature")
        hw_sources.append(
            {
                "device_id": did,
                "device_name": dname,
                "source_type": "hardware_sensor",
                "sensor_key": str(hr["sensor_key"]),
                "metric_field": stype,
                "label": f"{dname} · {hr['label']}",
                "unit": str(hr["unit"] or ""),
            }
        )

    # Optical DDM Metrics
    cur_opt = await conn.execute(
        """
        SELECT device_id, port_key, interface_name
        FROM optical_ddm_metrics
        ORDER BY device_id ASC, LOWER(interface_name) ASC
        """
    )
    for opr in await cur_opt.fetchall():
        did = int(opr["device_id"])
        if did not in dev_by_id:
            continue
        dname = str(dev_by_id[did]["name"])
        pkey = str(opr["port_key"])
        iname = str(opr["interface_name"] or pkey)
        for mf, mlabel, unit in (
            ("rx_power_dbm", "Optical RX Power", "dBm"),
            ("tx_power_dbm", "Optical TX Power", "dBm"),
            ("temperature", "SFP Temperature", "°C"),
        ):
            hw_sources.append(
                {
                    "device_id": did,
                    "device_name": dname,
                    "source_type": "optical_ddm",
                    "port_key": pkey,
                    "metric_field": mf,
                    "label": f"{dname} · {iname} ({mlabel})",
                    "unit": unit,
                }
            )

    # Custom Table Sensor Channels
    custom_table_sources: list[dict[str, Any]] = []
    cur_ct = await conn.execute(
        """
        SELECT c.id AS channel_id, c.sensor_id, c.name AS channel_name, c.unit, c.custom_unit,
               s.device_id, s.name AS sensor_name
        FROM snmp_sensor_channels c
        JOIN snmp_sensors s ON s.id = c.sensor_id
        WHERE s.is_active = 1 AND s.sensor_type = 'custom_table'
        ORDER BY s.device_id ASC, LOWER(s.name) ASC, c.channel_order ASC
        """
    )
    for cr in await cur_ct.fetchall():
        did = int(cr["device_id"])
        if did not in dev_by_id:
            continue
        dname = str(dev_by_id[did]["name"])
        unit_disp = prtg_unit_display(str(cr["unit"] or "Count"), str(cr["custom_unit"] or ""))
        unit_label = f" ({unit_disp})" if unit_disp else ""
        custom_table_sources.append(
            {
                "device_id": did,
                "device_name": dname,
                "source_type": "custom_table",
                "sensor_id": int(cr["sensor_id"]),
                "channel_id": int(cr["channel_id"]),
                "metric_field": str(cr["channel_id"]),
                "label": f"{dname} · {cr['sensor_name']} — {cr['channel_name']}{unit_label}",
                "unit": unit_disp,
            }
        )

    # Synthetic Monitors
    synthetic_sources: list[dict[str, Any]] = []
    cur_sm = await conn.execute(
        """
        SELECT id, name, monitor_type, device_id, target
        FROM synthetic_monitors
        WHERE is_active = 1
        ORDER BY LOWER(name) ASC, id ASC
        """
    )
    for sm in await cur_sm.fetchall():
        sm_id = int(sm["id"])
        sm_name = str(sm["name"])
        sm_type = str(sm["monitor_type"]).lower()
        sm_did = int(sm["device_id"]) if sm["device_id"] is not None else 0
        dname = str(dev_by_id[sm_did]["name"]) if sm_did in dev_by_id else "Global Service"
        synthetic_sources.append(
            {
                "device_id": sm_did,
                "device_name": dname,
                "source_type": "synthetic_monitor",
                "sensor_id": sm_id,
                "metric_field": "latency_ms",
                "label": f"{sm_name} ({sm_type.upper()} Response Time)",
                "unit": "ms",
            }
        )
        if sm_type in ("ssl", "http"):
            synthetic_sources.append(
                {
                    "device_id": sm_did,
                    "device_name": dname,
                    "source_type": "synthetic_monitor",
                    "sensor_id": sm_id,
                    "metric_field": "ssl_days_remaining",
                    "label": f"{sm_name} (SSL Days Remaining)",
                    "unit": "days",
                }
            )

    return {
        "devices": devices,
        "sources": {
            "hardware_health": hw_sources,
            "traffic": traffic_sources,
            "icmp_latency": icmp_sources,
            "custom_table": custom_table_sources,
            "synthetic_monitor": synthetic_sources,
        },
    }


async def resolve_widget_data(
    conn: aiosqlite.Connection,
    widget_row: Any,
    time_range_override: Optional[str] = None,
    sanitize_public: bool = False,
) -> dict[str, Any]:
    """Resolve time-series and snapshot metrics for a custom widget row."""
    widget_id = int(widget_row["id"])
    title = str(widget_row["title"])
    category = str(widget_row["category"])
    chart_type = str(widget_row["chart_type"] or "area")
    time_range = (
        time_range_override
        if time_range_override in _RANGE_DELTAS
        else str(widget_row["time_range"] or "24h")
    )
    if time_range not in _RANGE_DELTAS:
        time_range = "24h"
    width_span = str(widget_row["width_span"] or "half")

    try:
        cfg = json.loads(str(widget_row["config_json"] or "{}"))
    except Exception:
        cfg = {}
    if not isinstance(cfg, dict):
        cfg = {}

    sources = cfg.get("sources") or []
    if not isinstance(sources, list):
        sources = []

    warning_threshold = cfg.get("warning_threshold")
    critical_threshold = cfg.get("critical_threshold")
    unit_override = str(cfg.get("unit_override") or "").strip()
    show_legend = bool(cfg.get("show_legend", True))

    cutoff = _cutoff_iso(time_range)

    # Preload device names
    dev_ids = {int(s.get("device_id")) for s in sources if isinstance(s, dict) and s.get("device_id")}
    dev_names: dict[int, str] = {}
    dev_status: dict[int, str] = {}
    if dev_ids:
        ph = ",".join("?" for _ in dev_ids)
        cur_d = await conn.execute(
            f"SELECT id, name, COALESCE(last_status, 'UNKNOWN') AS last_status FROM devices WHERE id IN ({ph})",
            list(dev_ids),
        )
        for dr in await cur_d.fetchall():
            dev_names[int(dr["id"])] = str(dr["name"])
            dev_status[int(dr["id"])] = str(dr["last_status"])

    series_list: list[dict[str, Any]] = []
    snapshot_items: list[dict[str, Any]] = []
    color_idx = 0
    resolved_unit = unit_override

    for src in sources:
        if not isinstance(src, dict):
            continue
        stype = str(src.get("source_type") or "")
        did = int(src.get("device_id") or 0)
        dname = dev_names.get(did, f"Device #{did}")
        mfield = str(src.get("metric_field") or "")
        base_label = str(src.get("label") or "").strip() or dname
        base_color = str(src.get("color") or "").strip() or _DEFAULT_COLORS[color_idx % len(_DEFAULT_COLORS)]
        color_idx += 1

        if not resolved_unit:
            resolved_unit = _infer_unit(stype, mfield, unit_override)

        if stype == "snmp_traffic":
            sid = int(src.get("sensor_id") or 0)
            if sid <= 0:
                continue
            cur_l = await conn.execute(
                """
                SELECT timestamp, value_1, value_2
                FROM snmp_logs
                WHERE sensor_id = ? AND timestamp >= ?
                ORDER BY timestamp ASC
                """,
                (sid, cutoff),
            )
            rows = await cur_l.fetchall()
            rx_pts = []
            tx_pts = []
            for r in rows:
                ts = to_utc_iso(r["timestamp"]) or str(r["timestamp"])
                if r["value_1"] is not None:
                    rx_pts.append({"t": ts, "v": round(float(r["value_1"]), 2)})
                if r["value_2"] is not None:
                    tx_pts.append({"t": ts, "v": round(float(r["value_2"]), 2)})

            if mfield in ("in_out", ""):
                rx_ds = _downsample_points(rx_pts)
                tx_ds = _downsample_points(tx_pts)
                c_rx, mn_rx, mx_rx, avg_rx = _compute_stats(rx_pts)
                c_tx, mn_tx, mx_tx, avg_tx = _compute_stats(tx_pts)
                tx_color = _DEFAULT_COLORS[(color_idx) % len(_DEFAULT_COLORS)]
                if len(sources) == 1:
                    tx_color = "#30B130"
                series_list.append(
                    {
                        "label": f"{base_label} (RX)",
                        "device_name": dname,
                        "color": base_color,
                        "unit": "bps",
                        "points": rx_ds,
                        "current": c_rx,
                        "min": mn_rx,
                        "max": mx_rx,
                        "avg": avg_rx,
                        "status": dev_status.get(did, "ok"),
                    }
                )
                series_list.append(
                    {
                        "label": f"{base_label} (TX)",
                        "device_name": dname,
                        "color": tx_color,
                        "unit": "bps",
                        "points": tx_ds,
                        "current": c_tx,
                        "min": mn_tx,
                        "max": mx_tx,
                        "avg": avg_tx,
                        "status": dev_status.get(did, "ok"),
                    }
                )
                snapshot_items.append(
                    {
                        "label": f"{base_label} RX",
                        "value": c_rx,
                        "unit": "bps",
                        "status": "ok",
                        "color": base_color,
                    }
                )
                snapshot_items.append(
                    {
                        "label": f"{base_label} TX",
                        "value": c_tx,
                        "unit": "bps",
                        "status": "ok",
                        "color": tx_color,
                    }
                )
            else:
                pts = rx_pts if mfield == "in_bps" else tx_pts
                ds = _downsample_points(pts)
                curr, mn, mx, avg = _compute_stats(pts)
                series_list.append(
                    {
                        "label": base_label,
                        "device_name": dname,
                        "color": base_color,
                        "unit": "bps",
                        "points": ds,
                        "current": curr,
                        "min": mn,
                        "max": mx,
                        "avg": avg,
                        "status": dev_status.get(did, "ok"),
                    }
                )
                snapshot_items.append(
                    {
                        "label": base_label,
                        "value": curr,
                        "unit": "bps",
                        "status": "ok",
                        "color": base_color,
                    }
                )

        elif stype == "snmp_health":
            sid = int(src.get("sensor_id") or 0)
            if sid <= 0:
                continue
            col = "value_1" if mfield == "cpu" else ("value_2" if mfield == "memory" else "value_3")
            unit = "°C" if mfield == "temperature" else "%"
            cur_l = await conn.execute(
                f"""
                SELECT timestamp, {col} AS val
                FROM snmp_logs
                WHERE sensor_id = ? AND timestamp >= ? AND {col} IS NOT NULL
                ORDER BY timestamp ASC
                """,
                (sid, cutoff),
            )
            rows = await cur_l.fetchall()
            pts = [
                {"t": to_utc_iso(r["timestamp"]) or str(r["timestamp"]), "v": round(float(r["val"]), 2)}
                for r in rows
            ]
            ds = _downsample_points(pts)
            curr, mn, mx, avg = _compute_stats(pts)
            series_list.append(
                {
                    "label": base_label,
                    "device_name": dname,
                    "color": base_color,
                    "unit": unit,
                    "points": ds,
                    "current": curr,
                    "min": mn,
                    "max": mx,
                    "avg": avg,
                    "status": "ok",
                }
            )
            snapshot_items.append(
                {
                    "label": base_label,
                    "value": curr,
                    "unit": unit,
                    "status": "ok",
                    "color": base_color,
                }
            )

        elif stype == "custom_table":
            sid = int(src.get("sensor_id") or 0)
            cid = int(src.get("channel_id") or (int(mfield) if mfield.isdigit() else 0))
            if sid <= 0 or cid <= 0:
                continue
            cur_ch = await conn.execute(
                "SELECT unit, custom_unit, last_status FROM snmp_sensor_channels WHERE id = ? AND sensor_id = ?",
                (cid, sid),
            )
            ch_row = await cur_ch.fetchone()
            unit_str = (
                prtg_unit_display(str(ch_row["unit"] or "Count"), str(ch_row["custom_unit"] or ""))
                if ch_row
                else unit_override
            )
            cur_l = await conn.execute(
                """
                SELECT polled_at, value_num
                FROM snmp_channel_logs
                WHERE sensor_id = ? AND channel_id = ? AND polled_at >= ? AND value_num IS NOT NULL
                ORDER BY polled_at ASC
                """,
                (sid, cid, cutoff),
            )
            rows = await cur_l.fetchall()
            pts = [
                {"t": to_utc_iso(r["polled_at"]) or str(r["polled_at"]), "v": round(float(r["value_num"]), 3)}
                for r in rows
            ]
            ds = _downsample_points(pts)
            curr, mn, mx, avg = _compute_stats(pts)
            ch_status = str(ch_row["last_status"] if ch_row else "ok")
            series_list.append(
                {
                    "label": base_label,
                    "device_name": dname,
                    "color": base_color,
                    "unit": unit_str,
                    "points": ds,
                    "current": curr,
                    "min": mn,
                    "max": mx,
                    "avg": avg,
                    "status": ch_status,
                }
            )
            snapshot_items.append(
                {
                    "label": base_label,
                    "value": curr,
                    "unit": unit_str,
                    "status": ch_status,
                    "color": base_color,
                }
            )

        elif stype == "optical_ddm":
            pkey = str(src.get("port_key") or "")
            if not pkey or did <= 0:
                continue
            col = (
                "rx_power_dbm"
                if mfield == "rx_power_dbm"
                else ("tx_power_dbm" if mfield == "tx_power_dbm" else "temperature_c")
            )
            unit = "°C" if mfield == "temperature" else "dBm"
            cur_l = await conn.execute(
                f"""
                SELECT recorded_at, {col} AS val
                FROM optical_ddm_logs
                WHERE device_id = ? AND port_key = ? AND recorded_at >= ? AND {col} IS NOT NULL
                ORDER BY recorded_at ASC
                """,
                (did, pkey, cutoff),
            )
            rows = await cur_l.fetchall()
            pts = [
                {"t": to_utc_iso(r["recorded_at"]) or str(r["recorded_at"]), "v": round(float(r["val"]), 2)}
                for r in rows
            ]
            ds = _downsample_points(pts)
            curr, mn, mx, avg = _compute_stats(pts)
            series_list.append(
                {
                    "label": base_label,
                    "device_name": dname,
                    "color": base_color,
                    "unit": unit,
                    "points": ds,
                    "current": curr,
                    "min": mn,
                    "max": mx,
                    "avg": avg,
                    "status": "ok",
                }
            )
            snapshot_items.append(
                {
                    "label": base_label,
                    "value": curr,
                    "unit": unit,
                    "status": "ok",
                    "color": base_color,
                }
            )

        elif stype == "hardware_sensor":
            skey = str(src.get("sensor_key") or "")
            if not skey or did <= 0:
                continue
            cur_h = await conn.execute(
                """
                SELECT label, numeric_value, unit, status, updated_at
                FROM device_hardware_sensors
                WHERE device_id = ? AND sensor_key = ?
                LIMIT 1
                """,
                (did, skey),
            )
            hr = await cur_h.fetchone()
            if hr:
                val = float(hr["numeric_value"]) if hr["numeric_value"] is not None else None
                unit = str(hr["unit"] or "")
                if not resolved_unit and unit:
                    resolved_unit = unit
                st = str(hr["status"] or "ok")
                ts = to_utc_iso(hr["updated_at"]) or str(hr["updated_at"])
                pts = [{"t": ts, "v": val}] if val is not None else []
                series_list.append(
                    {
                        "label": base_label,
                        "device_name": dname,
                        "color": base_color,
                        "unit": unit,
                        "points": pts,
                        "current": val,
                        "min": val,
                        "max": val,
                        "avg": val,
                        "status": st,
                    }
                )
                snapshot_items.append(
                    {
                        "label": base_label,
                        "value": val,
                        "unit": unit,
                        "status": st,
                        "color": base_color,
                    }
                )

        elif stype == "icmp_ping":
            if did <= 0:
                continue
            cur_p = await conn.execute(
                """
                SELECT checked_at, avg_ms, packet_loss
                FROM ping_logs
                WHERE device_id = ? AND checked_at >= ? AND avg_ms IS NOT NULL
                ORDER BY checked_at ASC
                """,
                (did, cutoff),
            )
            rows = await cur_p.fetchall()
            pts = [
                {"t": to_utc_iso(r["checked_at"]) or str(r["checked_at"]), "v": round(float(r["avg_ms"]), 2)}
                for r in rows
            ]
            ds = _downsample_points(pts)
            curr, mn, mx, avg = _compute_stats(pts)
            loss_vals = [float(r["packet_loss"]) for r in rows if r["packet_loss"] is not None]
            avg_loss = round(sum(loss_vals) / len(loss_vals), 1) if loss_vals else 0.0
            series_list.append(
                {
                    "label": base_label,
                    "device_name": dname,
                    "color": base_color,
                    "unit": "ms",
                    "points": ds,
                    "current": curr,
                    "min": mn,
                    "max": mx,
                    "avg": avg,
                    "packet_loss_pct": avg_loss,
                    "status": dev_status.get(did, "UNKNOWN"),
                }
            )
            snapshot_items.append(
                {
                    "label": base_label,
                    "value": curr,
                    "unit": "ms",
                    "status": dev_status.get(did, "UNKNOWN"),
                    "color": base_color,
                }
            )

        elif stype == "synthetic_monitor":
            mid = int(src.get("sensor_id") or 0)
            if mid <= 0:
                continue
            col = "ssl_days_remaining" if mfield == "ssl_days_remaining" else "latency_ms"
            unit = "days" if mfield == "ssl_days_remaining" else "ms"
            if not resolved_unit:
                resolved_unit = unit
            cur_sm_row = await conn.execute(
                "SELECT name, last_status FROM synthetic_monitors WHERE id = ? LIMIT 1",
                (mid,),
            )
            sm_meta = await cur_sm_row.fetchone()
            sm_name = str(sm_meta["name"]) if sm_meta else base_label
            sm_st = str(sm_meta["last_status"] or "unknown").upper() if sm_meta else "UNKNOWN"
            cur_l = await conn.execute(
                f"""
                SELECT checked_at, {col} AS val
                FROM synthetic_monitor_logs
                WHERE monitor_id = ? AND checked_at >= ? AND {col} IS NOT NULL
                ORDER BY checked_at ASC
                """,
                (mid, cutoff),
            )
            rows = await cur_l.fetchall()
            pts = [
                {"t": to_utc_iso(r["checked_at"]) or str(r["checked_at"]), "v": round(float(r["val"]), 2)}
                for r in rows
            ]
            ds = _downsample_points(pts)
            curr, mn, mx, avg = _compute_stats(pts)
            series_list.append(
                {
                    "label": base_label or sm_name,
                    "device_name": sm_name,
                    "color": base_color,
                    "unit": unit,
                    "points": ds,
                    "current": curr,
                    "min": mn,
                    "max": mx,
                    "avg": avg,
                    "status": sm_st,
                }
            )
            snapshot_items.append(
                {
                    "label": base_label or sm_name,
                    "value": curr,
                    "unit": unit,
                    "status": sm_st,
                    "color": base_color,
                }
            )

    payload: dict[str, Any] = {
        "widget_id": widget_id,
        "title": title,
        "category": category,
        "chart_type": chart_type,
        "time_range": time_range,
        "width_span": width_span,
        "unit": resolved_unit,
        "warning_threshold": warning_threshold,
        "critical_threshold": critical_threshold,
        "show_legend": show_legend,
        "series": series_list,
        "snapshot_items": snapshot_items,
    }
    if not sanitize_public:
        payload["scope"] = str(widget_row["scope"])
    return payload
