from __future__ import annotations

import json
from typing import Any, Optional

from fastapi import HTTPException

PERMISSION_MODULES: list[dict[str, Any]] = [
    {
        "id": "dashboard",
        "label": "Dashboard & Alerts",
        "permissions": [
            {"key": "dashboard.view", "label": "View Dashboard", "category": "view", "description": "View main dashboard overview & KPI summaries"},
            {"key": "alerts.view", "label": "View Alerts", "category": "view", "description": "View active alerts & incident history"},
            {"key": "alerts.acknowledge", "label": "Acknowledge Alerts", "category": "operate", "description": "Acknowledge alerts & add operator notes"},
        ],
    },
    {
        "id": "devices",
        "label": "Devices & ICMP",
        "permissions": [
            {"key": "devices.view", "label": "View Devices", "category": "view", "description": "View devices list, ICMP charts & ping history"},
            {"key": "devices.poll", "label": "Poll Devices", "category": "operate", "description": "Trigger manual ping / refresh checks"},
            {"key": "devices.create", "label": "Create Devices", "category": "manage", "description": "Add new monitored devices"},
            {"key": "devices.edit", "label": "Edit Devices", "category": "manage", "description": "Edit device configuration & gateway settings"},
            {"key": "devices.delete", "label": "Delete Devices", "category": "manage", "description": "Delete devices & their history"},
        ],
    },
    {
        "id": "groups",
        "label": "Groups",
        "permissions": [
            {"key": "groups.view", "label": "View Groups", "category": "view", "description": "View device groups"},
            {"key": "groups.manage", "label": "Manage Groups", "category": "manage", "description": "Create, rename, and delete groups"},
        ],
    },
    {
        "id": "snmp",
        "label": "SNMP & Custom Tables",
        "permissions": [
            {"key": "snmp.view", "label": "View SNMP Telemetry", "category": "view", "description": "View SNMP sensors, hardware health, front panel, VLANs, routing & optical DDM"},
            {"key": "snmp.poll", "label": "Poll SNMP", "category": "operate", "description": "Trigger manual SNMP Poll Now & Test SNMP"},
            {"key": "snmp.discover", "label": "Auto-Discover Interfaces", "category": "operate", "description": "Run Auto-Discover UP Interfaces"},
            {"key": "snmp.manage", "label": "Manage SNMP Sensors", "category": "manage", "description": "Add, edit, pause, and delete SNMP sensors & custom tables"},
            {"key": "snmp.templates.manage", "label": "Manage SNMP Templates", "category": "manage", "description": "Create, edit, and delete reusable SNMP table templates"},
        ],
    },
    {
        "id": "monitors",
        "label": "Services / Synthetic Monitors",
        "permissions": [
            {"key": "monitors.view", "label": "View Service Monitors", "category": "view", "description": "View synthetic HTTP/S, TCP, SSL & DNS monitors"},
            {"key": "monitors.check", "label": "Check Now", "category": "operate", "description": "Trigger manual Check Now probes"},
            {"key": "monitors.create", "label": "Create Monitors", "category": "manage", "description": "Create new synthetic monitors"},
            {"key": "monitors.edit", "label": "Edit Monitors", "category": "manage", "description": "Edit monitor thresholds, headers & targets"},
            {"key": "monitors.delete", "label": "Delete Monitors", "category": "manage", "description": "Delete synthetic monitors"},
        ],
    },
    {
        "id": "diagnostics",
        "label": "Diagnostics / MTR",
        "permissions": [
            {"key": "diagnostics.view", "label": "View Diagnostics", "category": "view", "description": "View MTR trace snapshots, hop analysis & copy plain-text reports"},
            {"key": "diagnostics.run", "label": "Run MTR Probes", "category": "operate", "description": "Execute manual Run MTR Now probes"},
        ],
    },
    {
        "id": "topology",
        "label": "Topology",
        "permissions": [
            {"key": "topology.view", "label": "View Topology", "category": "view", "description": "View IP <-> Gateway topology canvas, Wallboard & event logs"},
            {"key": "topology.layout", "label": "Save Layout", "category": "operate", "description": "Save node coordinates & layout positions"},
            {"key": "topology.manage", "label": "Manage Topology", "category": "manage", "description": "Add, edit, and delete manual nodes & custom links"},
        ],
    },
    {
        "id": "racks",
        "label": "Rack View",
        "permissions": [
            {"key": "racks.view", "label": "View Rack Elevations", "category": "view", "description": "View physical rack elevations & port statuses"},
            {"key": "racks.manage", "label": "Manage Racks", "category": "manage", "description": "Create, edit, delete racks & assign device units"},
        ],
    },
    {
        "id": "widgets",
        "label": "Widgets",
        "permissions": [
            {"key": "widgets.view", "label": "View Widgets", "category": "view", "description": "View Shared NOC & personal widgets"},
            {"key": "widgets.personal.manage", "label": "Manage My Widgets", "category": "operate", "description": "Create, edit, and delete own personal widgets (My Widgets)"},
            {"key": "widgets.shared.manage", "label": "Manage Shared NOC Widgets", "category": "manage", "description": "Create, edit, and delete Shared NOC widgets"},
        ],
    },
    {
        "id": "status_pages",
        "label": "Status Pages",
        "permissions": [
            {"key": "status_pages.view", "label": "View Status Pages", "category": "view", "description": "View configured public status page links"},
            {"key": "status_pages.manage", "label": "Manage Status Pages", "category": "manage", "description": "Create, edit, revoke, and delete public status pages"},
        ],
    },
    {
        "id": "notifications",
        "label": "Notifications",
        "permissions": [
            {"key": "notifications.view", "label": "View Notification Channels", "category": "view", "description": "View Webhook, SMTP & Telegram channels"},
            {"key": "notifications.logs.view", "label": "View Delivery Logs", "category": "view", "description": "View notification delivery logs & payload previews"},
            {"key": "notifications.test", "label": "Test Notifications", "category": "operate", "description": "Send test notifications"},
            {"key": "notifications.manage", "label": "Manage Notification Channels", "category": "manage", "description": "Create, edit, enable/disable, and delete notification channels & routes"},
        ],
    },
    {
        "id": "settings",
        "label": "Settings & Web Identity",
        "permissions": [
            {"key": "settings.view", "label": "View Settings", "category": "view", "description": "View global ICMP/SNMP/system settings & branding preview"},
            {"key": "settings.edit", "label": "Edit Global Settings", "category": "manage", "description": "Modify global system, polling, and retention settings"},
            {"key": "branding.manage", "label": "Manage Web Identity", "category": "manage", "description": "Upload/reset Web Identity SVG logos, favicon & site name"},
        ],
    },
    {
        "id": "iam",
        "label": "Users & Roles",
        "permissions": [
            {"key": "users.view", "label": "View Users", "category": "view", "description": "View user accounts & status"},
            {"key": "users.manage", "label": "Manage Users", "category": "manage", "description": "Create, edit, deactivate, delete users & reset TOTP 2FA"},
            {"key": "roles.view", "label": "View Roles", "category": "view", "description": "View roles & permission matrices"},
            {"key": "roles.manage", "label": "Manage Roles", "category": "manage", "description": "Create, clone, edit, and delete custom roles"},
        ],
    },
    {
        "id": "audit",
        "label": "Audit Logs",
        "permissions": [
            {"key": "audit.view", "label": "View Audit Logs", "category": "view", "description": "View system audit trail logs"},
            {"key": "audit.export", "label": "Export Audit Logs", "category": "operate", "description": "Export audit logs (CSV/JSON)"},
        ],
    },
]

