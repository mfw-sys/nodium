import asyncio
import logging
import os
from pathlib import Path
from rbac import ADMIN_ROLE_NAMES, SEEDED_ROLES, migrate_legacy_permissions, parse_json_str_list
from datetime import datetime, timedelta, timezone
from typing import Optional
import aiosqlite

logger = logging.getLogger("pinger.db")


def _resolve_default_db_path() -> str:
    explicit = os.getenv("DB_PATH", "").strip()
    if explicit:
        return explicit
    data_dir = Path("/app/data") if Path("/app/data").is_dir() else Path(".")
    nodium_db = data_dir / "nodium.db"
    legacy_db = data_dir / "pinger.db"
    if legacy_db.exists() and not nodium_db.exists():
        logger.info(
            "[nodium] Existing legacy database detected at %s; continuing to use it for seamless upgrade.",
            legacy_db,
        )
        return str(legacy_db)
    return str(nodium_db)


DB_PATH = _resolve_default_db_path()


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format with Z suffix."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def to_utc_iso(value: Optional[str]) -> Optional[str]:
    """Normalize SQLite or ISO timestamp string to YYYY-MM-DDTHH:MM:SSZ."""
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if len(raw) >= 19 and raw[10] == " ":
        return f"{raw[:10]}T{raw[11:19]}Z"
    if len(raw) >= 19 and raw[10] == "T":
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        except ValueError:
            pass
    return raw

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS groups (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    parent_id  INTEGER NULL REFERENCES groups(id) ON DELETE CASCADE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devices (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id          INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    ip_address        TEXT NOT NULL,
    timeout_sec       INTEGER NOT NULL DEFAULT 5,
    packet_size_bytes INTEGER NOT NULL DEFAULT 32,
    ping_method       TEXT NOT NULL DEFAULT 'multiple',
    ping_count        INTEGER NOT NULL DEFAULT 5,
    ping_delay_ms     INTEGER NOT NULL DEFAULT 5,
    notes             TEXT DEFAULT '',
    is_active         BOOLEAN NOT NULL DEFAULT 1,
    last_status       TEXT DEFAULT 'UNKNOWN',
    last_avg_ms       REAL DEFAULT 0,
    last_min_ms       REAL DEFAULT 0,
    last_max_ms       REAL DEFAULT 0,
    last_packet_loss  REAL DEFAULT 0,
    last_checked_at   DATETIME,
    latitude          REAL NULL,
    longitude         REAL NULL,
    created_at        DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ping_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    status       TEXT NOT NULL,
    min_ms       REAL,
    avg_ms       REAL,
    max_ms       REAL,
    packet_loss  REAL,
    packets_sent INTEGER,
    packets_recv INTEGER,
    checked_at   DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ping_logs_device_time ON ping_logs(device_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_ping_logs_device_checked ON ping_logs(device_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_ping_logs_checked_at ON ping_logs(checked_at);

CREATE TABLE IF NOT EXISTS app_settings (
    id                        INTEGER PRIMARY KEY CHECK (id = 1),
    timezone                  TEXT NOT NULL DEFAULT 'Asia/Jakarta',
    time_format               TEXT NOT NULL DEFAULT '24h',
    toast_ping_alerts         INTEGER NOT NULL DEFAULT 1,
    polling_interval_sec      INTEGER NOT NULL DEFAULT 15,
    warn_latency_ms           INTEGER NOT NULL DEFAULT 150,
    flap_retries              INTEGER NOT NULL DEFAULT 1,
    default_timeout_sec       INTEGER NOT NULL DEFAULT 5,
    default_packet_size_bytes INTEGER NOT NULL DEFAULT 32,
    default_ping_method       TEXT NOT NULL DEFAULT 'multiple',
    default_ping_count        INTEGER NOT NULL DEFAULT 5,
    default_ping_delay_ms     INTEGER NOT NULL DEFAULT 5,
    updated_at                DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS telegram_routes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    chat_id     TEXT NOT NULL,
    thread_id   INTEGER NULL,
    group_scope TEXT NOT NULL DEFAULT 'selected',
    group_ids   TEXT NOT NULL DEFAULT '[]',
    is_active   INTEGER NOT NULL DEFAULT 1,
    created_at  DATETIME NOT NULL,
    updated_at  DATETIME NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_telegram_routes_active ON telegram_routes (is_active);

CREATE TABLE IF NOT EXISTS telegram_alert_states (
    device_id             INTEGER PRIMARY KEY,
    alerted_status        TEXT NOT NULL DEFAULT 'up',
    consecutive_failures  INTEGER NOT NULL DEFAULT 0,
    consecutive_successes INTEGER NOT NULL DEFAULT 0,
    down_since            DATETIME NULL,
    last_alert_at         DATETIME NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS incidents (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id    INTEGER NULL,
    device_name  TEXT NOT NULL,
    ip_address   TEXT NOT NULL DEFAULT '',
    group_id     INTEGER NULL,
    group_path   TEXT NOT NULL DEFAULT '',
    started_at   DATETIME NOT NULL,
    resolved_at  DATETIME NULL,
    duration_sec INTEGER NULL,
    status       TEXT NOT NULL DEFAULT 'ongoing',
    root_cause   TEXT NULL,
    notes        TEXT NULL,
    updated_by   TEXT NULL,
    updated_at   DATETIME NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_incidents_started_at ON incidents (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_status_started ON incidents (status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_device_started ON incidents (device_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_group_started ON incidents (group_id, started_at DESC);

CREATE TABLE IF NOT EXISTS roles (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    name                  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    permissions           TEXT NOT NULL DEFAULT '[]',
    allowed_status_groups TEXT NOT NULL DEFAULT '[]',
    is_system             INTEGER NOT NULL DEFAULT 0,
    created_at            DATETIME NOT NULL,
    updated_at            DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS status_links (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    token            TEXT NOT NULL UNIQUE,
    group_id         INTEGER NOT NULL,
    title            TEXT NULL,
    is_active        INTEGER NOT NULL DEFAULT 1,
    show_ip_address  INTEGER NOT NULL DEFAULT 0,
    show_map         INTEGER NOT NULL DEFAULT 0,
    expires_at       DATETIME NULL,
    created_by       INTEGER NULL,
    created_at       DATETIME NOT NULL,
    last_accessed_at DATETIME NULL,
    FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_status_links_token ON status_links (token);
CREATE INDEX IF NOT EXISTS idx_status_links_group_id ON status_links (group_id);

CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_active       INTEGER NOT NULL DEFAULT 1,
    totp_secret     TEXT NULL,
    totp_configured INTEGER NOT NULL DEFAULT 0,
    last_login_at   DATETIME NULL,
    created_at      DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
    token            TEXT PRIMARY KEY,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at       DATETIME NOT NULL,
    last_activity_at DATETIME NULL,
    ip_address       TEXT NULL,
    user_agent       TEXT NULL,
    created_at       DATETIME NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS audit_logs (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp      DATETIME NOT NULL,
    actor_user_id  INTEGER NULL,
    actor_username TEXT NOT NULL,
    ip_address     TEXT NOT NULL,
    category       TEXT NOT NULL,
    action         TEXT NOT NULL,
    target         TEXT NULL,
    details        TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_category_ts ON audit_logs (category, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs (actor_username);
"""


async def get_connection(db_path: str = DB_PATH) -> aiosqlite.Connection:
    parent = os.path.dirname(os.path.abspath(db_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = await aiosqlite.connect(db_path, timeout=5.0)
    conn.row_factory = aiosqlite.Row
    await conn.execute("PRAGMA journal_mode=WAL;")
    await conn.execute("PRAGMA synchronous=NORMAL;")
    await conn.execute("PRAGMA foreign_keys=ON;")
    await conn.execute("PRAGMA busy_timeout=5000;")
    return conn


async def _migrate_groups_hierarchy(conn: aiosqlite.Connection) -> None:
    """Idempotently migrate groups table to support recursive parent_id and per-parent uniqueness."""
    cur = await conn.execute("PRAGMA table_info(groups)")
    cols = await cur.fetchall()
    col_names = {str(r["name"]) for r in cols}

    if "parent_id" not in col_names:
        # Must commit before toggling PRAGMA foreign_keys in SQLite
        await conn.commit()
        await conn.execute("PRAGMA foreign_keys=OFF;")
        try:
            await conn.executescript(
                """
                BEGIN;
                CREATE TABLE groups_new (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    name       TEXT NOT NULL,
                    parent_id  INTEGER NULL REFERENCES groups(id) ON DELETE CASCADE,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO groups_new (id, name, parent_id, created_at)
                SELECT id, name, NULL, created_at FROM groups;
                DROP TABLE groups;
                ALTER TABLE groups_new RENAME TO groups;
                COMMIT;
                """
            )
        finally:
            await conn.execute("PRAGMA foreign_keys=ON;")

    await conn.execute("CREATE INDEX IF NOT EXISTS idx_groups_parent_id ON groups(parent_id)")
    await conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_parent_name ON groups(COALESCE(parent_id, 0), LOWER(name))"
    )


async def ensure_root_group(conn: aiosqlite.Connection) -> int:
    """Guarantee top-level default 'root' group exists with parent_id=NULL and return its ID."""
    cur = await conn.execute(
        "SELECT id, name, parent_id FROM groups WHERE LOWER(name) = 'root' AND parent_id IS NULL LIMIT 1"
    )
    row = await cur.fetchone()
    if row:
        if row["name"] != "root":
            await conn.execute("UPDATE groups SET name = 'root' WHERE id = ?", (row["id"],))
        return int(row["id"])

    cur = await conn.execute("SELECT id FROM groups WHERE LOWER(name) = 'root' LIMIT 1")
    orphan_root = await cur.fetchone()
    if orphan_root:
        await conn.execute(
            "UPDATE groups SET name = 'root', parent_id = NULL WHERE id = ?",
            (orphan_root["id"],),
        )
        return int(orphan_root["id"])

    await conn.execute(
        "INSERT OR IGNORE INTO groups (name, parent_id, created_at) VALUES (?, NULL, ?)",
        ("root", utc_now_iso()),
    )
    cur = await conn.execute("SELECT id FROM groups WHERE name = 'root' AND parent_id IS NULL LIMIT 1")
    row = await cur.fetchone()
    if not row:
        raise RuntimeError("Failed to ensure default 'root' group")
    return int(row["id"])


ADMINISTRATOR_PERMISSIONS = [
    "device.view",
    "device.export",
    "device.import",
    "device.add_group",
    "device.add_device",
    "device.actions",
    "maps.view",
    "users.view",
    "users.create",
    "users.edit",
    "users.delete",
    "settings.view",
    "settings.edit",
]


async def _migrate_rbac(conn: aiosqlite.Connection) -> None:
    """Idempotently add roles table, role_id column in users, seed Administrator role, and assign it."""
    import json

    # 1. Ensure roles table exists (already in SCHEMA_SQL, but guard just in case)
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS roles (
            id                    INTEGER PRIMARY KEY AUTOINCREMENT,
            name                  TEXT NOT NULL UNIQUE COLLATE NOCASE,
            permissions           TEXT NOT NULL DEFAULT '[]',
            allowed_status_groups TEXT NOT NULL DEFAULT '[]',
            is_system             INTEGER NOT NULL DEFAULT 0,
            created_at            DATETIME NOT NULL,
            updated_at            DATETIME NOT NULL
        )
        """
    )

    cur_role_cols = await conn.execute("PRAGMA table_info(roles)")
    role_columns = {row[1] for row in await cur_role_cols.fetchall()}
    if "allowed_status_groups" not in role_columns:
        await conn.execute(
            "ALTER TABLE roles ADD COLUMN allowed_status_groups TEXT NOT NULL DEFAULT '[]'"
        )
    if "description" not in role_columns:
        await conn.execute(
            "ALTER TABLE roles ADD COLUMN description TEXT NOT NULL DEFAULT ''"
        )
    if "allowed_groups_json" not in role_columns:
        await conn.execute(
            "ALTER TABLE roles ADD COLUMN allowed_groups_json TEXT NOT NULL DEFAULT '[]'"
        )
    if "updated_at" not in role_columns:
        await conn.execute(
            "ALTER TABLE roles ADD COLUMN updated_at DATETIME NULL"
        )

    # 2. Add role_id and allowed_groups_json columns to users if not exists
    cur = await conn.execute("PRAGMA table_info(users)")
    columns = [row[1] for row in await cur.fetchall()]
    if "role_id" not in columns:
        await conn.execute(
            "ALTER TABLE users ADD COLUMN role_id INTEGER NULL REFERENCES roles(id) ON DELETE SET NULL"
        )
    if "allowed_groups_json" not in columns:
        await conn.execute(
            "ALTER TABLE users ADD COLUMN allowed_groups_json TEXT DEFAULT NULL"
        )

    # 3. Seed built-in roles (Administrator always keeps wildcard '*')
    now_iso = utc_now_iso()
    all_groups_json = '["*"]'
    cur = await conn.execute("SELECT id FROM roles WHERE LOWER(name) = 'administrator' LIMIT 1")
    admin_role_row = await cur.fetchone()
    if not admin_role_row:
        cur = await conn.execute(
            "INSERT INTO roles (name, description, permissions, allowed_status_groups, allowed_groups_json, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
            (
                "Administrator",
                SEEDED_ROLES[0]["description"],
                json.dumps(["*"]),
                all_groups_json,
                "[]",
                now_iso,
                now_iso,
            ),
        )
        admin_role_id = cur.lastrowid
    else:
        admin_role_id = int(admin_role_row[0])
        await conn.execute(
            "UPDATE roles SET is_system = 1, description = ?, permissions = ?, allowed_status_groups = ?, allowed_groups_json = '[]', updated_at = ? WHERE id = ?",
            (SEEDED_ROLES[0]["description"], json.dumps(["*"]), all_groups_json, now_iso, admin_role_id),
        )

    # Seed NOC Engineer, NOC Operator, Viewer idempotently without overwriting existing custom/edited roles
    for preset in SEEDED_ROLES[1:]:
        await conn.execute(
            """
            INSERT OR IGNORE INTO roles (name, description, permissions, allowed_status_groups, allowed_groups_json, is_system, created_at, updated_at)
            VALUES (?, ?, ?, '[]', '[]', ?, ?, ?)
            """,
            (
                preset["name"],
                preset["description"],
                json.dumps(preset["permissions"]),
                int(preset["is_system"]),
                now_iso,
                now_iso,
            ),
        )

    # Normalize any legacy admin role aliases ('admin', 'super admin', 'superadmin', 'administrator')
    # and any role currently assigned to username = 'admin' so admin never loses wildcard '*'
    cur_admin_user = await conn.execute(
        "SELECT role_id FROM users WHERE LOWER(TRIM(username)) = 'admin' LIMIT 1"
    )
    admin_user_row = await cur_admin_user.fetchone()
    admin_user_role_id = int(admin_user_row["role_id"]) if admin_user_row and admin_user_row["role_id"] is not None else None

    cur_all_roles = await conn.execute("SELECT id, name FROM roles")
    admin_alias_ids: set[int] = {admin_role_id}
    for rr in await cur_all_roles.fetchall():
        rid = int(rr["id"])
        rname = str(rr["name"] or "").strip().lower()
        if rname in ADMIN_ROLE_NAMES or (admin_user_role_id is not None and rid == admin_user_role_id):
            admin_alias_ids.add(rid)

    for aid in admin_alias_ids:
        await conn.execute(
            "UPDATE roles SET is_system = 1, permissions = ?, allowed_status_groups = ?, allowed_groups_json = '[]', updated_at = ? WHERE id = ?",
            (json.dumps(["*"]), all_groups_json, now_iso, aid),
        )

    # Migrate legacy permission keys on existing non-admin roles without dropping access
    cur_existing_roles = await conn.execute("SELECT id, name, permissions FROM roles")
    for er in await cur_existing_roles.fetchall():
        if int(er["id"]) in admin_alias_ids:
            continue
        raw_p = parse_json_str_list(er["permissions"])
        migrated_p = migrate_legacy_permissions(raw_p)
        if migrated_p != raw_p:
            await conn.execute(
                "UPDATE roles SET permissions = ?, updated_at = ? WHERE id = ?",
                (json.dumps(migrated_p), now_iso, int(er["id"])),
            )

    # 4. Assign Administrator role to any user with role_id IS NULL
    await conn.execute(
        "UPDATE users SET role_id = ? WHERE role_id IS NULL",
        (admin_role_id,),
    )


async def _migrate_auth_hardening(conn: aiosqlite.Connection) -> None:
    """Idempotently add last_totp_step, setup_token_hash, setup_token_expires_at, and password_hash to users."""
    cur = await conn.execute("PRAGMA table_info(users)")
    columns = {row[1] for row in await cur.fetchall()}
    if "last_totp_step" not in columns:
        await conn.execute("ALTER TABLE users ADD COLUMN last_totp_step INTEGER NULL")
    if "setup_token_hash" not in columns:
        await conn.execute("ALTER TABLE users ADD COLUMN setup_token_hash TEXT NULL")
    if "setup_token_expires_at" not in columns:
        await conn.execute("ALTER TABLE users ADD COLUMN setup_token_expires_at DATETIME NULL")
    if "password_hash" not in columns:
        await conn.execute("ALTER TABLE users ADD COLUMN password_hash TEXT DEFAULT NULL")

    cur_s = await conn.execute("PRAGMA table_info(user_sessions)")
    session_cols = {row[1] for row in await cur_s.fetchall()}
    if "last_activity_at" not in session_cols:
        await conn.execute("ALTER TABLE user_sessions ADD COLUMN last_activity_at DATETIME NULL")
    if "ip_address" not in session_cols:
        await conn.execute("ALTER TABLE user_sessions ADD COLUMN ip_address TEXT NULL")
    if "user_agent" not in session_cols:
        await conn.execute("ALTER TABLE user_sessions ADD COLUMN user_agent TEXT NULL")
    await conn.execute(
        "UPDATE user_sessions SET last_activity_at = created_at WHERE last_activity_at IS NULL"
    )


async def _migrate_retention(conn: aiosqlite.Connection) -> None:
    """Idempotently add log_retention_days, last_retention_cleanup_at, and last_retention_deleted_rows to app_settings."""
    cur = await conn.execute("PRAGMA table_info(app_settings)")
    columns = {row[1] for row in await cur.fetchall()}
    if "log_retention_days" not in columns:
        await conn.execute(
            "ALTER TABLE app_settings ADD COLUMN log_retention_days INTEGER NOT NULL DEFAULT 30"
        )
    if "last_retention_cleanup_at" not in columns:
        await conn.execute(
            "ALTER TABLE app_settings ADD COLUMN last_retention_cleanup_at DATETIME NULL"
        )
    if "last_retention_deleted_rows" not in columns:
        await conn.execute(
            "ALTER TABLE app_settings ADD COLUMN last_retention_deleted_rows INTEGER NOT NULL DEFAULT 0"
        )


async def ensure_initial_admin_user(conn: aiosqlite.Connection) -> None:
    """Seed initial admin account when users table is empty (anti-lockout)."""
    import hashlib
    import secrets

    cur = await conn.execute("SELECT COUNT(*) AS cnt FROM users")
    row = await cur.fetchone()
    if row and int(row["cnt"]) == 0:
        cur_role = await conn.execute(
            "SELECT id FROM roles WHERE LOWER(name) = 'administrator' LIMIT 1"
        )
        role_row = await cur_role.fetchone()
        if not role_row:
            raise RuntimeError("Administrator role must be seeded before creating initial admin user")
        admin_role_id = int(role_row[0])
        admin_username = os.getenv("ADMIN_USERNAME", "admin").strip() or "admin"
        admin_password = os.getenv("ADMIN_PASSWORD", "").strip()
        password_hash = None
        if admin_password:
            salt = secrets.token_bytes(16)
            dk = hashlib.scrypt(admin_password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
            password_hash = f"scrypt${salt.hex()}${dk.hex()}"
        await conn.execute(
            """
            INSERT INTO users (username, is_active, totp_secret, totp_configured, password_hash, allowed_groups_json, last_login_at, created_at, role_id)
            VALUES (?, 1, NULL, 0, ?, NULL, NULL, ?, ?)
            """,
            (admin_username, password_hash, utc_now_iso(), admin_role_id),
        )
        logger.info(
            "[nodium] Initial Administrator account created (username: %s). Complete TOTP setup on first login.",
            admin_username,
        )


async def _migrate_coordinates_and_status_map(conn: aiosqlite.Connection) -> None:
    """Idempotently add latitude/longitude to devices and show_map to status_links."""
    cur_d = await conn.execute("PRAGMA table_info(devices)")
    dev_cols = {row[1] for row in await cur_d.fetchall()}
    if "latitude" not in dev_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN latitude REAL NULL")
    if "longitude" not in dev_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN longitude REAL NULL")

    cur_sl = await conn.execute("PRAGMA table_info(status_links)")
    sl_cols = {row[1] for row in await cur_sl.fetchall()}
    if "show_map" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN show_map INTEGER NOT NULL DEFAULT 0"
        )


async def _migrate_telegram(conn: aiosqlite.Connection) -> None:
    """Idempotently add Telegram webhook configuration columns to app_settings and ensure telegram_alert_states."""
    cur = await conn.execute("PRAGMA table_info(app_settings)")
    columns = {row[1] for row in await cur.fetchall()}
    migrations = [
        ("telegram_enabled", "TEXT NOT NULL DEFAULT 'false'"),
        ("telegram_bot_token", "TEXT NOT NULL DEFAULT ''"),
        ("telegram_chat_id", "TEXT NOT NULL DEFAULT ''"),
        ("telegram_thread_id", "TEXT NOT NULL DEFAULT ''"),
        ("telegram_group_scope", "TEXT NOT NULL DEFAULT 'all'"),
        ("telegram_group_ids", "TEXT NOT NULL DEFAULT '[]'"),
        ("telegram_include_ip", "TEXT NOT NULL DEFAULT 'false'"),
        ("telegram_flap_threshold", "TEXT NOT NULL DEFAULT '3'"),
        ("telegram_cooldown_minutes", "TEXT NOT NULL DEFAULT '5'"),
        ("telegram_quiet_hours_enabled", "TEXT NOT NULL DEFAULT 'false'"),
        ("telegram_quiet_start", "TEXT NOT NULL DEFAULT '22:00'"),
        ("telegram_quiet_end", "TEXT NOT NULL DEFAULT '06:00'"),
    ]
    for col_name, col_def in migrations:
        if col_name not in columns:
            await conn.execute(f"ALTER TABLE app_settings ADD COLUMN {col_name} {col_def}")

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS telegram_routes (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL,
            chat_id     TEXT NOT NULL,
            thread_id   INTEGER NULL,
            group_scope TEXT NOT NULL DEFAULT 'selected',
            group_ids   TEXT NOT NULL DEFAULT '[]',
            is_active   INTEGER NOT NULL DEFAULT 1,
            created_at  DATETIME NOT NULL,
            updated_at  DATETIME NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_telegram_routes_active ON telegram_routes (is_active)"
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS telegram_alert_states (
            device_id             INTEGER PRIMARY KEY,
            alerted_status        TEXT NOT NULL DEFAULT 'up',
            consecutive_failures  INTEGER NOT NULL DEFAULT 0,
            consecutive_successes INTEGER NOT NULL DEFAULT 0,
            down_since            DATETIME NULL,
            last_alert_at         DATETIME NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
        )
        """
    )


async def _migrate_incidents(conn: aiosqlite.Connection) -> None:
    """Idempotently ensure incidents table and indexes exist."""
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS incidents (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id    INTEGER NULL,
            device_name  TEXT NOT NULL,
            ip_address   TEXT NOT NULL DEFAULT '',
            group_id     INTEGER NULL,
            group_path   TEXT NOT NULL DEFAULT '',
            started_at   DATETIME NOT NULL,
            resolved_at  DATETIME NULL,
            duration_sec INTEGER NULL,
            status       TEXT NOT NULL DEFAULT 'ongoing',
            root_cause   TEXT NULL,
            notes        TEXT NULL,
            updated_by   TEXT NULL,
            updated_at   DATETIME NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_incidents_started_at ON incidents (started_at DESC)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_incidents_status_started ON incidents (status, started_at DESC)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_incidents_device_started ON incidents (device_id, started_at DESC)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_incidents_group_started ON incidents (group_id, started_at DESC)"
    )


async def _migrate_snmp(conn: aiosqlite.Connection) -> None:
    """Idempotently migrate tables and columns for PRTG-style SNMP monitoring."""
    # 1. groups.snmp_config
    cur_g = await conn.execute("PRAGMA table_info(groups)")
    g_cols = {str(r["name"]) for r in await cur_g.fetchall()}
    if "snmp_config" not in g_cols:
        await conn.execute("ALTER TABLE groups ADD COLUMN snmp_config TEXT NULL")

    # 2. devices.snmp_inherit, devices.snmp_config
    cur_d = await conn.execute("PRAGMA table_info(devices)")
    d_cols = {str(r["name"]) for r in await cur_d.fetchall()}
    if "snmp_inherit" not in d_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN snmp_inherit INTEGER NOT NULL DEFAULT 1")
    if "snmp_config" not in d_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN snmp_config TEXT NULL")

    # 3. snmp_sensors
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS snmp_sensors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            sensor_type TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            poll_interval_sec INTEGER NOT NULL DEFAULT 60,
            config_json TEXT NOT NULL DEFAULT '{}',
            thresholds_json TEXT NOT NULL DEFAULT '{}',
            last_status TEXT NOT NULL DEFAULT 'unknown',
            last_value_json TEXT NULL,
            last_error TEXT NULL,
            last_polled_at DATETIME NULL,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_snmp_sensors_device ON snmp_sensors (device_id)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_snmp_sensors_active ON snmp_sensors (is_active, last_polled_at)"
    )

    # 4. snmp_logs
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS snmp_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sensor_id INTEGER NOT NULL,
            device_id INTEGER NOT NULL,
            timestamp DATETIME NOT NULL,
            status TEXT NOT NULL,
            value_1 REAL NULL,
            value_2 REAL NULL,
            value_3 REAL NULL,
            meta_json TEXT NULL,
            FOREIGN KEY (sensor_id) REFERENCES snmp_sensors(id) ON DELETE CASCADE,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_snmp_logs_sensor_ts ON snmp_logs (sensor_id, timestamp DESC)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_snmp_logs_ts ON snmp_logs (timestamp)"
    )

    # 5. snmp_alert_states
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS snmp_alert_states (
            sensor_id INTEGER PRIMARY KEY,
            alerted_status TEXT NOT NULL DEFAULT 'up',
            consecutive_failures INTEGER NOT NULL DEFAULT 0,
            first_failure_at DATETIME NULL,
            down_since DATETIME NULL,
            last_alert_at DATETIME NULL,
            FOREIGN KEY (sensor_id) REFERENCES snmp_sensors(id) ON DELETE CASCADE
        )
        """
    )

    # 6. Extend snmp_sensors for PRTG-style Custom Table (Smart Re-Index + Templates)
    cur_ss = await conn.execute("PRAGMA table_info(snmp_sensors)")
    ss_cols = {str(r["name"]) for r in await cur_ss.fetchall()}
    for col_name, col_def in (
        ("table_oid", "TEXT DEFAULT ''"),
        ("id_column_oid", "TEXT DEFAULT 'table_index'"),
        ("id_match_value", "TEXT DEFAULT ''"),
        ("current_row_index", "TEXT DEFAULT ''"),
        ("template_id", "INTEGER DEFAULT NULL"),
    ):
        if col_name not in ss_cols:
            await conn.execute(f"ALTER TABLE snmp_sensors ADD COLUMN {col_name} {col_def}")

    # 7. snmp_sensor_channels (up to 10 channels per custom_table sensor)
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS snmp_sensor_channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sensor_id INTEGER NOT NULL REFERENCES snmp_sensors(id) ON DELETE CASCADE,
            channel_order INTEGER NOT NULL DEFAULT 1,
            name TEXT NOT NULL,
            column_oid TEXT NOT NULL,
            value_type TEXT NOT NULL DEFAULT 'abs_uint',
            unit TEXT NOT NULL DEFAULT 'Count',
            custom_unit TEXT DEFAULT '',
            lookup_map_json TEXT DEFAULT '',
            upper_warning REAL DEFAULT NULL,
            upper_error REAL DEFAULT NULL,
            lower_warning REAL DEFAULT NULL,
            lower_error REAL DEFAULT NULL,
            last_raw_value TEXT DEFAULT NULL,
            last_value REAL DEFAULT NULL,
            last_display_value TEXT DEFAULT '',
            last_status TEXT NOT NULL DEFAULT 'unknown',
            last_polled_at TEXT DEFAULT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_snmp_sensor_channels_sensor ON snmp_sensor_channels(sensor_id, channel_order)"
    )

    # 8. snmp_channel_logs (per-channel time-series history for charts & widgets)
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS snmp_channel_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sensor_id INTEGER NOT NULL REFERENCES snmp_sensors(id) ON DELETE CASCADE,
            channel_id INTEGER NOT NULL REFERENCES snmp_sensor_channels(id) ON DELETE CASCADE,
            value_num REAL DEFAULT NULL,
            display_value TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'up',
            polled_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_snmp_channel_logs_lookup ON snmp_channel_logs(sensor_id, channel_id, polled_at DESC)"
    )

    # 9. snmp_table_templates (reusable custom table presets)
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS snmp_table_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            description TEXT DEFAULT '',
            table_oid TEXT NOT NULL,
            id_column_oid TEXT NOT NULL DEFAULT 'table_index',
            channels_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )

    # 6. incidents.sensor_id, sensor_name, sensor_type
    cur_i = await conn.execute("PRAGMA table_info(incidents)")
    i_cols = {str(r["name"]) for r in await cur_i.fetchall()}
    if "sensor_id" not in i_cols:
        await conn.execute("ALTER TABLE incidents ADD COLUMN sensor_id INTEGER NULL")
    if "sensor_name" not in i_cols:
        await conn.execute("ALTER TABLE incidents ADD COLUMN sensor_name TEXT NULL")
    if "sensor_type" not in i_cols:
        await conn.execute(
            "ALTER TABLE incidents ADD COLUMN sensor_type TEXT NOT NULL DEFAULT 'ping'"
        )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_incidents_sensor_status ON incidents (sensor_id, status)"
    )

    # 7. status_links.show_snmp
    cur_s = await conn.execute("PRAGMA table_info(status_links)")
    s_cols = {str(r["name"]) for r in await cur_s.fetchall()}
    if "show_snmp" not in s_cols:
        await conn.execute("ALTER TABLE status_links ADD COLUMN show_snmp INTEGER NOT NULL DEFAULT 0")

    # 8. devices.chassis_config
    if "chassis_config" not in d_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN chassis_config TEXT NULL")

    # 9. devices SNMP auto-discovery columns
    if "snmp_auto_discovery" not in d_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN snmp_auto_discovery INTEGER NOT NULL DEFAULT 1")
    if "snmp_last_discovery_at" not in d_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN snmp_last_discovery_at DATETIME NULL")
    if "snmp_ignored_interfaces" not in d_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN snmp_ignored_interfaces TEXT NOT NULL DEFAULT '[]'")

    # 10. app_settings SNMP auto-discovery columns
    cur_as = await conn.execute("PRAGMA table_info(app_settings)")
    as_cols = {str(r["name"]) for r in await cur_as.fetchall()}
    default_regex = r"^(lo|loopback|null|dummy|sit|tun|tap|docker|veth|br-|virbr|ssl\.|npu|ha-mgmt|<pppoe)"
    as_migrations = [
        ("snmp_auto_discovery_enabled", "TEXT NOT NULL DEFAULT 'true'"),
        ("snmp_auto_discovery_interval_min", "TEXT NOT NULL DEFAULT '5'"),
        ("snmp_auto_discovery_only_physical", "TEXT NOT NULL DEFAULT 'true'"),
        ("snmp_auto_discovery_exclude_regex", "TEXT NOT NULL DEFAULT ''"),
        ("snmp_auto_discovery_auto_map_chassis", "TEXT NOT NULL DEFAULT 'true'"),
        ("snmp_auto_discovery_notify_telegram", "TEXT NOT NULL DEFAULT 'false'"),
        ("snmp_auto_discovery_default_poll_sec", "TEXT NOT NULL DEFAULT '60'"),
    ]
    for col_name, col_def in as_migrations:
        if col_name not in as_cols:
            await conn.execute(f"ALTER TABLE app_settings ADD COLUMN {col_name} {col_def}")
            if col_name == "snmp_auto_discovery_exclude_regex":
                await conn.execute(
                    "UPDATE app_settings SET snmp_auto_discovery_exclude_regex = ? WHERE id = 1",
                    (default_regex,),
                )

    # 11. device_vlans & device_vlan_members
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS device_vlans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            vlan_id INTEGER NOT NULL,
            vlan_name TEXT NOT NULL DEFAULT '',
            source_mib TEXT NOT NULL DEFAULT 'if-mib',
            vlan_if_index INTEGER NULL,
            vlan_if_name TEXT NULL,
            oper_status TEXT NOT NULL DEFAULT 'unknown',
            subnets_json TEXT NOT NULL DEFAULT '[]',
            last_discovered_at DATETIME NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
            UNIQUE (device_id, vlan_id, vlan_if_index)
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_vlans_device ON device_vlans (device_id)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_vlans_vid ON device_vlans (vlan_id)"
    )
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS device_vlan_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            vlan_id INTEGER NOT NULL,
            vlan_if_index INTEGER NULL,
            member_if_index INTEGER NOT NULL,
            member_if_name TEXT NOT NULL DEFAULT '',
            tagging_mode TEXT NOT NULL DEFAULT 'tagged',
            member_oper_status TEXT NOT NULL DEFAULT 'unknown',
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_vlan_members_device ON device_vlan_members (device_id, vlan_id)"
    )


async def _migrate_topology_and_telemetry(conn: aiosqlite.Connection) -> None:
    """Idempotently create topology, optical DDM, hardware sensor, BGP, and IPSec tables."""
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS port_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_device_id INTEGER NOT NULL,
            source_port_key TEXT NOT NULL,
            target_device_id INTEGER NOT NULL,
            target_port_key TEXT NOT NULL,
            cable_type TEXT NOT NULL DEFAULT 'fiber_sm',
            link_speed TEXT DEFAULT '',
            discovery_source TEXT NOT NULL DEFAULT 'manual',
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (source_device_id) REFERENCES devices(id) ON DELETE CASCADE,
            FOREIGN KEY (target_device_id) REFERENCES devices(id) ON DELETE CASCADE,
            UNIQUE(source_device_id, source_port_key),
            UNIQUE(target_device_id, target_port_key)
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_port_links_source ON port_links(source_device_id)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_port_links_target ON port_links(target_device_id)"
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS optical_ddm_metrics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            port_key TEXT NOT NULL,
            interface_name TEXT NOT NULL,
            rx_power_dbm REAL,
            tx_power_dbm REAL,
            temperature_c REAL,
            voltage_v REAL,
            bias_current_ma REAL,
            health_status TEXT NOT NULL DEFAULT 'normal',
            updated_at TEXT NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
            UNIQUE(device_id, port_key)
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_optical_ddm_metrics_dev ON optical_ddm_metrics(device_id)"
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS optical_ddm_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            port_key TEXT NOT NULL,
            rx_power_dbm REAL,
            tx_power_dbm REAL,
            temperature_c REAL,
            recorded_at TEXT NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_optical_logs_dev_time ON optical_ddm_logs(device_id, recorded_at)"
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS device_hardware_sensors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            sensor_key TEXT NOT NULL,
            sensor_type TEXT NOT NULL,
            label TEXT NOT NULL,
            numeric_value REAL,
            unit TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'ok',
            updated_at TEXT NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
            UNIQUE(device_id, sensor_key)
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_device_hw_sensors_dev ON device_hardware_sensors(device_id)"
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS bgp_peers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            peer_ip TEXT NOT NULL,
            remote_asn INTEGER,
            peer_description TEXT DEFAULT '',
            session_state TEXT NOT NULL DEFAULT 'idle',
            accepted_prefixes INTEGER DEFAULT 0,
            uptime_seconds INTEGER DEFAULT 0,
            last_error TEXT DEFAULT '',
            updated_at TEXT NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
            UNIQUE(device_id, peer_ip)
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_bgp_peers_dev ON bgp_peers(device_id)"
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS ipsec_tunnels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL,
            tunnel_name TEXT NOT NULL,
            phase2_name TEXT DEFAULT '',
            local_gateway TEXT DEFAULT '',
            remote_gateway TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'down',
            rx_bytes INTEGER DEFAULT 0,
            tx_bytes INTEGER DEFAULT 0,
            uptime_seconds INTEGER DEFAULT 0,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
            UNIQUE(device_id, tunnel_name, phase2_name)
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_ipsec_tunnels_dev ON ipsec_tunnels(device_id)"
    )


async def _migrate_web_push(conn: aiosqlite.Connection) -> None:
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id      INTEGER NOT NULL,
            endpoint     TEXT NOT NULL UNIQUE,
            p256dh       TEXT NOT NULL,
            auth         TEXT NOT NULL,
            user_agent   TEXT DEFAULT '',
            created_at   TEXT NOT NULL,
            last_used_at TEXT DEFAULT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id)"
    )


async def _purge_dwdm_and_migrate_gateway_topology(conn: aiosqlite.Connection) -> None:
    """Drop legacy DWDM/PRTG tables and idempotently create IP Gateway & Schematic Topology tables."""
    await conn.executescript(
        """
        DROP TABLE IF EXISTS dwdm_event_logs;
        DROP TABLE IF EXISTS dwdm_span_sensors;
        DROP TABLE IF EXISTS dwdm_spans;
        DROP TABLE IF EXISTS dwdm_nodes;
        DROP TABLE IF EXISTS prtg_config;
        """
    )

    cur_dev = await conn.execute("PRAGMA table_info(devices)")
    dev_cols = {str(r[1]) for r in await cur_dev.fetchall()}
    if "gateway_ip" not in dev_cols:
        await conn.execute("ALTER TABLE devices ADD COLUMN gateway_ip TEXT DEFAULT ''")

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS gateway_monitors (
            ip              TEXT PRIMARY KEY,
            label           TEXT DEFAULT '',
            status          TEXT NOT NULL DEFAULT 'unknown',
            latency_ms      REAL DEFAULT NULL,
            packet_loss     REAL DEFAULT 0.0,
            last_checked_at TEXT DEFAULT NULL,
            last_error      TEXT DEFAULT '',
            updated_at      TEXT NOT NULL
        )
        """
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS topology_manual_nodes (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            label      TEXT NOT NULL,
            ip_address TEXT NOT NULL UNIQUE,
            gateway_ip TEXT DEFAULT '',
            group_name TEXT DEFAULT 'Default',
            notes      TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS topology_custom_links (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            source_key   TEXT NOT NULL,
            target_key   TEXT NOT NULL,
            label        TEXT DEFAULT '',
            link_role    TEXT NOT NULL DEFAULT 'primary',
            curve_offset REAL NOT NULL DEFAULT 0.0,
            created_at   TEXT NOT NULL,
            UNIQUE(source_key, target_key, link_role)
        )
        """
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS topology_node_positions (
            node_key   TEXT PRIMARY KEY,
            pos_x      REAL NOT NULL,
            pos_y      REAL NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )

    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS topology_event_logs (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            node_key       TEXT NOT NULL,
            node_label     TEXT NOT NULL,
            ip_address     TEXT NOT NULL,
            gateway_ip     TEXT DEFAULT '',
            group_name     TEXT DEFAULT '',
            event_type     TEXT NOT NULL,
            previous_state TEXT NOT NULL DEFAULT '',
            new_state      TEXT NOT NULL,
            latency_ms     REAL DEFAULT NULL,
            packet_loss    REAL DEFAULT NULL,
            details        TEXT DEFAULT '',
            duration_sec   INTEGER DEFAULT NULL,
            created_at     TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_topology_event_logs_created ON topology_event_logs(created_at DESC)"
    )

    cur_sl = await conn.execute("PRAGMA table_info(status_links)")
    sl_cols = {str(r[1]) for r in await cur_sl.fetchall()}
    if "show_topology_map" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN show_topology_map INTEGER NOT NULL DEFAULT 0"
        )
    if "topology_group_filter" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN topology_group_filter TEXT NOT NULL DEFAULT ''"
        )
    if "topology_wallboard_default" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN topology_wallboard_default INTEGER NOT NULL DEFAULT 0"
        )


async def _migrate_custom_widgets(conn: aiosqlite.Connection) -> None:
    """Idempotently create custom_widgets table and extend status_links for widget wallboard support."""
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS custom_widgets (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            scope         TEXT NOT NULL DEFAULT 'shared',
            owner_user_id INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE CASCADE,
            title         TEXT NOT NULL,
            category      TEXT NOT NULL,
            chart_type    TEXT NOT NULL DEFAULT 'area',
            time_range    TEXT NOT NULL DEFAULT '24h',
            width_span    TEXT NOT NULL DEFAULT 'half',
            sort_order    INTEGER NOT NULL DEFAULT 0,
            config_json   TEXT NOT NULL DEFAULT '{}',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_custom_widgets_scope_owner ON custom_widgets(scope, owner_user_id, sort_order)"
    )

    cur_sl = await conn.execute("PRAGMA table_info(status_links)")
    sl_cols = {str(r[1]) for r in await cur_sl.fetchall()}
    if "show_widgets" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN show_widgets INTEGER NOT NULL DEFAULT 0"
        )
    if "widgets_wallboard_default" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN widgets_wallboard_default INTEGER NOT NULL DEFAULT 0"
        )


