"""SQLite persistence layer for Origin registry, Edge cache index, and Gateway analytics."""

import json
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any


def _fmt_ts(ts: float | None) -> str:
    """Format a Unix timestamp into human-readable local time for SQLite viewers."""
    if not ts:
        return ""
    try:
        return datetime.fromtimestamp(float(ts)).strftime("%Y-%m-%d %H:%M:%S")
    except (ValueError, OSError, OverflowError):
        return ""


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


class UnifiedMasterDB:
    """Single-file unified SQLite database for executive reporting and DB Browser for SQLite.

    Uses journal_mode=DELETE so every committed transaction writes straight into the .db file
    with no pending -wal sidecar buffer hidden from external GUI viewers.
    """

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
            self._conn.execute("PRAGMA journal_mode=DELETE;")
            self._conn.execute("PRAGMA synchronous=OFF;")
            self._conn.execute("PRAGMA temp_store=MEMORY;")
            self._conn.execute("PRAGMA busy_timeout=5000;")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS ceo_kpi_summary (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    total_requests INTEGER NOT NULL DEFAULT 0,
                    cache_hits INTEGER NOT NULL DEFAULT 0,
                    stale_served INTEGER NOT NULL DEFAULT 0,
                    origin_fetches INTEGER NOT NULL DEFAULT 0,
                    hit_ratio_pct REAL NOT NULL DEFAULT 0.0,
                    origin_offload_pct REAL NOT NULL DEFAULT 0.0,
                    avg_latency_ms REAL NOT NULL DEFAULT 0.0,
                    total_bytes_served INTEGER NOT NULL DEFAULT 0,
                    healthy_edges INTEGER NOT NULL DEFAULT 0,
                    total_edges INTEGER NOT NULL DEFAULT 0,
                    total_origin_assets INTEGER NOT NULL DEFAULT 0,
                    total_cached_objects INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS request_logs (
                    id INTEGER PRIMARY KEY,
                    recorded_at TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    method TEXT NOT NULL,
                    client_region TEXT NOT NULL,
                    edge_id TEXT NOT NULL,
                    cache_status TEXT NOT NULL,
                    status_code INTEGER NOT NULL,
                    latency_ms REAL NOT NULL,
                    bytes_served INTEGER NOT NULL,
                    origin_contacted TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS origin_assets (
                    file_path TEXT PRIMARY KEY,
                    size_bytes INTEGER NOT NULL,
                    content_type TEXT NOT NULL,
                    etag TEXT NOT NULL,
                    cache_control TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS edge_cache_entries (
                    edge_id TEXT NOT NULL,
                    region TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    hit_count INTEGER NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    status_code INTEGER NOT NULL,
                    is_fresh TEXT NOT NULL,
                    ttl_remaining_sec REAL NOT NULL,
                    cache_control TEXT NOT NULL,
                    etag TEXT NOT NULL,
                    is_negative TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    last_accessed TEXT NOT NULL,
                    PRIMARY KEY (edge_id, file_path)
                );

                CREATE TABLE IF NOT EXISTS edge_cluster_status (
                    edge_id TEXT PRIMARY KEY,
                    region TEXT NOT NULL,
                    url TEXT NOT NULL,
                    status TEXT NOT NULL,
                    cached_items INTEGER NOT NULL DEFAULT 0,
                    cache_bytes INTEGER NOT NULL DEFAULT 0,
                    max_cache_bytes INTEGER NOT NULL DEFAULT 0,
                    hits INTEGER NOT NULL DEFAULT 0,
                    misses INTEGER NOT NULL DEFAULT 0,
                    coalesced_hits INTEGER NOT NULL DEFAULT 0,
                    evictions INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS purge_logs (
                    id INTEGER PRIMARY KEY,
                    purged_at TEXT NOT NULL,
                    target TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    results_json TEXT NOT NULL
                );
                """
            )
            self._conn.commit()

    def sync_snapshot(
        self,
        *,
        summary: dict[str, Any],
        requests: list[dict[str, Any]],
        purges: list[dict[str, Any]],
        origin_assets: list[dict[str, Any]] | None = None,
        edge_caches: list[dict[str, Any]] | None = None,
        edge_states: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        """Atomically mirror all Gateway, Origin, and Edge PoP telemetry into the unified DB."""
        now_str = _fmt_ts(time.time())
        with self._lock:
            self._conn.execute("DELETE FROM request_logs")
            self._conn.executemany(
                """
                INSERT INTO request_logs (
                    id, recorded_at, file_path, method, client_region, edge_id,
                    cache_status, status_code, latency_ms, bytes_served, origin_contacted
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        int(r["id"]),
                        _fmt_ts(r.get("timestamp")),
                        str(r.get("file_path", "")),
                        str(r.get("method", "GET")),
                        str(r.get("client_region", "auto")),
                        str(r.get("edge_id", "")),
                        str(r.get("cache_status", "")),
                        int(r.get("status_code", 200)),
                        float(r.get("latency_ms", 0.0)),
                        int(r.get("bytes_served", 0)),
                        "YES" if r.get("origin_contacted") else "NO",
                    )
                    for r in requests
                ],
            )

            self._conn.execute("DELETE FROM purge_logs")
            self._conn.executemany(
                """
                INSERT INTO purge_logs (id, purged_at, target, mode, results_json)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    (
                        int(p["id"]),
                        _fmt_ts(p.get("timestamp")),
                        str(p.get("target", "")),
                        str(p.get("mode", "")),
                        json.dumps(p.get("results", {})),
                    )
                    for p in purges
                ],
            )

            if origin_assets is not None:
                self._conn.execute("DELETE FROM origin_assets")
                self._conn.executemany(
                    """
                    INSERT INTO origin_assets (
                        file_path, size_bytes, content_type, etag, cache_control, version, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            str(a.get("file_path", "")),
                            int(a.get("size_bytes", 0)),
                            str(a.get("content_type", "")),
                            str(a.get("etag", "")),
                            str(a.get("cache_control", "")),
                            int(a.get("version", 1)),
                            _fmt_ts(a.get("updated_at")),
                        )
                        for a in origin_assets
                    ],
                )

            if edge_caches is not None:
                self._conn.execute("DELETE FROM edge_cache_entries")
                entry_rows: list[tuple[Any, ...]] = []
                cluster_rows: list[tuple[Any, ...]] = []
                for ec in edge_caches:
                    eid = str(ec.get("edge_id", ""))
                    region = str(ec.get("region", ""))
                    state_info = (edge_states or {}).get(eid, {})
                    metrics = ec.get("metrics") or {}
                    status_str = (
                        "healthy"
                        if ec.get("reachable", True)
                        else str(state_info.get("status", "offline"))
                    )
                    cluster_rows.append(
                        (
                            eid,
                            region,
                            str(state_info.get("url", "")),
                            status_str,
                            int(ec.get("cached_items", len(ec.get("entries", [])))),
                            int(ec.get("cache_bytes", 0)),
                            int(ec.get("max_cache_bytes", 0)),
                            int(metrics.get("hits", 0)),
                            int(metrics.get("misses", 0)),
                            int(metrics.get("coalesced_hits", 0)),
                            int(metrics.get("evictions", 0)),
                            now_str,
                        )
                    )
                    for item in ec.get("entries", []):
                        entry_rows.append(
                            (
                                eid,
                                region,
                                str(item.get("file_path", "")),
                                int(item.get("hit_count", 0)),
                                int(item.get("size_bytes", 0)),
                                int(item.get("status_code", 200)),
                                "FRESH" if item.get("is_fresh") else "STALE/EXPIRED",
                                float(item.get("ttl_remaining_sec", 0.0)),
                                str(item.get("cache_control", "")),
                                str(item.get("etag", "")),
                                "YES" if item.get("is_negative") else "NO",
                                _fmt_ts(item.get("expires_at")),
                                _fmt_ts(item.get("last_accessed")),
                            )
                        )
                self._conn.executemany(
                    """
                    INSERT INTO edge_cache_entries (
                        edge_id, region, file_path, hit_count, size_bytes, status_code,
                        is_fresh, ttl_remaining_sec, cache_control, etag, is_negative,
                        expires_at, last_accessed
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    entry_rows,
                )
                self._conn.execute("DELETE FROM edge_cluster_status")
                self._conn.executemany(
                    """
                    INSERT INTO edge_cluster_status (
                        edge_id, region, url, status, cached_items, cache_bytes,
                        max_cache_bytes, hits, misses, coalesced_hits, evictions, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    cluster_rows,
                )

            origin_count = int(
                self._conn.execute("SELECT COUNT(*) FROM origin_assets").fetchone()[0]
            )
            cached_count = int(
                self._conn.execute("SELECT COUNT(*) FROM edge_cache_entries").fetchone()[0]
            )
            healthy_edges = sum(
                1 for s in (edge_states or {}).values() if s.get("status") == "healthy"
            )
            total_edges = len(edge_states or {})

            self._conn.execute(
                """
                INSERT INTO ceo_kpi_summary (
                    id, total_requests, cache_hits, stale_served, origin_fetches,
                    hit_ratio_pct, origin_offload_pct, avg_latency_ms, total_bytes_served,
                    healthy_edges, total_edges, total_origin_assets, total_cached_objects,
                    updated_at
                ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    total_requests = excluded.total_requests,
                    cache_hits = excluded.cache_hits,
                    stale_served = excluded.stale_served,
                    origin_fetches = excluded.origin_fetches,
                    hit_ratio_pct = excluded.hit_ratio_pct,
                    origin_offload_pct = excluded.origin_offload_pct,
                    avg_latency_ms = excluded.avg_latency_ms,
                    total_bytes_served = excluded.total_bytes_served,
                    healthy_edges = excluded.healthy_edges,
                    total_edges = excluded.total_edges,
                    total_origin_assets = excluded.total_origin_assets,
                    total_cached_objects = excluded.total_cached_objects,
                    updated_at = excluded.updated_at;
                """,
                (
                    int(summary.get("total_requests", 0)),
                    int(summary.get("cache_hits", 0)),
                    int(summary.get("stale_served", 0)),
                    int(summary.get("origin_fetches", 0)),
                    float(summary.get("hit_ratio_pct", 0.0)),
                    float(summary.get("origin_offload_pct", 0.0)),
                    float(summary.get("avg_latency_ms", 0.0)),
                    int(summary.get("total_bytes_served", 0)),
                    healthy_edges,
                    total_edges,
                    origin_count,
                    cached_count,
                    now_str,
                ),
            )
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
            self._conn.close()