ALL_PERMISSION_KEYS: list[str] = [
    p["key"]
    for mod in PERMISSION_MODULES
    for p in mod["permissions"]
]
VALID_PERMISSION_SET: set[str] = set(ALL_PERMISSION_KEYS) | {"*"}

LEGACY_PERMISSION_MAP: dict[str, list[str]] = {
    "device.view": [
        "dashboard.view", "alerts.view", "devices.view", "groups.view",
        "snmp.view", "monitors.view", "diagnostics.view", "topology.view",
        "racks.view", "widgets.view", "status_pages.view",
    ],
    "device.export": ["devices.view", "audit.export"],
    "device.import": ["devices.create", "devices.edit"],
    "device.add_group": ["groups.manage"],
    "device.add_device": ["devices.create"],
    "device.actions": [
        "devices.poll", "devices.edit", "devices.delete", "alerts.acknowledge",
        "snmp.poll", "snmp.discover", "snmp.manage", "snmp.templates.manage",
        "monitors.check", "monitors.create", "monitors.edit", "monitors.delete",
        "diagnostics.run", "topology.layout", "topology.manage", "racks.manage",
        "widgets.personal.manage", "widgets.shared.manage", "status_pages.manage",
    ],
    "device.edit": [
        "devices.edit", "snmp.manage", "monitors.edit", "topology.manage", "racks.manage",
    ],
    "maps.view": ["topology.view", "devices.view"],
    "users.view": ["users.view", "roles.view"],
    "users.create": ["users.manage", "roles.manage"],
    "users.edit": ["users.manage", "roles.manage"],
    "users.delete": ["users.manage", "roles.manage"],
    "settings.view": ["settings.view", "notifications.view", "notifications.logs.view"],
    "settings.edit": [
        "settings.edit", "branding.manage", "notifications.view",
        "notifications.logs.view", "notifications.test", "notifications.manage",
    ],
}

VIEWER_PERMISSIONS: list[str] = [
    "dashboard.view",
    "alerts.view",
    "devices.view",
    "groups.view",
    "snmp.view",
    "monitors.view",
    "diagnostics.view",
    "topology.view",
    "racks.view",
    "widgets.view",
    "status_pages.view",
]

