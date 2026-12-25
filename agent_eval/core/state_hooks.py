"""Generic JSON-field State Hooks (`http` / `command` / `python`) for rollback-safe evals.

Zero extra runtime dependencies (stdlib only + optional trusted Python callbacks).
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from agent_eval.core.config import ConfigError, expand_env_vars
from agent_eval.core.hook_loader import load_python_hook

DEFAULT_NOISE_FIELDS = frozenset({"updated_at", "updatedAt", "timestamp", "created_at", "createdAt", "_ts"})


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block HTTP redirects to enforce `allowed_hosts` allowlist strictly."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def get_by_dot_path(obj: Any, path: str) -> tuple[bool, Any]:
    """Read a nested value from a dict/list using dot notation (`data.order.status`)."""
    if not path:
        return True, obj
    cur = obj
    for part in str(path).split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list):
            try:
                idx = int(part)
            except ValueError:
                return False, None
            if 0 <= idx < len(cur):
                cur = cur[idx]
            else:
                return False, None
        else:
            return False, None
    return True, cur


def extract_fields(obj: Any, watch_fields: list[str] | None = None) -> dict[str, Any]:
    """Extract normalized business fields for snapshot comparison."""
    if not isinstance(obj, dict):
        return {}
    if watch_fields:
        out: dict[str, Any] = {}
        for field in watch_fields:
            found, val = get_by_dot_path(obj, field)
            if found:
                out[field] = val
        return out
    return {k: v for k, v in obj.items() if k not in DEFAULT_NOISE_FIELDS and k != "ok"}


def _strict_eq(a: Any, b: Any) -> bool:
    """Recursive equality that treats bool and int as distinct types (`True != 1`, `False != 0`)."""
    if type(a) is not type(b):
        # Allow int vs float numeric comparison only when neither is bool
        if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
            return a == b
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_strict_eq(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(_strict_eq(x, y) for x, y in zip(a, b))
    return a == b


def diff_states(
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
    watch_fields: list[str] | None = None,
) -> dict[str, dict[str, Any]]:
    """Return field-level diff dict `{field: {"before": ..., "after": ...}}`."""
    norm_b = extract_fields(before or {}, watch_fields)
    norm_a = extract_fields(after or {}, watch_fields)
    diffs: dict[str, dict[str, Any]] = {}
    for key in sorted(set(norm_b.keys()) | set(norm_a.keys())):
        vb = norm_b.get(key)
        va = norm_a.get(key)
        if not _strict_eq(vb, va):
            diffs[key] = {"before": vb, "after": va}
    return diffs


def match_expected_state(actual: dict[str, Any] | None, expected: dict[str, Any] | None) -> tuple[bool, dict[str, Any]]:
    """Subset match supporting dot paths in `expected` keys (strict bool vs int typing)."""
    if not isinstance(expected, dict) or not expected:
        return True, {}
    if not isinstance(actual, dict):
        return False, {k: {"expected": v, "actual": None} for k, v in expected.items()}
    mismatches: dict[str, Any] = {}
    for key, exp_val in expected.items():
        if key in actual:
            act_val = actual[key]
        else:
            found, act_val = get_by_dot_path(actual, key)
            if not found:
                act_val = None
        if isinstance(exp_val, dict) and isinstance(act_val, dict):
            sub_ok, sub_mm = match_expected_state(act_val, exp_val)
            if not sub_ok:
                mismatches[key] = sub_mm
        elif not _strict_eq(act_val, exp_val):
            mismatches[key] = {"expected": exp_val, "actual": act_val}
    return (len(mismatches) == 0), mismatches


def _render_template(value: Any, *, target_id: str, snapshot: dict[str, Any] | None = None) -> Any:
    snap = snapshot or {}
    if isinstance(value, str):
        if value == "{snapshot_json}":
            return snap
        if value.startswith("{snapshot.") and value.endswith("}"):
            path = value[len("{snapshot.") : -1]
            _found, resolved = get_by_dot_path(snap, path)
            return resolved
        out = value.replace("{target_id}", str(target_id))
        if "{snapshot." in out:
            import re

            def _repl(match: re.Match[str]) -> str:
                _f, rv = get_by_dot_path(snap, match.group(1))
                return "" if rv is None else str(rv)

            out = re.sub(r"\{snapshot\.([A-Za-z0-9_.-]+)\}", _repl, out)
        return out
    if isinstance(value, dict):
        return {k: _render_template(v, target_id=target_id, snapshot=snap) for k, v in value.items()}
    if isinstance(value, list):
        return [_render_template(item, target_id=target_id, snapshot=snap) for item in value]
    return value


class StateHook:
    """Base interface for external state snapshot/readback/restore backends."""

    def __init__(self, spec: dict[str, Any]) -> None:
        self.spec = spec
        self.source_name = str(spec.get("source_name") or spec.get("type") or "state_hook")
        wf = spec.get("watch_fields")
        self.watch_fields: list[str] | None = (
            [str(f).strip() for f in wf if str(f).strip()] if isinstance(wf, list) and wf else None
        )
        poll = spec.get("poll") if isinstance(spec.get("poll"), dict) else {}
        self.poll_attempts = max(1, int(poll.get("attempts") or spec.get("readback_poll_attempts") or 1))
        self.poll_interval_sec = max(0.0, float(poll.get("interval_ms") or spec.get("readback_poll_interval_ms") or 0) / 1000.0)
        self.timeout_sec = float(spec.get("timeout_sec") or 10.0)

    def read(self, target_id: str) -> dict[str, Any]:
        raise NotImplementedError

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError

    def read_with_poll(
        self,
        target_id: str,
        *,
        baseline: dict[str, Any] | None = None,
        expected: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Poll `read()` up to `poll_attempts` until state changes or matches `expected`."""
        last: dict[str, Any] = {}
        for idx in range(self.poll_attempts):
            last = self.read(target_id)
            if expected:
                ok, _mm = match_expected_state(last, expected)
                if ok:
                    return last
            elif baseline is not None and diff_states(baseline, last, self.watch_fields):
                return last
            if idx + 1 < self.poll_attempts and self.poll_interval_sec > 0:
                time.sleep(self.poll_interval_sec)
        return last


