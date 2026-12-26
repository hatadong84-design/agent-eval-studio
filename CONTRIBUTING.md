# Contributing to Agent Eval Studio

Thank you for your interest in contributing! Whether you are adding a new adapter, improving declarative assertions, fixing bugs, or sharpening docs, every contribution is welcome.

## Development Setup

Agent Eval Studio is a **pure Python** package (`PyYAML` is the only core runtime dependency; no Node.js, PostgreSQL, or Docker is required).

1. Install **Python >= 3.11** and create a virtual environment:
   ```bash
   python -m venv .venv
   # Windows PowerShell: .venv\Scripts\Activate.ps1
   # macOS / Linux: source .venv/bin/activate
   ```
2. Install editable package with dev tools:
   ```bash
   pip install -e ".[dev]"
   ```
3. Optional extras (only needed for browser E2E or Parquet analytics):
   ```bash
   pip install -e ".[browser,analytics]"
   python -m playwright install chromium
   ```
4. Optional environment variables (for live LLM / Hybrid judge runs):
   ```bash
   cp .env.example .env
   ```

## Quality Gates

Before opening a Pull Request, please verify all checks pass locally:

```bash
python -m ruff check agent_eval tests scripts
python scripts/check_hygiene.py --no-local-blocklist
python scripts/verify_claims.py
python -m pytest tests -v
```

To sanity-check packaging before a release:

```bash
python -m build
```

## Guidelines

- **TDD for bug fixes and features**: write a failing reproduction test first, confirm it fails for the right reason, then apply the minimal fix and re-run the full suite.
- **Keep changes minimal and surgical**: avoid unrelated refactoring in the same PR.
- **Zero new core runtime dependencies**: keep `dependencies` limited to `pyyaml`; optional features belong in extras or lazy imports.
- **No secrets or private URLs**: never commit `.env`, API keys, `.agent-eval/storage_state.json`, or internal company domains/paths.
- **Config documentation**: when changing `agent-eval.yaml`, `site-profile.yaml`, or assertion fields, update [`docs/CONFIG_REFERENCE.md`](./docs/CONFIG_REFERENCE.md) in the same PR.
