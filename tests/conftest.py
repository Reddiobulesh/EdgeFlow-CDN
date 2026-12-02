"""Shared pytest fixtures for EdgeFlow CDN tests."""

import shutil
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

from backend.edge.app import create_edge_app
from backend.edge.config import EdgeSettings
from backend.gateway.app import create_gateway_app
from backend.gateway.config import GatewaySettings
from backend.origin.app import create_origin_app
from backend.origin.config import OriginSettings

WORKSPACE_TMP_ROOT = Path(__file__).resolve().parent.parent / "test-temp"


@pytest.fixture
def work_dir():
    """Workspace-local temporary directory safe under Windows sandboxes."""
    WORKSPACE_TMP_ROOT.mkdir(parents=True, exist_ok=True)
    path = WORKSPACE_TMP_ROOT / f"run-{uuid4().hex[:8]}"
    path.mkdir(parents=True, exist_ok=True)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


@pytest.fixture
def origin_app(work_dir: Path):
    storage = work_dir / "origin"
    storage.mkdir(parents=True, exist_ok=True)
    (storage / "hello.txt").write_text("Hello from EdgeFlow CDN!", encoding="utf-8")
    (storage / "styles").mkdir()
    (storage / "styles" / "main.css").write_text("body { color: #111; }", encoding="utf-8")

    settings = OriginSettings(
        storage_dir=storage,
        db_path=work_dir / "origin.db",
        default_cache_control="public, max-age=30, stale-if-error=300",
        admin_key="test-admin-key",
    )
    app = create_origin_app(settings)
    yield app
    app.state.db.close()


@pytest.fixture
def make_edge_app(work_dir: Path, origin_app):
    created = []
    origin_transport = httpx.ASGITransport(app=origin_app)

    def _factory(
        edge_id: str = "edge-1",
        region: str = "us-east",
        *,
        max_cache_bytes: int = 1024 * 1024,
        max_cache_items: int = 100,
        default_ttl_seconds: int = 30,
        negative_cache_ttl_seconds: int = 5,
    ):
        storage = work_dir / edge_id
        settings = EdgeSettings(
            edge_id=edge_id,
            region=region,
            origin_url="http://origin.test",
            storage_dir=storage,
            db_path=storage / "cache.db",
            max_cache_bytes=max_cache_bytes,
            max_cache_items=max_cache_items,
            default_ttl_seconds=default_ttl_seconds,
            negative_cache_ttl_seconds=negative_cache_ttl_seconds,
            admin_key="test-admin-key",
        )
        app = create_edge_app(settings, origin_transport=origin_transport)
        created.append(app)
        return app

    yield _factory
    for app in created:
        app.state.db.close()


@pytest.fixture
def gateway_cluster(work_dir: Path, origin_app, make_edge_app):
    edge1 = make_edge_app("edge-1", "us-east")
    edge2 = make_edge_app("edge-2", "eu-west")
    edge3 = make_edge_app("edge-3", "ap-south")

    edges = [
        {"id": "edge-1", "region": "us-east", "url": "http://edge-1.test"},
        {"id": "edge-2", "region": "eu-west", "url": "http://edge-2.test"},
        {"id": "edge-3", "region": "ap-south", "url": "http://edge-3.test"},
    ]
    transports = {
        "edge-1": httpx.ASGITransport(app=edge1),
        "edge-2": httpx.ASGITransport(app=edge2),
        "edge-3": httpx.ASGITransport(app=edge3),
    }

    gw_settings = GatewaySettings(
        origin_url="http://origin.test",
        db_path=work_dir / "gateway.db",
        admin_key="test-admin-key",
        edges=edges,
        circuit_failure_threshold=1,
        circuit_cooldown_seconds=10.0,
    )
    gw_app = create_gateway_app(
        gw_settings,
        edge_transports=transports,
        origin_transport=httpx.ASGITransport(app=origin_app),
        enable_background_health=False,
    )
    yield {
        "origin": origin_app,
        "edges": {"edge-1": edge1, "edge-2": edge2, "edge-3": edge3},
        "transports": transports,
        "gateway": gw_app,
    }
    gw_app.state.db.close()
