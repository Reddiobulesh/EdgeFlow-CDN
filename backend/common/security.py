"""Security, safe path resolution, and streaming hashing helpers."""

import hashlib
import hmac
from pathlib import Path
from urllib.parse import unquote

from fastapi import HTTPException


def resolve_safe_path(
    root: Path,
    file_path: str,
    *,
    require_exists: bool = False,
    forbidden_detail: str = "Access outside storage root is forbidden",
) -> Path:
    """Validate and resolve a relative asset path strictly within `root`.

    Rejects empty paths, null bytes, backslashes, URL-encoded traversal attempts,
    and any path that escapes `root` after resolution.
    """
    if not file_path:
        raise HTTPException(status_code=400, detail="Invalid file path")

    decoded = unquote(file_path)
    if (
        "\x00" in file_path
        or "\x00" in decoded
        or "\\" in file_path
        or "\\" in decoded
        or decoded.startswith("/")
    ):
        raise HTTPException(status_code=400, detail="Invalid file path")

    normalized_parts = [part for part in decoded.split("/") if part not in ("", ".")]
    if not normalized_parts or any(part == ".." for part in normalized_parts):
        raise HTTPException(status_code=403, detail=forbidden_detail)

    resolved_root = root.resolve()
    requested = (resolved_root / "/".join(normalized_parts)).resolve()

    try:
        requested.relative_to(resolved_root)
    except ValueError:
        raise HTTPException(status_code=403, detail=forbidden_detail)

    if require_exists and not requested.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    return requested


def sha256_file(path: Path, chunk_size: int = 65536) -> str:
    """Compute SHA-256 hex digest of a file using bounded-memory streaming reads."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(data: bytes) -> str:
    """Compute SHA-256 hex digest of an in-memory byte buffer."""
    return hashlib.sha256(data).hexdigest()


def verify_admin_key(provided: str | None, expected: str) -> None:
    """Enforce constant-time admin API key validation on privileged endpoints."""
    if not expected:
        return
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing admin API key")
