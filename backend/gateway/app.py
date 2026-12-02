"""EdgeFlow CDN Gateway: region-aware + Rendezvous routing, circuit breaking, failover, purge, and analytics."""

import asyncio
import contextlib
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel

from backend.common.db import GatewayAnalyticsDB
from backend.common.hashing import rank_edges_rendezvous
from backend.common.security import verify_admin_key
from backend.gateway.config import GatewaySettings

EXCLUDED_HOP_HEADERS = {
    "content-length",
    "content-encoding",
    "transfer-encoding",
    "connection",
}


class GatewayPurgePayload(BaseModel):
    file_path: str | None = None
    prefix: str | None = None
    purge_all: bool = False


def create_gateway_app(
    settings: GatewaySettings | None = None,
    *,
    edge_transports: dict[str, httpx.AsyncBaseTransport] | None = None,
    origin_transport: httpx.AsyncBaseTransport | None = None,
    enable_background_health: bool = True,
) -> FastAPI:
    """Create a configured CDN Gateway FastAPI instance."""
    cfg = settings or GatewaySettings()
    db = GatewayAnalyticsDB(cfg.db_path)

    edge_states: dict[str, dict[str, Any]] = {
        edge["id"]: {
            "id": edge["id"],
            "region": edge["region"],
            "url": edge["url"],
            "status": "healthy",
            "consecutive_failures": 0,
            "circuit_open_until": 0.0,
            "last_checked_at": None,
            "last_error": None,
            "details": None,
        }
        for edge in cfg.edges
    }

    shared_tcp_client: httpx.AsyncClient | None = None

    def _get_shared_tcp_client() -> httpx.AsyncClient:
        nonlocal shared_tcp_client
        if shared_tcp_client is None or shared_tcp_client.is_closed:
            shared_tcp_client = httpx.AsyncClient(
                timeout=httpx.Timeout(cfg.request_timeout_seconds, connect=2.5),
                verify=False,
                limits=httpx.Limits(max_connections=120, max_keepalive_connections=40),
            )
        return shared_tcp_client

    @contextlib.asynccontextmanager
    async def _use_edge_client(edge_id: str) -> AsyncIterator[httpx.AsyncClient]:
        if edge_transports and edge_id in edge_transports:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(cfg.request_timeout_seconds, connect=2.5),
                transport=edge_transports[edge_id],
                verify=False,
            ) as client:
                yield client
        else:
            yield _get_shared_tcp_client()

    @contextlib.asynccontextmanager
    async def _use_origin_client() -> AsyncIterator[httpx.AsyncClient]:
        if origin_transport is not None:
            async with httpx.AsyncClient(
                timeout=cfg.request_timeout_seconds,
                transport=origin_transport,
                verify=False,
            ) as client:
                yield client
        else:
            yield _get_shared_tcp_client()

    async def _probe_single_edge(edge: dict[str, str]) -> dict[str, Any]:
        state = edge_states[edge["id"]]
        now = time.time()
        try:
            async with _use_edge_client(edge["id"]) as client:
                resp = await client.get(f"{edge['url']}/health")
            state["last_checked_at"] = now
            if resp.status_code == 200:
                state["status"] = "healthy"
                state["consecutive_failures"] = 0
                state["circuit_open_until"] = 0.0
                state["last_error"] = None
                state["details"] = resp.json()
            else:
                state["status"] = "unhealthy"
                state["last_error"] = f"HTTP {resp.status_code}"
        except httpx.RequestError as exc:
            state["last_checked_at"] = now
            state["status"] = "unavailable"
            state["last_error"] = type(exc).__name__
            state["details"] = None
        return dict(state)

    async def _probe_all_edges() -> list[dict[str, Any]]:
        results = await asyncio.gather(
            *(_probe_single_edge(edge) for edge in cfg.edges)
        )
        return list(results)

    def _mark_edge_failure(edge_id: str, reason: str) -> None:
        state = edge_states[edge_id]
        state["consecutive_failures"] += 1
        state["last_error"] = reason
        if state["consecutive_failures"] >= cfg.circuit_failure_threshold:
            state["status"] = "open_circuit"
            state["circuit_open_until"] = time.time() + cfg.circuit_cooldown_seconds
        else:
            state["status"] = "degraded"

    def _mark_edge_success(edge_id: str) -> None:
        state = edge_states[edge_id]
        state["consecutive_failures"] = 0
        state["circuit_open_until"] = 0.0
        state["status"] = "healthy"
        state["last_error"] = None

    def _candidate_edges(file_path: str, client_region: str) -> list[dict[str, str]]:
        now = time.time()
        eligible = [
            edge
            for edge in cfg.edges
            if edge_states[edge["id"]]["status"] not in ("unavailable", "unhealthy")
            and edge_states[edge["id"]]["circuit_open_until"] <= now
        ]
        # Half-open fallback: if every circuit is open, try all edges to allow recovery
        if not eligible:
            eligible = list(cfg.edges)

        hrw_ranked = rank_edges_rendezvous(file_path, eligible)
        if client_region and client_region != "auto":
            regional = [e for e in hrw_ranked if e["region"] == client_region]
            others = [e for e in hrw_ranked if e["region"] != client_region]
            return regional + others
        return hrw_ranked

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        task: asyncio.Task[None] | None = None
        if enable_background_health:
            await _probe_all_edges()

            async def _health_loop() -> None:
                while True:
                    await asyncio.sleep(cfg.health_probe_interval_seconds)
                    await _probe_all_edges()

            task = asyncio.create_task(_health_loop())
        try:
            yield
        finally:
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
            if shared_tcp_client is not None and not shared_tcp_client.is_closed:
                await shared_tcp_client.aclose()

    app = FastAPI(
        title="EdgeFlow CDN Gateway",
        description="Region-aware + Rendezvous hashing gateway with circuit breaking, failover, and analytics",
        version="2.0.0",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "X-Gateway",
            "X-Routed-Edge",
            "X-Routed-Region",
            "X-Cache",
            "X-Edge-Server",
            "X-Edge-Region",
            "X-Failover-Attempts",
            "X-Gateway-Latency-Ms",
            "ETag",
            "Cache-Control",
            "Content-Range",
            "Accept-Ranges",
            "Age",
            "Warning",
        ],
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.edge_states = edge_states

    @app.get("/")
    async def root() -> dict[str, Any]:
        return {
            "service": "EdgeFlow CDN Gateway",
            "status": "running",
            "version": "2.0.0",
            "registered_edges": len(cfg.edges),
        }

    @app.get("/health")
    async def health() -> dict[str, Any]:
        healthy_count = sum(
            1 for s in edge_states.values() if s["status"] == "healthy"
        )
        return {
            "service": "gateway",
            "status": "healthy" if healthy_count > 0 else "degraded",
            "registered_edge_servers": len(cfg.edges),
            "healthy_edge_servers": healthy_count,
        }

    @app.get("/edges/health")
    async def check_edges() -> dict[str, Any]:
        edge_results = await _probe_all_edges()
        origin_status = {"status": "unavailable", "details": None}
        try:
            async with _use_origin_client() as client:
                resp = await client.get(f"{cfg.origin_url}/health")
                if resp.status_code == 200:
                    origin_status = {"status": "healthy", "details": resp.json()}
                else:
                    origin_status = {
                        "status": "unhealthy",
                        "http_status": resp.status_code,
                    }
        except httpx.RequestError as exc:
            origin_status = {"status": "unavailable", "error": type(exc).__name__}

        return {
            "gateway": "healthy",
            "origin": origin_status,
            "edges": [
                {
                    "edge_id": item["id"],
                    "region": item["region"],
                    "url": item["url"],
                    "status": item["status"],
                    "consecutive_failures": item["consecutive_failures"],
                    "last_error": item["last_error"],
                    "details": item["details"],
                }
                for item in edge_results
            ],
        }

    @app.get("/api/edges/caches")
    async def inspect_all_edge_caches() -> dict[str, Any]:
        async def _fetch_cache(edge: dict[str, str]) -> dict[str, Any]:
            try:
                async with _use_edge_client(edge["id"]) as client:
                    resp = await client.get(f"{edge['url']}/api/edge/cache")
                    if resp.status_code == 200:
                        return {"reachable": True, **resp.json()}
                    return {
                        "edge_id": edge["id"],
                        "region": edge["region"],
                        "reachable": False,
                        "error": f"HTTP {resp.status_code}",
                        "entries": [],
                    }
            except httpx.RequestError as exc:
                return {
                    "edge_id": edge["id"],
                    "region": edge["region"],
                    "reachable": False,
                    "error": type(exc).__name__,
                    "entries": [],
                }

        results = await asyncio.gather(*(_fetch_cache(e) for e in cfg.edges))
        return {"edges": list(results)}

    @app.api_route("/files/{file_path:path}", methods=["GET", "HEAD"])
    async def route_file(
        file_path: str,
        request: Request,
        region: str | None = Query(default=None),
    ) -> Response:
        started = time.perf_counter()
        client_region = (
            region
            or request.headers.get("x-client-region")
            or "auto"
        ).strip()

        candidates = _candidate_edges(file_path, client_region)
        forward_headers: dict[str, str] = {}
        for h in ("if-none-match", "if-modified-since", "range"):
            val = request.headers.get(h)
            if val:
                forward_headers[h] = val

        selected_edge: dict[str, str] | None = None
        edge_response: httpx.Response | None = None
        attempts = 0

        for candidate in candidates:
            attempts += 1
            try:
                async with _use_edge_client(candidate["id"]) as client:
                    resp = await client.request(
                        method=request.method,
                        url=f"{candidate['url']}/files/{file_path}",
                        headers=forward_headers,
                    )
                if resp.status_code in (502, 503, 504):
                    _mark_edge_failure(candidate["id"], f"HTTP {resp.status_code}")
                    continue
                _mark_edge_success(candidate["id"])
                selected_edge = candidate
                edge_response = resp
                break
            except httpx.RequestError as exc:
                _mark_edge_failure(candidate["id"], type(exc).__name__)
                continue

        latency_ms = (time.perf_counter() - started) * 1000.0

        if edge_response is None or selected_edge is None:
            db.record_request(
                file_path=file_path,
                method=request.method,
                client_region=client_region,
                edge_id="none",
                cache_status="ERROR",
                status_code=503,
                latency_ms=latency_ms,
                bytes_served=0,
                origin_contacted=False,
            )
            raise HTTPException(
                status_code=503,
                detail="All Edge Servers are currently unavailable",
            )

        cache_status = edge_response.headers.get("x-cache", "UNKNOWN")
        origin_contacted = cache_status in ("MISS", "REVALIDATED", "BYPASS")
        bytes_served = len(edge_response.content)

        db.record_request(
            file_path=file_path,
            method=request.method,
            client_region=client_region,
            edge_id=selected_edge["id"],
            cache_status=cache_status,
            status_code=edge_response.status_code,
            latency_ms=latency_ms,
            bytes_served=bytes_served,
            origin_contacted=origin_contacted,
        )

        response_headers = {
            k: v
            for k, v in edge_response.headers.items()
            if k.lower() not in EXCLUDED_HOP_HEADERS
        }
        response_headers["X-Gateway"] = "EdgeFlow-Gateway"
        response_headers["X-Routed-Edge"] = selected_edge["id"]
        response_headers["X-Routed-Region"] = selected_edge["region"]
        response_headers["X-Failover-Attempts"] = str(attempts - 1)
        response_headers["X-Gateway-Latency-Ms"] = f"{latency_ms:.2f}"

        return Response(
            content=edge_response.content,
            status_code=edge_response.status_code,
            headers=response_headers,
        )

    async def _fan_out_purge(payload: GatewayPurgePayload) -> dict[str, Any]:
        async def _purge_edge(edge: dict[str, str]) -> tuple[str, dict[str, Any]]:
            try:
                async with _use_edge_client(edge["id"]) as client:
                    resp = await client.post(
                        f"{edge['url']}/api/edge/purge",
                        json=payload.model_dump(),
                        headers={"X-Admin-Key": cfg.admin_key},
                    )
                    return edge["id"], {
                        "ok": resp.status_code == 200,
                        "status_code": resp.status_code,
                        "data": resp.json() if resp.status_code == 200 else resp.text,
                    }
            except httpx.RequestError as exc:
                return edge["id"], {"ok": False, "error": type(exc).__name__}

        pairs = await asyncio.gather(*(_purge_edge(e) for e in cfg.edges))
        results = dict(pairs)
        mode = "all" if payload.purge_all else ("prefix" if payload.prefix else "file")
        target = "*" if payload.purge_all else (payload.prefix or payload.file_path or "")
        db.record_purge(target=target, mode=mode, results=results)
        return {"status": "completed", "mode": mode, "target": target, "edges": results}

    @app.post("/api/purge")
    async def purge_cdn(
        payload: GatewayPurgePayload,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        if not payload.purge_all and not payload.prefix and not payload.file_path:
            raise HTTPException(
                status_code=400,
                detail="Specify file_path, prefix, or purge_all=true",
            )
        return await _fan_out_purge(payload)

    @app.delete("/api/cache/{file_path:path}")
    async def purge_single_file(
        file_path: str,
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        return await _fan_out_purge(GatewayPurgePayload(file_path=file_path))

    @app.get("/api/analytics/summary")
    async def analytics_summary() -> dict[str, Any]:
        return db.get_summary()

    @app.get("/api/analytics/requests")
    async def analytics_requests(limit: int = Query(default=50, ge=1, le=500)) -> dict[str, Any]:
        return {"requests": db.get_recent_requests(limit=limit)}

    @app.delete("/api/analytics/requests")
    async def clear_analytics(
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, str]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        db.clear_logs()
        return {"status": "cleared"}

    @app.get("/api/analytics/purges")
    async def analytics_purges(limit: int = Query(default=20, ge=1, le=100)) -> dict[str, Any]:
        return {"purges": db.get_recent_purges(limit=limit)}

    @app.get("/api/database/inspect")
    async def inspect_databases() -> dict[str, Any]:
        async def _edge_db(edge: dict[str, str]) -> dict[str, Any]:
            try:
                async with _use_edge_client(edge["id"]) as client:
                    resp = await client.get(f"{edge['url']}/api/edge/db")
                    if resp.status_code == 200:
                        return {"reachable": True, **resp.json()}
            except httpx.RequestError:
                pass
            return {
                "service": edge["id"],
                "region": edge["region"],
                "reachable": False,
                "db_path": "",
                "size_bytes": 0,
                "tables": [],
            }

        async def _origin_db() -> dict[str, Any]:
            try:
                async with _use_origin_client() as client:
                    resp = await client.get(f"{cfg.origin_url}/api/origin/db")
                    if resp.status_code == 200:
                        return {"reachable": True, **resp.json()}
            except httpx.RequestError:
                pass
            return {
                "service": "origin",
                "reachable": False,
                "db_path": "",
                "size_bytes": 0,
                "tables": [],
            }

        origin_info, *edge_infos = await asyncio.gather(
            _origin_db(),
            *(_edge_db(e) for e in cfg.edges),
        )
        gateway_info = {
            "service": "gateway",
            "reachable": True,
            **db.inspect_tables(),
        }
        return {"databases": [gateway_info, origin_info, *edge_infos]}

    @app.post("/api/database/checkpoint")
    async def checkpoint_all_databases(
        x_admin_key: str | None = Header(default=None),
    ) -> dict[str, Any]:
        verify_admin_key(x_admin_key, cfg.admin_key)
        db.checkpoint()

        async def _cp_origin() -> None:
            try:
                async with _use_origin_client() as client:
                    await client.post(f"{cfg.origin_url}/api/origin/db/checkpoint")
            except httpx.RequestError:
                pass

        async def _cp_edge(edge: dict[str, str]) -> None:
            try:
                async with _use_edge_client(edge["id"]) as client:
                    await client.post(f"{edge['url']}/api/edge/db/checkpoint")
            except httpx.RequestError:
                pass

        await asyncio.gather(_cp_origin(), *(_cp_edge(e) for e in cfg.edges))
        return await inspect_databases()

    return app


app = create_gateway_app()