async def _migrate_branding(conn: aiosqlite.Connection) -> None:
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS branding_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            site_name TEXT NOT NULL DEFAULT 'nodium',
            has_logo_light INTEGER NOT NULL DEFAULT 0,
            has_logo_dark INTEGER NOT NULL DEFAULT 0,
            has_collapsed_logo_light INTEGER NOT NULL DEFAULT 0,
            has_collapsed_logo_dark INTEGER NOT NULL DEFAULT 0,
            has_favicon INTEGER NOT NULL DEFAULT 0,
            assets_version TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "INSERT OR IGNORE INTO branding_settings (id, site_name, updated_at) VALUES (1, 'nodium', ?)",
        (utc_now_iso(),),
    )
    cur_brand = await conn.execute("PRAGMA table_info(branding_settings)")
    brand_cols = {str(r[1]) for r in await cur_brand.fetchall()}
    if "page_title" not in brand_cols:
        await conn.execute(
            "ALTER TABLE branding_settings ADD COLUMN page_title TEXT NOT NULL DEFAULT ''"
        )
    if "footer_text" not in brand_cols:
        await conn.execute(
            "ALTER TABLE branding_settings ADD COLUMN footer_text TEXT NOT NULL DEFAULT ''"
        )


async def _migrate_notifications(conn: aiosqlite.Connection) -> None:
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS notification_channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            channel_type TEXT NOT NULL,
            is_enabled INTEGER NOT NULL DEFAULT 1,
            config_json TEXT NOT NULL,
            group_filters_json TEXT NOT NULL DEFAULT '[]',
            event_types_json TEXT NOT NULL DEFAULT '["DOWN","WARNING","RECOVERED","GATEWAY_DOWN","SNMP_ALERT","SERVICE_DOWN","SERVICE_RECOVERED","SSL_EXPIRING"]',
            cooldown_sec INTEGER NOT NULL DEFAULT 300,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS notification_delivery_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            channel_id INTEGER REFERENCES notification_channels(id) ON DELETE SET NULL,
            channel_name TEXT NOT NULL,
            channel_type TEXT NOT NULL,
            event_type TEXT NOT NULL,
            target_key TEXT NOT NULL,
            target_name TEXT NOT NULL,
            status TEXT NOT NULL,
            attempt_count INTEGER NOT NULL DEFAULT 1,
            http_status INTEGER DEFAULT NULL,
            latency_ms REAL DEFAULT NULL,
            response_snippet TEXT DEFAULT '',
            error_message TEXT DEFAULT '',
            payload_preview TEXT DEFAULT '',
            created_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_notif_logs_created ON notification_delivery_logs(created_at DESC)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_notif_logs_channel ON notification_delivery_logs(channel_id, created_at DESC)"
    )


