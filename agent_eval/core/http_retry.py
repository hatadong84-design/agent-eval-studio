"""Shared pure-stdlib HTTP retry helpers for transient 429/5xx responses."""

from __future__ import annotations

import email.utils
import time
import urllib.error
import urllib.request
from typing import Any, Callable

RETRYABLE_HTTP_CODES = frozenset({429, 502, 503, 504})


def parse_retry_after_sec(header_val: str | None, *, max_wait_sec: float = 30.0) -> float | None:
    """Parse HTTP `Retry-After` header (seconds or HTTP-date), clamped to `[0, max_wait_sec]`."""
    if not header_val:
        return None
    raw = str(header_val).strip()
    if not raw:
        return None
    try:
        secs = float(raw)
        return max(0.0, min(max_wait_sec, secs))
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(raw)
        delta = dt.timestamp() - time.time()
        return max(0.0, min(max_wait_sec, delta))
    except Exception:
        return None


def urlopen_with_retry(
    req_factory: Callable[[], urllib.request.Request],
    *,
    opener: Callable[..., Any] | None = None,
    timeout: float = 45.0,
    max_retries: int = 2,
    backoff_base_sec: float = 0.5,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> tuple[dict[str, str], str]:
    """Execute an HTTP request with exponential backoff on 429/502/503/504 only.

    Returns `(lowercased_headers, decoded_utf8_body)`. Non-retryable `HTTPError`
    (e.g. 3xx, 400, 401, 403, 404) is re-raised immediately.
    """
    open_fn = opener or urllib.request.urlopen
    attempts = max(1, int(max_retries) + 1)
    for attempt in range(attempts):
        req = req_factory()
        try:
            with open_fn(req, timeout=timeout) as resp:
                hdrs = {str(k).lower(): str(v) for k, v in (resp.headers.items() if resp.headers else [])}
                body = resp.read().decode("utf-8", errors="replace")
                return hdrs, body
        except urllib.error.HTTPError as exc:
            if int(exc.code) in RETRYABLE_HTTP_CODES and attempt < attempts - 1:
                ra_header = exc.headers.get("Retry-After") if exc.headers is not None else None
                ra_sec = parse_retry_after_sec(ra_header)
                wait_sec = ra_sec if ra_sec is not None else min(30.0, backoff_base_sec * (2**attempt))
                if wait_sec > 0:
                    sleep_fn(wait_sec)
                continue
            raise
    raise RuntimeError("HTTP request exhausted retry attempts without raising")
