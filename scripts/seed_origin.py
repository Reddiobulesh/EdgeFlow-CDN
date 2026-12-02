"""Seed realistic sample website files into Origin storage and SQLite registry."""

from pathlib import Path

from backend.common.db import OriginRegistryDB
from backend.common.security import sha256_file
from backend.origin.config import OriginSettings

SAMPLE_ASSETS: list[tuple[str, str, str, str]] = [
    (
        "index.html",
        "text/html",
        "public, max-age=20, stale-if-error=300",
        """<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Acme Storefront - Powered by EdgeFlow CDN</title>
  <link rel="stylesheet" href="/styles/main.css" />
</head>
<body>
  <h1>Welcome to Acme Storefront</h1>
  <p>Served fast from the nearest EdgeFlow edge node.</p>
  <script src="/scripts/app.js"></script>
</body>
</html>
""",
    ),
    (
        "styles/main.css",
        "text/css",
        "public, max-age=60, stale-if-error=600",
        """body {
  font-family: system-ui, -apple-system, sans-serif;
  margin: 0;
  padding: 2rem;
  background: #0f172a;
  color: #f8fafc;
}
h1 { color: #38bdf8; }
""",
    ),
    (
        "scripts/app.js",
        "application/javascript",
        "public, max-age=60, stale-if-error=600",
        """console.log("Acme Storefront bundle loaded via EdgeFlow CDN");
export function formatPrice(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
""",
    ),
    (
        "images/logo.svg",
        "image/svg+xml",
        "public, max-age=120, stale-if-error=600",
        """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" width="120" height="40">
  <rect width="120" height="40" rx="8" fill="#0284c7" />
  <text x="60" y="25" font-family="sans-serif" font-size="14" font-weight="bold" fill="#ffffff" text-anchor="middle">EdgeFlow</text>
</svg>
""",
    ),
    (
        "docs/guide.txt",
        "text/plain",
        "public, max-age=15, stale-if-error=300",
        "EdgeFlow CDN Quick Guide\n- One Origin Server\n- Three Regional Edge PoPs\n- Rendezvous Hashing + Failover\n",
    ),
    (
        "config/flags.json",
        "application/json",
        "public, no-cache, stale-if-error=120",
        '{"darkMode": true, "checkoutV2": true, "bannerText": "Fast global edge delivery"}\n',
    ),
    (
        "private/session.json",
        "application/json",
        "no-store",
        '{"user": "authenticated-session", "sensitive": true}\n',
    ),
]


def seed_default_assets(settings: OriginSettings | None = None) -> list[str]:
    """Ensure sample assets exist on disk and in Origin's SQLite registry."""
    cfg = settings or OriginSettings()
    cfg.storage_dir.mkdir(parents=True, exist_ok=True)
    db = OriginRegistryDB(cfg.db_path)
    seeded: list[str] = []

    try:
        for rel_path, content_type, cache_control, content in SAMPLE_ASSETS:
            target: Path = cfg.storage_dir / rel_path
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8")
            etag = f'"{sha256_file(target)}"'
            existing = db.get_asset(rel_path)
            if existing is None:
                db.upsert_asset(
                    file_path=rel_path,
                    size_bytes=target.stat().st_size,
                    content_type=content_type,
                    etag=etag,
                    cache_control=cache_control,
                )
            seeded.append(rel_path)
    finally:
        db.close()

    return seeded


if __name__ == "__main__":
    files = seed_default_assets()
    print(f"Seeded {len(files)} origin assets: {', '.join(files)}")
