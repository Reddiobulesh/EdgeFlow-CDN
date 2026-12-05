"""Authoritative Origin Server for EdgeFlow CDN."""

import asyncio
import mimetypes
import os
import re
from email.utils import formatdate, parsedate_to_datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel

from backend.common.db import OriginRegistryDB
from backend.common.security import resolve_safe_path, sha256_file, verify_admin_key
from backend.origin.config import OriginSettings

RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


class SimulatePayload(BaseModel):
    simulated_delay_ms: int = 0
    simulated_outage: bool = False


class AssetUploadPayload(BaseModel):
    content: str
    content_type: str | None = None
    cache_control: str | None = None


class CacheControlUpdatePayload(BaseModel):
    cache_control: str


def _guess_content_type(path: Path) -> str:
    guessed, _ = mimetypes.guess_type(str(path))
    if guessed:
        return guessed
    if path.suffix.lower() == ".svg":
        return "image/svg+xml"
    return "application/octet-stream"


def _sync_storage_with_db(storage_dir: Path, db: OriginRegistryDB, default_cc: str) -> None:
    """Ensure origin SQLite registry stays 1:1 synced with existing files on disk."""
    storage_dir.mkdir(parents=True, exist_ok=True)
    root = storage_dir.resolve()
    seen_paths: set[str] = set()
    for path in root.rglob("*"):
        if path.is_file() and not path.name.endswith(".tmp"):
            rel = path.relative_to(root).as_posix()
            seen_paths.add(rel)
            existing = db.get_asset(rel)
            etag = f'"{sha256_file(path)}"'
            stat = path.stat()
            if existing is None or existing["etag"] != etag:
                db.upsert_asset(
                    file_path=rel,
                    size_bytes=stat.st_size,
                    content_type=_guess_content_type(path),
                    etag=etag,
                    cache_control=existing["cache_control"] if existing else default_cc,
                    updated_at=stat.st_mtime,
                )
    for row in db.list_assets():
        if row["file_path"] not in seen_paths:
            db.delete_asset(row["file_path"])


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    candidates = [item.strip() for item in if_none_match.split(",")]
    return "*" in candidates or etag in candidates or etag.strip('"') in [
        c.strip('"') for c in candidates
    ]


def _not_modified_since(if_modified_since: str | None, mtime: float) -> bool:
    if not if_modified_since:
        return False
    try:
        parsed = parsedate_to_datetime(if_modified_since)
        return int(mtime) <= int(parsed.timestamp())
    except (TypeError, ValueError):
        return False