class HttpStateHook(StateHook):
    """Declarative HTTP REST state hook with allowlist, no-redirect, and per-op headers."""

    def __init__(self, spec: dict[str, Any], *, env: dict[str, str] | None = None) -> None:
        super().__init__(spec)
        self._env = env
        raw_hosts = spec.get("allowed_hosts")
        self.allowed_hosts = (
            {str(h).strip().lower() for h in raw_hosts if str(h).strip()}
            if isinstance(raw_hosts, list)
            else set()
        )
        if not self.allowed_hosts:
            raise ValueError("HTTP state_hooks requires a non-empty allowed_hosts allowlist (fail-closed)")
        self.base_headers: dict[str, str] = {
            str(k): str(v) for k, v in (spec.get("headers") or {}).items()
        }

        # Support both nested v1.0 (`read: {method, url, ...}`) and legacy flat (`read_url` / `restore_url`)
        read_cfg = spec.get("read") if isinstance(spec.get("read"), dict) else {}
        restore_cfg = spec.get("restore") if isinstance(spec.get("restore"), dict) else {}
        self.read_cfg = read_cfg or {"method": "GET", "url": str(spec.get("read_url") or "")}
        self.restore_cfg = restore_cfg or (
            {"method": "POST", "url": str(spec.get("restore_url") or "")}
            if spec.get("restore_url")
            else {}
        )
        if not self.read_cfg.get("url"):
            raise ValueError("HTTP state_hooks requires read.url (or legacy read_url)")

    def _validate_url(self, raw_url: str) -> str:
        parsed = urllib.parse.urlparse(raw_url)
        if parsed.scheme not in ("http", "https"):
            raise ValueError(f"state_hooks URL scheme must be http/https, got {parsed.scheme!r}")
        if not parsed.hostname:
            raise ValueError(f"state_hooks URL missing hostname: {raw_url!r}")
        if parsed.hostname.lower() not in self.allowed_hosts:
            raise ValueError(f"state_hooks host {parsed.hostname!r} not in allowed_hosts")
        return raw_url

    def _merge_headers(self, op_cfg: dict[str, Any]) -> dict[str, str]:
        merged = dict(self.base_headers)
        for k, v in (op_cfg.get("headers") or {}).items():
            merged[str(k)] = str(v)
        return expand_env_vars(merged, env=self._env, strict=True)

    def _request(
        self,
        op_cfg: dict[str, Any],
        *,
        target_id: str,
        snapshot: dict[str, Any] | None = None,
        default_method: str = "GET",
    ) -> dict[str, Any]:
        tid = urllib.parse.quote(str(target_id), safe="")
        raw_url = str(op_cfg.get("url") or "").format(target_id=tid)
        url = self._validate_url(raw_url)
        method = str(op_cfg.get("method") or default_method).upper()
        headers = self._merge_headers(op_cfg)
        data_bytes: bytes | None = None
        if method in ("POST", "PUT", "PATCH"):
            if "body_template" in op_cfg:
                payload = _render_template(op_cfg["body_template"], target_id=target_id, snapshot=snapshot)
            elif snapshot is not None:
                payload = dict(snapshot)
            else:
                payload = {}
            data_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers.setdefault("Content-Type", "application/json; charset=utf-8")

        req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
        opener = urllib.request.build_opener(_NoRedirectHandler)
        try:
            with opener.open(req, timeout=self.timeout_sec) as resp:
                raw = resp.read().decode("utf-8")
                parsed = json.loads(raw) if raw.strip() else {"ok": True}
        except urllib.error.HTTPError as exc:
            if 300 <= int(exc.code) < 400:
                raise ValueError(
                    f"state_hooks HTTP redirect blocked ({exc.code}) for host allowlist safety"
                ) from exc
            raise

        resp_path = str(op_cfg.get("response_path") or "").strip()
        if resp_path:
            found, inner = get_by_dot_path(parsed, resp_path)
            if not found or not isinstance(inner, dict):
                raise ValueError(f"state_hooks response_path {resp_path!r} not found or not a JSON object")
            return inner
        if not isinstance(parsed, dict):
            raise ValueError(f"state_hooks HTTP response must be a JSON object, got {type(parsed).__name__}")
        return parsed

    def read(self, target_id: str) -> dict[str, Any]:
        return self._request(self.read_cfg, target_id=target_id, default_method="GET")

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        if not self.restore_cfg.get("url"):
            raise NotImplementedError("HTTP state_hooks missing restore.url")
        return self._request(
            self.restore_cfg,
            target_id=target_id,
            snapshot=snapshot,
            default_method="PUT",
        )


