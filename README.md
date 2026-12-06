# EdgeFlow CDN

**EdgeFlow CDN** is a real-time, fault-tolerant local Content Delivery Network built with **Python (FastAPI, HTTPX, SQLite)** and a responsive **React + TypeScript + Vite** Control Plane.

It orchestrates **5 live HTTP servers** on a single host—**1 Authoritative Origin**, **3 Regional Edge PoPs** (`edge-1` `us-east`, `edge-2` `eu-west`, `edge-3` `ap-south`), and **1 Intelligent CDN Gateway**—paired with live **Server-Sent Events (SSE)** push telemetry, per-service SQLite persistence, and a **Unified CEO Master SQLite Database** ready for **DB Browser for SQLite**.

---

## Live Demo Video

- **[Watch the Full Live Demo Recording (Google Drive)](https://drive.google.com/file/d/1m30vxm4MOfJ74ZNxgrhuZvTMw1eM8TxY/view?usp=drive_link)** — walks through live regional routing, `20x` Singleflight stampede coalescing, Origin `503` Stale-If-Error resilience, real-time SSE telemetry, SQLite inspection in DB Browser for SQLite, automated tests, and the 7-scenario CLI proof script.

---

## Executive Highlights

| Capability | Implementation |
| :--- | :--- |
| **100% Real HTTP & Disk Caching** | Zero mocked responses: Gateway (`:8000`) routes real HTTP/1.1 requests over pooled HTTPX clients to Edge PoPs (`:8101–:8103`) and Origin (`:8001`). |
| **Real-Time SSE Telemetry Stream** | `GET /api/stream` pushes every live `curl`, browser, or dashboard request directly to the UI in `< 20 ms` (plus optional **Auto-Traffic** live generator). |
| **Deterministic Cache Locality** | Region-affinity (`X-Client-Region` / `?region=`) + **Rendezvous (HRW) Hashing** (`backend/common/hashing.py`) maps each asset consistently to one primary Edge PoP. |
| **Stampede & Outage Shielding** | Per-key `asyncio.Lock` **Singleflight coalescing** (`HIT-COALESCED`), **Circuit Breaker Failover**, and RFC **Stale-If-Error** fallback (`503` -> `200 STALE`). |
| **HTTP Caching Semantics** | Full `Cache-Control` (`s-maxage`, `max-age`, `no-store`, `private`, `no-cache`, `stale-if-error`), `ETag` `304 Not Modified`, `HEAD`, `206 Partial Content`, and `404` Negative Caching. |
| **Live PC File Upload & Preview** | Upload any file (`.png`, `.jpg`, `.svg`, `.html`, `.json`, binary) straight from your PC to Origin and serve + preview it through Edge PoPs immediately. |
| **Unified SQLite + DB Browser** | Per-service WAL SQLite databases auto-sync asynchronously into `storage/edgeflow_cdn.db` with human-readable timestamps and 1-click launch in DB Browser for SQLite. |
| **Responsive Multi-Device UI** | Desktop, tablet, and mobile layouts with Light/Dark themes, interactive pie/timeline charts, animated topology packets, and zero horizontal overflow. |

---

## Technology Stack & Explanations

| Layer | Technologies Used | Purpose in EdgeFlow CDN |
| :--- | :--- | :--- |
| **Backend & Concurrency** | **Python 3.13**, **FastAPI**, **Uvicorn (ASGI)**, **AsyncIO** | Powers all 5 independent CDN HTTP servers (`Origin`, `Gateway`, `Edge-1/2/3`) with non-blocking async request handling, per-key `asyncio.Lock` Singleflight coalescing, and clean REST endpoints. |
| **Inter-Service Networking** | **HTTPX (Pooled AsyncClient)**, **Server-Sent Events (SSE)** | Reuses persistent connection pools for low-latency Gateway -> Edge -> Origin forwarding, background health probes, purge fan-out, and instant `< 20 ms` SSE live telemetry push (`/api/stream`). |
| **Configuration & Security** | **Pydantic Settings**, **SHA-256 Streaming Hashing**, **X-Admin-Key** | Parameterizes the reusable Edge codebase via `EDGEFLOW_*` env vars, generates strong file `ETag`s in 64 KB chunks without memory spikes, and blocks path traversal attacks. |
| **Database & Persistence** | **SQLite 3 (WAL + Unified Master DB)**, **DB Browser for SQLite**, **Atomic Disk I/O** | Persists Origin assets (`origin.db`), Edge LRU cache indexes (`cache.db`), Gateway audit logs (`gateway.db`), and a unified executive database (`edgeflow_cdn.db`) with atomic `.tmp` + `os.replace` writes. |
| **Frontend & UI** | **React 18 (React.js)**, **TypeScript (TSX)**, **JavaScript**, **HTML5**, **CSS3**, **Vite**, **Lucide React** | Builds the responsive 5-page Control Plane with strict TypeScript types, Vite dev proxy (`/gw`, `/orig`), Light/Dark themes, mobile/tablet layouts, and 1-second isolated live clock updates. |
| **Data Visualization & FX** | **HTML5 Canvas**, **SVG**, **CSS3 Keyframe Animations** | Drives the animated network topology & live packet flows, clickable Donut Pie Chart, Latency Timeline Area Graph, rolling KPI counters, and interactive cursor-reactive particle mesh. |
| **Testing, Linting & Tooling** | **Pytest**, **Pytest-AsyncIO**, **Ruff**, **PowerShell**, **Git & GitHub** | Verifies correctness across 19 unit, integration, resilience, and live 5-process E2E tests, enforces Python code quality, and automates one-command local launch (`start.ps1`). |

---

## Architecture

```text
                    +-------------------------------------------+
                    |   React + TypeScript Control Plane UI     |
                    |          http://127.0.0.1:5173            |
                    |   (SSE Live Stream + Charts + SQLite UI)  |
                    +---------------------+---------------------+
                                          |  /gw  &  /api/stream (SSE)
                                          v
+------------------+    +-------------------------------------------+
| HTTP Clients     +--->+         EdgeFlow CDN Gateway              |
| (curl / Browser /|    |          http://127.0.0.1:8000             |
|  scripts/demo)   |    |  - Region Affinity + Rendezvous Hashing   |
+------------------+    |  - Background Health Loop & CircuitBreak  |
                        |  - Transparent Edge Failover              |
                        |  - Multi-Edge Purge Fan-Out               |
                        |  - gateway.db (WAL) -> edgeflow_cdn.db    |
                        +------+--------------+--------------+------+
                               |              |              |
              +----------------+              |              +----------------+
              v                               v                               v
+---------------------------+   +---------------------------+   +---------------------------+
|    Edge-1 (us-east)       |   |    Edge-2 (eu-west)       |   |    Edge-3 (ap-south)      |
|    http://127.0.0.1:8101  |   |    http://127.0.0.1:8102  |   |    http://127.0.0.1:8103  |
| - Disk Objects + SQLite   |   | - Disk Objects + SQLite   |   | - Disk Objects + SQLite   |
| - Singleflight + LRU      |   | - Singleflight + LRU      |   | - Singleflight + LRU      |
+-------------+-------------+   +-------------+-------------+   +-------------+-------------+
              |                               |                               |
              +-------------------------------+-------------------------------+
                                              |  (Only on MISS / 304 Revalidate / BYPASS)
                                              v
                                +-----------------------------------+
                                |      EdgeFlow Origin Server       |
                                |       http://127.0.0.1:8001       |
                                |  - Authoritative Files & ETags    |
                                |  - Binary & Text Uploads          |
                                |  - 206 Range / HEAD / 304 Support |
                                |  - Chaos Fault & Delay Simulator  |
                                |  - origin.db (SQLite Registry)    |
                                +-----------------------------------+
```

---

## Is This Real-Time or Hardcoded?

Every metric, header, file serve, cache eviction, failover, and SQLite row in EdgeFlow CDN is **100% live and dynamically computed**:

- **Real Live Execution**:
  - Starting the stack launches 5 independent FastAPI/Uvicorn servers on ports `8000`, `8001`, `8101`, `8102`, `8103`.
  - Requests hit real Origin/Edge disk storage, compute streaming SHA-256 `ETag`s, parse real HTTP headers, execute real `asyncio.Lock` singleflight coalescing, record latencies, write SQLite rows, and stream events live over `GET /api/stream` (SSE).
  - You can upload any new file from your computer in **Origin & Chaos**, fetch it via `curl` or **Request Lab**, inspect cached bytes on disk, purge it across all Edge PoPs, or simulate an Edge crash / Origin `503` outage and observe real fallback behavior.
- **Explicitly Simulated Parts (Single-Machine Scope)**:
  - **Initial Starter Assets (`scripts/seed_origin.py`)**: Seeds 7 starter sample files (`index.html`, `styles/main.css`, `scripts/app.js`, `images/logo.svg`, `docs/guide.txt`, `config/flags.json`, `private/session.json`) on first boot so the dashboard has real content out of the box—you can edit, delete, or upload your own files at any time.
  - **Geographic Proximity**: Uses `X-Client-Region` / `?region=` headers (`us-east`, `eu-west`, `ap-south`, `auto`) rather than Anycast BGP / GeoDNS.
  - **Origin Latency / Outage Chaos Controls**: Uses `POST /api/origin/simulate` to inject real `asyncio.sleep` delays or HTTP `503` responses on demand.

---

## Quick Start (Windows PowerShell)

### Root Path
```powershell
cd C:\Users\reddi\EdgeFlow-CDN
```

### Option 1: Single-Command Launcher (Recommended)
Clears any duplicate EdgeFlow processes, seeds Origin if needed, launches all 5 backend servers, and starts the Vite dashboard ([start.ps1](start.ps1)):

```powershell
.\start.ps1
```

### Option 2: Run Backend & Frontend in Separate Terminals

**Terminal 1 — Backend Cluster (`:8000`, `:8001`, `:8101–:8103`)**:
```powershell
cd C:\Users\reddi\EdgeFlow-CDN
.\.venv\Scripts\python.exe -m backend.runner
```

**Terminal 2 — React Control Plane (`:5173`)**:
```powershell
cd C:\Users\reddi\EdgeFlow-CDN\frontend
npm run dev
```

Open **`http://127.0.0.1:5173/`** in your desktop, tablet, or phone browser *(use `127.0.0.1` instead of `localhost`)*.

### First-Time Setup (Fresh Machine)
```powershell
cd C:\Users\reddi\EdgeFlow-CDN
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

cd C:\Users\reddi\EdgeFlow-CDN\frontend
npm install
```

---

## SQLite Persistence & DB Browser for SQLite

EdgeFlow persists state in SQLite across all 5 services **plus** a single **Unified CEO Master Database** (`storage/edgeflow_cdn.db`) maintained asynchronously off the request hot path (`journal_mode=DELETE` so GUI viewers see every commit cleanly):

| Database File | Purpose & Tables |
| :--- | :--- |
| `storage/edgeflow_cdn.db` *(Unified Master DB)* | `ceo_kpi_summary`, `request_logs`, `origin_assets`, `edge_cache_entries`, `edge_cluster_status`, `purge_logs` |
| `storage/gateway.db` | `request_logs`, `purge_logs` (`WAL` mode) |
| `storage/origin.db` | `assets` (`WAL` mode) |
| `storage/edge-1/cache.db`, `edge-2/cache.db`, `edge-3/cache.db` | `cache_entries` (`WAL` mode + LRU `last_accessed` index) |

### Opening Your Data in DB Browser for SQLite
1. Open **`http://127.0.0.1:5173/` → Live Analytics** and click **Open Unified DB in DB Browser** *(automatically flushes WAL buffers, syncs all tables, and opens `storage/edgeflow_cdn.db`)*.
2. Or launch manually from PowerShell:
   ```powershell
   & "C:\Program Files\DB Browser for SQLite\DB Browser for SQLite.exe" "C:\Users\reddi\EdgeFlow-CDN\storage\edgeflow_cdn.db"
   ```

---

## Automated Tests, Demo & Verification

- **Watch Video Walkthrough**: **[Live Screen Recording on Google Drive](https://drive.google.com/file/d/1m30vxm4MOfJ74ZNxgrhuZvTMw1eM8TxY/view?usp=drive_link)**
- **Run Automated Test Suite (`pytest`)**:
  ```powershell
  cd C:\Users\reddi\EdgeFlow-CDN
  .\.venv\Scripts\python.exe -m pytest -v --basetemp=test-temp
  ```
- **Run 7-Scenario Automated Live Demo** *(boots an isolated ephemeral 5-server cluster)*:
  ```powershell
  cd C:\Users\reddi\EdgeFlow-CDN
  .\.venv\Scripts\python.exe -m scripts.demo
  ```
- **Run Linter & Production Frontend Build**:
  ```powershell
  .\.venv\Scripts\python.exe -m ruff check backend tests scripts
  npm run build --prefix frontend
  ```

---

## What We Decided to Build and Why (Architecture & Trade-Offs)

1. **Rendezvous (HRW) Hashing + Regional Affinity over Round-Robin**
   - *Trade-off*: Round-robin spreads identical files across all edges, cutting cache efficiency to `1/N`. Combining regional affinity with HRW guarantees deterministic primary routing per asset while shifting only `~1/N` keys if an Edge PoP fails.
2. **Transparent Circuit Breaker & Multi-Edge Failover**
   - *Design*: Background health loops probe every PoP, while inline request handling trips circuit breakers (`502/503/504` or connection errors) and transparently retries the next healthy HRW candidate (`X-Failover-Attempts`).
3. **Singleflight Stampede Protection (`asyncio.Lock` per key)**
   - *Design*: Under a 20–50 concurrent request burst for a cold asset, only 1 upstream Origin fetch executes (`X-Cache: MISS`); all simultaneous waiters receive `X-Cache: HIT-COALESCED`.
4. **Strict HTTP Cache Semantics + Revalidation + Stale-If-Error**
   - *Design*: Honors `s-maxage`, `max-age`, `no-store`, `private`, `no-cache`, `If-None-Match` (`304`), `206 Range` (on both HIT and MISS), `HEAD`, short-TTL `404` negative caching, and `stale-if-error` resilience during Origin `503` outages.
5. **Bounded LRU Storage + Atomic Cache Replacement**
   - *Design*: Streams 64 KB chunks for hashing, writes Edge cache payloads via `.tmp` + `os.replace` atomic swaps, and evicts `last_accessed ASC` entries across both SQLite and disk before exceeding `max_cache_bytes` or `max_cache_items`.
6. **Asynchronous Off-Path Master DB Mirroring + SSE Push**
   - *Design*: Authoritative per-service SQLite stores record writes synchronously in sub-millisecond WAL transactions; syncing into the unified reporting database runs asynchronously in a coalesced background task so CDN `/files/*` responses never stall.
7. **Single Parameterized Edge Codebase**
   - *Design*: All 3 regional PoPs run the exact same reusable `backend/edge/app.py` (`create_edge_app`) parameterized via `EDGEFLOW_EDGE_*` environment variables.

---

## What We Deliberately Left Out & Assumptions / Limits

- **GeoDNS / Anycast BGP**: Replaced by explicit `X-Client-Region` / `?region=` routing on loopback `127.0.0.1`.
- **TLS / HTTP/2 / HTTP/3 Termination**: Kept plaintext HTTP/1.1 locally so `curl`, browser devtools, and raw HTTP headers (`ETag`, `Age`, `X-Cache`, `Content-Range`) remain directly inspectable.
- **On-the-Fly Gzip/Brotli Compression**: Omitted to keep `Content-Range` (`206`) byte offsets and disk cache accounting exact.
- **Single-Host Bounds**: Origin upload cap defaults to `50 MB`; Edge PoP defaults to `10 MB` / `500` items (larger cacheable files serve with `X-Cache: BYPASS`). Admin routes use configurable `X-Admin-Key` (`edgeflow-admin-key`).

---

## Project Structure

```text
EdgeFlow-CDN/
├── backend/
│   ├── common/
│   │   ├── cache_control.py   # RFC Cache-Control parser (max-age, s-maxage, no-store, no-cache, stale-if-error)
│   │   ├── db.py              # SQLite stores: OriginRegistryDB, EdgeCacheDB, GatewayAnalyticsDB, UnifiedMasterDB
│   │   ├── hashing.py         # Rendezvous (HRW) consistent hashing
│   │   └── security.py        # Safe path traversal guard, streaming SHA-256, X-Admin-Key validation
│   ├── origin/                # Authoritative Origin server (assets, binary PC upload, range/304, chaos fault sim)
│   ├── edge/                  # Single reusable Edge PoP factory (LRU, singleflight, negative cache, 304, stale)
│   ├── gateway/               # Gateway router (HRW, failover, purge fan-out, analytics, SSE /api/stream, DB Browser API)
│   └── runner.py              # Unified 5-server process supervisor
├── frontend/                  # Responsive React + TypeScript + Vite Control Plane UI
│   └── src/
│       ├── App.tsx            # 5-page interactive dashboard (Overview, Request Lab, Edge Caches, Origin/Chaos, Analytics)
│       ├── api.ts             # Typed API client + SSE stream + binary upload helper
│       ├── styles.css         # Light/Dark themes, slide-up/hover FX, mobile & tablet responsive layout
│       └── components/        # TopologyCanvas, AnalyticsCharts (Interactive Donut + Timeline), ParticleField, AnimatedNumber
├── scripts/
│   ├── demo.py                # Standalone 7-scenario automated proof script
│   └── seed_origin.py         # Starter sample website asset seeder
├── tests/                     # Origin, Edge Cache, Gateway Routing, and live 5-process E2E tests
├── start.ps1                  # One-command Windows PowerShell cluster + UI launcher
├── pytest.ini
└── requirements.txt
```

---

## API Quick Reference

| Service | Method & Endpoint | Purpose |
| :--- | :--- | :--- |
| Gateway (`:8000`) | `GET/HEAD /files/{path}` | Serve asset (`X-Client-Region`, `If-None-Match`, `Range`) |
| Gateway (`:8000`) | `GET /api/stream` | Live Server-Sent Events (SSE) push feed for requests & purges |
| Gateway (`:8000`) | `GET /edges/health` | Real-time health of Gateway, Origin, and all 3 Edges |
| Gateway (`:8000`) | `GET /api/edges/caches` | Inspect SQLite cached objects & hit counters across all Edges |
| Gateway (`:8000`) | `POST /api/purge` | Purge by `file_path`, `prefix`, or `purge_all` *(requires `X-Admin-Key`)* |
| Gateway (`:8000`) | `GET /api/analytics/summary` | Cache hit ratio, Origin offload %, latency, status mix, top files |
| Gateway (`:8000`) | `GET /api/database/inspect` | Live paths, byte sizes, and row counts across all 6 SQLite DBs |
| Gateway (`:8000`) | `POST /api/database/open-browser` | Sync unified DB & launch DB Browser for SQLite *(requires `X-Admin-Key`)* |
| Origin (`:8001`) | `PUT /api/origin/assets/{path}` | Create/update UTF-8 asset & `Cache-Control` *(requires `X-Admin-Key`)* |
| Origin (`:8001`) | `PUT /api/origin/upload/{path}` | Upload any binary/image/document file from PC *(requires `X-Admin-Key`)* |
| Origin (`:8001`) | `POST /api/origin/simulate` | Simulate Origin delay (`ms`) or outage (`503`) *(requires `X-Admin-Key`)* |

---

## Potential Future Improvements

- **Peer-to-Peer Edge Shielding**: Allow Edges on `MISS` to check sibling PoPs before falling back to Origin.
- **Background `stale-while-revalidate` Refresh**: Asynchronous background origin refresh when serving within `swr` windows.
- **Prometheus `/metrics` Export & Alerting Webhooks**: Export histogram latencies and cache hit rates for Grafana/Alertmanager.
