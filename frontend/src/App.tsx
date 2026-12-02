import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Database,
  Flame,
  Globe,
  HardDrive,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import {
  AnalyticsSummary,
  ClusterHealth,
  EdgeCacheSnapshot,
  FetchSimulationResult,
  OriginAsset,
  RequestLogItem,
  clearAnalytics,
  getAnalyticsSummary,
  getClusterHealth,
  getEdgeCaches,
  getOriginAssets,
  getOriginStats,
  getRecentRequests,
  purgeCdn,
  saveOriginAsset,
  simulateClientFetch,
  simulateOriginFault,
} from "./api";

function statusBadgeClass(status: string): string {
  const s = status.toUpperCase();
  if (s === "HEALTHY" || s === "HIT" || s === "HIT-COALESCED") {
    return "badge badge-green";
  }
  if (s === "REVALIDATED" || s === "NEGATIVE-HIT") {
    return "badge badge-blue";
  }
  if (s === "STALE" || s === "DEGRADED" || s === "BYPASS") {
    return "badge badge-amber";
  }
  if (s === "MISS") {
    return "badge badge-purple";
  }
  return "badge badge-red";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function App() {
  const [adminKey, setAdminKey] = useState("edgeflow-admin-key");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [health, setHealth] = useState<ClusterHealth | null>(null);
  const [edgeCaches, setEdgeCaches] = useState<EdgeCacheSnapshot[]>([]);
  const [selectedEdgeTab, setSelectedEdgeTab] = useState("edge-1");
  const [originAssets, setOriginAssets] = useState<OriginAsset[]>([]);
  const [originStats, setOriginStats] = useState<Awaited<
    ReturnType<typeof getOriginStats>
  > | null>(null);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [recentRequests, setRecentRequests] = useState<RequestLogItem[]>([]);

  // Request Simulator state
  const [simPath, setSimPath] = useState("index.html");
  const [simRegion, setSimRegion] = useState("auto");
  const [simMethod, setSimMethod] = useState<"GET" | "HEAD">("GET");
  const [simIfNoneMatch, setSimIfNoneMatch] = useState("");
  const [simResult, setSimResult] = useState<FetchSimulationResult | null>(null);
  const [burstSummary, setBurstSummary] = useState<string | null>(null);

  // Origin Asset Editor & Chaos state
  const [editPath, setEditPath] = useState("docs/guide.txt");
  const [editContent, setEditContent] = useState(
    "EdgeFlow CDN Quick Guide (Updated)\n- Live update propagated after purge or TTL!\n"
  );
  const [editCacheControl, setEditCacheControl] = useState(
    "public, max-age=15, stale-if-error=300"
  );

  const refreshAll = useCallback(async () => {
    try {
      const [h, caches, assets, stats, sum, reqs] = await Promise.all([
        getClusterHealth(),
        getEdgeCaches(),
        getOriginAssets().catch(() => ({ assets: [] })),
        getOriginStats().catch(() => null),
        getAnalyticsSummary(),
        getRecentRequests(25),
      ]);
      setHealth(h);
      setEdgeCaches(caches.edges);
      setOriginAssets(assets.assets);
      setOriginStats(stats);
      setSummary(sum);
      setRecentRequests(reqs.requests);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Cannot reach EdgeFlow Gateway/Origin: ${err.message}`
          : "Failed to load CDN cluster status"
      );
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(refreshAll, 3000);
    return () => clearInterval(timer);
  }, [autoRefresh, refreshAll]);

  const handleSingleFetch = async () => {
    setBusy(true);
    setBurstSummary(null);
    try {
      const res = await simulateClientFetch(
        simPath,
        simRegion,
        simMethod,
        simIfNoneMatch
      );
      setSimResult(res);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Fetch failed");
    } finally {
      setBusy(false);
    }
  };

  const handleBurstFetch = async () => {
    setBusy(true);
    try {
      const requests = Array.from({ length: 20 }, () =>
        simulateClientFetch(simPath, simRegion, "GET")
      );
      const results = await Promise.all(requests);
      const counts: Record<string, number> = {};
      for (const r of results) {
        counts[r.cacheStatus] = (counts[r.cacheStatus] || 0) + 1;
      }
      setSimResult(results[0]);
      setBurstSummary(
        `20 concurrent requests completed -> ${Object.entries(counts)
          .map(([k, v]) => `${k}: ${v}`)
          .join(" | ")}`
      );
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Burst failed");
    } finally {
      setBusy(false);
    }
  };

  const handlePurge = async (payload: {
    file_path?: string;
    prefix?: string;
    purge_all?: boolean;
  }) => {
    setBusy(true);
    try {
      await purgeCdn(adminKey, payload);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Purge failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAsset = async () => {
    setBusy(true);
    try {
      await saveOriginAsset(adminKey, editPath, editContent, editCacheControl);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Save asset failed");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleOriginOutage = async () => {
    if (!originStats) return;
    setBusy(true);
    try {
      await simulateOriginFault(
        adminKey,
        originStats.simulated_delay_ms,
        !originStats.simulated_outage
      );
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Fault toggle failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSetOriginDelay = async (delayMs: number) => {
    if (!originStats) return;
    setBusy(true);
    try {
      await simulateOriginFault(
        adminKey,
        delayMs,
        originStats.simulated_outage
      );
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Delay update failed");
    } finally {
      setBusy(false);
    }
  };

  const activeEdgeCache = edgeCaches.find((e) => e.edge_id === selectedEdgeTab);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Globe size={22} />
          </div>
          <div>
            <h1>EdgeFlow CDN Control Plane</h1>
            <p>
              1 Origin · 3 Regional Edge PoPs (Rendezvous Hashing + Failover +
              SQLite Cache)
            </p>
          </div>
        </div>
        <div className="topbar-controls">
          <input
            className="input mono"
            style={{ width: 180 }}
            value={adminKey}
            onChange={(e) => setAdminKey(e.target.value)}
            placeholder="Admin Key"
            title="X-Admin-Key for purge & origin writes"
          />
          <button
            className="btn"
            onClick={() => setAutoRefresh((v) => !v)}
            title="Toggle 3s auto-polling"
          >
            <Activity size={15} />
            {autoRefresh ? "Live: ON" : "Live: OFF"}
          </button>
          <button className="btn btn-primary" onClick={refreshAll}>
            <RefreshCw size={15} />
            Refresh
          </button>
        </div>
      </header>

      {errorMsg && <div className="banner-error">{errorMsg}</div>}

      {/* KPI Cards */}
      <section className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Gateway Requests</div>
          <div className="kpi-value">{summary?.total_requests ?? 0}</div>
          <div className="kpi-sub">
            {formatBytes(summary?.total_bytes_served ?? 0)} delivered
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Edge Cache Hit Ratio</div>
          <div className="kpi-value" style={{ color: "var(--green)" }}>
            {summary?.hit_ratio_pct ?? 0}%
          </div>
          <div className="kpi-sub">
            {summary?.cache_hits ?? 0} hits · {summary?.stale_served ?? 0} stale
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Origin Load Offload</div>
          <div className="kpi-value" style={{ color: "var(--accent)" }}>
            {summary?.origin_offload_pct ?? 0}%
          </div>
          <div className="kpi-sub">
            {originStats?.file_fetches ?? 0} full origin fetches ·{" "}
            {originStats?.not_modified_304 ?? 0} 304s
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Avg Gateway Latency</div>
          <div className="kpi-value">{summary?.avg_latency_ms ?? 0} ms</div>
          <div className="kpi-sub">
            Origin delay sim: {originStats?.simulated_delay_ms ?? 0} ms
          </div>
        </div>
      </section>

      {/* Topology & Health */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <Server size={18} /> Cluster Topology & Health
          </h2>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span
              className={statusBadgeClass(
                originStats?.simulated_outage
                  ? "UNHEALTHY"
                  : health?.origin.status || "unavailable"
              )}
            >
              Origin:{" "}
              {originStats?.simulated_outage
                ? "OUTAGE SIMULATED"
                : health?.origin.status || "unknown"}
            </span>
            <span className={statusBadgeClass(health?.gateway || "unknown")}>
              Gateway: {health?.gateway || "unknown"}
            </span>
          </div>
        </div>

        <div className="edge-grid">
          {(health?.edges || []).map((edge) => {
            const used = edge.details?.cache_bytes ?? 0;
            const max = edge.details?.max_cache_bytes ?? 1;
            const pct = Math.min(100, Math.round((used / max) * 100));
            const m = edge.details?.metrics || {};
            return (
              <div className="node-card" key={edge.edge_id}>
                <div className="node-top">
                  <div>
                    <strong>{edge.edge_id}</strong>{" "}
                    <span style={{ color: "var(--muted)", fontSize: "0.82rem" }}>
                      ({edge.region})
                    </span>
                  </div>
                  <span className={statusBadgeClass(edge.status)}>
                    {edge.status}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                  {edge.url}
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="stat-row">
                  <span>
                    Cache: {formatBytes(used)} / {formatBytes(max)}
                  </span>
                  <span>{edge.details?.cached_items ?? 0} items</span>
                </div>
                <div className="stat-row">
                  <span>Hits: {m.hits ?? 0}</span>
                  <span>Misses: {m.misses ?? 0}</span>
                  <span>304s: {m.revalidations ?? 0}</span>
                </div>
                <div className="stat-row">
                  <span>Coalesced: {m.coalesced_hits ?? 0}</span>
                  <span>Stale: {m.stale_served ?? 0}</span>
                  <span>Evicted: {m.evictions ?? 0}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid-2">
        {/* Request Simulator */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Zap size={18} /> Client Request & Stampede Simulator
            </h2>
          </div>

          <div className="form-row">
            <div className="form-col" style={{ flex: 2 }}>
              <label>Asset Path</label>
              <input
                className="input mono"
                value={simPath}
                onChange={(e) => setSimPath(e.target.value)}
                list="origin-asset-list"
                placeholder="e.g. index.html or missing.txt"
              />
              <datalist id="origin-asset-list">
                {originAssets.map((a) => (
                  <option key={a.file_path} value={a.file_path} />
                ))}
              </datalist>
            </div>
            <div className="form-col">
              <label>Client Region</label>
              <select
                className="select"
                value={simRegion}
                onChange={(e) => setSimRegion(e.target.value)}
              >
                <option value="auto">auto (Rendezvous Hash)</option>
                <option value="us-east">us-east (edge-1)</option>
                <option value="eu-west">eu-west (edge-2)</option>
                <option value="ap-south">ap-south (edge-3)</option>
              </select>
            </div>
            <div className="form-col" style={{ maxWidth: 100 }}>
              <label>Method</label>
              <select
                className="select"
                value={simMethod}
                onChange={(e) => setSimMethod(e.target.value as "GET" | "HEAD")}
              >
                <option value="GET">GET</option>
                <option value="HEAD">HEAD</option>
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="form-col">
              <label>Optional If-None-Match (ETag)</label>
              <input
                className="input mono"
                value={simIfNoneMatch}
                onChange={(e) => setSimIfNoneMatch(e.target.value)}
                placeholder='Leave blank or paste "sha256..."'
              />
            </div>
          </div>

          <div className="form-row">
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={handleSingleFetch}
            >
              <Play size={15} /> Send Request
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={handleBurstFetch}
              title="Fires 20 concurrent requests to verify Singleflight request coalescing"
            >
              <Flame size={15} /> Burst 20 Concurrent Requests
            </button>
            {simResult?.etag && (
              <button
                className="btn"
                onClick={() => setSimIfNoneMatch(simResult.etag)}
              >
                Use Last ETag
              </button>
            )}
          </div>

          {burstSummary && (
            <div
              className="badge badge-blue"
              style={{ marginBottom: 10, padding: "6px 10px", textTransform: "none" }}
            >
              {burstSummary}
            </div>
          )}

          {simResult && (
            <div>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  marginBottom: 8,
                }}
              >
                <span className={statusBadgeClass(simResult.cacheStatus)}>
                  X-Cache: {simResult.cacheStatus}
                </span>
                <span className="badge badge-blue">
                  HTTP {simResult.status}
                </span>
                <span className="badge badge-purple">
                  Edge: {simResult.routedEdge} ({simResult.routedRegion})
                </span>
                <span className="badge badge-green">
                  {simResult.latencyMs} ms
                </span>
                {Number(simResult.failoverAttempts) > 0 && (
                  <span className="badge badge-amber">
                    Failovers: {simResult.failoverAttempts}
                  </span>
                )}
              </div>
              <div
                className="mono"
                style={{
                  fontSize: "0.77rem",
                  color: "var(--muted)",
                  marginBottom: 8,
                }}
              >
                ETag: {simResult.etag || "—"} · Cache-Control:{" "}
                {simResult.cacheControl || "—"} · Age: {simResult.age}s
                {simResult.warning ? ` · Warning: ${simResult.warning}` : ""}
              </div>
              <div className="code-box">{simResult.bodyPreview}</div>
            </div>
          )}
        </section>

        {/* Origin Chaos & Asset Management */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <ShieldAlert size={18} /> Origin Fault Injection & Content
            </h2>
          </div>

          <div
            className="node-card"
            style={{ marginBottom: 14, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}
          >
            <div>
              <strong>Chaos Controls</strong>
              <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                Test Stale-If-Error & Edge Latency Benefit live
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select
                className="select"
                value={originStats?.simulated_delay_ms ?? 0}
                onChange={(e) => handleSetOriginDelay(Number(e.target.value))}
              >
                <option value={0}>Origin Delay: 0ms</option>
                <option value={400}>Origin Delay: 400ms</option>
                <option value={1200}>Origin Delay: 1200ms</option>
              </select>
              <button
                className={
                  originStats?.simulated_outage ? "btn btn-warn" : "btn btn-danger"
                }
                disabled={busy}
                onClick={handleToggleOriginOutage}
              >
                {originStats?.simulated_outage
                  ? "Restore Origin Online"
                  : "Simulate Origin Outage (503)"}
              </button>
            </div>
          </div>

          <div className="form-row">
            <div className="form-col">
              <label>Origin File Path</label>
              <input
                className="input mono"
                value={editPath}
                onChange={(e) => setEditPath(e.target.value)}
              />
            </div>
            <div className="form-col">
              <label>Cache-Control Header</label>
              <input
                className="input mono"
                value={editCacheControl}
                onChange={(e) => setEditCacheControl(e.target.value)}
              />
            </div>
          </div>
          <div className="form-row">
            <div className="form-col">
              <label>File Content (creates or updates ETag & version)</label>
              <textarea
                className="textarea mono"
                rows={4}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
              />
            </div>
          </div>
          <div className="form-row">
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={handleSaveAsset}
            >
              <Upload size={15} /> Save to Origin
            </button>
            <button
              className="btn btn-warn"
              disabled={busy}
              onClick={() => handlePurge({ file_path: editPath })}
            >
              <Trash2 size={15} /> Purge This File Across Edges
            </button>
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => handlePurge({ purge_all: true })}
            >
              <Trash2 size={15} /> Purge All Edges
            </button>
          </div>
        </section>
      </div>

      {/* Edge SQLite Cache Inspector */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <HardDrive size={18} /> Edge SQLite Cache Inspector
          </h2>
          <div className="tabs">
            {edgeCaches.map((ec) => (
              <button
                key={ec.edge_id}
                className={`tab-btn ${
                  selectedEdgeTab === ec.edge_id ? "active" : ""
                }`}
                onClick={() => setSelectedEdgeTab(ec.edge_id)}
              >
                {ec.edge_id} ({ec.region}) · {ec.entries.length}
              </button>
            ))}
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>File Path</th>
                <th>Freshness</th>
                <th>TTL Remaining</th>
                <th>Size</th>
                <th>Hits</th>
                <th>Cache-Control</th>
                <th>ETag</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {!activeEdgeCache || activeEdgeCache.entries.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ color: "var(--muted)" }}>
                    No entries cached on {selectedEdgeTab} yet. Fetch an asset
                    above to populate its SQLite cache.
                  </td>
                </tr>
              ) : (
                activeEdgeCache.entries.map((entry) => (
                  <tr key={entry.file_path}>
                    <td className="mono">{entry.file_path}</td>
                    <td>
                      <span
                        className={statusBadgeClass(
                          entry.is_negative
                            ? "NEGATIVE-HIT"
                            : entry.is_fresh
                              ? "HIT"
                              : "STALE"
                        )}
                      >
                        {entry.is_negative
                          ? "404-NEG"
                          : entry.is_fresh
                            ? "FRESH"
                            : "EXPIRED"}
                      </span>
                    </td>
                    <td>{entry.ttl_remaining_sec}s</td>
                    <td>{formatBytes(entry.size_bytes)}</td>
                    <td>{entry.hit_count}</td>
                    <td className="mono" style={{ fontSize: "0.76rem" }}>
                      {entry.cache_control}
                    </td>
                    <td className="mono" style={{ fontSize: "0.76rem" }}>
                      {entry.etag.slice(0, 14)}...
                    </td>
                    <td>
                      <button
                        className="btn"
                        style={{ padding: "4px 8px", fontSize: "0.76rem" }}
                        onClick={() =>
                          handlePurge({ file_path: entry.file_path })
                        }
                      >
                        Purge
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Request Analytics Log */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <Database size={18} /> Gateway Request Audit Log (SQLite)
          </h2>
          <button
            className="btn"
            onClick={async () => {
              await clearAnalytics(adminKey);
              await refreshAll();
            }}
          >
            Clear Log
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Method</th>
                <th>File</th>
                <th>Client Region</th>
                <th>Routed Edge</th>
                <th>Cache Status</th>
                <th>HTTP</th>
                <th>Origin Hit?</th>
                <th>Latency</th>
              </tr>
            </thead>
            <tbody>
              {recentRequests.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ color: "var(--muted)" }}>
                    No gateway requests recorded yet.
                  </td>
                </tr>
              ) : (
                recentRequests.map((req) => (
                  <tr key={req.id}>
                    <td>{new Date(req.timestamp * 1000).toLocaleTimeString()}</td>
                    <td className="mono">{req.method}</td>
                    <td className="mono">{req.file_path}</td>
                    <td>{req.client_region}</td>
                    <td className="mono">{req.edge_id}</td>
                    <td>
                      <span className={statusBadgeClass(req.cache_status)}>
                        {req.cache_status}
                      </span>
                    </td>
                    <td>{req.status_code}</td>
                    <td>{req.origin_contacted ? "Yes" : "No (Edge)"}</td>
                    <td>{req.latency_ms} ms</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
