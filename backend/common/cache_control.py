"""HTTP Cache-Control parsing for EdgeFlow CDN."""

from dataclasses import dataclass


@dataclass(frozen=True)
class CachePolicy:
    """Normalized caching policy derived from an Origin Cache-Control header."""

    is_cacheable: bool
    must_revalidate: bool
    ttl_seconds: int
    stale_while_revalidate: int
    stale_if_error: int
    raw_header: str


def _parse_non_negative_int(value: str) -> int | None:
    try:
        parsed = int(value.strip().strip('"'))
        return parsed if parsed >= 0 else None
    except ValueError:
        return None


def parse_cache_control(
    header: str | None,
    default_ttl: int = 60,
    default_stale_if_error: int = 300,
) -> CachePolicy:
    """Parse an HTTP Cache-Control header into a CachePolicy.

    Supports:
    - no-store / private: marks response uncacheable at shared edge servers
    - no-cache: allows storing the response, but forces origin revalidation before serving
    - s-maxage=<sec> / max-age=<sec>: sets freshness lifetime (s-maxage takes precedence)
    - stale-while-revalidate=<sec>: allows serving stale while refreshing in background
    - stale-if-error=<sec>: allows serving stale if origin is unreachable or returns 5xx
    """
    raw = (header or "").strip()
    if not raw:
        return CachePolicy(
            is_cacheable=True,
            must_revalidate=False,
            ttl_seconds=default_ttl,
            stale_while_revalidate=0,
            stale_if_error=default_stale_if_error,
            raw_header="",
        )

    directives: dict[str, str | None] = {}
    for part in raw.split(","):
        token = part.strip()
        if not token:
            continue
        if "=" in token:
            name, val = token.split("=", 1)
            directives[name.strip().lower()] = val.strip()
        else:
            directives[token.lower()] = None

    no_store = "no-store" in directives
    is_private = "private" in directives
    must_revalidate = "no-cache" in directives

    ttl = default_ttl
    if "max-age" in directives and directives["max-age"] is not None:
        parsed = _parse_non_negative_int(directives["max-age"])
        if parsed is not None:
            ttl = parsed
    if "s-maxage" in directives and directives["s-maxage"] is not None:
        parsed = _parse_non_negative_int(directives["s-maxage"])
        if parsed is not None:
            ttl = parsed

    swr = 0
    if (
        "stale-while-revalidate" in directives
        and directives["stale-while-revalidate"] is not None
    ):
        parsed = _parse_non_negative_int(directives["stale-while-revalidate"])
        if parsed is not None:
            swr = parsed

    sie = default_stale_if_error
    if "stale-if-error" in directives and directives["stale-if-error"] is not None:
        parsed = _parse_non_negative_int(directives["stale-if-error"])
        if parsed is not None:
            sie = parsed

    return CachePolicy(
        is_cacheable=not (no_store or is_private),
        must_revalidate=must_revalidate,
        ttl_seconds=ttl,
        stale_while_revalidate=swr,
        stale_if_error=sie,
        raw_header=raw,
    )
