"""Tests for Edge caching behavior, LRU eviction, revalidation, singleflight, and resilience."""

import asyncio
from pathlib import Path

import httpx
import pytest

from backend.edge.app import create_edge_app
from backend.edge.config import EdgeSettings


@pytest.mark.asyncio
async def test_cache_miss_then_hit_avoids_origin(origin_app, make_edge_app):
    edge = make_edge_app("edge-1", "us-east")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        r1 = await client.get("/files/hello.txt")
        assert r1.status_code == 200
        assert r1.headers["x-cache"] == "MISS"
        assert origin_app.state.metrics["file_fetches"] == 1

        r2 = await client.get("/files/hello.txt")
        assert r2.status_code == 200
        assert r2.headers["x-cache"] == "HIT"
        assert r2.text == "Hello from EdgeFlow CDN!"
        assert origin_app.state.metrics["file_fetches"] == 1

        # Client conditional request served directly by Edge without contacting Origin
        r3 = await client.get(
            "/files/hello.txt", headers={"If-None-Match": r2.headers["etag"]}
        )
        assert r3.status_code == 304
        assert origin_app.state.metrics["requests_total"] == 1


@pytest.mark.asyncio
async def test_ttl_expiry_revalidates_with_304(origin_app, make_edge_app):
    origin_client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=origin_app), base_url="http://origin"
    )
    await origin_client.patch(
        "/api/origin/assets/hello.txt/cache-control",
        headers={"X-Admin-Key": "test-admin-key"},
        json={"cache_control": "public, no-cache, stale-if-error=300"},
    )
    await origin_client.aclose()

    edge = make_edge_app("edge-1", "us-east")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        r1 = await client.get("/files/hello.txt")
        assert r1.headers["x-cache"] == "MISS"
        assert origin_app.state.metrics["file_fetches"] == 1

        # no-cache forces conditional revalidation; Origin returns 304 instead of re-sending bytes
        r2 = await client.get("/files/hello.txt")
        assert r2.status_code == 200
        assert r2.headers["x-cache"] == "REVALIDATED"
        assert origin_app.state.metrics["file_fetches"] == 1
        assert origin_app.state.metrics["not_modified_304"] == 1


@pytest.mark.asyncio
async def test_no_store_bypasses_edge_cache(origin_app, make_edge_app):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=origin_app), base_url="http://origin"
    ) as o_client:
        await o_client.put(
            "/api/origin/assets/secret.json",
            headers={"X-Admin-Key": "test-admin-key"},
            json={"content": '{"token": "xyz"}', "cache_control": "no-store"},
        )

    edge = make_edge_app("edge-1", "us-east")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        r1 = await client.get("/files/secret.json")
        r2 = await client.get("/files/secret.json")
        assert r1.headers["x-cache"] == "BYPASS"
        assert r2.headers["x-cache"] == "BYPASS"
        assert origin_app.state.metrics["file_fetches"] == 2
        assert edge.state.db.get_entry("secret.json") is None


@pytest.mark.asyncio
async def test_lru_eviction_respects_max_cache_bytes(origin_app, make_edge_app):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=origin_app), base_url="http://origin"
    ) as o_client:
        for name in ("a.txt", "b.txt", "c.txt"):
            await o_client.put(
                f"/api/origin/assets/{name}",
                headers={"X-Admin-Key": "test-admin-key"},
                json={"content": name[0] * 50, "cache_control": "public, max-age=60"},
            )

    # Max 110 bytes: can hold 2 files (100B), not 3 (150B)
    edge = make_edge_app("edge-lru", "us-east", max_cache_bytes=110)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        assert (await client.get("/files/a.txt")).headers["x-cache"] == "MISS"
        await asyncio.sleep(0.02)
        assert (await client.get("/files/b.txt")).headers["x-cache"] == "MISS"
        await asyncio.sleep(0.02)
        # Touch a.txt so b.txt becomes the least recently used entry
        assert (await client.get("/files/a.txt")).headers["x-cache"] == "HIT"
        await asyncio.sleep(0.02)
        # Inserting c.txt must evict b.txt, keeping a.txt warm
        assert (await client.get("/files/c.txt")).headers["x-cache"] == "MISS"

        assert edge.state.metrics["evictions"] >= 1
        assert (await client.get("/files/a.txt")).headers["x-cache"] == "HIT"
        assert (await client.get("/files/c.txt")).headers["x-cache"] == "HIT"
        assert (await client.get("/files/b.txt")).headers["x-cache"] == "MISS"