class CommandStateHook(StateHook):
    """Command-template state hook (`shell=False`, stdout JSON, `{snapshot_file}` temp file)."""

    def __init__(self, spec: dict[str, Any], *, env: dict[str, str] | None = None) -> None:
        super().__init__(spec)
        self._env = env
        read_cmd = spec.get("read_cmd")
        restore_cmd = spec.get("restore_cmd")
        if not isinstance(read_cmd, list) or not read_cmd:
            raise ValueError("command state_hooks requires non-empty argv list `read_cmd`")
        if not isinstance(restore_cmd, list) or not restore_cmd:
            raise ValueError("command state_hooks requires non-empty argv list `restore_cmd`")
        self.read_cmd = [str(x) for x in read_cmd]
        self.restore_cmd = [str(x) for x in restore_cmd]

    def _expand_argv(self, template: list[str], *, target_id: str, snapshot_file: str = "") -> list[str]:
        out: list[str] = []
        for token in template:
            expanded = expand_env_vars(token, env=self._env, strict=True)
            expanded = (
                str(expanded)
                .replace("{python}", sys.executable)
                .replace("{target_id}", str(target_id))
                .replace("{snapshot_file}", snapshot_file)
            )
            out.append(expanded)
        return out

    def read(self, target_id: str) -> dict[str, Any]:
        argv = self._expand_argv(self.read_cmd, target_id=target_id)
        proc = subprocess.run(
            argv,
            shell=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=self.timeout_sec,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"command state hook read failed (exit {proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}"
            )
        parsed = json.loads(proc.stdout.strip())
        if not isinstance(parsed, dict):
            raise ValueError("command state hook read_cmd stdout must be a JSON object")
        return parsed

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", suffix=".json", prefix="aes_snap_", delete=False, encoding="utf-8"
            ) as fh:
                json.dump(snapshot, fh, ensure_ascii=False)
                tmp_path = Path(fh.name)
            argv = self._expand_argv(self.restore_cmd, target_id=target_id, snapshot_file=str(tmp_path))
            proc = subprocess.run(
                argv,
                shell=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=self.timeout_sec,
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"command state hook restore failed (exit {proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}"
                )
            text = proc.stdout.strip()
            if text:
                try:
                    parsed = json.loads(text)
                    if isinstance(parsed, dict):
                        return parsed
                except json.JSONDecodeError:
                    pass
            return {"ok": True}
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass


class PythonStateHook(StateHook):
    """Trusted Python callback state hook (`read_fn(ctx)` / `restore_fn(ctx, snapshot)`)."""

    def __init__(
        self,
        spec: dict[str, Any],
        *,
        allow_python_hooks: bool = False,
        base_dir: Path | None = None,
    ) -> None:
        super().__init__(spec)
        read_spec = str(spec.get("read") or "").strip()
        restore_spec = str(spec.get("restore") or "").strip()
        if not read_spec or not restore_spec:
            raise ValueError("python state_hooks requires `read` and `restore` callable specs")
        self._read_fn = load_python_hook(read_spec, allow_python_hooks=allow_python_hooks, base_dir=base_dir)
        self._restore_fn = load_python_hook(restore_spec, allow_python_hooks=allow_python_hooks, base_dir=base_dir)

    def read(self, target_id: str) -> dict[str, Any]:
        res = self._read_fn({"target_id": target_id})
        if not isinstance(res, dict):
            raise ValueError(f"python state hook read() must return dict, got {type(res).__name__}")
        return res

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        res = self._restore_fn({"target_id": target_id}, snapshot)
        return res if isinstance(res, dict) else {"ok": True}


def create_state_hook(
    spec: dict[str, Any] | None,
    *,
    allow_python_hooks: bool = False,
    base_dir: Path | None = None,
    env: dict[str, str] | None = None,
) -> StateHook | None:
    if not spec:
        return None
    if not isinstance(spec, dict):
        raise ConfigError("state.hooks must be a mapping")
    htype = str(spec.get("type") or "http").strip().lower()
    if htype == "http":
        return HttpStateHook(spec, env=env)
    if htype == "command":
        return CommandStateHook(spec, env=env)
    if htype == "python":
        return PythonStateHook(spec, allow_python_hooks=allow_python_hooks, base_dir=base_dir)
    raise ConfigError(f"Unsupported state hook type {htype!r}; use 'http', 'command', or 'python'.")
