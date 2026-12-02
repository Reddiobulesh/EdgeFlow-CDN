"""End-to-end live multi-process HTTP test over localhost TCP sockets."""

import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
WORKSPACE_TMP_ROOT = ROOT_DIR / "test-temp"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_ready(port: int, timeout: float = 15.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            r = httpx.get(f"http://127.0.0.1:{port}/health", timeout=1.0)
            if r.status_code == 200:
                return
        except httpx.RequestError:
            pass
        time.sleep(0.2)
    raise TimeoutError(f"Service on port {port} failed to become healthy")


@pytest.mark.slow
def test_live_five_server_cdn_lifecycle():
    WORKSPACE_TMP_ROOT.mkdir(parents=True, exist_ok=True)
    run_dir = WORKSPACE_TMP_ROOT / f"e2e-{uuid4().hex[:8]}"
    origin_dir = run_dir / "origin"
    origin_dir.mkdir(parents=True, exist_ok=True)
    (origin_dir / "demo.txt").write_text("Live E2E EdgeFlow payload", encoding="utf-8")

    p_origin = _free_port()
    p_edge1 = _free_port()
    p_edge2 = _free_port()
    p_edge3 = _free_port()
    p_gw = _free_port()

    procs: list[subprocess.Popen[bytes]] = []
    try:
        def start(module: str, port: int, extra_env: dict[str, str]) -> subprocess.Popen[bytes]:
            env = os.environ.copy()
            env.update(extra_env)
            proc = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    module,
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--log-level",
                    "warning",
                ],
                cwd=str(ROOT_DIR),
                env=env,
            )
            procs.append(proc)
            _wait_ready(port)
            return proc

        start(
            "backend.origin.app:app",
            p_origin,
            {
                "EDGEFLOW_ORIGIN_STORAGE_DIR": str(origin_dir),
                "EDGEFLOW_ORIGIN_DB_PATH": str(run_dir / "origin.db"),
                "EDGEFLOW_ORIGIN_PORT": str(p_origin),
                "EDGEFLOW_ORIGIN_DEFAULT_CACHE_CONTROL": "public, max-age=10, stale-if-error=120",
            },
        )
        edge1_proc = start(
            "backend.edge.app:app",
            p_edge1,
            {
                "EDGEFLOW_EDGE_EDGE_ID": "edge-1",
                "EDGEFLOW_EDGE_REGION": "us-east",
                "EDGEFLOW_EDGE_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_EDGE_STORAGE_DIR": str(run_dir / "edge-1"),
                "EDGEFLOW_EDGE_DB_PATH": str(run_dir / "edge-1" / "cache.db"),
            },
        )
        start(
            "backend.edge.app:app",
            p_edge2,
            {
                "EDGEFLOW_EDGE_EDGE_ID": "edge-2",
                "EDGEFLOW_EDGE_REGION": "eu-west",
                "EDGEFLOW_EDGE_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_EDGE_STORAGE_DIR": str(run_dir / "edge-2"),
                "EDGEFLOW_EDGE_DB_PATH": str(run_dir / "edge-2" / "cache.db"),
            },
        )
        start(
            "backend.edge.app:app",
            p_edge3,
            {
                "EDGEFLOW_EDGE_EDGE_ID": "edge-3",
                "EDGEFLOW_EDGE_REGION": "ap-south",
                "EDGEFLOW_EDGE_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_EDGE_STORAGE_DIR": str(run_dir / "edge-3"),
                "EDGEFLOW_EDGE_DB_PATH": str(run_dir / "edge-3" / "cache.db"),
            },
        )

        import json

        edges_json = json.dumps(
            [
                {"id": "edge-1", "region": "us-east", "url": f"http://127.0.0.1:{p_edge1}"},
                {"id": "edge-2", "region": "eu-west", "url": f"http://127.0.0.1:{p_edge2}"},
                {"id": "edge-3", "region": "ap-south", "url": f"http://127.0.0.1:{p_edge3}"},
            ]
        )
        start(
            "backend.gateway.app:app",
            p_gw,
            {
                "EDGEFLOW_GATEWAY_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_GATEWAY_DB_PATH": str(run_dir / "gateway.db"),
                "EDGEFLOW_GATEWAY_EDGES": edges_json,
            },
        )

        gw_url = f"http://127.0.0.1:{p_gw}"
        # Confirm Gateway sees all 3 edges healthy before starting test assertions
        deadline = time.time() + 10.0
        edges_health = None
        while time.time() < deadline:
            edges_health = httpx.get(f"{gw_url}/edges/health", timeout=15.0).json()
            if all(e["status"] == "healthy" for e in edges_health["edges"]):
                break
            time.sleep(0.3)
        assert edges_health and all(
            e["status"] == "healthy" for e in edges_health["edges"]
        ), edges_health

        r1 = httpx.get(
            f"{gw_url}/files/demo.txt",
            headers={"X-Client-Region": "us-east"},
            timeout=15.0,
        )
        assert r1.status_code == 200
        assert r1.headers["x-cache"] == "MISS"
        assert r1.headers["x-routed-edge"] == "edge-1"

        r2 = httpx.get(
            f"{gw_url}/files/demo.txt",
            headers={"X-Client-Region": "us-east"},
            timeout=15.0,
        )
        assert r2.status_code == 200
        assert r2.headers["x-cache"] == "HIT"

        # Kill edge-1 live and verify Gateway transparently fails over to edge-2/edge-3
        edge1_proc.terminate()
        edge1_proc.wait(timeout=5)
        r3 = httpx.get(
            f"{gw_url}/files/demo.txt",
            headers={"X-Client-Region": "us-east"},
            timeout=15.0,
        )
        assert r3.status_code == 200
        assert r3.headers["x-routed-edge"] in ("edge-2", "edge-3")
        assert int(r3.headers["x-failover-attempts"]) >= 1
    finally:
        for p in reversed(procs):
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
        shutil.rmtree(run_dir, ignore_errors=True)
