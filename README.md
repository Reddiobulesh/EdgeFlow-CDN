# EdgeFlow CDN

A locally running, fault-tolerant Content Delivery Network (CDN) built with **Python (FastAPI + HTTPX + SQLite)** and a **React + TypeScript** Control Plane dashboard.

EdgeFlow CDN runs **1 authoritative Origin server**, **3 regional Edge PoP servers** (`edge-1` `us-east`, `edge-2` `eu-west`, `edge-3` `ap-south`), and **1 intelligent CDN Gateway** on a single machine.

---

## Architecture

```text
                    +-----------------------------------+
                    |   React + TypeScript Dashboard    |
                    |      http://127.0.0.1:5173        |
                    +-----------------+-----------------+
                                      |
                                      v
+--------------+    +-----------------------------------+
| HTTP Client  +--->+       EdgeFlow CDN Gateway        |
| (curl/demo)  |    |        http://127.0.0.1:8000      |
+--------------+    |  - Region + Rendezvous Routing    |
                    |  - Health Loop & Circuit Breaker  |
                    |  - Automatic Edge Failover        |
                    |  - Purge Fan-Out & SQLite Logs    |
                    +---+-------------+-------------+---+
                        |             |             |
          +-------------+             |             +-------------+
          v                           v                           v
+-------------------+       +-------------------+       +-------------------+
| Edge-1 (us-east)  |       | Edge-2 (eu-west)  |       | Edge-3 (ap-south) |
| 127.0.0.1:8101    |       | 127.0.0.1:8102    |       | 127.0.0.1:8103    |
| SQLite + LRU Disk |       | SQLite + LRU Disk |       | SQLite + LRU Disk |
+---------+---------+       +---------+---------+       +---------+---------+
          |                           |                           |
          +-------------+-------------+-------------+-------------+
                        |  (Only on MISS / Revalidate / Bypass)
                        v
            +-----------------------------------+
            |      EdgeFlow Origin Server       |
            |       http://127.0.0.1:8001       |
            |  - Authoritative Files & ETags    |
            |  - Range / HEAD / 304 Support     |
            |  - Fault & Delay Simulation       |
            |  - SQLite Asset Registry          |
            +-----------------------------------+
```

---

## Project Structure

```text
EdgeFlow-CDN/
├── backend/
│   ├── common/
│   │   ├── cache_control.py   # Cache-Control header parser (max-age, s-maxage, no-store, no-cache, stale-if-error)
│   │   ├── db.py              # SQLite stores (WAL mode) for Origin, Edge caches, and Gateway analytics
│   │   ├── hashing.py         # Rendezvous (HRW) consistent hashing for cache locality
│   │   └── security.py        # Safe path resolution, streaming SHA-256 hashing, admin API key check
│   ├── origin/
│   │   ├── app.py             # Authoritative Origin server + asset management & fault simulator
│   │   └── config.py          # Origin settings (pydantic-settings)
│   ├── edge/
│   │   ├── app.py             # Single reusable Edge PoP factory (LRU, singleflight, 304, stale-if-error)
│   │   └── config.py          # Parameterized Edge settings per instance
│   ├── gateway/
│   │   ├── app.py             # Gateway routing, circuit breaker, failover, purge fan-out, analytics API
│   │   └── config.py          # Gateway settings & registered edge topology
│   └── runner.py              # Single-command launcher for all 5 backend servers
├── frontend/                  # React + TypeScript + Vite Control Plane UI
│   ├── src/
│   │   ├── App.tsx            # Topology, Request/Stampede Simulator, Origin Chaos, SQLite Cache Inspector
│   │   ├── api.ts             # Typed API client for Gateway & Origin
│   │   └── styles.css
│   └── package.json
├── scripts/
│   ├── demo.py                # End-to-end automated proof script demonstrating all CDN capabilities
│   └── seed_origin.py         # Seeds realistic HTML/CSS/JS/SVG/JSON/TXT sample website assets
├── tests/
│   ├── conftest.py            # Isolated workspace fixtures
│   ├── test_origin.py         # Origin serving, ETag 304, HEAD, Range, traversal protection, auth
│   ├── test_edge_cache.py     # HIT/MISS, 304 revalidation, no-store, LRU eviction, persistence, singleflight, stale-if-error, 404 negative cache
│   ├── test_gateway_routing.py# Rendezvous locality, region affinity, failover, circuit breaker, purge fan-out, analytics
│   └── test_end_to_end.py     # Live 5-process TCP HTTP integration test
├── pytest.ini
└── requirements.txt
```

---

## How to Run

### 1. Backend Setup & Launch (All 5 Servers)

```bash
# Activate virtual environment (or create one with: python -m venv .venv)
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt

# Starts Origin (:8001), Edge-1 (:8101), Edge-2 (:8102), Edge-3 (:8103), Gateway (:8000)
python -m backend.runner
```

