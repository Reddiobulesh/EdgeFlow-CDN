"""Configuration for the EdgeFlow Origin Server."""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent.parent


class OriginSettings(BaseSettings):
    """Settings for the authoritative Origin Server."""

    model_config = SettingsConfigDict(env_prefix="EDGEFLOW_ORIGIN_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = 8001
    storage_dir: Path = BASE_DIR / "storage" / "origin"
    db_path: Path = BASE_DIR / "storage" / "origin.db"
    max_file_size: int = 50 * 1024 * 1024
    default_cache_control: str = "public, max-age=30, stale-if-error=300"
    admin_key: str = "edgeflow-admin-key"