@pytest.mark.asyncio
async def test_sqlite_cache_persists_across_edge_restart(origin_app, work_dir: Path):
    storage = work_dir / "edge-persist"
    settings = EdgeSettings(
        edge_id="edge-persist",
        region="us-east",
        origin_url="http://origin.test",
        storage_dir=storage,
        db_path=storage / "cache.db",
        admin_key="test-admin-key",
    )
    origin_transport = httpx.ASGITransport(app=origin_app)

    edge_first = create_edge_app(settings, origin_transport=origin_transport)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge_first), base_url="http://edge"
    ) as c1:
        r1 = await c1.get("/files/hello.txt")
        assert r1.headers["x-cache"] == "MISS"
    edge_first.state.db.close()

    # Simulate fresh process restart pointing at the same SQLite & disk storage
    edge_restarted = create_edge_app(settings, origin_transport=origin_transport)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=edge_restarted), base_url="http://edge"
        ) as c2:
            r2 = await c2.get("/files/hello.txt")
            assert r2.headers["x-cache"] == "HIT"
            assert origin_app.state.metrics["file_fetches"] == 1
    finally:
        edge_restarted.state.db.close()


@pytest.mark.asyncio
async def test_singleflight_coalesces_concurrent_stampede(origin_app, make_edge_app):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=origin_app), base_url="http://origin"
    ) as o_client:
        await o_client.post(
            "/api/origin/simulate",
            headers={"X-Admin-Key": "test-admin-key"},
            json={"simulated_delay_ms": 150, "simulated_outage": False},
        )

    edge = make_edge_app("edge-sf", "us-east")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        responses = await asyncio.gather(
            *(client.get("/files/hello.txt") for _ in range(15))
        )
        assert all(r.status_code == 200 for r in responses)
        statuses = [r.headers["x-cache"] for r in responses]
        assert statuses.count("MISS") == 1
        assert statuses.count("HIT-COALESCED") == 14
        assert origin_app.state.metrics["file_fetches"] == 1


@pytest.mark.asyncio
async def test_stale_if_error_serves_cached_content_during_origin_outage(
    origin_app, make_edge_app
):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=origin_app), base_url="http://origin"
    ) as o_client:
        await o_client.patch(
            "/api/origin/assets/hello.txt/cache-control",
            headers={"X-Admin-Key": "test-admin-key"},
            json={"cache_control": "public, max-age=0, stale-if-error=300"},
        )

    edge = make_edge_app("edge-stale", "us-east")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        r1 = await client.get("/files/hello.txt")
        assert r1.headers["x-cache"] == "MISS"

        # Simulate Origin outage (503)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=origin_app), base_url="http://origin"
        ) as o_client:
            await o_client.post(
                "/api/origin/simulate",
                headers={"X-Admin-Key": "test-admin-key"},
                json={"simulated_delay_ms": 0, "simulated_outage": True},
            )

        r2 = await client.get("/files/hello.txt")
        assert r2.status_code == 200
        assert r2.text == "Hello from EdgeFlow CDN!"
        assert r2.headers["x-cache"] == "STALE"
        assert "110" in r2.headers["warning"]


@pytest.mark.asyncio
async def test_negative_caching_shields_origin_from_404_flood(
    origin_app, make_edge_app
):
    edge = make_edge_app("edge-neg", "us-east", negative_cache_ttl_seconds=10)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=edge), base_url="http://edge"
    ) as client:
        r1 = await client.get("/files/does-not-exist.png")
        r2 = await client.get("/files/does-not-exist.png")
        assert r1.status_code == 404
        assert r2.status_code == 404
        assert r2.headers["x-cache"] == "NEGATIVE-HIT"
        assert origin_app.state.metrics["requests_total"] == 1
