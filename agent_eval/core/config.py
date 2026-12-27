"""Declarative `agent-eval.yaml` loader, schema validator, and CLI merge logic.

Precedence: CLI Flags > Environment Variables > `agent-eval.yaml` > Built-in Defaults.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

import yaml

ENV_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")

VALID_ADAPTERS = {"mock", "openai_api", "generic_web", "python_callable", "http_agent", "default"}
VALID_JUDGE_MODES = {"auto", "hybrid", "llm", "rule"}
VALID_VERDICTS = {"fail", "unverified", "unsupported"}
VALID_HOOK_TYPES = {"http", "command", "python"}


class ConfigError(ValueError):
    """Raised when `agent-eval.yaml` or CLI configuration violates the v1.0 contract."""


def load_dotenv_if_present(
    dotenv_path: str | Path | None = None,
    *,
    env: dict[str, str] | None = None,
) -> Path | None:
    """Zero-dependency `.env` loader using `setdefault` so explicit env vars always win."""
    path = Path(dotenv_path) if dotenv_path is not None else (Path.cwd() / ".env")
    if not path.is_file():
        return None
    target_env = env if env is not None else os.environ
    for raw_line in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        if not key or not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            continue
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        target_env.setdefault(key, val)
    return path


def discover_default_config(cwd: Path | None = None) -> Path | None:
    """Auto-discover `./agent-eval.yaml` in the working directory."""
    candidate = (cwd or Path.cwd()) / "agent-eval.yaml"
    return candidate.resolve() if candidate.is_file() else None


def find_unresolved_env_vars(obj: Any, prefix: str = "") -> list[tuple[str, str]]:
    """Recursively locate unresolved `${ENV_VAR}` placeholders in nested config objects."""
    found: list[tuple[str, str]] = []
    if isinstance(obj, str):
        for var in ENV_VAR_RE.findall(obj):
            found.append((prefix or "<root>", var))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            found.extend(find_unresolved_env_vars(item, f"{prefix}[{idx}]"))
    elif isinstance(obj, dict):
        for k, v in obj.items():
            path = f"{prefix}.{k}" if prefix else str(k)
            found.extend(find_unresolved_env_vars(v, path))
    return found


def expand_env_vars(value: Any, *, env: dict[str, str] | None = None, strict: bool = False) -> Any:
    """Recursively expand `${VAR}` placeholders in strings, lists, and dicts."""
    environ = env if env is not None else os.environ
    if isinstance(value, str):
        missing: list[str] = []

        def _repl(match: re.Match[str]) -> str:
            var = match.group(1)
            if var in environ:
                return str(environ[var])
            missing.append(var)
            return match.group(0)

        out = ENV_VAR_RE.sub(_repl, value)
        if strict and missing:
            raise ConfigError(f"Missing required environment variable(s): {', '.join(missing)}")
        return out
    if isinstance(value, list):
        return [expand_env_vars(item, env=environ, strict=strict) for item in value]
    if isinstance(value, dict):
        return {k: expand_env_vars(v, env=environ, strict=strict) for k, v in value.items()}
    return value


def parse_fail_on(raw: str | list[str] | None) -> list[str]:
    if raw is None:
        return ["fail", "unverified"]
    items = raw.split(",") if isinstance(raw, str) else list(raw)
    tokens = [str(item or "").strip().lower() for item in items if str(item or "").strip()]
    if tokens == ["none"]:
        return []
    out: list[str] = []
    for token in tokens:
        if token == "none":
            raise ConfigError("'none' cannot be combined with other --fail-on verdicts")
        if token not in VALID_VERDICTS:
            raise ConfigError(
                f"Invalid --fail-on value {token!r}. Allowed: {', '.join(sorted(VALID_VERDICTS))}, none"
            )
        if token not in out:
            out.append(token)
    return out


def default_config() -> dict[str, Any]:
    return {
        "version": 1,
        "title": "Agent Eval Studio · Acceptance Report",
        "target": {
            "adapter": "mock",
            "base_url": "",
            "model": "",
            "preset": "",
            "storage_state": "",
            "callable": "",
            "http": None,
            "headless": True,
            "timeout_sec": 60,
            "screenshots": True,
        },
        "dataset": "",
        "judge": {
            "mode": "auto",
            "model": "",
            "api_base": "",
            "api_key_env": "JUDGE_API_KEY",
        },
        "state": {
            "allow_write": False,
            "hooks": None,
            "sentinel_targets": [],
        },
        "doctor": {
            "smoke_prompt": "ping",
        },
        "gate": {
            "fail_on": ["fail", "unverified"],
            "min_pass_lower_bound": None,
            "repeat": 1,
            "min_pass_all": None,
        },
    }


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(merged.get(k), dict):
            merged[k] = _deep_merge(merged[k], v)
        else:
            merged[k] = v
    return merged


def _resolve_relative(raw_path: str, base_dir: Path) -> str:
    txt = str(raw_path or "").strip()
    if not txt or txt.startswith("builtin:") or txt in ("nextchat", "dify", "open-webui"):
        return txt
    p = Path(txt)
    if p.is_absolute():
        return str(p)
    candidate = (base_dir / p).resolve()
    return str(candidate)


def load_config(
    config_path: str | Path | None,
    *,
    env: dict[str, str] | None = None,
) -> tuple[dict[str, Any], Path | None]:
    """Load and validate `agent-eval.yaml`. Returns `(merged_config, config_dir)`."""
    cfg = default_config()
    if not config_path:
        return cfg, None
    path = Path(config_path).expanduser().resolve()
    if not path.is_file():
        raise FileNotFoundError(f"Config file not found: {path}")
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError(f"Config root must be a mapping object: {path}")

    allowed_top = {"version", "title", "target", "dataset", "judge", "state", "doctor", "gate"}
    unknown = set(raw.keys()) - allowed_top
    if unknown:
        raise ConfigError(f"Unknown top-level config key(s): {', '.join(sorted(unknown))}")

    merged = _deep_merge(cfg, raw)
    merged = expand_env_vars(merged, env=env, strict=False)
    base_dir = path.parent

    if merged.get("version") != 1:
        raise ConfigError(f"Unsupported config version {merged.get('version')!r}; expected 1")

    target = merged["target"]
    if not isinstance(target, dict):
        raise ConfigError("config.target must be a mapping")
    adapter = str(target.get("adapter") or "mock").strip()
    if adapter not in VALID_ADAPTERS:
        raise ConfigError(f"Invalid target.adapter {adapter!r}; allowed: {', '.join(sorted(VALID_ADAPTERS))}")
    target["adapter"] = adapter
    if target.get("preset"):
        target["preset"] = _resolve_relative(str(target["preset"]), base_dir)
    if target.get("storage_state"):
        target["storage_state"] = _resolve_relative(str(target["storage_state"]), base_dir)
    if int(target.get("timeout_sec") or 0) <= 0:
        raise ConfigError("target.timeout_sec must be > 0")

    if merged.get("dataset"):
        merged["dataset"] = _resolve_relative(str(merged["dataset"]), base_dir)

    judge = merged["judge"]
    if not isinstance(judge, dict):
        raise ConfigError("config.judge must be a mapping")
    jmode = str(judge.get("mode") or "auto").strip().lower()
    if jmode not in VALID_JUDGE_MODES:
        raise ConfigError(f"Invalid judge.mode {jmode!r}; allowed: {', '.join(sorted(VALID_JUDGE_MODES))}")
    judge["mode"] = jmode

    state = merged["state"]
    if not isinstance(state, dict):
        raise ConfigError("config.state must be a mapping")
    state["allow_write"] = bool(state.get("allow_write", False))
    hooks = state.get("hooks")
    if hooks is not None:
        if not isinstance(hooks, dict):
            raise ConfigError("config.state.hooks must be a mapping")
        htype = str(hooks.get("type") or "http").strip().lower()
        if htype not in VALID_HOOK_TYPES:
            raise ConfigError(f"Invalid state.hooks.type {htype!r}; allowed: {', '.join(sorted(VALID_HOOK_TYPES))}")
        hooks["type"] = htype

    gate = merged["gate"]
    if not isinstance(gate, dict):
        raise ConfigError("config.gate must be a mapping")
    gate["fail_on"] = parse_fail_on(gate.get("fail_on"))
    lb = gate.get("min_pass_lower_bound")
    if lb is not None:
        try:
            lbf = float(lb)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"Invalid gate.min_pass_lower_bound {lb!r}: must be float in [0, 1]") from exc
        if not (0.0 <= lbf <= 1.0):
            raise ConfigError(f"gate.min_pass_lower_bound must be in [0, 1], got {lbf}")
        gate["min_pass_lower_bound"] = lbf
    rep = int(gate.get("repeat") or 1)
    if rep < 1:
        raise ConfigError(f"gate.repeat must be >= 1, got {rep}")
    gate["repeat"] = rep
    mpa = gate.get("min_pass_all")
    if mpa is not None:
        try:
            mpaf = float(mpa)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"Invalid gate.min_pass_all {mpa!r}: must be float in [0, 1]") from exc
        if not (0.0 <= mpaf <= 1.0):
            raise ConfigError(f"gate.min_pass_all must be in [0, 1], got {mpaf}")
        gate["min_pass_all"] = mpaf

    return merged, base_dir