async def _migrate_synthetic_monitors(conn: aiosqlite.Connection) -> None:
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS synthetic_monitors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            monitor_type TEXT NOT NULL,
            device_id INTEGER DEFAULT NULL REFERENCES devices(id) ON DELETE SET NULL,
            group_name TEXT NOT NULL DEFAULT 'Default',
            target TEXT NOT NULL,
            config_json TEXT NOT NULL DEFAULT '{}',
            interval_sec INTEGER NOT NULL DEFAULT 60,
            consecutive_failures_threshold INTEGER NOT NULL DEFAULT 2,
            current_consecutive_failures INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            last_status TEXT NOT NULL DEFAULT 'unknown',
            last_latency_ms REAL DEFAULT NULL,
            last_http_status INTEGER DEFAULT NULL,
            last_ssl_days_remaining INTEGER DEFAULT NULL,
            last_ssl_issuer TEXT DEFAULT '',
            last_ssl_cn TEXT DEFAULT '',
            last_ssl_not_after TEXT DEFAULT '',
            last_ssl_alert_level TEXT DEFAULT 'none',
            last_message TEXT DEFAULT '',
            last_checked_at TEXT DEFAULT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS synthetic_monitor_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            monitor_id INTEGER NOT NULL REFERENCES synthetic_monitors(id) ON DELETE CASCADE,
            status TEXT NOT NULL,
            latency_ms REAL DEFAULT NULL,
            http_status INTEGER DEFAULT NULL,
            ssl_days_remaining INTEGER DEFAULT NULL,
            message TEXT DEFAULT '',
            checked_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_synthetic_logs_lookup ON synthetic_monitor_logs(monitor_id, checked_at DESC)"
    )
    cur_sl = await conn.execute("PRAGMA table_info(status_links)")
    sl_cols = {row["name"] for row in await cur_sl.fetchall()}
    if "synthetic_monitor_ids_json" not in sl_cols:
        await conn.execute(
            "ALTER TABLE status_links ADD COLUMN synthetic_monitor_ids_json TEXT NOT NULL DEFAULT '[]'"
        )


