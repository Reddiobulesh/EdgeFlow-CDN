export const GATEWAY_URL =
  import.meta.env.VITE_GATEWAY_URL ||
  (import.meta.env.DEV ? "/gw" : "http://127.0.0.1:8000");
export const ORIGIN_URL =
  import.meta.env.VITE_ORIGIN_URL ||
  (import.meta.env.DEV ? "/orig" : "http://127.0.0.1:8001");
export const GATEWAY_STREAM_URL = `${GATEWAY_URL}/api/stream`;

export interface EdgeHealthItem {
  edge_id: string;
  region: string;
  url: string;
  status: string;
  consecutive_failures: number;
  last_error: string | null;
  details: {
    cache_bytes: number;
    max_cache_bytes: number;
    cached_items: number;
    max_cache_items: number;
    metrics: Record<string, number>;
  } | null;
}

export interface ClusterHealth {
  gateway: string;
  origin: {
    status: string;
    http_status?: number;
    error?: string;
    details?: {
      asset_count: number;
      metrics: {
        requests_total: number;
        file_fetches: number;
        not_modified_304: number;
        bytes_served: number;
        simulated_delay_ms: number;
        simulated_outage: boolean;
      };
    };
  };
  edges: EdgeHealthItem[];
}

export interface EdgeCacheEntry {
  file_path: string;
  etag: string;
  content_type: string;
  size_bytes: number;
  cache_control: string;
  ttl_remaining_sec: number;
  is_fresh: boolean;
  hit_count: number;
  must_revalidate: number;
  is_negative: number;
}

export interface EdgeCacheSnapshot {
  edge_id: string;
  region: string;
  reachable: boolean;
  cache_bytes?: number;
  max_cache_bytes?: number;
  cached_items?: number;
  metrics?: Record<string, number>;
  entries: EdgeCacheEntry[];
}

export interface OriginAsset {
  file_path: string;
  size_bytes: number;
  content_type: string;
  etag: string;
  cache_control: string;
  version: number;
  updated_at: number;
}

export interface AnalyticsSummary {
  total_requests: number;
  cache_hits: number;
  stale_served: number;
  origin_fetches: number;
  hit_ratio_pct: number;
  origin_offload_pct: number;
  avg_latency_ms: number;
  total_bytes_served: number;
  by_status: { cache_status: string; count: number; avg_latency_ms: number }[];
  by_edge: { edge_id: string; requests: number; hits: number }[];
  top_files: { file_path: string; requests: number; hits: number }[];
}

export interface RequestLogItem {
  id: number;
  timestamp: number;
  file_path: string;
  method: string;
  client_region: string;
  edge_id: string;
  cache_status: string;
  status_code: number;
  latency_ms: number;
  bytes_served: number;
  origin_contacted: number;
}

export interface PurgeLogItem {
  id: number;
  timestamp: number;
  target: string;
  mode: string;
  results: Record<string, { ok: boolean; status_code?: number; error?: string }>;
}

export interface FetchSimulationResult {
  status: number;
  cacheStatus: string;
  routedEdge: string;
  routedRegion: string;
  failoverAttempts: string;
  latencyMs: number;
  etag: string;
  cacheControl: string;
  contentRange: string;
  age: string;
  warning: string;
  bodyPreview: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`${resp.status} ${resp.statusText}: ${text}`);
  }
  return (await resp.json()) as T;
}

export async function getClusterHealth(): Promise<ClusterHealth> {
  return fetchJson<ClusterHealth>(`${GATEWAY_URL}/edges/health`);
}

export async function getEdgeCaches(): Promise<{ edges: EdgeCacheSnapshot[] }> {
  return fetchJson<{ edges: EdgeCacheSnapshot[] }>(
    `${GATEWAY_URL}/api/edges/caches`
  );
}

export async function getOriginStats(): Promise<{
  status: string;
  asset_count: number;
  requests_total: number;
  file_fetches: number;
  not_modified_304: number;
  bytes_served: number;
  simulated_delay_ms: number;
  simulated_outage: boolean;
}> {
  return fetchJson(`${ORIGIN_URL}/api/origin/stats`);
}

export async function getOriginAssets(): Promise<{ assets: OriginAsset[] }> {
  return fetchJson<{ assets: OriginAsset[] }>(`${ORIGIN_URL}/api/origin/assets`);
}

