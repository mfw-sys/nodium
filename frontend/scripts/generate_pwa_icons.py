"""Generate crisp, anti-aliased Pinger PWA PNG icons using Prismatic Pay palette."""
from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "icons"

# Prismatic Pay palette
BG_NAVY = (10, 37, 64)       # #0A2540
INNER_NAVY = (17, 43, 74)    # #112B4A
ACCENT_PRI = (99, 91, 255)   # #635BFF
ACCENT_HOV = (122, 115, 255) # #7A73FF


def _blend(dst: tuple[int, int, int], src: tuple[int, int, int], alpha: float) -> tuple[int, int, int]:
    a = max(0.0, min(1.0, alpha))
    return (
        int(round(dst[0] * (1.0 - a) + src[0] * a)),
        int(round(dst[1] * (1.0 - a) + src[1] * a)),
        int(round(dst[2] * (1.0 - a) + src[2] * a)),
    )


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 == edge0:
        return 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def _rounded_rect_alpha(nx: float, ny: float, radius: float, aa: float) -> float:
    ax = abs(nx) - (1.0 - radius)
    ay = abs(ny) - (1.0 - radius)
    dist = math.hypot(max(ax, 0.0), max(ay, 0.0)) + min(max(ax, ay), 0.0) - radius
    return 1.0 - _smoothstep(-aa, aa, dist)


def _render_icon(size: int, maskable: bool = False, rounded: bool = True) -> bytes:
    """Render an RGBA PNG of size x size."""
    aa = 2.0 / size
    # For maskable (Android adaptive icon) and apple-touch-icon, keep logo inside 60% safe zone (20% padding each side)
    scale = 0.62 if maskable else 0.82
    cx = size / 2.0
    cy = size / 2.0
    half = size / 2.0

    rows = bytearray()
    for y in range(size):
        rows.append(0)  # PNG filter type None
        ny = (y + 0.5 - cy) / half
        for x in range(size):
            nx = (x + 0.5 - cx) / half
            # Base background alpha
            if rounded and not maskable:
                bg_alpha = _rounded_rect_alpha(nx, ny, 0.44, aa)
            else:
                bg_alpha = 1.0

            if bg_alpha <= 0.001:
                rows.extend((0, 0, 0, 0))
                continue

            # Subtle radial gradient from INNER_NAVY at center to BG_NAVY at edges
            r_norm = math.hypot(nx, ny)
            grad = max(0.0, min(1.0, 1.0 - r_norm * 0.75))
            rgb = _blend(BG_NAVY, INNER_NAVY, grad)

            # Scaled coordinates for Pinger emblem
            sx = nx / scale
            sy = ny / scale
            sr = math.hypot(sx, sy)
            s_aa = aa / scale

            # Outer subtle pulse halo ring (r ~ 0.68..0.76)
            ring2_dist = abs(sr - 0.70) - 0.038
            ring2_alpha = (1.0 - _smoothstep(-s_aa, s_aa, ring2_dist)) * 0.30
            if ring2_alpha > 0.001:
                rgb = _blend(rgb, ACCENT_HOV, ring2_alpha)

            # Main signal ring (r ~ 0.46, stroke ~ 0.065)
            ring1_dist = abs(sr - 0.46) - 0.055
            ring1_alpha = (1.0 - _smoothstep(-s_aa, s_aa, ring1_dist)) * 0.92
            if ring1_alpha > 0.001:
                rgb = _blend(rgb, ACCENT_HOV, ring1_alpha)

            # Center pulse dot (r <= 0.22)
            dot_alpha = 1.0 - _smoothstep(0.22 - s_aa, 0.22 + s_aa, sr)
            if dot_alpha > 0.001:
                core_highlight = max(0.0, 1.0 - sr / 0.22) * 0.35
                dot_col = _blend(ACCENT_PRI, (255, 255, 255), core_highlight)
                rgb = _blend(rgb, dot_col, dot_alpha)

            a_byte = int(round(bg_alpha * 255))
            rows.extend((rgb[0], rgb[1], rgb[2], a_byte))

    raw = bytes(rows)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    compressed = zlib.compress(raw, level=9)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", compressed) + _chunk(b"IEND", b"")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        ("icon-192.png", 192, False, True),
        ("icon-512.png", 512, False, True),
        ("icon-maskable-512.png", 512, True, False),
        ("apple-touch-icon.png", 180, True, False),
    ]
    for filename, sz, maskable, rounded in specs:
        out_path = OUT_DIR / filename
        out_path.write_bytes(_render_icon(sz, maskable=maskable, rounded=rounded))
        print(f"Generated {out_path} ({sz}x{sz}, {out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