async def _migrate_mtr_and_enrichment(conn: aiosqlite.Connection) -> None:
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS ip_enrichment_cache (
            ip TEXT PRIMARY KEY,
            rdns TEXT DEFAULT '',
            asn TEXT DEFAULT '',
            isp_name TEXT DEFAULT '',
            country TEXT DEFAULT '',
            cached_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS mtr_diagnostics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER DEFAULT NULL REFERENCES devices(id) ON DELETE CASCADE,
            target_ip TEXT NOT NULL,
            target_label TEXT NOT NULL DEFAULT '',
            trigger_reason TEXT NOT NULL,
            protocol TEXT NOT NULL DEFAULT 'icmp',
            probe_count INTEGER NOT NULL DEFAULT 5,
            status TEXT NOT NULL DEFAULT 'completed',
            hop_count INTEGER NOT NULL DEFAULT 0,
            problem_hop_summary TEXT DEFAULT '',
            hops_json TEXT NOT NULL DEFAULT '[]',
            error_message TEXT DEFAULT '',
            created_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_mtr_diag_device ON mtr_diagnostics(device_id, created_at DESC)"
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_mtr_diag_target ON mtr_diagnostics(target_ip, created_at DESC)"
    )


async def _migrate_in_app_notifications(conn: aiosqlite.Connection) -> None:
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS in_app_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category TEXT NOT NULL CHECK (category IN ('DOWN', 'RECOVERED')),
            source_type TEXT NOT NULL DEFAULT 'device',
            target_id INTEGER DEFAULT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            group_name TEXT NOT NULL DEFAULT 'Default',
            target_url TEXT NOT NULL DEFAULT '/devices',
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """
    )
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_in_app_notif_cat_created ON in_app_notifications(category, created_at DESC)"
    )
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS in_app_notification_dismissals (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            notification_id INTEGER NOT NULL REFERENCES in_app_notifications(id) ON DELETE CASCADE,
            is_read INTEGER NOT NULL DEFAULT 0,
            is_cleared INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, notification_id)
        )
        """
    )


