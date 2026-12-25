"""Safe dynamic loader for trusted local Python hooks (`module:func` or `./file.py:func`)."""

from __future__ import annotations

import importlib
import importlib.util
from pathlib import Path
from typing import Any, Callable

from agent_eval.core.messages import PYTHON_HOOKS_REFUSED


class PythonHookDisallowedError(PermissionError):
    """Raised when a Python hook is configured without explicit `--allow-python-hooks`."""


def load_python_hook(
    spec: str,
    *,
    allow_python_hooks: bool = False,
    base_dir: Path | None = None,
) -> Callable[..., Any]:
    """Load a callable referenced by `pkg.mod:func` or `path/to/hook.py:func`.

    Refuses to import/execute user Python code unless `allow_python_hooks=True`.
    """
    if not allow_python_hooks:
        raise PythonHookDisallowedError(PYTHON_HOOKS_REFUSED)

    raw = str(spec or "").strip()
    if not raw or ":" not in raw:
        raise ValueError(
            f"Invalid Python hook spec {spec!r}. Expected 'module.path:func' or './file.py:func'."
        )
    target, func_name = raw.rsplit(":", 1)
    target = target.strip()
    func_name = func_name.strip()
    if not target or not func_name:
        raise ValueError(
            f"Invalid Python hook spec {spec!r}. Both module/file and function name are required."
        )

    is_file = target.endswith(".py") or "/" in target or "\\" in target
    if is_file:
        path = Path(target)
        if not path.is_absolute() and base_dir is not None:
            path = (base_dir / path).resolve()
        else:
            path = path.resolve()
        if not path.is_file():
            raise FileNotFoundError(f"Python hook file not found: {path}")
        mod_name = f"_aes_user_hook_{abs(hash(str(path)))}"
        mod_spec = importlib.util.spec_from_file_location(mod_name, path)
        if mod_spec is None or mod_spec.loader is None:
            raise ImportError(f"Unable to load Python hook module from {path}")
        module = importlib.util.module_from_spec(mod_spec)
        mod_spec.loader.exec_module(module)
    else:
        module = importlib.import_module(target)

    fn = getattr(module, func_name, None)
    if not callable(fn):
        raise AttributeError(f"Hook target {func_name!r} in {target!r} is missing or not callable")
    return fn
