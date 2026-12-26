# Contributing to nodium

Thank you for your interest in contributing to **nodium**!

## Development Setup

### Prerequisites
- Python 3.12+
- Node.js 20+ & npm
- Optional: Docker & Docker Compose (for full ICMP/MTR testing)

### Backend
```bash
cd backend
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows:     .venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8080
```

### Frontend
```bash
cd frontend
npm ci
npm run dev
```

## Verification Before Submitting a PR

1. **Backend syntax check:**
   ```bash
   python -m py_compile backend/*.py
   ```
2. **Frontend typecheck & production build:**
   ```bash
   cd frontend
   npx tsc --noEmit
   npm run build
   ```
3. **No secrets or local databases:**
   - Never commit `.env`, `*.db`, `vapid_keys.json`, `*.key`, or real infrastructure IPs/tokens.

## Pull Request Guidelines

- Keep PRs focused on a single feature or bugfix.
- Follow existing code style and RBAC / group-scoping conventions.
- Update documentation or `.env.example` when introducing new configuration options.