async def init_db(db_path: str = DB_PATH) -> aiosqlite.Connection:
    conn = await get_connection(db_path)
    await conn.executescript(SCHEMA_SQL)
    await conn.execute("CREATE INDEX IF NOT EXISTS idx_ping_logs_checked_at ON ping_logs(checked_at)")
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_ping_logs_device_checked ON ping_logs(device_id, checked_at DESC)"
    )
    await _migrate_groups_hierarchy(conn)
    await _migrate_rbac(conn)
    await _migrate_auth_hardening(conn)
    await _migrate_coordinates_and_status_map(conn)
    root_id = await ensure_root_group(conn)
    await conn.execute(
        """
        UPDATE devices
        SET group_id = ?
        WHERE group_id IS NULL
           OR group_id <= 0
           OR group_id NOT IN (SELECT id FROM groups)
        """,
        (root_id,),
    )
    await conn.execute(
        "INSERT OR IGNORE INTO app_settings (id, updated_at) VALUES (1, ?)",
        (utc_now_iso(),),
    )
    # Normalize any legacy SQLite CURRENT_TIMESTAMP ('YYYY-MM-DD HH:MM:SS') rows to ISO-8601 UTC
    for tbl, col in (
        ("groups", "created_at"),
        ("devices", "created_at"),
        ("ping_logs", "checked_at"),
        ("app_settings", "updated_at"),
    ):
        await conn.execute(
            f"UPDATE {tbl} SET {col} = replace({col}, ' ', 'T') || 'Z' "
            f"WHERE {col} IS NOT NULL AND length({col}) = 19 AND instr({col}, ' ') = 11 AND instr({col}, 'T') = 0"
        )
    await _migrate_retention(conn)
    await _migrate_telegram(conn)
    await _migrate_incidents(conn)
    await _migrate_snmp(conn)
    await _migrate_topology_and_telemetry(conn)
    await _migrate_web_push(conn)
    await _purge_dwdm_and_migrate_gateway_topology(conn)
    await _migrate_custom_widgets(conn)
    await _migrate_branding(conn)
    await _migrate_notifications(conn)
    await _migrate_synthetic_monitors(conn)
    await _migrate_mtr_and_enrichment(conn)
    await _migrate_in_app_notifications(conn)
    await ensure_initial_admin_user(conn)
    await conn.commit()
    return conn


