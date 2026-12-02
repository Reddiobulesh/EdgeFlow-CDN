"""Unified local process runner for Origin + 3 Edge Servers + CDN Gateway."""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import httpx

BASE_DIR = Path(__file__).resolve().parent.parent

SERVICES = [
    {
        "name": "origin",
        "module": "backend.origin.app:app",
        "host": "127.0.0.1",
        "port": 8001,
        "env": {},
    },
    {
        "name": "edge-1 (us-east)",
        "module": "backend.edge.app:app",
        "host": "127.0.0.1",
        "port": 8101,
        "env": {
            "EDGEFLOW_EDGE_EDGE_ID": "edge-1",
            "EDGEFLOW_EDGE_REGION": "us-east",
            "EDGEFLOW_EDGE_PORT": "8101",
        },
    },
    {
        "name": "edge-2 (eu-west)",
        "module": "backend.edge.app:app",
        "host": "127.0.0.1",
        "port": 8102,
        "env": {
            "EDGEFLOW_EDGE_EDGE_ID": "edge-2",
            "EDGEFLOW_EDGE_REGION": "eu-west",
            "EDGEFLOW_EDGE_PORT": "8102",
        },
    },
    {
        "name": "edge-3 (ap-south)",
        "module": "backend.edge.app:app",
        "host": "127.0.0.1",
        "port": 8103,
        "env": {
            "EDGEFLOW_EDGE_EDGE_ID": "edge-3",
            "EDGEFLOW_EDGE_REGION": "ap-south",
            "EDGEFLOW_EDGE_PORT": "8103",
        },
    },
    {
        "name": "gateway",
        "module": "backend.gateway.app:app",
        "host": "127.0.0.1",
        "port": 8000,
        "env": {},
    },
]


def wait_until_healthy(port: int, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    url = f"http://127.0.0.1:{port}/health"
    while time.time() < deadline:
        try:
            resp = httpx.get(url, timeout=1.0)
            if resp.status_code == 200:
                return True
        except httpx.RequestError:
            pass
        time.sleep(0.25)
    return False


def main() -> None:
    from scripts.seed_origin import seed_default_assets

    seed_default_assets()
    processes: list[tuple[str, subprocess.Popen[bytes]]] = []

    print("Starting EdgeFlow CDN stack (Origin + 3 Edge PoPs + Gateway)...")
    try:
        for svc in SERVICES:
            env = os.environ.copy()
            env.update(svc["env"])
            cmd = [
                sys.executable,
                "-m",
                "uvicorn",
                svc["module"],
                "--host",
                svc["host"],
                "--port",
                str(svc["port"]),
                "--log-level",
                "warning",
            ]
            proc = subprocess.Popen(cmd, cwd=str(BASE_DIR), env=env)
            processes.append((svc["name"], proc))
            if wait_until_healthy(svc["port"]):
                print(f"  [OK] {svc['name']} -> http://{svc['host']}:{svc['port']}")
            else:
                print(f"  [WARN] {svc['name']} did not respond on port {svc['port']} yet")

        print("\nAll services running. Gateway: http://127.0.0.1:8000 | Origin: http://127.0.0.1:8001")
        print("Press Ctrl+C to stop all servers.")
        while True:
            time.sleep(1.0)
            for name, proc in processes:
                if proc.poll() is not None:
                    raise RuntimeError(f"Service '{name}' exited unexpectedly with code {proc.returncode}")
    except (KeyboardInterrupt, RuntimeError) as exc:
        print(f"\nShutting down EdgeFlow CDN ({exc})...")
    finally:
        for _, proc in reversed(processes):
            if proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
        for _, proc in reversed(processes):
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        print("Stopped cleanly.")


if __name__ == "__main__":
    main()