NOC_OPERATOR_PERMISSIONS: list[str] = [
    *VIEWER_PERMISSIONS,
    "alerts.acknowledge",
    "devices.poll",
    "snmp.poll",
    "monitors.check",
    "diagnostics.run",
    "widgets.personal.manage",
    "notifications.view",
    "notifications.logs.view",
]

NOC_ENGINEER_PERMISSIONS: list[str] = [
    p
    for mod in PERMISSION_MODULES
    if mod["id"] not in ("iam",)
    for p in (x["key"] for x in mod["permissions"])
    if p not in ("settings.edit", "branding.manage", "audit.export")
]

PRESET_TEMPLATES: dict[str, list[str]] = {
    "read_only": VIEWER_PERMISSIONS,
    "operator": NOC_OPERATOR_PERMISSIONS,
    "engineer": NOC_ENGINEER_PERMISSIONS,
    "full": ALL_PERMISSION_KEYS,
}

SEEDED_ROLES: list[dict[str, Any]] = [
    {
        "name": "Administrator",
        "description": "Full unrestricted system access across all 14 modules and all device groups.",
        "permissions": ["*"],
        "allowed_groups": [],
        "is_system": 1,
    },
    {
        "name": "NOC Engineer",
        "description": "Full operational and configuration access for devices, SNMP, synthetic monitors, topology, racks, widgets, and notifications.",
        "permissions": NOC_ENGINEER_PERMISSIONS,
        "allowed_groups": [],
        "is_system": 1,
    },
    {
        "name": "NOC Operator",
        "description": "Monitor dashboards, acknowledge alerts, run manual polls/checks/MTR diagnostics, and manage personal widgets.",
        "permissions": NOC_OPERATOR_PERMISSIONS,
        "allowed_groups": [],
        "is_system": 1,
    },
    {
        "name": "Viewer",
        "description": "Read-only visibility across dashboards, devices, SNMP telemetry, services, diagnostics, topology, and racks.",
        "permissions": VIEWER_PERMISSIONS,
        "allowed_groups": [],
        "is_system": 1,
    },
]


def migrate_legacy_permissions(raw_perms: list[str]) -> list[str]:
    """Expand any legacy permission keys into their new granular equivalents without dropping existing access."""
    if "*" in raw_perms:
        return ["*"]
    out: list[str] = []
    seen: set[str] = set()
    for p in raw_perms:
        s = str(p or "").strip()
        if not s:
            continue
        if s in VALID_PERMISSION_SET and s not in seen:
            seen.add(s)
            out.append(s)
        for mapped in LEGACY_PERMISSION_MAP.get(s, []):
            if mapped not in seen:
                seen.add(mapped)
                out.append(mapped)
    return out


def parse_json_str_list(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    try:
        parsed = json.loads(str(raw or "[]"))
        if isinstance(parsed, list):
            return [str(x).strip() for x in parsed if str(x).strip()]
    except Exception:
        pass
    return []


ADMIN_ROLE_NAMES = {"administrator", "admin", "super admin", "superadmin"}


def is_super_admin_user(user_ctx: Any) -> bool:
    if user_ctx is None:
        return False
    if bool(getattr(user_ctx, "is_super_admin", False)) or bool(getattr(user_ctx, "is_system_admin", False)):
        return True
    role_name = str(getattr(user_ctx, "role_name", "") or "").strip().lower()
    if role_name in ADMIN_ROLE_NAMES:
        return True
    perms = list(getattr(user_ctx, "permissions", []) or [])
    return "*" in perms


def user_has_permission(user_ctx: Any, perm_key: str) -> bool:
    if user_ctx is None:
        return False
    if is_super_admin_user(user_ctx):
        return True
    perms = list(getattr(user_ctx, "permissions", []) or [])
    if "*" in perms or perm_key in perms:
        return True
    # Check legacy mapping fallback
    for old_k, mapped in LEGACY_PERMISSION_MAP.items():
        if old_k in perms and perm_key in mapped:
            return True
    return False


def get_effective_allowed_groups(user_ctx: Any) -> Optional[set[str]]:
    """Return None if unrestricted (admin or empty allowed_groups), else lowercase set of allowed group names."""
    if user_ctx is None:
        return set()
    if is_super_admin_user(user_ctx):
        return None
    raw_groups = getattr(user_ctx, "allowed_groups", None)
    if not raw_groups:
        return None
    cleaned = {str(g).strip().lower() for g in raw_groups if str(g).strip() and str(g).strip() != "*"}
    return cleaned if cleaned else None


def assert_group_access(user_ctx: Any, group_name: Optional[str]) -> None:
    allowed = get_effective_allowed_groups(user_ctx)
    if allowed is None:
        return
    g = str(group_name or "").strip().lower()
    if not g or g not in allowed:
        raise HTTPException(
            status_code=403,
            detail=f"Group access denied: '{group_name or 'Unknown'}' is outside your allowed groups",
        )


def get_permissions_catalog_payload() -> dict[str, Any]:
    return {
        "modules": PERMISSION_MODULES,
        "all_keys": ALL_PERMISSION_KEYS,
        "presets": PRESET_TEMPLATES,
    }