async def load_settings_row(conn: aiosqlite.Connection) -> dict:
    cur = await conn.execute(
        """
        SELECT id, timezone, time_format, toast_ping_alerts,
            polling_interval_sec, warn_latency_ms, flap_retries,
            default_timeout_sec, default_packet_size_bytes, default_ping_method,
            default_ping_count, default_ping_delay_ms, updated_at
        FROM app_settings WHERE id = 1
        """
    )
    row = await cur.fetchone()
    if not row:
        await conn.execute(
            "INSERT OR IGNORE INTO app_settings (id, updated_at) VALUES (1, ?)",
            (utc_now_iso(),),
        )
        await conn.commit()
        cur = await conn.execute(
            """
            SELECT id, timezone, time_format, toast_ping_alerts,
                polling_interval_sec, warn_latency_ms, flap_retries,
                default_timeout_sec, default_packet_size_bytes, default_ping_method,
                default_ping_count, default_ping_delay_ms, updated_at
            FROM app_settings WHERE id = 1
            """
        )
        row = await cur.fetchone()
    return {
        "timezone": str(row["timezone"]),
        "time_format": str(row["time_format"]),
        "toast_ping_alerts": bool(row["toast_ping_alerts"]),
        "polling_interval_sec": int(row["polling_interval_sec"]),
        "warn_latency_ms": int(row["warn_latency_ms"]),
        "flap_retries": int(row["flap_retries"]),
        "default_timeout_sec": int(row["default_timeout_sec"]),
        "default_packet_size_bytes": int(row["default_packet_size_bytes"]),
        "default_ping_method": str(row["default_ping_method"]),
        "default_ping_count": int(row["default_ping_count"]),
        "default_ping_delay_ms": int(row["default_ping_delay_ms"]),
        "updated_at": to_utc_iso(row["updated_at"]) or "",
    }


