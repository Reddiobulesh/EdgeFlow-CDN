"""SQLite persistence layer for Origin registry, Edge cache index, and Gateway analytics."""

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any


class _BaseSQLiteStore:
    """Thread-safe SQLite store wrapper configured with WAL journaling."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(
            str(self.db_path),
            check_same_thread=False,
            timeout=10.0,
        )
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn.execute("PRAGMA wal_autocheckpoint=1;")
            self._conn.execute("PRAGMA busy_timeout=5000;")

    def checkpoint(self) -> None:
        """Flush WAL journal changes into the main .db file for external SQLite viewers."""
        with self._lock:
            self._conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            self._conn.commit()

    def inspect_tables(self) -> dict[str, Any]:
        """Return database file metadata, table names, and row counts."""
        with self._lock:
            table_rows = self._conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
            ).fetchall()
            tables: list[dict[str, Any]] = []
            for row in table_rows:
                table_name = str(row["name"])
                cnt_row = self._conn.execute(
                    f'SELECT COUNT(*) AS c FROM "{table_name}"'
                ).fetchone()
                tables.append({"name": table_name, "row_count": int(cnt_row["c"])})
        size_bytes = self.db_path.stat().st_size if self.db_path.exists() else 0
        return {
            "db_path": str(self.db_path),
            "size_bytes": size_bytes,
            "tables": tables,
        }

    def close(self) -> None:
        with self._lock:
            self._conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            self._conn.close()


class OriginRegistryDB(_BaseSQLiteStore):
    """Persistent registry of origin assets, custom Cache-Control rules, and versions."""

    def __init__(self, db_path: Path) -> None:
        super().__init__(db_path)
        with self._lock:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS assets (
                    file_path TEXT PRIMARY KEY,
                    size_bytes INTEGER NOT NULL,
                    content_type TEXT NOT NULL,
                    etag TEXT NOT NULL,
                    cache_control TEXT NOT NULL,
                    version INTEGER NOT NULL DEFAULT 1,
                    updated_at REAL NOT NULL
                );
                """
            )
            self._conn.commit()

    def upsert_asset(
        self,
        file_path: str,
        size_bytes: int,
        content_type: str,
        etag: str,
        cache_control: str,
        updated_at: float | None = None,
    ) -> int:
        ts = updated_at if updated_at is not None else time.time()
        with self._lock:
            existing = self._conn.execute(
                "SELECT version FROM assets WHERE file_path = ?",
                (file_path,),
            ).fetchone()
            next_version = (existing["version"] + 1) if existing else 1
            self._conn.execute(
                """
                INSERT INTO assets (
                    file_path, size_bytes, content_type, etag, cache_control, version, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_path) DO UPDATE SET
                    size_bytes = excluded.size_bytes,
                    content_type = excluded.content_type,
                    etag = excluded.etag,
                    cache_control = excluded.cache_control,
                    version = excluded.version,
                    updated_at = excluded.updated_at;
                """,
                (file_path, size_bytes, content_type, etag, cache_control, next_version, ts),
            )
            self._conn.commit()
            return next_version

    def get_asset(self, file_path: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM assets WHERE file_path = ?",
                (file_path,),
            ).fetchone()
            return dict(row) if row else None

    def list_assets(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM assets ORDER BY file_path ASC"
            ).fetchall()
            return [dict(r) for r in rows]

    def delete_asset(self, file_path: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM assets WHERE file_path = ?",
                (file_path,),
            )
            self._conn.commit()
            return cur.rowcount > 0

    def update_cache_control(self, file_path: str, cache_control: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "UPDATE assets SET cache_control = ?, updated_at = ? WHERE file_path = ?",
                (cache_control, time.time(), file_path),
            )
            self._conn.commit()
            return cur.rowcount > 0