export async function getAnalyticsSummary(): Promise<AnalyticsSummary> {
  return fetchJson<AnalyticsSummary>(`${GATEWAY_URL}/api/analytics/summary`);
}

export async function getRecentRequests(
  limit = 50
): Promise<{ requests: RequestLogItem[] }> {
  return fetchJson<{ requests: RequestLogItem[] }>(
    `${GATEWAY_URL}/api/analytics/requests?limit=${limit}`
  );
}

export async function getRecentPurges(
  limit = 20
): Promise<{ purges: PurgeLogItem[] }> {
  return fetchJson<{ purges: PurgeLogItem[] }>(
    `${GATEWAY_URL}/api/analytics/purges?limit=${limit}`
  );
}

export async function simulateOriginFault(
  adminKey: string,
  simulatedDelayMs: number,
  simulatedOutage: boolean
): Promise<void> {
  await fetchJson(`${ORIGIN_URL}/api/origin/simulate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey,
    },
    body: JSON.stringify({
      simulated_delay_ms: simulatedDelayMs,
      simulated_outage: simulatedOutage,
    }),
  });
}

export async function saveOriginAsset(
  adminKey: string,
  filePath: string,
  content: string,
  cacheControl: string
): Promise<void> {
  await fetchJson(
    `${ORIGIN_URL}/api/origin/assets/${encodeURI(filePath.replace(/^\/+/, ""))}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Key": adminKey,
      },
      body: JSON.stringify({
        content,
        cache_control: cacheControl || null,
      }),
    }
  );
}

export async function uploadOriginBinaryFile(
  adminKey: string,
  filePath: string,
  file: File,
  cacheControl?: string
): Promise<{
  status: string;
  file_path: string;
  size_bytes: number;
  content_type: string;
}> {
  const cleanPath = filePath.replace(/^\/+/, "");
  const query = cacheControl
    ? `?cache_control=${encodeURIComponent(cacheControl)}`
    : "";
  return fetchJson(`${ORIGIN_URL}/api/origin/upload/${encodeURI(cleanPath)}${query}`, {
    method: "PUT",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-Admin-Key": adminKey,
    },
    body: file,
  });
}

export async function updateAssetCacheControl(
  adminKey: string,
  filePath: string,
  cacheControl: string
): Promise<void> {
  await fetchJson(
    `${ORIGIN_URL}/api/origin/assets/${encodeURI(
      filePath.replace(/^\/+/, "")
    )}/cache-control`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Key": adminKey,
      },
      body: JSON.stringify({ cache_control: cacheControl }),
    }
  );
}

export async function deleteOriginAsset(
  adminKey: string,
  filePath: string
): Promise<void> {
  await fetchJson(
    `${ORIGIN_URL}/api/origin/assets/${encodeURI(filePath.replace(/^\/+/, ""))}`,
    {
      method: "DELETE",
      headers: { "X-Admin-Key": adminKey },
    }
  );
}

