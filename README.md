<div align="center">

# nodium

**Lightweight, Self-Hosted NOC Network Monitoring System**

Monitor ICMP latency, SNMP interfaces & custom OID tables, synthetic HTTP/TCP/SSL/DNS services, and automated MTR path diagnostics — all inside a single Docker container.

[![Documentation](https://img.shields.io/badge/Docs-nodium--docs.netlify.app-635BFF?style=for-the-badge&logo=readthedocs&logoColor=white)](https://nodium-docs.netlify.app/)
[![GHCR](https://img.shields.io/badge/GHCR-ghcr.io%2Fmfw--sys%2Fnodium_(amd64%20%7C%20arm64)-2496ED?style=for-the-badge&logo=docker&logoColor=white)](https://github.com/mfw-sys/nodium/pkgs/container/nodium)
[![CI](https://img.shields.io/github/actions/workflow/status/mfw-sys/nodium/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/mfw-sys/nodium/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-30B130?style=for-the-badge)](./LICENSE)

**[Read the Documentation](https://nodium-docs.netlify.app/)** · **[Quick Start](https://nodium-docs.netlify.app/guide/quick-start)** · **[REST API](https://nodium-docs.netlify.app/reference/rest-api)** · **[Report Bug](https://github.com/mfw-sys/nodium/issues)**

</div>

---

## Overview

**nodium** is an open-source, lightweight Network Monitoring System (NMS) built with **FastAPI**, **SQLite (WAL)**, and **React + TypeScript**. Designed to run comfortably on a compact VPS (2 vCPU / 2 GB RAM), it combines core infrastructure telemetry, synthetic service checks, path diagnostics, and granular role-based access control without heavy database clusters.

> Full installation guides, sensor OID examples, webhook payload specs, and troubleshooting are available in the official documentation: **[https://nodium-docs.netlify.app/](https://nodium-docs.netlify.app/)**

---

## Key Features

- **ICMP & Gateway Dependency** — Real-time ping latency, packet loss, and parent-gateway outage correlation.
- **SNMP & Reusable Custom Tables** — Auto-discover UP interfaces, monitor Hardware Health, Front Panel, VLANs, BGP/IPsec, Optical DDM, and save reusable custom OID table templates.
- **Synthetic Service Monitoring** — End-to-end **HTTP/HTTPS** (status, headers, keyword, JSON path), **TCP port**, **TLS/SSL expiry**, and **DNS** record checks.
- **Auto-MTR Path Diagnostics** — Automatic `mtr` snapshots on outage, packet loss, or latency spikes with **rDNS & Team Cymru ASN/ISP** enrichment, anti-storm concurrency limits, and copyable plain-text NOC reports.
- **NOC Visualizations** — Interactive **Topology** (with fullscreen Wallboard Mode), **Realtime Map Monitoring**, **Rack View**, **Shared & Personal Widgets**, and token-based **Public Status Pages**.
- **Alerting & Notification Center** — Custom HTTP **Webhooks** (HMAC-SHA256 signing, 3x retry, anti-flapping cooldown, Slack/Discord/WhatsApp presets), **SMTP Email**, **Telegram**, Delivery Logs, and a real-time clearable topbar **Notification Center** (`DOWN` / `RECOVERED`).
- **14-Module Granular RBAC & Security** — 4 built-in NOC roles (`Administrator`, `NOC Engineer`, `NOC Operator`, `Viewer`), role cloning, **Group-Scoped Access**, TOTP 2FA, and full Audit Logs.
- **Customizable Web Identity** — Upload custom SVG logos & favicon, and customize the site name, browser tab title, and footer text directly from Settings.

---

## Quick Start (Docker)

### Option 1: Prebuilt Image from GHCR (Recommended — Fastest)

Supports multi-arch (`linux/amd64` & `linux/arm64`, including Raspberry Pi and ARM VPS) with zero local build required. You can use the included [`docker-compose.ghcr.yml`](./docker-compose.ghcr.yml) or create a minimal `docker-compose.yml`:

```yaml
services:
  nodium:
    image: ghcr.io/mfw-sys/nodium:latest
    container_name: nodium
    restart: unless-stopped
    ports:
      - "8000:8000"
    volumes:
      - ./data:/app/data
    cap_add:
      - NET_RAW
    sysctls:
      net.ipv4.ping_group_range: "0 2147483647"
    environment:
      CORS_ORIGINS: http://localhost:8000
      COOKIE_SECURE: "false"
      TZ: UTC
```

Start the container:

```bash
docker compose up -d
```

Upgrade to the latest release anytime:

```bash
docker compose pull && docker compose up -d
```

### Option 2: Build from Source

```bash
git clone https://github.com/mfw-sys/nodium.git
cd nodium
cp .env.example .env
docker compose up -d --build
```

Verify that `mtr` is active inside the container:

```bash
docker exec nodium mtr --version
```

On first boot, open `http://localhost:8000` (or your Caddy domain), sign in with username `admin` (or `ADMIN_USERNAME` from `.env`), and complete the one-time **TOTP Authenticator** setup.

> Need reverse proxy (Nginx/Caddy), SSL, or production setup? Follow the complete [Installation Guide](https://nodium-docs.netlify.app/guide/installation) and [Quick Start](https://nodium-docs.netlify.app/guide/quick-start) on the documentation site.

---

## Documentation

Browse the complete guide at **[https://nodium-docs.netlify.app/](https://nodium-docs.netlify.app/)**:

| Topic | Documentation Link |
| :--- | :--- |
| Introduction & Architecture | [nodium-docs.netlify.app/guide/introduction](https://nodium-docs.netlify.app/guide/introduction) |
| Production Installation & Reverse Proxy | [nodium-docs.netlify.app/guide/installation](https://nodium-docs.netlify.app/guide/installation) |
| Devices & ICMP Monitoring | [nodium-docs.netlify.app/guide/devices-icmp](https://nodium-docs.netlify.app/guide/devices-icmp) |
| SNMP Sensors & Custom OID Tables | [nodium-docs.netlify.app/guide/snmp-sensors](https://nodium-docs.netlify.app/guide/snmp-sensors) |
| Synthetic Service Monitoring | [nodium-docs.netlify.app/guide/synthetic-monitoring](https://nodium-docs.netlify.app/guide/synthetic-monitoring) |
| Auto-MTR Path Diagnostics | [nodium-docs.netlify.app/guide/mtr-diagnostics](https://nodium-docs.netlify.app/guide/mtr-diagnostics) |
| Topology, Maps & Rack View | [nodium-docs.netlify.app/guide/topology-maps-racks](https://nodium-docs.netlify.app/guide/topology-maps-racks) |
| Webhooks, SMTP & Notification Center | [nodium-docs.netlify.app/guide/notifications](https://nodium-docs.netlify.app/guide/notifications) |
| Users, TOTP 2FA & 14-Module RBAC | [nodium-docs.netlify.app/guide/rbac-users](https://nodium-docs.netlify.app/guide/rbac-users) |
| Backup & Upgrade | [nodium-docs.netlify.app/guide/backup-upgrade](https://nodium-docs.netlify.app/guide/backup-upgrade) |
| REST API Reference | [nodium-docs.netlify.app/reference/rest-api](https://nodium-docs.netlify.app/reference/rest-api) |
| Troubleshooting FAQ | [nodium-docs.netlify.app/reference/troubleshooting](https://nodium-docs.netlify.app/reference/troubleshooting) |

---

## Tech Stack

- **Backend:** Python 3.12, FastAPI, SQLite (WAL mode), Asyncio, SSE, `mtr-tiny`, `dnspython`
- **Frontend:** React, TypeScript, Vite, Tailwind CSS
- **Deployment:** Docker & Docker Compose (`NET_RAW` capability for ICMP/MTR)

---

## Support the Project

If **nodium** helps your NOC, infrastructure team, or homelab, consider supporting ongoing open-source development:

- **International:** [Buy Me a Coffee](https://www.buymeacoffee.com/mauree)
- **Indonesia (QRIS / E-Wallet):** [Support via Saweria](https://saweria.co/remindo)

You can also help by starring the repository, reporting issues, or contributing!

---

## License

Released under the [MIT License](./LICENSE) — Copyright © 2026 Maulana Fachri.
