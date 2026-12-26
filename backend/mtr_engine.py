from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import socket
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import aiosqlite
import dns.asyncresolver

from db import to_utc_iso, utc_now_iso
from sse import hub

logger = logging.getLogger("pinger.mtr")

_MTR_SEMAPHORE = asyncio.Semaphore(4)
_ENRICH_SEMAPHORE = asyncio.Semaphore(12)
_AUTO_MTR_COOLDOWN: dict[str, float] = {}
AUTO_MTR_COOLDOWN_SEC = 15 * 60
ENRICHMENT_TTL_HOURS = 24
_HOST_RE = re.compile(r"^[a-zA-Z0-9._-]+$")


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip_obj = ipaddress.ip_address(ip_str)
        return not (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        )
    except ValueError:
        return False


def _validate_target_ip(target: str) -> str:
    t = (target or "").strip()
    if not t or len(t) > 253:
        raise ValueError("Invalid target IP or hostname")
    try:
        ipaddress.ip_address(t)
        return t
    except ValueError:
        if not _HOST_RE.match(t) or t.startswith("-"):
            raise ValueError("Invalid target hostname characters")
        return t


async def _lookup_rdns(ip_str: str) -> str:
    try:
        res = await asyncio.wait_for(asyncio.to_thread(socket.gethostbyaddr, ip_str), timeout=1.5)
        return str(res[0] or "")
    except Exception:
        return ""


async def _lookup_cymru_asn(ip_str: str) -> tuple[str, str, str]:
    """Return (asn, isp_name, country) via Team Cymru DNS TXT records."""
    try:
        ip_obj = ipaddress.ip_address(ip_str)
        if ip_obj.version == 4:
            rev = ".".join(reversed(ip_str.split(".")))
            origin_q = f"{rev}.origin.asn.cymru.com"
        else:
            nibbles = ip_obj.exploded.replace(":", "")
            rev = ".".join(reversed(nibbles))
            origin_q = f"{rev}.origin6.asn.cymru.com"

        resolver = dns.asyncresolver.Resolver()
        resolver.lifetime = 2.0
        ans = await resolver.resolve(origin_q, "TXT")
        txt = ""
        for r in ans:
            txt = r.to_text().strip('"')
            break
        if not txt:
            return "", "", ""
        parts = [p.strip() for p in txt.split("|")]
        raw_asn = parts[0].split()[0] if parts and parts[0] else ""
        country = parts[2] if len(parts) > 2 else ""
        if not raw_asn or not raw_asn.isdigit():
            return "", "", country

        asn_label = f"AS{raw_asn}"
        isp_name = ""
        try:
            as_ans = await resolver.resolve(f"AS{raw_asn}.asn.cymru.com", "TXT")
            for r in as_ans:
                as_txt = r.to_text().strip('"')
                as_parts = [p.strip() for p in as_txt.split("|")]
                if len(as_parts) >= 5:
                    isp_name = as_parts[4]
                break
        except Exception:
            pass
        return asn_label, isp_name, country
    except Exception:
        return "", "", ""


async def _enrich_single_ip(ip_str: str) -> dict[str, str]:
    async with _ENRICH_SEMAPHORE:
        if not _is_public_ip(ip_str):
            rdns = await _lookup_rdns(ip_str)
            return {
                "ip": ip_str,
                "rdns": rdns,
                "asn": "",
                "isp_name": "Private / Local Network",
                "country": "",
            }
        rdns_task = asyncio.create_task(_lookup_rdns(ip_str))
        asn_task = asyncio.create_task(_lookup_cymru_asn(ip_str))
        rdns = await rdns_task
        asn, isp_name, country = await asn_task
        return {
            "ip": ip_str,
            "rdns": rdns,
            "asn": asn,
            "isp_name": isp_name,
            "country": country,
        }


