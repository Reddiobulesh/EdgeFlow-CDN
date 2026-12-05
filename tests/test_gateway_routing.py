"""Tests for Gateway Rendezvous routing, region affinity, failover, purge fan-out, and analytics."""

import httpx
import pytest


class FailingTransport(httpx.AsyncBaseTransport):
    """Simulates a crashed/unreachable edge server."""

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Simulated edge crash", request=request)


@pytest.mark.asyncio
async def test_rendezvous_hashing_preserves_cache_locality(gateway_cluster):
    gw = gateway_cluster["gateway"]
    origin = gateway_cluster["origin"]

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=gw), base_url="http://gw"
    ) as client:
        edges_used = set()
        statuses = []
        for _ in range(5):
            resp = await client.get("/files/hello.txt")
            assert resp.status_code == 200
            edges_used.add(resp.headers["x-routed-edge"])
            statuses.append(resp.headers["x-cache"])

        assert len(edges_used) == 1
        assert statuses == ["MISS", "HIT", "HIT", "HIT", "HIT"]
        assert origin.state.metrics["file_fetches"] == 1


@pytest.mark.asyncio
async def test_region_affinity_routes_to_regional_edge(gateway_cluster):
    gw = gateway_cluster["gateway"]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=gw), base_url="http://gw"
    ) as client:
        r_us = await client.get("/files/hello.txt", headers={"X-Client-Region": "us-east"})
        r_eu = await client.get("/files/hello.txt", headers={"X-Client-Region": "eu-west"})
        r_ap = await client.get("/files/hello.txt", headers={"X-Client-Region": "ap-south"})

        assert r_us.headers["x-routed-edge"] == "edge-1"
        assert r_eu.headers["x-routed-edge"] == "edge-2"
        assert r_ap.headers["x-routed-edge"] == "edge-3"


@pytest.mark.asyncio
async def test_automatic_failover_when_primary_edge_crashes(gateway_cluster):
    gw = gateway_cluster["gateway"]
    # Crash edge-1 transport while client requests us-east
    gateway_cluster["transports"]["edge-1"] = FailingTransport()

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=gw), base_url="http://gw"
    ) as client:
        resp = await client.get("/files/hello.txt", headers={"X-Client-Region": "us-east"})
        assert resp.status_code == 200
        assert resp.headers["x-routed-edge"] in ("edge-2", "edge-3")
        assert resp.headers["x-failover-attempts"] == "1"
        assert gw.state.edge_states["edge-1"]["status"] == "open_circuit"


@pytest.mark.asyncio
async def test_purge_fans_out_to_all_edges_and_records_analytics(gateway_cluster):
    gw = gateway_cluster["gateway"]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=gw), base_url="http://gw"
    ) as client:
        # Warm all 3 edges via regional headers
        for region in ("us-east", "eu-west", "ap-south"):
            r = await client.get("/files/hello.txt", headers={"X-Client-Region": region})
            assert r.headers["x-cache"] == "MISS"

        # Verify warm HITs
        for region in ("us-east", "eu-west", "ap-south"):
            r = await client.get("/files/hello.txt", headers={"X-Client-Region": region})
            assert r.headers["x-cache"] == "HIT"

        # Fan-out purge across all 3 edges
        purge_resp = await client.post(
            "/api/purge",
            headers={"X-Admin-Key": "test-admin-key"},
            json={"file_path": "hello.txt"},
        )
        assert purge_resp.status_code == 200
        purge_data = purge_resp.json()
        assert all(edge_res["ok"] for edge_res in purge_data["edges"].values())

        # All 3 edges should now be MISS again
        for region in ("us-east", "eu-west", "ap-south"):
            r = await client.get("/files/hello.txt", headers={"X-Client-Region": region})
            assert r.headers["x-cache"] == "MISS"

        summary = (await client.get("/api/analytics/summary")).json()
        assert summary["total_requests"] == 9
        assert summary["cache_hits"] == 3
        assert summary["origin_fetches"] == 6

        db_info = (await client.post("/api/database/checkpoint", headers={"X-Admin-Key": "test-admin-key"})).json()
        assert len(db_info["databases"]) == 6
        services = {d["service"]: d for d in db_info["databases"]}
        assert services["gateway"]["reachable"] is True
        assert any(t["name"] == "request_logs" and t["row_count"] == 9 for t in services["gateway"]["tables"])
        unified = services["unified (CEO Master DB)"]
        assert unified["reachable"] is True
        assert any(t["name"] == "request_logs" and t["row_count"] == 9 for t in unified["tables"])
        assert any(t["name"] == "edge_cache_entries" and t["row_count"] == 3 for t in unified["tables"])
        assert any(t["name"] == "origin_assets" and t["row_count"] == 2 for t in unified["tables"])
