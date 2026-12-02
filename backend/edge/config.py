"""Configuration for a reusable EdgeFlow Edge Server instance."""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent.parent


class EdgeSettings(BaseSettings):
    """Settings for a single Edge PoP (Point of Presence) server."""

    model_config = SettingsConfigDict(env_prefix="EDGEFLOW_EDGE_", extra="ignore")

    edge_id: str = "edge-1"
    region: str = "us-east"
    host: str = "127.0.0.1"
    port: int = 8101
    origin_url: str = "http://127.0.0.1:8001"
    storage_dir: Path | None = None
    db_path: Path | None = None
    default_ttl_seconds: int = 30
    negative_cache_ttl_seconds: int = 5
    default_stale_if_error_seconds: int = 300
    max_cache_bytes: int = 10 * 1024 * 1024  # 10 MB per edge PoP
    max_cache_items: int = 500
    origin_timeout_seconds: float = 5.0
    admin_key: str = "edgeflow-admin-key"

    def resolved_storage_dir(self) -> Path:
        return self.storage_dir or (BASE_DIR / "storage" / self.edge_id)

    def resolved_db_path(self) -> Path:
        return self.db_path or (self.resolved_storage_dir() / "cache.db")