async def enrich_ips_batch(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    ips: list[str],
) -> dict[str, dict[str, str]]:
    """Enrich unique IP addresses with rDNS + ASN/ISP using 24h SQLite cache."""
    unique_ips: list[str] = []
    seen: set[str] = set()
    for raw in ips:
        s = (raw or "").strip()
        if not s or s in ("???", "*", "0.0.0.0") or s in seen:
            continue
        try:
            ipaddress.ip_address(s)
        except ValueError:
            continue
        seen.add(s)
        unique_ips.append(s)

    if not unique_ips:
        return {}

    cutoff = (datetime.now(timezone.utc) - timedelta(hours=ENRICHMENT_TTL_HOURS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    result: dict[str, dict[str, str]] = {}
    ph = ",".join("?" for _ in unique_ips)
    async with lock:
        cur = await conn.execute(
            f"SELECT ip, rdns, asn, isp_name, country, cached_at FROM ip_enrichment_cache WHERE ip IN ({ph}) AND cached_at >= ?",
            tuple(unique_ips + [cutoff]),
        )
        for r in await cur.fetchall():
            result[str(r["ip"])] = {
                "ip": str(r["ip"]),
                "rdns": str(r["rdns"] or ""),
                "asn": str(r["asn"] or ""),
                "isp_name": str(r["isp_name"] or ""),
                "country": str(r["country"] or ""),
            }

    missing = [ip for ip in unique_ips if ip not in result]
    if not missing:
        return result

    enriched = await asyncio.gather(*(_enrich_single_ip(ip) for ip in missing), return_exceptions=True)
    now_iso = utc_now_iso()
    to_cache: list[dict[str, str]] = []
    for item in enriched:
        if isinstance(item, dict):
            result[item["ip"]] = item
            to_cache.append(item)

    if to_cache:
        async with lock:
            for item in to_cache:
                await conn.execute(
                    """
                    INSERT INTO ip_enrichment_cache (ip, rdns, asn, isp_name, country, cached_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(ip) DO UPDATE SET
                        rdns = excluded.rdns,
                        asn = excluded.asn,
                        isp_name = excluded.isp_name,
                        country = excluded.country,
                        cached_at = excluded.cached_at
                    """,
                    (
                        item["ip"],
                        item["rdns"],
                        item["asn"],
                        item["isp_name"],
                        item["country"],
                        now_iso,
                    ),
                )
            await conn.commit()
    return result


def _build_problem_hop_summary(hops: list[dict[str, Any]]) -> str:
    if not hops:
        return ""
    for h in hops:
        loss = float(h.get("loss_pct") or 0.0)
        if loss >= 20.0:
            ip = h.get("ip") or "???"
            asn_isp = " ".join(x for x in [h.get("asn"), h.get("isp_name")] if x).strip()
            ident = f"{ip} / {asn_isp}" if asn_isp else ip
            return f"Hop {h['hop']} ({ident}): {loss:.1f}% loss, avg {float(h.get('avg_ms') or 0.0):.1f}ms"

    # Otherwise highlight highest avg_ms hop if significant
    worst_hop = max(hops, key=lambda x: float(x.get("avg_ms") or 0.0))
    if float(worst_hop.get("avg_ms") or 0.0) >= 80.0:
        ip = worst_hop.get("ip") or "???"
        asn_isp = " ".join(x for x in [worst_hop.get("asn"), worst_hop.get("isp_name")] if x).strip()
        ident = f"{ip} / {asn_isp}" if asn_isp else ip
        return f"Hop {worst_hop['hop']} ({ident}): avg {float(worst_hop.get('avg_ms') or 0.0):.1f}ms, {float(worst_hop.get('loss_pct') or 0.0):.1f}% loss"
    return "Path healthy (no significant loss or latency spike detected)"


async def run_mtr_probe(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    target_ip: str,
    target_label: str = "",
    protocol: str = "icmp",
    count: int = 5,
    device_id: Optional[int] = None,
    trigger_reason: str = "manual",
) -> dict[str, Any]:
    clean_target = _validate_target_ip(target_ip)
    proto = str(protocol or "icmp").lower()
    if proto not in ("icmp", "tcp", "udp"):
        proto = "icmp"
    cycles = max(1, min(20, int(count or 5)))

    cmd = ["mtr", "--report", "--report-cycles", str(cycles), "--json", "--no-dns"]
    if proto == "tcp":
        cmd.append("-T")
    elif proto == "udp":
        cmd.append("-u")
    cmd.append(clean_target)

    status = "completed"
    error_message = ""
    hops: list[dict[str, Any]] = []
    problem_summary = ""

    async with _MTR_SEMAPHORE:
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=35.0)
            if proc.returncode != 0 and not stdout_b:
                status = "failed"
                error_message = (stderr_b or b"").decode("utf-8", errors="replace").strip() or f"mtr exited with code {proc.returncode}"
            else:
                raw_json = stdout_b.decode("utf-8", errors="replace")
                parsed = json.loads(raw_json)
                hubs = parsed.get("report", {}).get("hubs", []) or []
                hop_ips = [str(h.get("host") or "").strip() for h in hubs]
                enriched_map = await enrich_ips_batch(conn, lock, hop_ips)

                for idx, h in enumerate(hubs, start=1):
                    hip = str(h.get("host") or "???").strip()
                    meta = enriched_map.get(hip, {})
                    hops.append(
                        {
                            "hop": int(h.get("count") or idx),
                            "ip": hip,
                            "rdns": meta.get("rdns", ""),
                            "asn": meta.get("asn", ""),
                            "isp_name": meta.get("isp_name", ""),
                            "loss_pct": round(float(h.get("Loss%") or 0.0), 2),
                            "sent": int(h.get("Snt") or cycles),
                            "last_ms": round(float(h.get("Last") or 0.0), 2),
                            "avg_ms": round(float(h.get("Avg") or 0.0), 2),
                            "best_ms": round(float(h.get("Best") or 0.0), 2),
                            "worst_ms": round(float(h.get("Wrst") or 0.0), 2),
                            "stdev_ms": round(float(h.get("StDev") or 0.0), 2),
                        }
                    )
                problem_summary = _build_problem_hop_summary(hops)
        except FileNotFoundError:
            status = "failed"
            error_message = "mtr binary not found in local environment (installed in Docker via mtr-tiny)"
        except asyncio.TimeoutError:
            status = "failed"
            error_message = "MTR diagnostic timed out after 35s"
        except Exception as exc:
            status = "failed"
            error_message = str(exc) or exc.__class__.__name__

    now_iso = utc_now_iso()
    async with lock:
        cur = await conn.execute(
            """
            INSERT INTO mtr_diagnostics (
                device_id, target_ip, target_label, trigger_reason, protocol,
                probe_count, status, hop_count, problem_hop_summary,
                hops_json, error_message, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                device_id,
                clean_target,
                target_label or clean_target,
                trigger_reason,
                proto,
                cycles,
                status,
                len(hops),
                problem_summary,
                json.dumps(hops),
                error_message,
                now_iso,
            ),
        )
        trace_id = int(cur.lastrowid or 0)
        # Retention: 30 days or max 200 traces per device
        cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
        await conn.execute("DELETE FROM mtr_diagnostics WHERE created_at < ?", (cutoff,))
        if device_id is not None:
            await conn.execute(
                """
                DELETE FROM mtr_diagnostics
                WHERE device_id = ? AND id NOT IN (
                    SELECT id FROM mtr_diagnostics WHERE device_id = ? ORDER BY id DESC LIMIT 200
                )
                """,
                (device_id, device_id),
            )
        await conn.commit()

    record = {
        "id": trace_id,
        "device_id": device_id,
        "target_ip": clean_target,
        "target_label": target_label or clean_target,
        "trigger_reason": trigger_reason,
        "protocol": proto,
        "probe_count": cycles,
        "status": status,
        "hop_count": len(hops),
        "problem_hop_summary": problem_summary,
        "hops": hops,
        "error_message": error_message,
        "created_at": now_iso,
    }
    hub.broadcast("mtr_update", {"device_id": device_id, "target_ip": clean_target, "trace_id": trace_id})
    return record


async def trigger_auto_mtr(
    conn: aiosqlite.Connection,
    lock: asyncio.Lock,
    *,
    device_id: int,
    device_ip: str,
    device_name: str,
    gateway_ip: str = "",
    trigger_reason: str = "down",
) -> str:
    """Trigger auto-MTR with Gateway Skip Rule and 15-minute per-IP cooldown.

    Returns problem_hop_summary string if available, else ''.
    """
    target_ip = (device_ip or "").strip()
    target_label = device_name
    eff_reason = trigger_reason

    # Gateway Skip Rule: if device is DOWN and its gateway_ip is also DOWN, trace gateway once instead
    gw = (gateway_ip or "").strip()
    if trigger_reason == "down" and gw:
        async with lock:
            cur_gw = await conn.execute(
                "SELECT status, label FROM gateway_monitors WHERE ip = ? LIMIT 1",
                (gw,),
            )
            gw_row = await cur_gw.fetchone()
        if gw_row and str(gw_row["status"] or "").lower() == "down":
            target_ip = gw
            target_label = str(gw_row["label"] or f"Gateway {gw}")
            eff_reason = "gateway_down"

    if not target_ip:
        return ""

    now_mono = time.monotonic()
    last_run = _AUTO_MTR_COOLDOWN.get(target_ip)
    if last_run is not None and (now_mono - last_run) < AUTO_MTR_COOLDOWN_SEC:
        # Return latest cached summary if recent
        async with lock:
            cur_last = await conn.execute(
                "SELECT problem_hop_summary FROM mtr_diagnostics WHERE target_ip = ? ORDER BY id DESC LIMIT 1",
                (target_ip,),
            )
            last_row = await cur_last.fetchone()
        return str(last_row["problem_hop_summary"] or "") if last_row else ""

    _AUTO_MTR_COOLDOWN[target_ip] = now_mono
    rec = await run_mtr_probe(
        conn,
        lock,
        target_ip=target_ip,
        target_label=target_label,
        protocol="icmp",
        count=5,
        device_id=None if eff_reason == "gateway_down" else device_id,
        trigger_reason=eff_reason,
    )
    return str(rec.get("problem_hop_summary") or "")


def format_mtr_plain_text(row: dict[str, Any]) -> str:
    try:
        hops = json.loads(str(row.get("hops_json") or "[]")) if isinstance(row.get("hops_json"), str) else (row.get("hops") or [])
    except Exception:
        hops = []

    lines = [
        "=== NODIUM MTR PATH DIAGNOSTIC REPORT ===",
        f"Target      : {row.get('target_label', '')} ({row.get('target_ip', '')})",
        f"Trigger     : {row.get('trigger_reason', '')}",
        f"Protocol    : {str(row.get('protocol', 'icmp')).upper()} ({row.get('probe_count', 5)} probes)",
        f"Timestamp   : {to_utc_iso(row.get('created_at')) or row.get('created_at', '')}",
        f"Status      : {str(row.get('status', '')).upper()}",
    ]
    if row.get("problem_hop_summary"):
        lines.append(f"Summary     : {row['problem_hop_summary']}")
    if row.get("error_message"):
        lines.append(f"Error       : {row['error_message']}")
    lines.append("")
    lines.append(
        f"{'Hop':<4} {'Host / IP':<24} {'rDNS':<28} {'ASN / ISP':<26} {'Loss%':>6} {'Avg':>7} {'Best':>7} {'Wrst':>7} {'StDv':>6}"
    )
    lines.append("-" * 122)
    for h in hops:
        asn_isp = " ".join(x for x in [h.get("asn"), h.get("isp_name")] if x).strip()[:25]
        rdns = str(h.get("rdns") or "-")[:27]
        ip = str(h.get("ip") or "???")[:23]
        lines.append(
            f"{int(h.get('hop', 0)):<4} {ip:<24} {rdns:<28} {asn_isp:<26} "
            f"{float(h.get('loss_pct', 0)):>5.1f}% {float(h.get('avg_ms', 0)):>7.1f} "
            f"{float(h.get('best_ms', 0)):>7.1f} {float(h.get('worst_ms', 0)):>7.1f} {float(h.get('stdev_ms', 0)):>6.1f}"
        )
    return "\n".join(lines)