class EdgeCacheDB(_BaseSQLiteStore):
    """Persistent SQLite index for edge cached objects, TTLs, and LRU ordering."""

    def __init__(self, db_path: Path) -> None:
        super().__init__(db_path)
        with self._lock:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS cache_entries (
                    file_path TEXT PRIMARY KEY,
                    etag TEXT NOT NULL,
                    last_modified TEXT NOT NULL,
                    content_type TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    cache_control TEXT NOT NULL,
                    cached_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    stale_until REAL NOT NULL,
                    must_revalidate INTEGER NOT NULL DEFAULT 0,
                    last_accessed REAL NOT NULL,
                    hit_count INTEGER NOT NULL DEFAULT 0,
                    status_code INTEGER NOT NULL DEFAULT 200,
                    is_negative INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_edge_lru ON cache_entries(last_accessed ASC);"
            )
            self._conn.commit()

    def get_entry(self, file_path: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM cache_entries WHERE file_path = ?",
                (file_path,),
            ).fetchone()
            return dict(row) if row else None

    def touch_entry(self, file_path: str, accessed_at: float | None = None) -> None:
        ts = accessed_at if accessed_at is not None else time.time()
        with self._lock:
            self._conn.execute(
                """
                UPDATE cache_entries
                SET last_accessed = ?, hit_count = hit_count + 1
                WHERE file_path = ?
                """,
                (ts, file_path),
            )
            self._conn.commit()

    def upsert_entry(
        self,
        *,
        file_path: str,
        etag: str,
        last_modified: str,
        content_type: str,
        size_bytes: int,
        cache_control: str,
        cached_at: float,
        expires_at: float,
        stale_until: float,
        must_revalidate: bool,
        last_accessed: float,
        status_code: int = 200,
        is_negative: bool = False,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO cache_entries (
                    file_path, etag, last_modified, content_type, size_bytes,
                    cache_control, cached_at, expires_at, stale_until,
                    must_revalidate, last_accessed, hit_count, status_code, is_negative
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                ON CONFLICT(file_path) DO UPDATE SET
                    etag = excluded.etag,
                    last_modified = excluded.last_modified,
                    content_type = excluded.content_type,
                    size_bytes = excluded.size_bytes,
                    cache_control = excluded.cache_control,
                    cached_at = excluded.cached_at,
                    expires_at = excluded.expires_at,
                    stale_until = excluded.stale_until,
                    must_revalidate = excluded.must_revalidate,
                    last_accessed = excluded.last_accessed,
                    status_code = excluded.status_code,
                    is_negative = excluded.is_negative;
                """,
                (
                    file_path,
                    etag,
                    last_modified,
                    content_type,
                    size_bytes,
                    cache_control,
                    cached_at,
                    expires_at,
                    stale_until,
                    1 if must_revalidate else 0,
                    last_accessed,
                    status_code,
                    1 if is_negative else 0,
                ),
            )
            self._conn.commit()

    def refresh_entry(
        self,
        *,
        file_path: str,
        etag: str,
        last_modified: str,
        cache_control: str,
        cached_at: float,
        expires_at: float,
        stale_until: float,
        must_revalidate: bool,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                UPDATE cache_entries
                SET etag = ?,
                    last_modified = ?,
                    cache_control = ?,
                    cached_at = ?,
                    expires_at = ?,
                    stale_until = ?,
                    must_revalidate = ?,
                    last_accessed = ?,
                    hit_count = hit_count + 1
                WHERE file_path = ?
                """,
                (
                    etag,
                    last_modified,
                    cache_control,
                    cached_at,
                    expires_at,
                    stale_until,
                    1 if must_revalidate else 0,
                    cached_at,
                    file_path,
                ),
            )
            self._conn.commit()

    def delete_entry(self, file_path: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM cache_entries WHERE file_path = ?",
                (file_path,),
            )
            self._conn.commit()
            return cur.rowcount > 0

    def delete_by_prefix(self, prefix: str) -> list[str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT file_path FROM cache_entries WHERE file_path LIKE ?",
                (f"{prefix}%",),
            ).fetchall()
            paths = [r["file_path"] for r in rows]
            if paths:
                self._conn.execute(
                    "DELETE FROM cache_entries WHERE file_path LIKE ?",
                    (f"{prefix}%",),
                )
                self._conn.commit()
            return paths

    def clear_all(self) -> list[str]:
        with self._lock:
            rows = self._conn.execute("SELECT file_path FROM cache_entries").fetchall()
            paths = [r["file_path"] for r in rows]
            self._conn.execute("DELETE FROM cache_entries")
            self._conn.commit()
            return paths

    def list_entries(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM cache_entries ORDER BY last_accessed DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    def total_bytes_and_count(self) -> tuple[int, int]:
        with self._lock:
            row = self._conn.execute(
                "SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes, COUNT(*) AS cnt FROM cache_entries"
            ).fetchone()
            return int(row["total_bytes"]), int(row["cnt"])

    def list_lru_candidates(self, exclude_path: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            if exclude_path:
                rows = self._conn.execute(
                    "SELECT * FROM cache_entries WHERE file_path != ? ORDER BY last_accessed ASC",
                    (exclude_path,),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM cache_entries ORDER BY last_accessed ASC"
                ).fetchall()
            return [dict(r) for r in rows]


class GatewayAnalyticsDB(_BaseSQLiteStore):
    """Persistent SQLite storage for CDN gateway request logs and purge audits."""

    def __init__(self, db_path: Path) -> None:
        super().__init__(db_path)
        with self._lock:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS request_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp REAL NOT NULL,
                    file_path TEXT NOT NULL,
                    method TEXT NOT NULL,
                    client_region TEXT NOT NULL,
                    edge_id TEXT NOT NULL,
                    cache_status TEXT NOT NULL,
                    status_code INTEGER NOT NULL,
                    latency_ms REAL NOT NULL,
                    bytes_served INTEGER NOT NULL,
                    origin_contacted INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS purge_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp REAL NOT NULL,
                    target TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    results_json TEXT NOT NULL
                );
                """
            )
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_req_ts ON request_logs(timestamp DESC);"
            )
            self._conn.commit()

    def record_request(
        self,
        *,
        file_path: str,
        method: str,
        client_region: str,
        edge_id: str,
        cache_status: str,
        status_code: int,
        latency_ms: float,
        bytes_served: int,
        origin_contacted: bool,
        timestamp: float | None = None,
    ) -> None:
        ts = timestamp if timestamp is not None else time.time()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO request_logs (
                    timestamp, file_path, method, client_region, edge_id,
                    cache_status, status_code, latency_ms, bytes_served, origin_contacted
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ts,
                    file_path,
                    method,
                    client_region,
                    edge_id,
                    cache_status,
                    status_code,
                    round(latency_ms, 2),
                    bytes_served,
                    1 if origin_contacted else 0,
                ),
            )
            self._conn.commit()

    def record_purge(
        self,
        *,
        target: str,
        mode: str,
        results: dict[str, Any],
        timestamp: float | None = None,
    ) -> None:
        ts = timestamp if timestamp is not None else time.time()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO purge_logs (timestamp, target, mode, results_json)
                VALUES (?, ?, ?, ?)
                """,
                (ts, target, mode, json.dumps(results)),
            )
            self._conn.commit()

    def get_summary(self) -> dict[str, Any]:
        with self._lock:
            totals = self._conn.execute(
                """
                SELECT
                    COUNT(*) AS total_requests,
                    SUM(CASE WHEN cache_status IN ('HIT', 'HIT-COALESCED', 'REVALIDATED', 'NEGATIVE-HIT') THEN 1 ELSE 0 END) AS cache_hits,
                    SUM(CASE WHEN cache_status = 'STALE' THEN 1 ELSE 0 END) AS stale_served,
                    SUM(CASE WHEN origin_contacted = 1 THEN 1 ELSE 0 END) AS origin_fetches,
                    COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
                    COALESCE(SUM(bytes_served), 0) AS total_bytes_served
                FROM request_logs
                """
            ).fetchone()

            by_status_rows = self._conn.execute(
                """
                SELECT cache_status, COUNT(*) AS count, COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
                FROM request_logs
                GROUP BY cache_status
                ORDER BY count DESC
                """
            ).fetchall()

            by_edge_rows = self._conn.execute(
                """
                SELECT edge_id, COUNT(*) AS requests,
                       SUM(CASE WHEN cache_status IN ('HIT', 'HIT-COALESCED', 'REVALIDATED', 'NEGATIVE-HIT') THEN 1 ELSE 0 END) AS hits
                FROM request_logs
                GROUP BY edge_id
                ORDER BY edge_id ASC
                """
            ).fetchall()

            top_files_rows = self._conn.execute(
                """
                SELECT file_path, COUNT(*) AS requests,
                       SUM(CASE WHEN cache_status IN ('HIT', 'HIT-COALESCED', 'REVALIDATED', 'NEGATIVE-HIT') THEN 1 ELSE 0 END) AS hits
                FROM request_logs
                GROUP BY file_path
                ORDER BY requests DESC
                LIMIT 10
                """
            ).fetchall()

            total_req = int(totals["total_requests"] or 0)
            hits = int(totals["cache_hits"] or 0)
            origin_fetches = int(totals["origin_fetches"] or 0)

            return {
                "total_requests": total_req,
                "cache_hits": hits,
                "stale_served": int(totals["stale_served"] or 0),
                "origin_fetches": origin_fetches,
                "hit_ratio_pct": round((hits / total_req) * 100, 1) if total_req else 0.0,
                "origin_offload_pct": round(((total_req - origin_fetches) / total_req) * 100, 1)
                if total_req
                else 0.0,
                "avg_latency_ms": round(float(totals["avg_latency_ms"] or 0), 2),
                "total_bytes_served": int(totals["total_bytes_served"] or 0),
                "by_status": [
                    {
                        "cache_status": r["cache_status"],
                        "count": int(r["count"]),
                        "avg_latency_ms": round(float(r["avg_latency_ms"]), 2),
                    }
                    for r in by_status_rows
                ],
                "by_edge": [
                    {
                        "edge_id": r["edge_id"],
                        "requests": int(r["requests"]),
                        "hits": int(r["hits"] or 0),
                    }
                    for r in by_edge_rows
                ],
                "top_files": [
                    {
                        "file_path": r["file_path"],
                        "requests": int(r["requests"]),
                        "hits": int(r["hits"] or 0),
                    }
                    for r in top_files_rows
                ],
            }

    def get_recent_requests(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM request_logs ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_recent_purges(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM purge_logs ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["results"] = json.loads(d.pop("results_json"))
                out.append(d)
            return out

    def clear_logs(self) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM request_logs")
            self._conn.commit()