async def load_telegram_settings_row(conn: aiosqlite.Connection) -> dict:
    await conn.execute(
        "INSERT OR IGNORE INTO app_settings (id, updated_at) VALUES (1, ?)",
        (utc_now_iso(),),
    )
    cur = await conn.execute(
        """
        SELECT telegram_enabled, telegram_bot_token, telegram_include_ip,
               telegram_flap_threshold, telegram_cooldown_minutes,
               telegram_quiet_hours_enabled, telegram_quiet_start, telegram_quiet_end
        FROM app_settings WHERE id = 1
        """
    )
    row = await cur.fetchone()
    if not row:
        return {
            "enabled": False,
            "bot_token": "",
            "include_ip": False,
            "flap_threshold": 3,
            "cooldown_minutes": 5,
            "quiet_hours_enabled": False,
            "quiet_start": "22:00",
            "quiet_end": "06:00",
        }

    def _to_bool(val: object) -> bool:
        return str(val).strip().lower() in ("1", "true", "yes", "on")

    def _to_int(val: object, default_val: int, min_val: int, max_val: int) -> int:
        try:
            n = int(str(val).strip())
            return max(min_val, min(max_val, n))
        except (TypeError, ValueError):
            return default_val

    return {
        "enabled": _to_bool(row["telegram_enabled"]),
        "bot_token": str(row["telegram_bot_token"] or ""),
        "include_ip": _to_bool(row["telegram_include_ip"]),
        "flap_threshold": _to_int(row["telegram_flap_threshold"], 3, 1, 20),
        "cooldown_minutes": _to_int(row["telegram_cooldown_minutes"], 5, 0, 1440),
        "quiet_hours_enabled": _to_bool(row["telegram_quiet_hours_enabled"]),
        "quiet_start": str(row["telegram_quiet_start"] or "22:00").strip() or "22:00",
        "quiet_end": str(row["telegram_quiet_end"] or "06:00").strip() or "06:00",
    }


