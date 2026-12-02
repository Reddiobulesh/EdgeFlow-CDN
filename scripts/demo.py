"""Interactive/automated CLI proof script for EdgeFlow CDN.

Boots an isolated 5-server cluster (1 Origin + 3 Edge PoPs + 1 Gateway) on free
ephemeral localhost ports, exercises every core CDN behavior, prints clear
results, and exits cleanly.

Usage:
    python -m scripts.demo
"""

import asyncio
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

import httpx

from backend.origin.config import OriginSettings
from scripts.seed_origin import seed_default_assets

ROOT_DIR = Path(__file__).resolve().parent.parent
ADMIN_KEY = "edgeflow-admin-key"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_ready(port: int, timeout: float = 15.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if httpx.get(f"http://127.0.0.1:{port}/health", timeout=1.0).status_code == 200:
                return
        except httpx.RequestError:
            pass
        time.sleep(0.2)
    raise TimeoutError(f"Service on port {port} did not become ready")


def step(title: str) -> None:
    print(f"\n=== {title} ===")


async def run_scenarios(origin_url: str, gw_url: str, edge1_proc: subprocess.Popen[bytes]) -> None:
    async with httpx.AsyncClient(timeout=10.0) as client:
        step("1. Cold Cache MISS -> Warm Cache HIT (Origin Shielding)")
        r1 = await client.get(f"{gw_url}/files/index.html")
        r2 = await client.get(f"{gw_url}/files/index.html")
        print(f"  Request 1: HTTP {r1.status_code} | X-Cache={r1.headers['x-cache']} | Edge={r1.headers['x-routed-edge']}")
        print(f"  Request 2: HTTP {r2.status_code} | X-Cache={r2.headers['x-cache']} | Edge={r2.headers['x-routed-edge']}")

        step("2. Client Conditional Request (If-None-Match -> 304 Not Modified)")
        r3 = await client.get(f"{gw_url}/files/index.html", headers={"If-None-Match": r2.headers["etag"]})
        print(f"  Conditional GET: HTTP {r3.status_code} | X-Cache={r3.headers['x-cache']} | Body bytes={len(r3.content)}")

        step("3. Cache Stampede / Singleflight Protection (20 concurrent MISSes -> 1 Origin fetch)")
        await client.post(
            f"{origin_url}/api/origin/simulate",
            headers={"X-Admin-Key": ADMIN_KEY},
            json={"simulated_delay_ms": 200, "simulated_outage": False},
        )
        before_stats = (await client.get(f"{origin_url}/api/origin/stats")).json()
        burst = await asyncio.gather(*(client.get(f"{gw_url}/files/styles/main.css") for _ in range(20)))
        after_stats = (await client.get(f"{origin_url}/api/origin/stats")).json()
        statuses: dict[str, int] = {}
        for r in burst:
            s = r.headers["x-cache"]
            statuses[s] = statuses.get(s, 0) + 1
        print(f"  20 concurrent client results: {statuses}")
        print(f"  Origin full fetches delta: {after_stats['file_fetches'] - before_stats['file_fetches']} (expected 1)")

        step("4. Cache-Control: no-store Bypass")
        r_priv = await client.get(f"{gw_url}/files/private/session.json")
        print(f"  private/session.json: HTTP {r_priv.status_code} | X-Cache={r_priv.headers['x-cache']}")

        step("5. Origin Outage Resilience (stale-if-error serves cached copy)")
        await client.post(
            f"{origin_url}/api/origin/simulate",
            headers={"X-Admin-Key": ADMIN_KEY},
            json={"simulated_delay_ms": 0, "simulated_outage": True},
        )
        # config/flags.json has no-cache + stale-if-error=120; warm it while origin is online first
        await client.post(
            f"{origin_url}/api/origin/simulate",
            headers={"X-Admin-Key": ADMIN_KEY},
            json={"simulated_delay_ms": 0, "simulated_outage": False},
        )
        await client.get(f"{gw_url}/files/config/flags.json")
        await client.post(
            f"{origin_url}/api/origin/simulate",
            headers={"X-Admin-Key": ADMIN_KEY},
            json={"simulated_delay_ms": 0, "simulated_outage": True},
        )
        r_stale = await client.get(f"{gw_url}/files/config/flags.json")
        print(f"  During Origin 503 outage -> HTTP {r_stale.status_code} | X-Cache={r_stale.headers['x-cache']} | Warning={r_stale.headers.get('warning')}")
        await client.post(
            f"{origin_url}/api/origin/simulate",
            headers={"X-Admin-Key": ADMIN_KEY},
            json={"simulated_delay_ms": 0, "simulated_outage": False},
        )

        step("6. Edge Node Crash -> Transparent Gateway Failover")
        await client.get(f"{gw_url}/files/docs/guide.txt", headers={"X-Client-Region": "us-east"})
        edge1_proc.terminate()
        edge1_proc.wait(timeout=5)
        r_failover = await client.get(f"{gw_url}/files/docs/guide.txt", headers={"X-Client-Region": "us-east"})
        print(
            f"  edge-1 killed; us-east request served by {r_failover.headers['x-routed-edge']} "
            f"(HTTP {r_failover.status_code}, failover_attempts={r_failover.headers['x-failover-attempts']})"
        )

        step("7. Gateway Analytics Summary (SQLite)")
        summary = (await client.get(f"{gw_url}/api/analytics/summary")).json()
        print(
            f"  Total Requests: {summary['total_requests']} | "
            f"Hit Ratio: {summary['hit_ratio_pct']}% | "
            f"Origin Offload: {summary['origin_offload_pct']}% | "
            f"Avg Latency: {summary['avg_latency_ms']} ms"
        )


def main() -> None:
    demo_dir = ROOT_DIR / "test-temp" / f"demo-{uuid4().hex[:6]}"
    origin_dir = demo_dir / "origin"
    seed_default_assets(
        OriginSettings(storage_dir=origin_dir, db_path=demo_dir / "origin.db")
    )

    p_origin, p_e1, p_e2, p_e3, p_gw = (free_port() for _ in range(5))
    procs: list[subprocess.Popen[bytes]] = []

    def spawn(module: str, port: int, extra_env: dict[str, str]) -> subprocess.Popen[bytes]:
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
        wait_ready(port)
        return proc

    print("Booting isolated EdgeFlow CDN demo cluster...")
    try:
        spawn(
            "backend.origin.app:app",
            p_origin,
            {
                "EDGEFLOW_ORIGIN_STORAGE_DIR": str(origin_dir),
                "EDGEFLOW_ORIGIN_DB_PATH": str(demo_dir / "origin.db"),
            },
        )
        e1_proc = spawn(
            "backend.edge.app:app",
            p_e1,
            {
                "EDGEFLOW_EDGE_EDGE_ID": "edge-1",
                "EDGEFLOW_EDGE_REGION": "us-east",
                "EDGEFLOW_EDGE_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_EDGE_STORAGE_DIR": str(demo_dir / "edge-1"),
                "EDGEFLOW_EDGE_DB_PATH": str(demo_dir / "edge-1" / "cache.db"),
            },
        )
        spawn(
            "backend.edge.app:app",
            p_e2,
            {
                "EDGEFLOW_EDGE_EDGE_ID": "edge-2",
                "EDGEFLOW_EDGE_REGION": "eu-west",
                "EDGEFLOW_EDGE_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_EDGE_STORAGE_DIR": str(demo_dir / "edge-2"),
                "EDGEFLOW_EDGE_DB_PATH": str(demo_dir / "edge-2" / "cache.db"),
            },
        )
        spawn(
            "backend.edge.app:app",
            p_e3,
            {
                "EDGEFLOW_EDGE_EDGE_ID": "edge-3",
                "EDGEFLOW_EDGE_REGION": "ap-south",
                "EDGEFLOW_EDGE_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_EDGE_STORAGE_DIR": str(demo_dir / "edge-3"),
                "EDGEFLOW_EDGE_DB_PATH": str(demo_dir / "edge-3" / "cache.db"),
            },
        )
        edges_cfg = json.dumps(
            [
                {"id": "edge-1", "region": "us-east", "url": f"http://127.0.0.1:{p_e1}"},
                {"id": "edge-2", "region": "eu-west", "url": f"http://127.0.0.1:{p_e2}"},
                {"id": "edge-3", "region": "ap-south", "url": f"http://127.0.0.1:{p_e3}"},
            ]
        )
        spawn(
            "backend.gateway.app:app",
            p_gw,
            {
                "EDGEFLOW_GATEWAY_ORIGIN_URL": f"http://127.0.0.1:{p_origin}",
                "EDGEFLOW_GATEWAY_DB_PATH": str(demo_dir / "gateway.db"),
                "EDGEFLOW_GATEWAY_EDGES": edges_cfg,
            },
        )
        print(f"Cluster ready! Origin=:{p_origin}, Edges=:{p_e1}/{p_e2}/{p_e3}, Gateway=:{p_gw}")
        asyncio.run(run_scenarios(f"http://127.0.0.1:{p_origin}", f"http://127.0.0.1:{p_gw}", e1_proc))
        print("\nDemo completed successfully!")
    finally:
        for p in reversed(procs):
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
        shutil.rmtree(demo_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