def create_origin_app(settings: OriginSettings | None = None) -> FastAPI:
    """Create a configured Origin Server FastAPI instance."""
    cfg = settings or OriginSettings()
    cfg.storage_dir.mkdir(parents=True, exist_ok=True)
    db = OriginRegistryDB(cfg.db_path)
    _sync_storage_with_db(cfg.storage_dir, db, cfg.default_cache_control)

    app = FastAPI(
        title="EdgeFlow Origin Server",
        description="Authoritative content origin with ETag revalidation, Range support, and fault simulation",
        version="2.0.0",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "ETag",
            "Cache-Control",
            "Last-Modified",
            "X-Origin-Server",
            "Content-Range",
            "Accept-Ranges",
        ],
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.metrics = {
        "requests_total": 0,
        "file_fetches": 0,
        "not_modified_304": 0,
        "bytes_served": 0,
        "simulated_delay_ms": 0,
        "simulated_outage": False,
    }

    @app.get("/")
    async def root() -> dict[str, Any]:
        return {
            "service": "EdgeFlow Origin Server",
            "status": "outage_simulated"
            if app.state.metrics["simulated_outage"]
            else "running",
            "version": "2.0.0",
        }

    @app.get("/health")
    async def health() -> dict[str, Any]:
        if app.state.metrics["simulated_outage"]:
            raise HTTPException(status_code=503, detail="Origin outage simulated")
        return {
            "service": "origin",
            "status": "healthy",
            "storage_available": cfg.storage_dir.is_dir(),
            "asset_count": len(db.list_assets()),
            "metrics": dict(app.state.metrics),
        }

    @app.get("/api/origin/stats")
    async def origin_stats() -> dict[str, Any]:
        _sync_storage_with_db(cfg.storage_dir, db, cfg.default_cache_control)
        return {
            "service": "origin",
            "status": "outage" if app.state.metrics["simulated_outage"] else "healthy",
            "asset_count": len(db.list_assets()),
            **app.state.metrics,
        }

    @app.post("/api/origin/simulate")
    async def update_simulation(
        payload: SimulatePayload,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        app.state.metrics["simulated_delay_ms"] = max(0, min(payload.simulated_delay_ms, 10000))
        app.state.metrics["simulated_outage"] = payload.simulated_outage
        return {
            "status": "updated",
            "simulated_delay_ms": app.state.metrics["simulated_delay_ms"],
            "simulated_outage": app.state.metrics["simulated_outage"],
        }

    @app.get("/api/origin/assets")
    async def list_assets() -> dict[str, Any]:
        _sync_storage_with_db(cfg.storage_dir, db, cfg.default_cache_control)
        return {"assets": db.list_assets()}

    @app.get("/api/origin/db")
    async def inspect_origin_db() -> dict[str, Any]:
        return {"service": "origin", **db.inspect_tables()}

    @app.post("/api/origin/db/checkpoint")
    async def checkpoint_origin_db() -> dict[str, Any]:
        db.checkpoint()
        return {"service": "origin", "status": "checkpointed", **db.inspect_tables()}

    @app.put("/api/origin/assets/{file_path:path}")
    async def put_asset(
        file_path: str,
        payload: AssetUploadPayload,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        target = resolve_safe_path(cfg.storage_dir, file_path, require_exists=False)
        raw_bytes = payload.content.encode("utf-8")
        if len(raw_bytes) > cfg.max_file_size:
            raise HTTPException(status_code=413, detail="File exceeds maximum allowed size")

        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target.with_name(f".{target.name}.tmp")
        tmp_path.write_bytes(raw_bytes)
        os.replace(tmp_path, target)

        rel = target.relative_to(cfg.storage_dir.resolve()).as_posix()
        etag = f'"{sha256_file(target)}"'
        content_type = payload.content_type or _guess_content_type(target)
        existing = db.get_asset(rel)
        cache_control = payload.cache_control or (
            existing["cache_control"] if existing else cfg.default_cache_control
        )
        version = db.upsert_asset(
            file_path=rel,
            size_bytes=len(raw_bytes),
            content_type=content_type,
            etag=etag,
            cache_control=cache_control,
        )
        return {
            "status": "saved",
            "file_path": rel,
            "etag": etag,
            "size_bytes": len(raw_bytes),
            "cache_control": cache_control,
            "version": version,
        }

    @app.put("/api/origin/upload/{file_path:path}")
    async def upload_binary_asset(
        file_path: str,
        request: Request,
        cache_control: str | None = Query(default=None),
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        target = resolve_safe_path(cfg.storage_dir, file_path, require_exists=False)
        raw_bytes = await request.body()
        if len(raw_bytes) > cfg.max_file_size:
            raise HTTPException(status_code=413, detail="File exceeds maximum allowed size")

        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target.with_name(f".{target.name}.tmp")
        tmp_path.write_bytes(raw_bytes)
        os.replace(tmp_path, target)

        rel = target.relative_to(cfg.storage_dir.resolve()).as_posix()
        etag = f'"{sha256_file(target)}"'
        content_type = (
            request.headers.get("content-type", "").split(";")[0].strip()
            or _guess_content_type(target)
        )
        if content_type in ("", "application/octet-stream"):
            content_type = _guess_content_type(target)
        existing = db.get_asset(rel)
        resolved_cc = cache_control or (
            existing["cache_control"] if existing else cfg.default_cache_control
        )
        version = db.upsert_asset(
            file_path=rel,
            size_bytes=len(raw_bytes),
            content_type=content_type,
            etag=etag,
            cache_control=resolved_cc,
        )
        return {
            "status": "uploaded",
            "file_path": rel,
            "etag": etag,
            "size_bytes": len(raw_bytes),
            "content_type": content_type,
            "cache_control": resolved_cc,
            "version": version,
        }

    @app.patch("/api/origin/assets/{file_path:path}/cache-control")
    async def patch_cache_control(
        file_path: str,
        payload: CacheControlUpdatePayload,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        target = resolve_safe_path(cfg.storage_dir, file_path, require_exists=True)
        rel = target.relative_to(cfg.storage_dir.resolve()).as_posix()
        _sync_storage_with_db(cfg.storage_dir, db, cfg.default_cache_control)
        updated = db.update_cache_control(rel, payload.cache_control)
        if not updated:
            raise HTTPException(status_code=404, detail="Asset metadata not found")
        return {"status": "updated", "file_path": rel, "cache_control": payload.cache_control}

    @app.delete("/api/origin/assets/{file_path:path}")
    async def delete_asset(
        file_path: str,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        target = resolve_safe_path(cfg.storage_dir, file_path, require_exists=True)
        rel = target.relative_to(cfg.storage_dir.resolve()).as_posix()
        target.unlink()
        db.delete_asset(rel)
        return {"status": "deleted", "file_path": rel}

    @app.api_route("/files/{file_path:path}", methods=["GET", "HEAD"])
    async def get_file(file_path: str, request: Request) -> Response:
        app.state.metrics["requests_total"] += 1

        if app.state.metrics["simulated_outage"]:
            raise HTTPException(
                status_code=503,
                detail="Origin server is temporarily unavailable (simulated outage)",
            )

        delay_ms = app.state.metrics["simulated_delay_ms"]
        if delay_ms > 0:
            await asyncio.sleep(delay_ms / 1000.0)

        target = resolve_safe_path(cfg.storage_dir, file_path, require_exists=True)
        stat = target.stat()
        file_size = stat.st_size
        if file_size > cfg.max_file_size:
            raise HTTPException(status_code=413, detail="File exceeds the maximum allowed size")

        rel = target.relative_to(cfg.storage_dir.resolve()).as_posix()
        asset_meta = db.get_asset(rel)
        etag = f'"{sha256_file(target)}"'
        content_type = _guess_content_type(target)
        cache_control = (
            asset_meta["cache_control"] if asset_meta else cfg.default_cache_control
        )
        if asset_meta is None or asset_meta["etag"] != etag:
            db.upsert_asset(
                file_path=rel,
                size_bytes=file_size,
                content_type=content_type,
                etag=etag,
                cache_control=cache_control,
                updated_at=stat.st_mtime,
            )

        last_modified = formatdate(stat.st_mtime, usegmt=True)
        headers = {
            "ETag": etag,
            "Last-Modified": last_modified,
            "Cache-Control": cache_control,
            "Accept-Ranges": "bytes",
            "X-Origin-Server": "EdgeFlow-Origin",
        }

        if _etag_matches(request.headers.get("if-none-match"), etag) or (
            not request.headers.get("if-none-match")
            and _not_modified_since(request.headers.get("if-modified-since"), stat.st_mtime)
        ):
            app.state.metrics["not_modified_304"] += 1
            return Response(status_code=304, headers=headers)

        if request.method == "HEAD":
            headers["Content-Length"] = str(file_size)
            headers["Content-Type"] = content_type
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
                suffix_len = int(end_s)
                start = max(0, file_size - suffix_len)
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
                with target.open("rb") as handle:
                    handle.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = handle.read(min(65536, remaining))
                        if not chunk:
                            break
                        remaining -= len(chunk)
                        yield chunk

            app.state.metrics["file_fetches"] += 1
            app.state.metrics["bytes_served"] += length
            partial_headers = {
                **headers,
                "Content-Range": f"bytes {start}-{end}/{file_size}",
                "Content-Length": str(length),
            }
            return StreamingResponse(
                _iter_range(),
                status_code=206,
                media_type=content_type,
                headers=partial_headers,
            )

        app.state.metrics["file_fetches"] += 1
        app.state.metrics["bytes_served"] += file_size
        return FileResponse(path=target, media_type=content_type, headers=headers)

    @app.get("/metadata/{file_path:path}")
    async def get_metadata(file_path: str) -> dict[str, Any]:
        target = resolve_safe_path(cfg.storage_dir, file_path, require_exists=True)
        rel = target.relative_to(cfg.storage_dir.resolve()).as_posix()
        stat = target.stat()
        asset = db.get_asset(rel)
        return {
            "filename": target.name,
            "file_path": rel,
            "size_bytes": stat.st_size,
            "content_type": _guess_content_type(target),
            "etag": f'"{sha256_file(target)}"',
            "cache_control": asset["cache_control"] if asset else cfg.default_cache_control,
            "version": asset["version"] if asset else 1,
            "last_modified": stat.st_mtime,
        }

    return app


app = create_origin_app()
