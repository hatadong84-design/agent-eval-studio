# Contributing to Agent Eval Studio

Thank you for your interest in contributing! Whether you are adding a new `SiteAdapter`, improving declarative assertions, fixing bugs, or enhancing documentation, every contribution is welcome.

## Development Setup

1. Install **Node.js >= 20** and **Python >= 3.10**.
   - **Zero-DB Runner CLI (`runner eval` / `calibrate` / `reliability` / `multiturn` / `probe`) & Python unit tests require NO PostgreSQL or Docker.**
   - Install **PostgreSQL >= 15** (or run `docker compose up postgres`) only when developing the full-stack Web Control Plane (`npm run dev`).
2. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
3. Install dependencies:
   ```bash
   npm ci
   pip install -r runner/requirements.txt
   python -m playwright install chromium
   ```
4. Initialize schema and seed the 8 built-in Demo cases (idempotent):
   ```bash
   node scripts/seed-demo.mjs --with-init
   ```
5. Start development servers:
   ```bash
   npm run dev
   ```

## Quality Gates

Before opening a Pull Request, please make sure all checks pass locally:

```bash
npm run check:hygiene
npm run type:check
npm test
python -m pytest runner/tests -q
```

## Guidelines

- **Keep changes minimal and focused**: avoid unrelated refactoring in the same PR.
- **No secrets or internal URLs**: never commit `.env`, API keys, private collaboration links, or internal domain names.
- **TDD for bug fixes & new features**: include a failing test before the fix when modifying core logic (`runner/core/`, `shared/`, or `server/modules/test-bench/`).
- **Adapter contributions**: extend `SiteAdapter` in `runner/adapters/base.py` or provide a YAML selector profile under `runner/adapters/presets/`.
