"""Reusable Edge Server app factory for EdgeFlow CDN.

Features implemented per edge PoP:
- Persistent SQLite cache index (survives edge restarts)
- Full Cache-Control directive handling (max-age, s-maxage, no-store, no-cache, private, stale-if-error)
- Conditional revalidation with Origin (If-None-Match / If-Modified-Since -> 304)
- Client conditional requests (304 Not Modified), HEAD, and byte Range responses
- Singleflight request coalescing per cache key (prevents cache stampedes against Origin)
- Bounded storage with LRU eviction (by max bytes and max item count)
- Atomic cache file writes (temp file + os.replace)
- Stale-if-error fallback when Origin is unreachable or returns 5xx
- Negative caching for 404 responses to shield Origin from missing-file floods
"""

import asyncio
import os
import re
import time
import uuid
from collections import defaultdict
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel

from backend.common.cache_control import parse_cache_control
from backend.common.db import EdgeCacheDB
from backend.common.security import resolve_safe_path, verify_admin_key
from backend.edge.config import EdgeSettings

RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


class EdgePurgePayload(BaseModel):
    file_path: str | None = None
    prefix: str | None = None
    purge_all: bool = False


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match or not etag:
        return False
    candidates = [item.strip() for item in if_none_match.split(",")]
    return "*" in candidates or etag in candidates or etag.strip('"') in [
        c.strip('"') for c in candidates
    ]


def _not_modified_since(if_modified_since: str | None, last_modified: str) -> bool:
    if not if_modified_since or not last_modified:
        return False
    try:
        client_dt = parsedate_to_datetime(if_modified_since)
        origin_dt = parsedate_to_datetime(last_modified)
        return int(origin_dt.timestamp()) <= int(client_dt.timestamp())
    except (TypeError, ValueError):
        return False


def _remove_cached_file(objects_root: Path, rel_path: str) -> None:
    try:
        target = resolve_safe_path(objects_root, rel_path, require_exists=False)
        if target.is_file():
            target.unlink()
    except HTTPException:
        pass


def _evict_if_needed(
    db: EdgeCacheDB,
    objects_root: Path,
    incoming_bytes: int,
    max_bytes: int,
    max_items: int,
    exclude_path: str,
    metrics: dict[str, int],
) -> None:
    """Evict least-recently-used entries until adding `incoming_bytes` fits limits."""
    total_bytes, total_count = db.total_bytes_and_count()
    existing = db.get_entry(exclude_path)
    effective_bytes = total_bytes - (existing["size_bytes"] if existing else 0)
    effective_count = total_count - (1 if existing else 0)

    if effective_bytes + incoming_bytes <= max_bytes and effective_count + 1 <= max_items:
        return

    for candidate in db.list_lru_candidates(exclude_path=exclude_path):
        if effective_bytes + incoming_bytes <= max_bytes and effective_count + 1 <= max_items:
            break
        victim_path = candidate["file_path"]
        if db.delete_entry(victim_path):
            _remove_cached_file(objects_root, victim_path)
            effective_bytes -= int(candidate["size_bytes"])
            effective_count -= 1
            metrics["evictions"] += 1


