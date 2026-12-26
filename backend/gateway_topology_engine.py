import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import aiosqlite

from db import to_utc_iso, utc_now_iso
from notifier import build_notification_context, create_in_app_notification, dispatch_notification
from engine import ping_device, runtime_config
from schemas import resolve_and_validate_target
from sse import hub

logger = logging.getLogger("pinger.gateway_topology")

GATEWAY_POLL_SEMAPHORE = 20
_LAST_NODE_STATE: dict[str, tuple[str, Optional[datetime]]] = {}


def normalize_device_status(raw_status: Optional[str]) -> str:
    s = (raw_status or "").strip().upper()
    if s == "UP":
        return "up"
    if s in ("WARN", "DEGRADED"):
        return "degraded"
    if s == "DOWN":
        return "down"
    return "unknown"


def normalize_gateway_status(raw_status: Optional[str]) -> str:
    s = (raw_status or "").strip().lower()
    if s in ("up", "degraded", "down", "unknown"):
        return s
    return "unknown"


def compute_line_state(state_a: str, state_b: str) -> str:
    if state_a == "down" or state_b == "down":
        return "down"
    if state_a == "degraded" or state_b == "degraded":
        return "degraded"
    if state_a == "up" and state_b == "up":
        return "up"
    return "unknown"


async def _record_topology_transition(
    conn: aiosqlite.Connection,
    *,
    node_key: str,
    node_label: str,
    ip_address: str,
    gateway_ip: str,
    group_name: str,
    new_state: str,
    latency_ms: Optional[float],
    packet_loss: Optional[float],
    details: str = "",
) -> bool:
    """Record real state transitions (ignoring initial unknown -> up). Returns True if logged."""
    now_dt = datetime.now(timezone.utc)
    now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    prev_entry = _LAST_NODE_STATE.get(node_key)
    prev_state = prev_entry[0] if prev_entry else "unknown"
    prev_dt = prev_entry[1] if prev_entry else None

    if prev_state == new_state:
        return False

    _LAST_NODE_STATE[node_key] = (new_state, now_dt)

    # Ignore initial unknown -> up
    if prev_state == "unknown" and new_state == "up":
        return False

    event_type: Optional[str] = None
    if new_state == "down" and prev_state in ("up", "degraded", "unknown"):
        event_type = "down"
    elif new_state == "degraded" and prev_state in ("up", "unknown"):
        event_type = "degraded"
    elif new_state == "up" and prev_state in ("down", "degraded"):
        event_type = "recovered"

    if not event_type:
        return False

    duration_sec: Optional[int] = None
    if event_type == "recovered" and prev_dt is not None:
        duration_sec = max(0, int((now_dt - prev_dt).total_seconds()))

    await conn.execute(
        """
        INSERT INTO topology_event_logs (
            node_key, node_label, ip_address, gateway_ip, group_name,
            event_type, previous_state, new_state, latency_ms, packet_loss,
            details, duration_sec, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            node_key,
            node_label,
            ip_address,
            gateway_ip,
            group_name,
            event_type,
            prev_state,
            new_state,
            round(latency_ms, 2) if latency_ms is not None else None,
            round(packet_loss, 2) if packet_loss is not None else None,
            details,
            duration_sec,
            now_iso,
        ),
    )
    return True


async def _prune_topology_logs(conn: aiosqlite.Connection) -> None:
    cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=90)).strftime("%Y-%m-%dT%H:%M:%SZ")
    await conn.execute("DELETE FROM topology_event_logs WHERE created_at < ?", (cutoff_iso,))
    await conn.execute(
        """
        DELETE FROM topology_event_logs
        WHERE id NOT IN (
            SELECT id FROM topology_event_logs ORDER BY id DESC LIMIT 5000
        )
        """
    )


async def poll_gateways_once(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    """Deduplicate and ping all unique gateway IPs and manual topology IPs outside db_lock."""
    async with lock:
        cur_d = await conn.execute(
            """
            SELECT id, name, ip_address, COALESCE(gateway_ip, '') AS gateway_ip, last_status
            FROM devices
            WHERE is_active = 1
            """
        )
        device_rows = await cur_d.fetchall()

        cur_m = await conn.execute(
            "SELECT id, label, ip_address, COALESCE(gateway_ip, '') AS gateway_ip, group_name FROM topology_manual_nodes"
        )
        manual_rows = await cur_m.fetchall()

        cur_gw = await conn.execute("SELECT ip, label, status FROM gateway_monitors")
        existing_gw = {str(r["ip"]): dict(r) for r in await cur_gw.fetchall()}

    device_ips = {str(r["ip_address"]).strip(): r for r in device_rows if str(r["ip_address"]).strip()}
    targets: set[str] = set()

    for r in device_rows:
        gw = str(r["gateway_ip"] or "").strip()
        if gw:
            targets.add(gw)

    for r in manual_rows:
        ip_addr = str(r["ip_address"] or "").strip()
        gw = str(r["gateway_ip"] or "").strip()
        if ip_addr and ip_addr not in device_ips:
            targets.add(ip_addr)
        if gw:
            targets.add(gw)

    if not targets:
        return

    sem = asyncio.Semaphore(GATEWAY_POLL_SEMAPHORE)

    async def _probe_target(ip: str) -> tuple[str, str, Optional[float], float, str]:
        async with sem:
            try:
                await resolve_and_validate_target(ip)
            except Exception as exc:
                return (ip, "down", None, 100.0, str(exc))

            res = await ping_device(
                device_id=0,
                ip=ip,
                timeout_sec=3,
                packet_size=32,
                method="multiple",
                count=3,
                delay_ms=5,
            )
            st = normalize_device_status(res.status)
            lat = None if st == "down" else round(float(res.avg_ms), 2)
            loss = round(float(res.packet_loss), 2)
            err = "" if st != "down" else "ICMP unreachable"
            return (ip, st, lat, loss, err)

    results = await asyncio.gather(*(_probe_target(ip) for ip in sorted(targets)))
    now_iso = utc_now_iso()
    logged_any = False
    gw_notifications: list[tuple[str, str, str, str, Optional[float], float, str]] = []

    async with lock:
        for ip, st, lat, loss, err in results:
            prev_row = existing_gw.get(ip)
            prev_st = str(prev_row.get("status") or "").lower() if prev_row else ""
            label = (prev_row.get("label") if prev_row else "") or ip
            if prev_st and prev_st != st:
                if st == "down":
                    gw_notifications.append(("GATEWAY_DOWN", ip, label, st, lat, loss, err))
                elif prev_st == "down" and st == "up":
                    gw_notifications.append(("RECOVERED", ip, label, st, lat, loss, err))
            await conn.execute(
                """
                INSERT INTO gateway_monitors (ip, label, status, latency_ms, packet_loss, last_checked_at, last_error, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(ip) DO UPDATE SET
                    status = excluded.status,
                    latency_ms = excluded.latency_ms,
                    packet_loss = excluded.packet_loss,
                    last_checked_at = excluded.last_checked_at,
                    last_error = excluded.last_error,
                    updated_at = excluded.updated_at
                """,
                (ip, label, st, lat, loss, now_iso, err, now_iso),
            )
            if await _record_topology_transition(
                conn,
                node_key=f"gw:{ip}",
                node_label=label,
                ip_address=ip,
                gateway_ip="",
                group_name="Gateway",
                new_state=st,
                latency_ms=lat,
                packet_loss=loss,
                details=err,
            ):
                logged_any = True

        # Also record device node transitions for topology logs
        for r in device_rows:
            did = int(r["id"])
            dev_state = normalize_device_status(r["last_status"])
            gw = str(r["gateway_ip"] or "").strip()
            gw_state = "unknown"
            if gw:
                for res_ip, res_st, _, _, _ in results:
                    if res_ip == gw:
                        gw_state = res_st
                        break
            details = f"Upstream Gateway {gw} is DOWN" if dev_state == "down" and gw_state == "down" else ""
            if await _record_topology_transition(
                conn,
                node_key=f"dev:{did}",
                node_label=str(r["name"]),
                ip_address=str(r["ip_address"]),
                gateway_ip=gw,
                group_name="",
                new_state=dev_state,
                latency_ms=None,
                packet_loss=None,
                details=details,
            ):
                logged_any = True

        if logged_any:
            await _prune_topology_logs(conn)
        await conn.commit()

    for evt_type, gw_ip, gw_label, gw_st, gw_lat, gw_loss, gw_err in gw_notifications:
        await dispatch_notification(
            conn,
            lock,
            event_type=evt_type,
            target_key=f"gateway:{gw_ip}",
            target_name=gw_label,
            group_name="Gateway",
            context=build_notification_context(
                event_type=evt_type,
                device_name=gw_label,
                ip_address=gw_ip,
                gateway_ip=gw_ip,
                group_name="Gateway",
                status=gw_st.upper(),
                sensor_name="Gateway Monitor",
                metric_value=f"{gw_lat:.1f} ms ({gw_loss:.1f}% loss)" if gw_lat is not None else f"{gw_loss:.1f}% loss",
                outage_cause=gw_err or ("Gateway unreachable" if evt_type == "GATEWAY_DOWN" else ""),
                timestamp=now_iso,
                device_url="/topology",
            ),
        )
        await create_in_app_notification(
            conn,
            lock,
            category="DOWN" if evt_type == "GATEWAY_DOWN" else "RECOVERED",
            source_type="gateway",
            target_id=None,
            title=f"Gateway {gw_label}",
            message=gw_err or (
                f"Gateway {gw_ip} unreachable (100% packet loss)"
                if evt_type == "GATEWAY_DOWN"
                else f"Gateway {gw_ip} recovered ({f'{gw_lat:.1f} ms' if gw_lat is not None else 'UP'})"
            ),
            group_name="Gateway",
            target_url="/topology/logs",
        )

    hub.broadcast(
        "gateway_update",
        {
            "updated_at": now_iso,
            "count": len(results),
            "gateways": [
                {"ip": ip, "status": st, "latency_ms": lat, "packet_loss": loss}
                for ip, st, lat, loss, _ in results
            ],
        },
    )
    hub.broadcast("topology_update", {"updated_at": now_iso})


async def gateway_polling_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    """Background loop that polls deduplicated gateway IPs and manual topology IPs."""
    await asyncio.sleep(3)
    while True:
        try:
            await poll_gateways_once(conn, lock)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("[gateway_topology] polling error: %s", exc)
        interval = max(10, min(60, int(runtime_config.polling_interval_sec)))
        await asyncio.sleep(interval)


async def compute_topology_map_payload(
    conn: aiosqlite.Connection,
    group_filter: str = "",
    include_sensitive: bool = True,
) -> dict[str, Any]:
    """Build the schematic IP <-> IP Gateway topology graph payload."""
    cur_d = await conn.execute(
        """
        WITH RECURSIVE group_tree(id, name, full_path) AS (
            SELECT id, name, name FROM groups WHERE parent_id IS NULL
            UNION ALL
            SELECT g.id, g.name, gt.full_path || ' / ' || g.name
            FROM groups g
            JOIN group_tree gt ON g.parent_id = gt.id
        )
        SELECT d.id, d.name, d.ip_address, COALESCE(d.gateway_ip, '') AS gateway_ip,
               d.is_active, d.last_status, d.last_avg_ms, d.last_packet_loss, d.last_checked_at,
               COALESCE(gt.full_path, g.name, 'Default') AS group_name
        FROM devices d
        LEFT JOIN groups g ON g.id = d.group_id
        LEFT JOIN group_tree gt ON gt.id = d.group_id
        WHERE d.is_active = 1
        ORDER BY d.name ASC
        """
    )
    device_rows = await cur_d.fetchall()

    cur_m = await conn.execute(
        "SELECT id, label, ip_address, COALESCE(gateway_ip, '') AS gateway_ip, COALESCE(group_name, 'Default') AS group_name, COALESCE(notes, '') AS notes FROM topology_manual_nodes ORDER BY label ASC"
    )
    manual_rows = await cur_m.fetchall()

    cur_gw = await conn.execute("SELECT * FROM gateway_monitors")
    gw_map = {str(r["ip"]): dict(r) for r in await cur_gw.fetchall()}

    cur_links = await conn.execute("SELECT * FROM topology_custom_links ORDER BY id ASC")
    custom_link_rows = await cur_links.fetchall()

    cur_pos = await conn.execute("SELECT node_key, pos_x, pos_y FROM topology_node_positions")
    pos_map = {str(r["node_key"]): (float(r["pos_x"]), float(r["pos_y"])) for r in await cur_pos.fetchall()}

    all_groups: set[str] = set()
    for r in device_rows:
        all_groups.add(str(r["group_name"] or "Default"))
    for r in manual_rows:
        all_groups.add(str(r["group_name"] or "Default"))

    clean_group = (group_filter or "").strip()

    # Map device IP -> device node_key so a gateway_ip that matches a registered device avoids duplication
    ip_to_dev_key: dict[str, str] = {}
    for r in device_rows:
        ip_str = str(r["ip_address"] or "").strip()
        if ip_str:
            ip_to_dev_key[ip_str] = f"dev:{int(r['id'])}"

    # Determine which nodes are linked via custom links
    custom_linked_keys: set[str] = set()
    for lr in custom_link_rows:
        custom_linked_keys.add(str(lr["source_key"]))
        custom_linked_keys.add(str(lr["target_key"]))

    nodes_by_key: dict[str, dict[str, Any]] = {}
    referenced_gateways: set[str] = set()

    for r in device_rows:
        did = int(r["id"])
        key = f"dev:{did}"
        g_name = str(r["group_name"] or "Default")
        gw_ip = str(r["gateway_ip"] or "").strip()
        if clean_group and g_name != clean_group:
            continue
        if not clean_group and not gw_ip and key not in custom_linked_keys and key not in ip_to_dev_key.values():
            # Include all active devices if they have gateway_ip or custom links, or if total devices is small
            pass

        dev_state = normalize_device_status(r["last_status"])
        gw_mon = gw_map.get(gw_ip) if gw_ip else None
        gw_state = normalize_gateway_status(gw_mon["status"]) if gw_mon else "unknown"
        gw_lat = gw_mon["latency_ms"] if gw_mon else None
        outage_cause: Optional[str] = None
        if dev_state == "down":
            outage_cause = "gateway_down" if (gw_ip and gw_state == "down") else "device_down"

        nodes_by_key[key] = {
            "node_key": key,
            "kind": "device",
            "device_id": did,
            "manual_id": None,
            "label": str(r["name"]),
            "ip_address": str(r["ip_address"]) if include_sensitive else "Hidden",
            "gateway_ip": (gw_ip if include_sensitive else ("Configured" if gw_ip else "")),
            "raw_gateway_ip": gw_ip,
            "group_name": g_name,
            "status": dev_state,
            "latency_ms": None if dev_state == "down" else round(float(r["last_avg_ms"] or 0.0), 2),
            "packet_loss": round(float(r["last_packet_loss"] or 0.0), 2),
            "gateway_status": gw_state if gw_ip else None,
            "gateway_latency_ms": gw_lat,
            "outage_cause": outage_cause,
            "last_checked_at": to_utc_iso(r["last_checked_at"]),
            "notes": "",
        }
        if gw_ip:
            referenced_gateways.add(gw_ip)

    for r in manual_rows:
        mid = int(r["id"])
        key = f"man:{mid}"
        g_name = str(r["group_name"] or "Default")
        if clean_group and g_name != clean_group:
            continue
        ip_addr = str(r["ip_address"]).strip()
        gw_ip = str(r["gateway_ip"] or "").strip()
        mon = gw_map.get(ip_addr)
        st = normalize_gateway_status(mon["status"]) if mon else "unknown"
        gw_mon = gw_map.get(gw_ip) if gw_ip else None
        gw_state = normalize_gateway_status(gw_mon["status"]) if gw_mon else "unknown"
        outage_cause = None
        if st == "down":
            outage_cause = "gateway_down" if (gw_ip and gw_state == "down") else "device_down"

        nodes_by_key[key] = {
            "node_key": key,
            "kind": "manual",
            "device_id": None,
            "manual_id": mid,
            "label": str(r["label"]),
            "ip_address": ip_addr if include_sensitive else "Hidden",
            "gateway_ip": (gw_ip if include_sensitive else ("Configured" if gw_ip else "")),
            "raw_gateway_ip": gw_ip,
            "group_name": g_name,
            "status": st,
            "latency_ms": mon["latency_ms"] if mon else None,
            "packet_loss": float(mon["packet_loss"] or 0.0) if mon else 0.0,
            "gateway_status": gw_state if gw_ip else None,
            "gateway_latency_ms": gw_mon["latency_ms"] if gw_mon else None,
            "outage_cause": outage_cause,
            "last_checked_at": to_utc_iso(mon["last_checked_at"]) if mon else None,
            "notes": str(r["notes"] or ""),
        }
        if gw_ip:
            referenced_gateways.add(gw_ip)

    # Also ensure any gw: referenced in custom links is included
    for lr in custom_link_rows:
        for k in (str(lr["source_key"]), str(lr["target_key"])):
            if k.startswith("gw:"):
                referenced_gateways.add(k[3:])

    # Create shared Gateway nodes (skip if already represented by a registered device IP)
    gw_ip_to_target_key: dict[str, str] = {}
    for gw_ip in sorted(referenced_gateways):
        if gw_ip in ip_to_dev_key and ip_to_dev_key[gw_ip] in nodes_by_key:
            dev_key = ip_to_dev_key[gw_ip]
            gw_ip_to_target_key[gw_ip] = dev_key
            nodes_by_key[dev_key]["is_gateway"] = True
            continue

        gw_key = f"gw:{gw_ip}"
        gw_ip_to_target_key[gw_ip] = gw_key
        mon = gw_map.get(gw_ip)
        st = normalize_gateway_status(mon["status"]) if mon else "unknown"
        gw_label = (mon["label"] if mon and mon.get("label") else "") or gw_ip
        nodes_by_key[gw_key] = {
            "node_key": gw_key,
            "kind": "gateway",
            "is_gateway": True,
            "device_id": None,
            "manual_id": None,
            "label": gw_label if include_sensitive else "Upstream Gateway",
            "ip_address": gw_ip if include_sensitive else "Gateway",
            "gateway_ip": "",
            "raw_gateway_ip": "",
            "group_name": "Gateway",
            "status": st,
            "latency_ms": mon["latency_ms"] if mon else None,
            "packet_loss": float(mon["packet_loss"] or 0.0) if mon else 0.0,
            "gateway_status": None,
            "gateway_latency_ms": None,
            "outage_cause": None,
            "last_checked_at": to_utc_iso(mon["last_checked_at"]) if mon else None,
            "notes": "",
        }

    # Build auto_gateway links and custom links
    links: list[dict[str, Any]] = []
    for key, node in nodes_by_key.items():
        gw_ip = node.pop("raw_gateway_ip", "")
        if not gw_ip:
            continue
        target_key = gw_ip_to_target_key.get(gw_ip)
        if not target_key or target_key == key or target_key not in nodes_by_key:
            continue
        target_node = nodes_by_key[target_key]
        line_state = compute_line_state(node["status"], target_node["status"])
        links.append(
            {
                "link_key": f"auto:{key}->{target_key}",
                "custom_link_id": None,
                "kind": "auto_gateway",
                "source_key": key,
                "target_key": target_key,
                "label": "",
                "link_role": "primary",
                "curve_offset": 0.0,
                "line_state": line_state,
                "source_status": node["status"],
                "target_status": target_node["status"],
                "outage_cause": node.get("outage_cause"),
            }
        )

    for lr in custom_link_rows:
        sk = str(lr["source_key"])
        tk = str(lr["target_key"])
        if sk not in nodes_by_key or tk not in nodes_by_key:
            continue
        sn = nodes_by_key[sk]
        tn = nodes_by_key[tk]
        links.append(
            {
                "link_key": f"custom:{int(lr['id'])}",
                "custom_link_id": int(lr["id"]),
                "kind": "custom",
                "source_key": sk,
                "target_key": tk,
                "label": str(lr["label"] or ""),
                "link_role": str(lr["link_role"] or "primary"),
                "curve_offset": float(lr["curve_offset"] or 0.0),
                "line_state": compute_line_state(sn["status"], tn["status"]),
                "source_status": sn["status"],
                "target_status": tn["status"],
                "outage_cause": (
                    "gateway_down"
                    if tn["status"] == "down" or sn["status"] == "down"
                    else None
                ),
            }
        )

    # Assign saved or clean hierarchical default positions
    gateway_nodes = [n for n in nodes_by_key.values() if n["kind"] == "gateway" or n.get("is_gateway")]
    endpoint_nodes = [n for n in nodes_by_key.values() if n not in gateway_nodes]

    # Top row: gateways spaced evenly; bottom/children: endpoints grouped under their gateway
    gw_x_step = 320
    gw_start_x = 180
    for idx, g_node in enumerate(gateway_nodes):
        k = g_node["node_key"]
        if k in pos_map:
            g_node["pos_x"], g_node["pos_y"] = pos_map[k]
        else:
            g_node["pos_x"] = float(gw_start_x + idx * gw_x_step)
            g_node["pos_y"] = 140.0

    # Group endpoints by their target gateway for tidy default tree placement
    children_by_gw: dict[str, list[dict[str, Any]]] = {}
    for l in links:
        if l["kind"] == "auto_gateway":
            children_by_gw.setdefault(l["target_key"], []).append(nodes_by_key[l["source_key"]])

    placed_endpoints: set[str] = set()
    for gw_key, children in children_by_gw.items():
        gw_node = nodes_by_key.get(gw_key)
        base_x = gw_node["pos_x"] if gw_node else 300.0
        base_y = (gw_node["pos_y"] if gw_node else 140.0) + 190.0
        cols = min(3, max(1, len(children)))
        for i, child in enumerate(children):
            ck = child["node_key"]
            placed_endpoints.add(ck)
            if ck in pos_map:
                child["pos_x"], child["pos_y"] = pos_map[ck]
            else:
                col = i % cols
                row = i // cols
                offset_x = (col - (cols - 1) / 2.0) * 230.0
                child["pos_x"] = float(round(base_x + offset_x, 1))
                child["pos_y"] = float(round(base_y + row * 120.0, 1))

    unplaced = [n for n in endpoint_nodes if n["node_key"] not in placed_endpoints]
    for i, node in enumerate(unplaced):
        nk = node["node_key"]
        if nk in pos_map:
            node["pos_x"], node["pos_y"] = pos_map[nk]
        else:
            col = i % 4
            row = i // 4
            node["pos_x"] = float(160 + col * 240)
            node["pos_y"] = float(460 + row * 120)

    nodes_list = list(nodes_by_key.values())
    summary = {
        "total_nodes": len(nodes_list),
        "gateways": len(gateway_nodes),
        "links_total": len(links),
        "links_up": sum(1 for l in links if l["line_state"] == "up"),
        "links_degraded": sum(1 for l in links if l["line_state"] == "degraded"),
        "links_down": sum(1 for l in links if l["line_state"] == "down"),
    }

    return {
        "groups": sorted(all_groups),
        "nodes": nodes_list,
        "links": links,
        "summary": summary,
    }
