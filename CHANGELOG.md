# Changelog

All notable changes to **nodium** are documented in this file.

## [Unreleased]

### Security
- Removed tracked `backend/vapid_keys.json` and added `vapid_keys.json` / `.notif_secret.key` / `*.key` to `.gitignore` and `.dockerignore`.
- Removed hardcoded public IP from `Caddyfile` and `docker-compose.yml` in favor of `SITE_ADDRESS` and `CORS_ORIGINS` environment variables.
- Masked Telegram `bot_token` in `GET`/`PUT /api/settings/telegram` responses while preserving existing stored tokens when left blank.
- Masked sensitive HTTP headers (`Authorization`, `X-API-Key`, `Cookie`, etc.) in `GET /api/monitors` and `GET /api/monitors/{id}` responses while preserving masked values on update.
- Hardened SVG sanitizer (`backend/branding.py`) against `<animate>`, `<set>`, `<use>`, and `data:image/svg+xml` URIs.
- Added IP-wide rate-limit bucket on auth endpoints alongside per-`(ip, username)` and per-`username` limits.
- Guaranteed first-install `admin` user is always assigned the `Administrator` role (`["*"]`) without lockout.

### Changed
- Renamed Docker Compose services/containers from `pinger` / `pinger-caddy` to `nodium` / `nodium-caddy`.
- Added automatic backwards-compatible database path resolution in `backend/db.py` (defaults to `nodium.db` on fresh installs, seamlessly reuses existing `pinger.db` on upgrades).
- Added `HEALTHCHECK` to `Dockerfile` and synchronized `.env.example`, `LICENSE`, and `README.md`.
- Added `SECURITY.md`, `CONTRIBUTING.md`, GitHub Issue Templates, and GitHub Actions CI/GHCR workflows.
