# Legacy Fullstack Console Archive (`v0.8.1`)

Starting in `v1.0`, **Agent Eval Studio** pivots to a **pure Python, CLI-first** evaluation runner with a single core runtime dependency (`PyYAML`).

The previous fullstack architecture (**NestJS + PostgreSQL 16 + React 19 + Docker Compose**) is preserved intact for reference and historical inspection at:

- Branch: `archive/fullstack-v0.8.1`
- Release tag: `v0.8.1`

## Module Disposition Table

| Legacy Module (`v0.8.1`) | Disposition in `v1.0` | Rationale |
| :--- | :--- | :--- |
| `agent_eval/core/quick_eval.py` & `agent_eval/adapters/*` | **Kept & elevated** | Unified into CLI-first Python engine (`agent-eval eval`) |
| Write-safety guard & readback restore | **Generalized (Core wedge)** | Upgraded from `level: int` demo to arbitrary JSON dot-path `state_hooks` (`http` / `command` / `python`) + `--allow-write` gate + `unverified` verdict |
| `agent_eval/core/calibration.py` & 36-case benchmark artifacts | **Kept & archived** | Methodology and raw JSONs remain in `docs/` (`docs/BENCHMARK.md` + `docs/*.json`); CI/Pages gates ported to pure Python |
| `server/` (NestJS control plane, 23 PG tables) | **Archived** | Heavyweight infra blocked cold-start adoption; batch state & diffing handled by local JSON/SQLite + `agent-eval diff` |
| `client/` (React 19 console) | **Archived** | Self-contained zero-CDN offline HTML reports + `agent-eval diff` cover the primary single-developer and CI workflows |
| `server/modules/demo-agent/` (`/demo-agent` IoT dimming) | **Replaced** | Replaced by bundled, zero-dependency, isolated `agent_eval/sandbox/` (Order/Refund Web Agent) + `examples/ops-iot-pack/` |
| `scripts/*.mjs` (Node CI/Pages gates) | **Ported to Python** | Replaced by `scripts/check_hygiene.py`, `scripts/verify_calibration_gate.py`, and `scripts/verify_claims.py` (parity-verified before removal) |
| Multi-model leaderboard UI & case generation UI | **Dropped** | Outside v1.0 core thesis: *"verifiable verdicts & rollback-safe acceptance for black-box agents that mutate state"* |
| `Dockerfile` / `docker-compose.yml` | **Removed** | Pure Python `pip install agent-eval-studio` eliminates container setup for local evaluation |