This automatically seeds sample website files (`index.html`, `styles/main.css`, `scripts/app.js`, `images/logo.svg`, `docs/guide.txt`, `config/flags.json`, `private/session.json`) into `storage/origin/`.

### 2. Frontend Dashboard (Optional UI Control Plane)

In a second terminal (while `backend.runner` is running):

```bash
cd frontend
npm install
npm run dev
```

Open **http://127.0.0.1:5173** in your browser to inspect live edge health, fire single or 20x concurrent burst requests, simulate Origin latency or 503 outages, edit Origin files, purge caches, and inspect SQLite cache entries and request logs.

### 3. Run Automated Tests

```bash
python -m pytest
```

*(If running in a restricted Windows sandbox where `%TEMP%` is not writable, pass `--basetemp=test-temp`.)*

### 4. Run the Automated Demo Script

No separate server setup required — the demo boots an isolated 5-server cluster on free ephemeral ports, executes 7 live scenarios, and cleans up after itself:

```bash
python -m scripts.demo
```

---

## What We Decided to Build and Why

A real CDN must do much more than copy files on request. Below are the core engineering problems we identified and how EdgeFlow handles them:

1. **Rendezvous (HRW) Hashing + Regional Affinity instead of Round-Robin**
   - *Why*: Naive round-robin distributes requests for the same file across all 3 edges, turning 3 requests for `styles/main.css` into 3 cache misses and 3 Origin hits.
   - *Design*: If `X-Client-Region` (or `?region=`) is given, the Gateway prefers the healthy edge in that region (`us-east` -> `edge-1`, `eu-west` -> `edge-2`, `ap-south` -> `edge-3`). Otherwise (or for fallback), **Rendezvous Hashing** deterministically maps a file path to the same primary edge, keeping caches warm and moving only ~1/N keys if an edge goes down.

2. **Automatic Failover & Circuit Breaker**
   - *Why*: Health checks before every request add latency and still don't protect against an edge dying mid-request.
   - *Design*: The Gateway runs a background health probe loop and tracks consecutive failures per edge. If a selected edge fails or returns `502/503/504`, the Gateway trips its circuit breaker (`open_circuit` for a cooldown window) and **transparently retries the request on the next healthy candidate edge** (`X-Failover-Attempts`).

3. **Singleflight Request Coalescing (Cache Stampede Protection)**
   - *Why*: When a popular file expires or starts cold and 50 visitors request it simultaneously, all 50 would hit the Origin at once and overload it.
   - *Design*: Each Edge server maintains per-key `asyncio.Lock` coalescing. Only 1 request fetches from Origin (`X-Cache: MISS`); concurrent followers wait for that fetch and receive the cached result (`X-Cache: HIT-COALESCED`).

4. **HTTP Cache-Control Semantics & Conditional Revalidation (`304`)**
   - *Why*: Blindly caching every file for a fixed 60 seconds violates origin intent and wastes bandwidth on unchanged files after TTL expiry.
   - *Design*: Edge parses `s-maxage`, `max-age`, `no-store`, `private`, `no-cache`, and `stale-if-error`. `no-store`/`private` responses return `X-Cache: BYPASS`. When a cached file expires (or has `no-cache`), the Edge sends `If-None-Match` / `If-Modified-Since` to Origin; if Origin replies `304 Not Modified`, Edge refreshes its TTL (`X-Cache: REVALIDATED`) without re-downloading the body. Clients also receive `304` directly from Edge when their `If-None-Match` matches.

5. **Stale-If-Error Resilience**
   - *Why*: If the Origin crashes or becomes unreachable after a file's TTL expires, returning `502` unnecessarily breaks visitors even though the edge still holds a valid previous copy.
   - *Design*: Within the `stale-if-error` window, if Origin fails or returns `5xx`, the Edge serves the cached file with `X-Cache: STALE` and `Warning: 110 - "Response is Stale"`.

6. **Bounded Storage, LRU Eviction & SQLite Persistence**
   - *Why*: In-memory cache metadata is lost when an edge restarts, and unbounded disk caching eventually fills the server disk.
   - *Design*: Each Edge persists its cache index in SQLite (`WAL` mode) alongside disk objects, so warm caches survive restarts. Before writing a new entry, Edge enforces `max_cache_bytes` and `max_cache_items` by evicting the least-recently-accessed entries (`last_accessed ASC`) from both SQLite and disk.

7. **Atomic Cache Writes & Streaming Hashing**
   - *Why*: Writing directly to the target cache file risks serving truncated files during concurrent reads or interrupted downloads, and `read_bytes()` on a 50 MB file spikes memory.
   - *Design*: Origin hashes files in 64 KB chunks. Edges write incoming payloads to a unique `.tmp` file and atomically swap via `os.replace`.

