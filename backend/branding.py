from __future__ import annotations

import os
import re
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

MAX_SVG_BYTES = 512 * 1024

BRANDING_DIR = (
    Path("/app/data/branding")
    if Path("/app/data").exists()
    else Path(__file__).resolve().parent / "data" / "branding"
)
BRANDING_DIR.mkdir(parents=True, exist_ok=True)

BRANDING_SLOTS: dict[str, tuple[str, str]] = {
    "logo_light": ("logo_light.svg", "Web Logo (Light Mode)"),
    "logo_dark": ("logo_dark.svg", "Web Logo (Dark Mode)"),
    "collapsed_logo_light": ("collapsed_logo_light.svg", "Collapsed Sidebar Logo (Light Mode)"),
    "collapsed_logo_dark": ("collapsed_logo_dark.svg", "Collapsed Sidebar Logo (Dark Mode)"),
    "favicon": ("favicon.svg", "Browser Favicon"),
}

SLOT_ORDER = (
    "logo_light",
    "logo_dark",
    "collapsed_logo_light",
    "collapsed_logo_dark",
    "favicon",
)

_DANGEROUS_TAGS = frozenset(
    {
        "script",
        "iframe",
        "object",
        "embed",
        "foreignobject",
        "audio",
        "video",
        "animate",
        "animatetransform",
        "animatemotion",
        "set",
        "use",
    }
)

_DOCTYPE_OR_ENTITY_RE = re.compile(rb"<!\s*(DOCTYPE|ENTITY)\b", re.IGNORECASE)
_UNSAFE_URI_RE = re.compile(
    r"^\s*(javascript:|vbscript:|data\s*:\s*(text/html|image/svg\+xml)|https?://|//)",
    re.IGNORECASE,
)


def _local_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1].lower()
    return tag.lower()


def _sanitize_element(el: ET.Element) -> None:
    # Remove dangerous child elements
    to_remove: list[ET.Element] = []
    for child in list(el):
        if _local_name(child.tag) in _DANGEROUS_TAGS:
            to_remove.append(child)
        else:
            _sanitize_element(child)
    for child in to_remove:
        el.remove(child)

    # Remove dangerous attributes (on* handlers, unsafe href/xlink:href/src)
    for attr_key in list(el.attrib.keys()):
        local_attr = _local_name(attr_key)
        attr_val = el.attrib[attr_key]
        if local_attr.startswith("on"):
            del el.attrib[attr_key]
            continue
        if local_attr in ("href", "src", "action", "formaction") and _UNSAFE_URI_RE.match(attr_val):
            del el.attrib[attr_key]
            continue
        if local_attr == "style" and re.search(r"javascript:|expression\s*\(|@import", attr_val, re.IGNORECASE):
            del el.attrib[attr_key]


def sanitize_svg_bytes(raw_bytes: bytes) -> bytes:
    if not raw_bytes or not raw_bytes.strip():
        raise ValueError("Uploaded SVG file is empty.")
    if len(raw_bytes) > MAX_SVG_BYTES:
        raise ValueError("SVG file exceeds maximum allowed size of 512 KB.")
    if _DOCTYPE_OR_ENTITY_RE.search(raw_bytes):
        raise ValueError("SVG files containing DOCTYPE or ENTITY declarations are not allowed.")

    try:
        # Strip UTF-8 BOM if present
        cleaned = raw_bytes.lstrip(b"\xef\xbb\xbf").strip()
        root = ET.fromstring(cleaned)
    except ET.ParseError as exc:
        raise ValueError(f"Invalid XML/SVG syntax: {exc}") from exc

    if _local_name(root.tag) != "svg":
        raise ValueError("Root XML element must be <svg>.")

    _sanitize_element(root)
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    return ET.tostring(root, encoding="utf-8", xml_declaration=False)


def write_branding_asset(slot: str, svg_bytes: bytes) -> Path:
    if slot not in BRANDING_SLOTS:
        raise ValueError(f"Unknown branding slot: {slot}")
    BRANDING_DIR.mkdir(parents=True, exist_ok=True)
    filename, _ = BRANDING_SLOTS[slot]
    dest = BRANDING_DIR / filename
    fd, tmp_path = tempfile.mkstemp(prefix=f".{slot}_", suffix=".svg", dir=str(BRANDING_DIR))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(svg_bytes)
        os.replace(tmp_path, dest)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise
    return dest


def delete_all_branding_assets() -> None:
    for slot in SLOT_ORDER:
        filename, _ = BRANDING_SLOTS[slot]
        p = BRANDING_DIR / filename
        if p.is_file():
            try:
                p.unlink()
            except OSError:
                pass


def get_branding_asset_path(slot: str) -> Path | None:
    if slot not in BRANDING_SLOTS:
        return None
    filename, _ = BRANDING_SLOTS[slot]
    p = BRANDING_DIR / filename
    return p if p.is_file() else None