def _build_client_response(
    *,
    request: Request,
    cache_file: Path,
    entry: dict[str, Any],
    cache_status: str,
    edge_id: str,
    region: str,
    now: float,
    extra_headers: dict[str, str] | None = None,
) -> Response:
    age = max(0, int(now - float(entry["cached_at"])))
    headers: dict[str, str] = {
        "X-Cache": cache_status,
        "X-Edge-Server": edge_id,
        "X-Edge-Region": region,
        "ETag": entry["etag"],
        "Cache-Control": entry["cache_control"],
        "Age": str(age),
        "Accept-Ranges": "bytes",
    }
    if entry["last_modified"]:
        headers["Last-Modified"] = entry["last_modified"]
    if extra_headers:
        headers.update(extra_headers)

    if _etag_matches(request.headers.get("if-none-match"), entry["etag"]) or (
        not request.headers.get("if-none-match")
        and _not_modified_since(
            request.headers.get("if-modified-since"), entry["last_modified"]
        )
    ):
        return Response(status_code=304, headers=headers)

    file_size = cache_file.stat().st_size
    if request.method == "HEAD":
        headers["Content-Length"] = str(file_size)
        headers["Content-Type"] = entry["content_type"]
        return Response(status_code=200, headers=headers)

    range_header = request.headers.get("range")
    if range_header and file_size > 0:
        match = RANGE_RE.match(range_header.strip())
        if not match:
            raise HTTPException(status_code=416, detail="Invalid Range header")
        start_s, end_s = match.groups()
        if not start_s and not end_s:
            raise HTTPException(status_code=416, detail="Invalid Range header")
        if start_s:
            start = int(start_s)
            end = int(end_s) if end_s else file_size - 1
        else:
            start = max(0, file_size - int(end_s))
            end = file_size - 1
        if start >= file_size or end < start:
            raise HTTPException(
                status_code=416,
                detail="Requested range not satisfiable",
                headers={"Content-Range": f"bytes */{file_size}"},
            )
        end = min(end, file_size - 1)
        length = end - start + 1

        def _iter_range():
            with cache_file.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(65536, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk

        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        headers["Content-Length"] = str(length)
        return StreamingResponse(
            _iter_range(),
            status_code=206,
            media_type=entry["content_type"],
            headers=headers,
        )

    return FileResponse(
        path=cache_file,
        media_type=entry["content_type"],
        headers=headers,
    )


def create_edge_app(
    settings: EdgeSettings | None = None,
    *,
    origin_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    """Create a configured Edge Server FastAPI instance."""
    cfg = settings or EdgeSettings()
    storage_dir = cfg.resolved_storage_dir()
    objects_root = storage_dir / "objects"
    objects_root.mkdir(parents=True, exist_ok=True)
    db = EdgeCacheDB(cfg.resolved_db_path())

    app = FastAPI(
        title=f"EdgeFlow {cfg.edge_id}",
        description=f"Edge PoP ({cfg.region}) with persistent SQLite index, LRU, and singleflight",
        version="2.0.0",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "X-Cache",
            "X-Edge-Server",
            "X-Edge-Region",
            "ETag",
            "Cache-Control",
            "Age",
            "Warning",
        ],
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.objects_root = objects_root
    app.state.key_locks = defaultdict(asyncio.Lock)
    app.state.metrics = {
        "hits": 0,
        "misses": 0,
        "revalidations": 0,
        "stale_served": 0,
        "coalesced_hits": 0,
        "bypasses": 0,
        "negative_hits": 0,
        "evictions": 0,
        "origin_errors": 0,
    }

    shared_origin_client: httpx.AsyncClient | None = None

    def _get_origin_client() -> tuple[httpx.AsyncClient, bool]:
        nonlocal shared_origin_client
        if origin_transport is not None:
            return (
                httpx.AsyncClient(
                    timeout=cfg.origin_timeout_seconds,
                    transport=origin_transport,
                    verify=False,
                ),
                True,
            )
        if shared_origin_client is None or shared_origin_client.is_closed:
            shared_origin_client = httpx.AsyncClient(
                timeout=cfg.origin_timeout_seconds,
                verify=False,
                limits=httpx.Limits(max_connections=64, max_keepalive_connections=20),
            )
        return shared_origin_client, False

    @app.get("/")
    async def root() -> dict[str, Any]:
        return {
            "service": cfg.edge_id,
            "region": cfg.region,
            "status": "running",
            "version": "2.0.0",
        }

    @app.get("/health")
    async def health() -> dict[str, Any]:
        total_bytes, total_items = db.total_bytes_and_count()
        return {
            "service": cfg.edge_id,
            "region": cfg.region,
            "status": "healthy",
            "storage_available": objects_root.is_dir(),
            "cache_bytes": total_bytes,
            "max_cache_bytes": cfg.max_cache_bytes,
            "cached_items": total_items,
            "max_cache_items": cfg.max_cache_items,
            "metrics": dict(app.state.metrics),
        }

    @app.get("/api/edge/cache")
    async def inspect_cache() -> dict[str, Any]:
        total_bytes, total_items = db.total_bytes_and_count()
        now = time.time()
        entries = []
        for row in db.list_entries():
            entries.append(
                {
                    **row,
                    "is_fresh": (not row["must_revalidate"]) and (now < row["expires_at"]),
                    "ttl_remaining_sec": max(0.0, round(row["expires_at"] - now, 1)),
                }
            )
        return {
            "edge_id": cfg.edge_id,
            "region": cfg.region,
            "cache_bytes": total_bytes,
            "max_cache_bytes": cfg.max_cache_bytes,
            "cached_items": total_items,
            "max_cache_items": cfg.max_cache_items,
            "metrics": dict(app.state.metrics),
            "entries": entries,
        }

    @app.get("/api/edge/db")
    async def inspect_edge_db() -> dict[str, Any]:
        return {"service": cfg.edge_id, "region": cfg.region, **db.inspect_tables()}

    @app.post("/api/edge/db/checkpoint")
    async def checkpoint_edge_db() -> dict[str, Any]:
        db.checkpoint()
        return {
            "service": cfg.edge_id,
            "status": "checkpointed",
            **db.inspect_tables(),
        }

    @app.api_route("/files/{file_path:path}", methods=["GET", "HEAD"])
    async def get_file(file_path: str, request: Request) -> Response:
        cache_file = resolve_safe_path(
            objects_root,
            file_path,
            require_exists=False,
            forbidden_detail="Access outside edge storage is forbidden",
        )
        rel_path = cache_file.relative_to(objects_root.resolve()).as_posix()
        now = time.time()

        # Fast path: fresh cached entry without acquiring per-key lock
        entry = db.get_entry(rel_path)
        if entry is not None and not entry["must_revalidate"] and now < entry["expires_at"]:
            if entry["is_negative"]:
                db.touch_entry(rel_path, now)
                app.state.metrics["negative_hits"] += 1
                raise HTTPException(
                    status_code=404,
                    detail="File not found (cached negative response)",
                    headers={
                        "X-Cache": "NEGATIVE-HIT",
                        "X-Edge-Server": cfg.edge_id,
                        "X-Edge-Region": cfg.region,
                    },
                )
            if cache_file.is_file():
                db.touch_entry(rel_path, now)
                app.state.metrics["hits"] += 1
                return _build_client_response(
                    request=request,
                    cache_file=cache_file,
                    entry=entry,
                    cache_status="HIT",
                    edge_id=cfg.edge_id,
                    region=cfg.region,
                    now=now,
                )

        # Singleflight per-key lock prevents cache stampedes against Origin
        lock: asyncio.Lock = app.state.key_locks[rel_path]
        was_waiting = lock.locked()
        async with lock:
            now = time.time()
            entry = db.get_entry(rel_path)
            if entry is not None and not entry["must_revalidate"] and now < entry["expires_at"]:
                if entry["is_negative"]:
                    db.touch_entry(rel_path, now)
                    app.state.metrics["negative_hits"] += 1
                    raise HTTPException(
                        status_code=404,
                        detail="File not found (cached negative response)",
                        headers={
                            "X-Cache": "NEGATIVE-HIT",
                            "X-Edge-Server": cfg.edge_id,
                            "X-Edge-Region": cfg.region,
                        },
                    )
                if cache_file.is_file():
                    db.touch_entry(rel_path, now)
                    if was_waiting:
                        app.state.metrics["coalesced_hits"] += 1
                        status_label = "HIT-COALESCED"
                    else:
                        app.state.metrics["hits"] += 1
                        status_label = "HIT"
                    return _build_client_response(
                        request=request,
                        cache_file=cache_file,
                        entry=entry,
                        cache_status=status_label,
                        edge_id=cfg.edge_id,
                        region=cfg.region,
                        now=now,
                    )

            # Build conditional request to Origin if we already have a cached file
            has_stale_file = (
                entry is not None
                and not entry["is_negative"]
                and cache_file.is_file()
            )
            origin_headers: dict[str, str] = {}
            if has_stale_file and entry is not None:
                if entry["etag"]:
                    origin_headers["If-None-Match"] = entry["etag"]
                if entry["last_modified"]:
                    origin_headers["If-Modified-Since"] = entry["last_modified"]

            origin_url = f"{cfg.origin_url}/files/{rel_path}"
            origin_response: httpx.Response | None = None
            origin_error_reason: str | None = None

            try:
                client, should_close = _get_origin_client()
                try:
                    origin_response = await client.get(origin_url, headers=origin_headers)
                finally:
                    if should_close:
                        await client.aclose()
            except httpx.RequestError as exc:
                origin_error_reason = f"{type(exc).__name__}"

            # Handle Origin outage or 5xx via stale-if-error
            if origin_response is None or origin_response.status_code >= 500:
                app.state.metrics["origin_errors"] += 1
                if origin_response is not None and not origin_error_reason:
                    origin_error_reason = f"HTTP {origin_response.status_code}"

                if (
                    has_stale_file
                    and entry is not None
                    and now <= float(entry["stale_until"])
                ):
                    db.touch_entry(rel_path, now)
                    app.state.metrics["stale_served"] += 1
                    return _build_client_response(
                        request=request,
                        cache_file=cache_file,
                        entry=entry,
                        cache_status="STALE",
                        edge_id=cfg.edge_id,
                        region=cfg.region,
                        now=now,
                        extra_headers={
                            "Warning": '110 - "Response is Stale"',
                            "X-Origin-Error": origin_error_reason or "unavailable",
                        },
                    )

                if origin_response is None:
                    raise HTTPException(
                        status_code=502,
                        detail=f"Unable to connect to Origin Server ({origin_error_reason})",
                    )
                raise HTTPException(
                    status_code=origin_response.status_code,
                    detail="Origin Server returned an error",
                )

            # 304 Not Modified from Origin: refresh TTL without re-downloading payload
            if origin_response.status_code == 304 and has_stale_file and entry is not None:
                cc_header = (
                    origin_response.headers.get("cache-control")
                    or entry["cache_control"]
                )
                policy = parse_cache_control(
                    cc_header,
                    default_ttl=cfg.default_ttl_seconds,
                    default_stale_if_error=cfg.default_stale_if_error_seconds,
                )
                new_etag = origin_response.headers.get("etag") or entry["etag"]
                new_lm = origin_response.headers.get("last-modified") or entry["last_modified"]
                db.refresh_entry(
                    file_path=rel_path,
                    etag=new_etag,
                    last_modified=new_lm,
                    cache_control=cc_header,
                    cached_at=now,
                    expires_at=now + policy.ttl_seconds,
                    stale_until=now + policy.ttl_seconds + policy.stale_if_error,
                    must_revalidate=policy.must_revalidate,
                )
                refreshed = db.get_entry(rel_path) or entry
                app.state.metrics["revalidations"] += 1
                return _build_client_response(
                    request=request,
                    cache_file=cache_file,
                    entry=refreshed,
                    cache_status="REVALIDATED",
                    edge_id=cfg.edge_id,
                    region=cfg.region,
                    now=now,
                )

            # 404 Not Found from Origin: optionally negative-cache briefly
            if origin_response.status_code == 404:
                if db.delete_entry(rel_path):
                    _remove_cached_file(objects_root, rel_path)
                if cfg.negative_cache_ttl_seconds > 0:
                    db.upsert_entry(
                        file_path=rel_path,
                        etag="",
                        last_modified="",
                        content_type="application/json",
                        size_bytes=0,
                        cache_control=f"public, max-age={cfg.negative_cache_ttl_seconds}",
                        cached_at=now,
                        expires_at=now + cfg.negative_cache_ttl_seconds,
                        stale_until=now + cfg.negative_cache_ttl_seconds,
                        must_revalidate=False,
                        last_accessed=now,
                        status_code=404,
                        is_negative=True,
                    )
                app.state.metrics["misses"] += 1
                raise HTTPException(
                    status_code=404,
                    detail="Origin Server could not provide the requested file",
                    headers={
                        "X-Cache": "MISS",
                        "X-Edge-Server": cfg.edge_id,
                        "X-Edge-Region": cfg.region,
                    },
                )

            if origin_response.status_code != 200:
                raise HTTPException(
                    status_code=origin_response.status_code,
                    detail="Origin Server could not provide the requested file",
                )

            # 200 OK from Origin
            payload_bytes = origin_response.content
            content_type = origin_response.headers.get(
                "content-type", "application/octet-stream"
            )
            etag = origin_response.headers.get("etag", "")
            last_modified = origin_response.headers.get("last-modified", "")
            cc_header = origin_response.headers.get("cache-control", "")
            policy = parse_cache_control(
                cc_header,
                default_ttl=cfg.default_ttl_seconds,
                default_stale_if_error=cfg.default_stale_if_error_seconds,
            )

            can_store = policy.is_cacheable and len(payload_bytes) <= cfg.max_cache_bytes
            if can_store:
                _evict_if_needed(
                    db=db,
                    objects_root=objects_root,
                    incoming_bytes=len(payload_bytes),
                    max_bytes=cfg.max_cache_bytes,
                    max_items=cfg.max_cache_items,
                    exclude_path=rel_path,
                    metrics=app.state.metrics,
                )
                cache_file.parent.mkdir(parents=True, exist_ok=True)
                tmp_file = cache_file.with_name(
                    f".{cache_file.name}.{uuid.uuid4().hex}.tmp"
                )
                tmp_file.write_bytes(payload_bytes)
                os.replace(tmp_file, cache_file)

                db.upsert_entry(
                    file_path=rel_path,
                    etag=etag,
                    last_modified=last_modified,
                    content_type=content_type,
                    size_bytes=len(payload_bytes),
                    cache_control=cc_header or f"public, max-age={policy.ttl_seconds}",
                    cached_at=now,
                    expires_at=now + policy.ttl_seconds,
                    stale_until=now + policy.ttl_seconds + policy.stale_if_error,
                    must_revalidate=policy.must_revalidate,
                    last_accessed=now,
                    status_code=200,
                    is_negative=False,
                )
                app.state.metrics["misses"] += 1
                saved_entry = db.get_entry(rel_path)
                if saved_entry is not None and cache_file.is_file():
                    return _build_client_response(
                        request=request,
                        cache_file=cache_file,
                        entry=saved_entry,
                        cache_status="MISS",
                        edge_id=cfg.edge_id,
                        region=cfg.region,
                        now=now,
                    )
                cache_status = "MISS"
            else:
                if db.delete_entry(rel_path):
                    _remove_cached_file(objects_root, rel_path)
                app.state.metrics["bypasses"] += 1
                cache_status = "BYPASS"

            resp_headers = {
                "X-Cache": cache_status,
                "X-Edge-Server": cfg.edge_id,
                "X-Edge-Region": cfg.region,
                "ETag": etag,
                "Cache-Control": cc_header or f"public, max-age={policy.ttl_seconds}",
                "Age": "0",
                "Accept-Ranges": "bytes",
            }
            if last_modified:
                resp_headers["Last-Modified"] = last_modified

            if request.method == "HEAD":
                resp_headers["Content-Length"] = str(len(payload_bytes))
                resp_headers["Content-Type"] = content_type
                return Response(status_code=200, headers=resp_headers)

            return Response(
                content=payload_bytes,
                media_type=content_type,
                headers=resp_headers,
            )

    @app.delete("/cache/{file_path:path}")
    async def invalidate_cache(
        file_path: str,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        cache_file = resolve_safe_path(
            objects_root,
            file_path,
            require_exists=False,
            forbidden_detail="Access outside edge storage is forbidden",
        )
        rel_path = cache_file.relative_to(objects_root.resolve()).as_posix()
        existed = db.delete_entry(rel_path)
        if cache_file.is_file():
            cache_file.unlink()
            existed = True

        return {
            "service": cfg.edge_id,
            "status": "invalidated" if existed else "not_found",
            "file": rel_path,
        }

    @app.post("/api/edge/purge")
    async def purge_cache(
        payload: EdgePurgePayload,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        if payload.purge_all:
            paths = db.clear_all()
            for rel in paths:
                _remove_cached_file(objects_root, rel)
            return {
                "service": cfg.edge_id,
                "mode": "all",
                "purged_count": len(paths),
            }

        if payload.prefix:
            clean_prefix = payload.prefix.lstrip("/")
            if ".." in clean_prefix or "\\" in clean_prefix:
                raise HTTPException(status_code=400, detail="Invalid prefix")
            paths = db.delete_by_prefix(clean_prefix)
            for rel in paths:
                _remove_cached_file(objects_root, rel)
            return {
                "service": cfg.edge_id,
                "mode": "prefix",
                "prefix": clean_prefix,
                "purged_count": len(paths),
            }

        if payload.file_path:
            cache_file = resolve_safe_path(objects_root, payload.file_path)
            rel_path = cache_file.relative_to(objects_root.resolve()).as_posix()
            existed = db.delete_entry(rel_path)
            if cache_file.is_file():
                cache_file.unlink()
                existed = True
            return {
                "service": cfg.edge_id,
                "mode": "file",
                "file": rel_path,
                "purged_count": 1 if existed else 0,
            }

        raise HTTPException(
            status_code=400,
            detail="Specify file_path, prefix, or purge_all=true",
        )

    return app


app = create_edge_app()