8. **Negative Caching (`404` Shielding)**
   - *Why*: Repeated requests for missing files (`/favicon.ico`, broken links, scanner bots) would otherwise hit the Origin every single time.
   - *Design*: Edges cache `404` responses briefly (`negative_cache_ttl_seconds = 5`) and serve `X-Cache: NEGATIVE-HIT` until expiry or purge.

9. **Multi-Edge Cache Purge Fan-Out & Security**
   - *Why*: Updating a file on Origin before TTL expiry leaves stale content on edges unless invalidated across **all** edges.
   - *Design*: Gateway exposes `POST /api/purge` (single file, prefix, or full purge) and fans out invalidations concurrently to all edges, recording an audit log in SQLite. Admin endpoints (purge, Origin upload/delete, fault simulation) require `X-Admin-Key`. Path resolution (`resolve_safe_path`) blocks `..`, `%2f`, backslashes, and null bytes across all services.

10. **Single Parameterized Edge Codebase**
    - *Design*: All 3+ edge servers share `backend/edge/app.py` (`create_edge_app`) configured via environment variables (`EDGEFLOW_EDGE_*`) — zero duplicated edge code.

---

## What We Deliberately Left Out and Why

- **GeoDNS / Anycast BGP Routing**: Everything runs on a single machine (`127.0.0.1`), so geographic proximity is simulated via `X-Client-Region` / `?region=` headers rather than DNS or BGP.
- **TLS Termination (HTTPS) & HTTP/2 / HTTP/3**: Local HTTP/1.1 loopback ports avoid certificate trust setup friction while keeping headers and responses inspectable.
- **Peer-to-Peer Edge Cache Sharing (Origin Shield Hierarchy)**: Edges pull directly from Origin rather than querying sibling edges on miss; Rendezvous Hashing already concentrates requests for each key on one edge.
- **On-the-Fly Compression (Gzip/Brotli) & Media Optimization**: Left out to keep byte-range (`206`) serving, ETag integrity, and cache size accounting exact and transparent.
- **Background `stale-while-revalidate` Refresh**: `cache_control.py` parses `stale-while-revalidate`, while request-path synchronous revalidation + `stale-if-error` were implemented for deterministic testing.
- **Production Auth / RBAC (JWT/OAuth)**: Replaced by a configurable shared `X-Admin-Key` header (`edgeflow-admin-key` by default) to keep local setup effortless while still guarding admin operations.

---

## Assumptions & Limits

- **Single-Host Loopback**: Assumes `127.0.0.1` ports `8000` (Gateway), `8001` (Origin), `8101–8103` (Edges), and `5173` (Dashboard) are available.
- **File & Cache Limits**: Origin rejects files larger than `50 MB` (`EDGEFLOW_ORIGIN_MAX_FILE_SIZE`); each Edge defaults to `10 MB` / `500` items (`EDGEFLOW_EDGE_MAX_CACHE_BYTES`, `EDGEFLOW_EDGE_MAX_CACHE_ITEMS`). Files larger than `max_cache_bytes` are served with `X-Cache: BYPASS`.
- **Single Gateway**: The Gateway itself is a single entry process (no multi-gateway active-active clustering in a single-computer assessment).
- **Cache Key Normalization**: Cache keys are normalized relative file paths (`file_path`); query strings are not part of the cache key (so client `?region=` or browser cache-busters do not fragment the cache).

---

## API Quick Reference

| Service | Endpoint | Purpose |
| :--- | :--- | :--- |
| Gateway (`:8000`) | `GET/HEAD /files/{path}` | Fetch asset (`X-Client-Region`, `If-None-Match`, `Range` supported) |
| Gateway (`:8000`) | `GET /edges/health` | Live health check of Gateway, Origin, and all 3 Edges |
| Gateway (`:8000`) | `GET /api/edges/caches` | Inspect cached SQLite entries across all Edges |
| Gateway (`:8000`) | `POST /api/purge` | Fan-out purge (`{file_path \| prefix \| purge_all}`) *(requires `X-Admin-Key`)* |
| Gateway (`:8000`) | `GET /api/analytics/summary` | Cache hit ratio, Origin offload %, latency, top files |
| Origin (`:8001`) | `GET/HEAD /files/{path}` | Authoritative asset serving with `ETag`, `304`, `206 Range` |
| Origin (`:8001`) | `PUT /api/origin/assets/{path}` | Create/update Origin file & `Cache-Control` *(requires `X-Admin-Key`)* |
| Origin (`:8001`) | `POST /api/origin/simulate` | Simulate Origin latency (`ms`) or outage (`503`) *(requires `X-Admin-Key`)* |