DEFAULT_SNMP_EXCLUDE_REGEX = (
    r"^(lo|loopback|null|dummy|sit|tun|tap|docker|veth|br-|virbr|ssl\.|npu|ha-mgmt|<pppoe)"
)


async def load_snmp_auto_discovery_settings_row(conn: aiosqlite.Connection) -> dict:
    cur = await conn.execute(
        """
        SELECT snmp_auto_discovery_enabled,
               snmp_auto_discovery_interval_min,
               snmp_auto_discovery_only_physical,
               snmp_auto_discovery_exclude_regex,
               snmp_auto_discovery_auto_map_chassis,
               snmp_auto_discovery_notify_telegram,
               snmp_auto_discovery_default_poll_sec
        FROM app_settings WHERE id = 1
        """
    )
    row = await cur.fetchone()
    if not row:
        return {
            "enabled": True,
            "interval_min": 5,
            "only_physical": True,
            "exclude_regex": DEFAULT_SNMP_EXCLUDE_REGEX,
            "auto_map_chassis": True,
            "notify_telegram": False,
            "default_poll_sec": 60,
        }

    def _to_bool(val: object, default: bool = False) -> bool:
        if val is None:
            return default
        return str(val).strip().lower() in ("1", "true", "yes", "on")

    def _to_int(val: object, default_val: int, min_val: int, max_val: int) -> int:
        try:
            n = int(str(val).strip())
            return max(min_val, min(max_val, n))
        except (TypeError, ValueError):
            return default_val

    return {
        "enabled": _to_bool(row["snmp_auto_discovery_enabled"], True),
        "interval_min": _to_int(row["snmp_auto_discovery_interval_min"], 5, 1, 1440),
        "only_physical": _to_bool(row["snmp_auto_discovery_only_physical"], True),
        "exclude_regex": str(row["snmp_auto_discovery_exclude_regex"] or ""),
        "auto_map_chassis": _to_bool(row["snmp_auto_discovery_auto_map_chassis"], True),
        "notify_telegram": _to_bool(row["snmp_auto_discovery_notify_telegram"], False),
        "default_poll_sec": _to_int(row["snmp_auto_discovery_default_poll_sec"], 60, 10, 3600),
    }


async def run_retention_cleanup(conn: aiosqlite.Connection, lock: asyncio.Lock) -> tuple[int, int]:
    """Delete ping_logs and snmp_logs older than configured log_retention_days (if > 0) and record stats."""
    async with lock:
        cur_cfg = await conn.execute(
            "SELECT COALESCE(log_retention_days, 30) AS days FROM app_settings WHERE id = 1"
        )
        cfg_row = await cur_cfg.fetchone()
        retention_days = int(cfg_row["days"]) if cfg_row else 30
        if retention_days <= 0:
            return 0, 0

        now_utc = datetime.now(timezone.utc)
        cutoff_iso = (now_utc - timedelta(days=retention_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
        cur_del = await conn.execute(
            "DELETE FROM ping_logs WHERE checked_at < ?",
            (cutoff_iso,),
        )
        cur_snmp_del = await conn.execute(
            "DELETE FROM snmp_logs WHERE timestamp < ?",
            (cutoff_iso,),
        )
        cur_opt_del = await conn.execute(
            "DELETE FROM optical_ddm_logs WHERE recorded_at < ?",
            (cutoff_iso,),
        )
        deleted = (
            int(cur_del.rowcount or 0)
            + int(cur_snmp_del.rowcount or 0)
            + int(cur_opt_del.rowcount or 0)
        )
        now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
        await conn.execute(
            """
            UPDATE app_settings
            SET last_retention_cleanup_at = ?, last_retention_deleted_rows = ?
            WHERE id = 1
            """,
            (now_iso, deleted),
        )
        await conn.commit()
        await conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
        return retention_days, deleted


async def run_session_and_audit_cleanup(conn: aiosqlite.Connection, lock: asyncio.Lock) -> tuple[int, int]:
    """Prune expired/idle user_sessions and old audit_logs."""
    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    idle_cutoff_iso = (now_utc - timedelta(seconds=1800)).strftime("%Y-%m-%dT%H:%M:%SZ")

    try:
        audit_days = int(os.getenv("AUDIT_LOG_RETENTION_DAYS", "180"))
    except ValueError:
        audit_days = 180

    async with lock:
        cur_sess = await conn.execute(
            """
            DELETE FROM user_sessions
            WHERE expires_at <= ?
               OR (last_activity_at IS NOT NULL AND last_activity_at < ?)
               OR (last_activity_at IS NULL AND created_at < ?)
            """,
            (now_iso, idle_cutoff_iso, idle_cutoff_iso),
        )
        deleted_sessions = int(cur_sess.rowcount or 0)

        deleted_audits = 0
        if audit_days > 0:
            audit_cutoff_iso = (now_utc - timedelta(days=audit_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
            cur_audit = await conn.execute(
                "DELETE FROM audit_logs WHERE timestamp < ?",
                (audit_cutoff_iso,),
            )
            deleted_audits = int(cur_audit.rowcount or 0)

        if deleted_sessions > 0 or deleted_audits > 0:
            await conn.commit()
        return deleted_sessions, deleted_audits


async def pruner_loop(conn: aiosqlite.Connection, lock: asyncio.Lock) -> None:
    """Periodically enforce configured log_retention_days, session cleanup, and audit log retention."""
    # Wait briefly after boot before initial check, then run every 6 hours
    await asyncio.sleep(60)
    while True:
        try:
            days, deleted = await run_retention_cleanup(conn, lock)
            if days > 0 and deleted > 0:
                logger.info("[pruner] auto-retention (%sd) deleted %s rows", days, deleted)
            del_sess, del_audits = await run_session_and_audit_cleanup(conn, lock)
            if del_sess > 0 or del_audits > 0:
                logger.info(
                    "[pruner] cleaned %s expired/idle sessions and %s old audit logs",
                    del_sess,
                    del_audits,
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("[pruner] error: %s", exc)
        await asyncio.sleep(21600)