export async function purgeCdn(
  adminKey: string,
  payload: { file_path?: string; prefix?: string; purge_all?: boolean }
): Promise<Record<string, unknown>> {
  return fetchJson(`${GATEWAY_URL}/api/purge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey,
    },
    body: JSON.stringify(payload),
  });
}

export async function clearAnalytics(adminKey: string): Promise<void> {
  await fetchJson(`${GATEWAY_URL}/api/analytics/requests`, {
    method: "DELETE",
    headers: { "X-Admin-Key": adminKey },
  });
}

export async function simulateClientFetch(
  filePath: string,
  region: string,
  method: "GET" | "HEAD" = "GET",
  ifNoneMatch = "",
  rangeHeader = ""
): Promise<FetchSimulationResult> {
  const cleanPath = filePath.replace(/^\/+/, "").trim();
  if (!cleanPath) {
    throw new Error("Please enter an asset path (for example: index.html)");
  }
  const headers: Record<string, string> = {};
  if (region && region !== "auto") {
    headers["X-Client-Region"] = region;
  }
  if (ifNoneMatch) {
    headers["If-None-Match"] = ifNoneMatch;
  }
  if (rangeHeader) {
    headers["Range"] = rangeHeader;
  }

  const started = performance.now();
  const resp = await fetch(
    `${GATEWAY_URL}/files/${encodeURI(cleanPath)}?region=${encodeURIComponent(
      region
    )}&_t=${Date.now()}`,
    {
      method,
      headers,
      cache: "no-store",
    }
  );
  const elapsed = performance.now() - started;
  const text =
    method === "HEAD" ? "(HEAD request — body omitted)" : await resp.text();

  return {
    status: resp.status,
    cacheStatus: resp.headers.get("x-cache") || "UNKNOWN",
    routedEdge: resp.headers.get("x-routed-edge") || "unknown",
    routedRegion: resp.headers.get("x-routed-region") || "unknown",
    failoverAttempts: resp.headers.get("x-failover-attempts") || "0",
    latencyMs: Number(
      resp.headers.get("x-gateway-latency-ms") || elapsed.toFixed(2)
    ),
    etag: resp.headers.get("etag") || "",
    cacheControl: resp.headers.get("cache-control") || "",
    contentRange: resp.headers.get("content-range") || "",
    age: resp.headers.get("age") || "0",
    warning: resp.headers.get("warning") || "",
    bodyPreview: text.slice(0, 1400),
  };
}

export interface OriginVsEdgeBenchmark {
  filePath: string;
  originMs: number;
  originStatus: number;
  edgeMs: number;
  edgeStatus: number;
  edgeCacheStatus: string;
  routedEdge: string;
  speedupFactor: string;
}

export async function benchmarkOriginVsEdge(
  filePath: string,
  region: string
): Promise<OriginVsEdgeBenchmark> {
  const cleanPath = filePath.replace(/^\/+/, "");
  const oStart = performance.now();
  const oResp = await fetch(
    `${ORIGIN_URL}/files/${encodeURI(cleanPath)}?_bench=${Date.now()}`,
    { cache: "no-store" }
  );
  await oResp.text();
  const originMs = Math.max(0.1, performance.now() - oStart);

  const edgeRes = await simulateClientFetch(cleanPath, region, "GET");
  const edgeMs = Math.max(0.1, edgeRes.latencyMs);
  const speedup = (originMs / edgeMs).toFixed(1);

  return {
    filePath: cleanPath,
    originMs: Number(originMs.toFixed(2)),
    originStatus: oResp.status,
    edgeMs: Number(edgeMs.toFixed(2)),
    edgeStatus: edgeRes.status,
    edgeCacheStatus: edgeRes.cacheStatus,
    routedEdge: edgeRes.routedEdge,
    speedupFactor: `${speedup}x`,
  };
}

export async function fetchOriginAssetText(filePath: string): Promise<string> {
  const cleanPath = filePath.replace(/^\/+/, "");
  const resp = await fetch(
    `${ORIGIN_URL}/files/${encodeURI(cleanPath)}?_view=${Date.now()}`,
    { cache: "no-store" }
  );
  if (!resp.ok) {
    throw new Error(`${resp.status} ${resp.statusText}`);
  }
  return await resp.text();
}

export interface SQLiteTableInfo {
  name: string;
  row_count: number;
}

export interface SQLiteDatabaseInfo {
  service: string;
  region?: string;
  reachable: boolean;
  db_path: string;
  size_bytes: number;
  tables: SQLiteTableInfo[];
}

export async function getDatabaseInspector(): Promise<{
  databases: SQLiteDatabaseInfo[];
}> {
  return fetchJson<{ databases: SQLiteDatabaseInfo[] }>(
    `${GATEWAY_URL}/api/database/inspect`
  );
}

export async function checkpointDatabases(adminKey: string): Promise<{
  databases: SQLiteDatabaseInfo[];
}> {
  return fetchJson<{ databases: SQLiteDatabaseInfo[] }>(
    `${GATEWAY_URL}/api/database/checkpoint`,
    {
      method: "POST",
      headers: { "X-Admin-Key": adminKey },
    }
  );
}

export async function openInDbBrowser(
  adminKey: string,
  target = "unified"
): Promise<{
  status: string;
  target: string;
  db_path: string;
  message: string;
}> {
  return fetchJson(`${GATEWAY_URL}/api/database/open-browser`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Admin-Key": adminKey,
    },
    body: JSON.stringify({ target }),
  });
}
