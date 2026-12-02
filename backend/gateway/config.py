"""Configuration for the EdgeFlow CDN Gateway."""

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent.parent


def default_edges() -> list[dict[str, str]]:
    return [
        {"id": "edge-1", "region": "us-east", "url": "http://127.0.0.1:8101"},
        {"id": "edge-2", "region": "eu-west", "url": "http://127.0.0.1:8102"},
        {"id": "edge-3", "region": "ap-south", "url": "http://127.0.0.1:8103"},
    ]


class GatewaySettings(BaseSettings):
    """Settings for the CDN Gateway."""

    model_config = SettingsConfigDict(env_prefix="EDGEFLOW_GATEWAY_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = 8000
    origin_url: str = "http://127.0.0.1:8001"
    db_path: Path = BASE_DIR / "storage" / "gateway.db"
    request_timeout_seconds: float = 5.0
    health_probe_interval_seconds: float = 3.0
    circuit_failure_threshold: int = 2
    circuit_cooldown_seconds: float = 5.0
    admin_key: str = "edgeflow-admin-key"
    edges: list[dict[str, str]] = Field(default_factory=default_edges)
