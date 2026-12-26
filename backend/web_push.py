import asyncio
import base64
import json
import logging
import os
from pathlib import Path
from typing import Any, Optional

import aiosqlite
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from db import DB_PATH, get_connection, utc_now_iso

try:
    from pywebpush import WebPushException, webpush
except ImportError:  # pragma: no cover - optional in environments without pywebpush installed
    WebPushException = Exception  # type: ignore[misc, assignment]
    webpush = None  # type: ignore[assignment]

logger = logging.getLogger("pinger.webpush")

_cached_vapid: Optional[dict[str, str]] = None


def _vapid_keys_file_path() -> Path:
    custom = os.getenv("VAPID_KEYS_PATH", "").strip()
    if custom:
        return Path(custom)
    app_data = Path("/app/data")
    if app_data.is_dir():
        return app_data / "vapid_keys.json"
    return Path(DB_PATH).resolve().parent / "vapid_keys.json"


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _generate_vapid_keypair() -> tuple[str, str]:
    """Generate an ECDSA P-256 VAPID keypair in URL-safe base64 format."""
    private_key = ec.generate_private_key(ec.SECP256R1())
    priv_raw = private_key.private_numbers().private_value.to_bytes(32, "big")
    pub_raw = private_key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return _b64url_encode(priv_raw), _b64url_encode(pub_raw)


def get_vapid_config() -> dict[str, str]:
    """Return VAPID private_key, public_key, and subject (zero-config auto-generated if unset)."""
    global _cached_vapid
    if _cached_vapid is not None:
        return _cached_vapid

    env_priv = os.getenv("VAPID_PRIVATE_KEY", "").strip()
    env_pub = os.getenv("VAPID_PUBLIC_KEY", "").strip()
    subject = os.getenv("VAPID_SUBJECT", "").strip() or "mailto:noc@nodium.local"

    if env_priv and env_pub:
        _cached_vapid = {
            "private_key": env_priv,
            "public_key": env_pub,
            "subject": subject,
        }
        return _cached_vapid

    keys_path = _vapid_keys_file_path()
    if keys_path.is_file():
        try:
            data = json.loads(keys_path.read_text(encoding="utf-8"))
            priv = str(data.get("private_key", "")).strip()
            pub = str(data.get("public_key", "")).strip()
            subj = str(data.get("subject", "")).strip() or subject
            if priv and pub:
                _cached_vapid = {
                    "private_key": priv,
                    "public_key": pub,
                    "subject": subj,
                }
                return _cached_vapid
        except Exception as exc:
            logger.warning("[webpush] failed to read %s: %s", keys_path, exc)

    priv, pub = _generate_vapid_keypair()
    payload = {
        "private_key": priv,
        "public_key": pub,
        "subject": subject,
        "created_at": utc_now_iso(),
    }
    try:
        keys_path.parent.mkdir(parents=True, exist_ok=True)
        keys_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        try:
            os.chmod(keys_path, 0o600)
        except OSError:
            pass
        logger.info("[webpush] generated new VAPID keypair at %s", keys_path)
    except Exception as exc:
        logger.warning("[webpush] could not persist VAPID keys to %s: %s", keys_path, exc)

    _cached_vapid = {
        "private_key": priv,
        "public_key": pub,
        "subject": subject,
    }
    return _cached_vapid


def _send_single_webpush_sync(
    subscription_info: dict[str, Any],
    payload_json: str,
    vapid_private_key: str,
    vapid_subject: str,
) -> tuple[bool, Optional[int], str]:
    if webpush is None:
        return False, None, "pywebpush is not installed"
    try:
        webpush(
            subscription_info=subscription_info,
            data=payload_json,
            vapid_private_key=vapid_private_key,
            vapid_claims={"sub": vapid_subject},
            ttl=120,
        )
        return True, 201, ""
    except WebPushException as exc:
        status_code: Optional[int] = None
        if getattr(exc, "response", None) is not None:
            status_code = getattr(exc.response, "status_code", None)
        return False, status_code, str(exc)
    except Exception as exc:
        return False, None, str(exc)


async def send_web_push_alert(
    title: str,
    body: str,
    tag: str = "nodium-alert",
    url: str = "/",
    severity: str = "critical",
    *,
    conn: Optional[aiosqlite.Connection] = None,
    lock: Optional[asyncio.Lock] = None,
    user_id: Optional[int] = None,
) -> int:
    """Send a Web Push notification to registered subscriptions without blocking the event loop."""
    if webpush is None:
        return 0

    own_conn = False
    if conn is None:
        conn = await get_connection(DB_PATH)
        own_conn = True

    try:
        rows: list[dict[str, Any]] = []
        if lock is not None:
            async with lock:
                if user_id is not None:
                    cur = await conn.execute(
                        "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
                        (user_id,),
                    )
                else:
                    cur = await conn.execute(
                        "SELECT id, endpoint, p256dh, auth FROM push_subscriptions"
                    )
                rows = [dict(r) for r in await cur.fetchall()]
        else:
            if user_id is not None:
                cur = await conn.execute(
                    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
                    (user_id,),
                )
            else:
                cur = await conn.execute(
                    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions"
                )
            rows = [dict(r) for r in await cur.fetchall()]

        if not rows:
            return 0

        vapid = get_vapid_config()
        payload_json = json.dumps(
            {
                "title": title,
                "body": body,
                "tag": tag,
                "url": url,
                "severity": severity,
                "timestamp": utc_now_iso(),
            }
        )

        async def _dispatch(row: dict[str, Any]) -> tuple[int, bool, Optional[int]]:
            sub_info = {
                "endpoint": row["endpoint"],
                "keys": {
                    "p256dh": row["p256dh"],
                    "auth": row["auth"],
                },
            }
            ok, status_code, err = await asyncio.to_thread(
                _send_single_webpush_sync,
                sub_info,
                payload_json,
                vapid["private_key"],
                vapid["subject"],
            )
            if not ok and status_code not in (404, 410):
                logger.debug("[webpush] delivery failed (status=%s): %s", status_code, err)
            return int(row["id"]), ok, status_code

        results = await asyncio.gather(*(_dispatch(r) for r in rows), return_exceptions=True)

        expired_ids: list[int] = []
        used_ids: list[int] = []
        for item in results:
            if isinstance(item, BaseException):
                continue
            sub_id, ok, status_code = item
            if ok:
                used_ids.append(sub_id)
            elif status_code in (404, 410):
                expired_ids.append(sub_id)

        if expired_ids or used_ids:
            now_iso = utc_now_iso()

            async def _apply_db_updates() -> None:
                if expired_ids:
                    placeholders = ",".join("?" for _ in expired_ids)
                    await conn.execute(
                        f"DELETE FROM push_subscriptions WHERE id IN ({placeholders})",
                        expired_ids,
                    )
                if used_ids:
                    placeholders = ",".join("?" for _ in used_ids)
                    await conn.execute(
                        f"UPDATE push_subscriptions SET last_used_at = ? WHERE id IN ({placeholders})",
                        [now_iso, *used_ids],
                    )
                await conn.commit()

            if lock is not None:
                async with lock:
                    await _apply_db_updates()
            else:
                await _apply_db_updates()

        return len(used_ids)
    except Exception as exc:
        logger.warning("[webpush] send_web_push_alert error: %s", exc)
        return 0
    finally:
        if own_conn:
            await conn.close()
