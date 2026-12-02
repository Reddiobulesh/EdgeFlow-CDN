import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Code2,
  Database,
  Eye,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Flame,
  HardDrive,
  Lock,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  Sparkles,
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
import { PacketPulse, TopologyCanvas } from "./components/TopologyCanvas";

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

function AssetIcon({ path }: { path: string }) {
  if (path.endsWith(".svg") || path.endsWith(".png")) {
    return <FileImage size={14} color="#38bdf8" />;
  }
  if (path.endsWith(".json")) {
    return <FileJson size={14} color="#f59e0b" />;
  }
  if (path.endsWith(".html") || path.endsWith(".css") || path.endsWith(".js")) {
    return <FileCode2 size={14} color="#a78bfa" />;
  }
  if (path.includes("private")) {
    return <Lock size={14} color="#f87171" />;
  }
  return <FileText size={14} color="#4ade80" />;
}

function RingGauge({
  percent,
  color,
}: {
  percent: number;
  color: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 22;
  const circ = 2 * Math.PI * r;
  const offset = circ - (clamped / 100) * circ;

  return (
    <svg className="ring-gauge" viewBox="0 0 58 58">
      <circle
        cx="29"
        cy="29"
        r={r}
        fill="none"
        stroke="rgba(148, 163, 184, 0.16)"
        strokeWidth="5"
      />
      <circle
        cx="29"
        cy="29"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={circ}
        strokeDashoffset={offset}
        transform="rotate(-90 29 29)"
        style={{ transition: "stroke-dashoffset 0.6s ease" }}
      />
      <text
        x="29"
        y="33"
        textAnchor="middle"
        fill="#f1f5f9"
        fontSize="11"
        fontWeight="700"
        fontFamily="Space Grotesk, sans-serif"
      >
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}

export default function App() {
  const [adminKey, setAdminKey] = useState("edgeflow-admin-key");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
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

  // Request Simulator & Topology Packet state
  const [simPath, setSimPath] = useState("images/logo.svg");
  const [simRegion, setSimRegion] = useState("auto");
  const [simMethod, setSimMethod] = useState<"GET" | "HEAD">("GET");
  const [simIfNoneMatch, setSimIfNoneMatch] = useState("");
  const [previewMode, setPreviewMode] = useState<"visual" | "raw">("visual");
  const [simResult, setSimResult] = useState<FetchSimulationResult | null>(null);
  const [burstSummary, setBurstSummary] = useState<string | null>(null);
  const [activePacket, setActivePacket] = useState<PacketPulse | null>(null);

  // Origin Asset Editor state
  const [editPath, setEditPath] = useState("docs/guide.txt");
  const [editContent, setEditContent] = useState(
    "EdgeFlow CDN Quick Guide (Updated)\n- Live update propagated after purge or TTL!\n"
  );
  const [editCacheControl, setEditCacheControl] = useState(
    "public, max-age=15, stale-if-error=300"
  );

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 3200);
    return () => clearTimeout(t);
  }, [toastMsg]);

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

  const emitPacket = (res: FetchSimulationResult, regionUsed: string) => {
    const originHit = ["MISS", "REVALIDATED", "BYPASS"].includes(
      res.cacheStatus.toUpperCase()
    );
    setActivePacket({
      id: Date.now() + Math.random(),
      edgeId: res.routedEdge,
      cacheStatus: res.cacheStatus,
      originHit,
      failoverAttempts: Number(res.failoverAttempts || 0),
      clientRegion:
        regionUsed === "auto" ? res.routedRegion : regionUsed,
    });
  };

  const handleSingleFetch = async (overridePath?: string, overrideRegion?: string) => {
    const path = overridePath ?? simPath;
    const region = overrideRegion ?? simRegion;
    setBusy(true);
    setBurstSummary(null);
    try {
      const res = await simulateClientFetch(
        path,
        region,
        simMethod,
        simIfNoneMatch
      );
      setSimResult(res);
      emitPacket(res, region);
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
      emitPacket(results[0], simRegion);
      const text = `20 concurrent requests -> ${Object.entries(counts)
        .map(([k, v]) => `${k}: ${v}`)
        .join(" | ")}`;
      setBurstSummary(text);
      showToast(text);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Burst failed");
    } finally {
      setBusy(false);
    }
  };

  const handleVisualShowcase = async () => {
    setBusy(true);
    try {
      const r1 = await simulateClientFetch("images/logo.svg", "us-east", "GET");
      setSimPath("images/logo.svg");
      setSimResult(r1);
      emitPacket(r1, "us-east");
      await new Promise((r) => setTimeout(r, 650));

      const r2 = await simulateClientFetch("images/logo.svg", "us-east", "GET");
      setSimResult(r2);
      emitPacket(r2, "us-east");
      await new Promise((r) => setTimeout(r, 650));

      const r3 = await simulateClientFetch("index.html", "ap-south", "GET");
      setSimPath("index.html");
      setSimResult(r3);
      emitPacket(r3, "ap-south");

      showToast("Live tour completed: watched MISS -> HIT -> Regional Routing!");
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Tour failed");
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
      showToast(
        payload.purge_all
          ? "Purged all Edge PoP caches across cluster"
          : `Purged ${payload.file_path || payload.prefix} across all Edge PoPs`
      );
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
      showToast(`Saved ${editPath} to Origin with new ETag`);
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
      const nextOutage = !originStats.simulated_outage;
      await simulateOriginFault(
        adminKey,
        originStats.simulated_delay_ms,
        nextOutage
      );
      showToast(
        nextOutage
          ? "Origin Outage (503) activated — test Stale-If-Error now!"
          : "Origin Server restored online"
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
      showToast(`Origin simulated latency set to ${delayMs}ms`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Delay update failed");
    } finally {
      setBusy(false);
    }
  };

  const activeEdgeCache = edgeCaches.find((e) => e.edge_id === selectedEdgeTab);
  const isOriginDown = Boolean(originStats?.simulated_outage);
  const canVisualRender =
    simResult &&
    simResult.status === 200 &&
    (simPath.endsWith(".svg") || simPath.endsWith(".html"));

  return (
    <>
      <div className="ambient-backdrop">
        <div className="ambient-grid" />
        <div className="aurora-orb orb-1" />
        <div className="aurora-orb orb-2" />
        <div className="aurora-orb orb-3" />
      </div>

      {toastMsg && <div className="toast-banner">{toastMsg}</div>}

      <div className="app-shell">
        {/* Hero Banner with Generated Global Fiber Artwork */}
        <section className="hero-banner">
          <div className="hero-inner">
            <div>
              <div className="hero-kicker">
                <span className={`live-dot ${isOriginDown ? "danger" : ""}`} />
                {isOriginDown
                  ? "ORIGIN FAULT SIMULATION ACTIVE"
                  : "GLOBAL EDGE NETWORK ONLINE"}
              </div>
              <h1 className="hero-title">EdgeFlow CDN Control Plane</h1>
              <p className="hero-subtitle">
                1 Authoritative Origin · 3 Regional Edge PoPs (US-East, EU-West,
                AP-South) · Rendezvous Hashing, Singleflight Stampede Shield &
                SQLite Persistence.
              </p>
            </div>

            <div className="hero-controls">
              <div className="control-strip">
                <input
                  className="input mono"
                  style={{ width: 170, padding: "7px 10px" }}
                  value={adminKey}
                  onChange={(e) => setAdminKey(e.target.value)}
                  placeholder="Admin Key"
                  title="X-Admin-Key for purge & origin writes"
                />
                <button
                  className="btn"
                  onClick={() => setAutoRefresh((v) => !v)}
                >
                  <Activity size={15} color={autoRefresh ? "#4ade80" : "#94a3b8"} />
                  {autoRefresh ? "Live 3s" : "Paused"}
                </button>
                <button className="btn" onClick={refreshAll}>
                  <RefreshCw size={15} />
                  Sync
                </button>
                <button
                  className="btn btn-violet"
                  disabled={busy}
                  onClick={handleVisualShowcase}
                >
                  <Sparkles size={15} />
                  Live Flow Tour
                </button>
              </div>
            </div>
          </div>
        </section>

        {errorMsg && <div className="banner-error">{errorMsg}</div>}

        {/* Animated KPI Cards */}
        <section className="kpi-grid">
          <div className="kpi-card">
            <div>
              <div className="kpi-label">Total Gateway Requests</div>
              <div className="kpi-value">{summary?.total_requests ?? 0}</div>
              <div className="kpi-sub">
                {formatBytes(summary?.total_bytes_served ?? 0)} delivered to visitors
              </div>
            </div>
            <Zap size={28} color="#38bdf8" />
          </div>

          <div className="kpi-card">
            <div>
              <div className="kpi-label">Edge Cache Hit Ratio</div>
              <div className="kpi-value" style={{ color: "var(--emerald)" }}>
                {summary?.hit_ratio_pct ?? 0}%
              </div>
              <div className="kpi-sub">
                {summary?.cache_hits ?? 0} edge hits · {summary?.stale_served ?? 0} stale
              </div>
            </div>
            <RingGauge
              percent={summary?.hit_ratio_pct ?? 0}
              color="#22c55e"
            />
          </div>

          <div className="kpi-card">
            <div>
              <div className="kpi-label">Origin Load Offload</div>
              <div className="kpi-value" style={{ color: "var(--cyan)" }}>
                {summary?.origin_offload_pct ?? 0}%
              </div>
              <div className="kpi-sub">
                {originStats?.file_fetches ?? 0} full fetches ·{" "}
                {originStats?.not_modified_304 ?? 0} 304s
              </div>
            </div>
            <RingGauge
              percent={summary?.origin_offload_pct ?? 0}
              color="#38bdf8"
            />
          </div>

          <div className="kpi-card">
            <div>
              <div className="kpi-label">Avg Gateway Latency</div>
              <div className="kpi-value" style={{ color: "var(--violet)" }}>
                {summary?.avg_latency_ms ?? 0} ms
              </div>
              <div className="kpi-sub">
                Origin latency sim: {originStats?.simulated_delay_ms ?? 0} ms
              </div>
            </div>
            <Flame size={28} color="#a78bfa" />
          </div>
        </section>

        {/* Interactive Animated Topology & Edge PoP Cluster */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Server size={18} /> Live Network Topology & Packet Flow
            </h2>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span
                className={statusBadgeClass(
                  isOriginDown
                    ? "UNHEALTHY"
                    : health?.origin.status || "unavailable"
                )}
              >
                Origin: {isOriginDown ? "503 SIMULATED" : health?.origin.status || "unknown"}
              </span>
              <span className={statusBadgeClass(health?.gateway || "unknown")}>
                Gateway: {health?.gateway || "unknown"}
              </span>
            </div>
          </div>

          <TopologyCanvas
            health={health}
            originOutage={isOriginDown}
            activePacket={activePacket}
            selectedEdge={selectedEdgeTab}
            onSelectEdge={(edgeId) => setSelectedEdgeTab(edgeId)}
          />

          <div className="edge-grid">
            {(health?.edges || []).map((edge) => {
              const used = edge.details?.cache_bytes ?? 0;
              const max = edge.details?.max_cache_bytes ?? 1;
              const pct = Math.min(100, Math.round((used / max) * 100));
              const m = edge.details?.metrics || {};
              const isSelected = selectedEdgeTab === edge.edge_id;

              return (
                <div
                  key={edge.edge_id}
                  className={`node-card ${isSelected ? "selected" : ""}`}
                  style={{ cursor: "pointer" }}
                  onClick={() => setSelectedEdgeTab(edge.edge_id)}
                >
                  <div className="node-visual-header">
                    <img
                      src="/images/edge-node.jpg"
                      alt={`${edge.edge_id} hardware node`}
                      className="node-thumb"
                    />
                    <div style={{ flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <strong style={{ fontFamily: "var(--font-display)" }}>
                          {edge.edge_id}
                        </strong>
                        <span className={statusBadgeClass(edge.status)}>
                          {edge.status}
                        </span>
                      </div>
                      <div
                        className="mono"
                        style={{ fontSize: "0.76rem", color: "var(--cyan)" }}
                      >
                        {edge.region} · {edge.url.replace("http://", "")}
                      </div>
                    </div>
                  </div>

                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="stat-row">
                    <span>
                      Disk Cache: {formatBytes(used)} / {formatBytes(max)}
                    </span>
                    <span>{edge.details?.cached_items ?? 0} objects</span>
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
          {/* Request Lab & Visual Asset Preview */}
          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <Zap size={18} /> Client Request Lab & Visual Preview
              </h2>
            </div>

            <div className="asset-pill-grid">
              {originAssets.map((a) => (
                <button
                  key={a.file_path}
                  type="button"
                  className={`asset-pill ${
                    simPath === a.file_path ? "active" : ""
                  }`}
                  onClick={() => setSimPath(a.file_path)}
                >
                  <AssetIcon path={a.file_path} />
                  {a.file_path}
                </button>
              ))}
              <button
                type="button"
                className={`asset-pill ${
                  simPath === "missing-404.png" ? "active" : ""
                }`}
                onClick={() => setSimPath("missing-404.png")}
              >
                <ShieldAlert size={14} color="#f87171" />
                missing-404.png
              </button>
            </div>

            <div className="form-row">
              <div className="form-col" style={{ flex: 2 }}>
                <label>Asset Path</label>
                <input
                  className="input mono"
                  value={simPath}
                  onChange={(e) => setSimPath(e.target.value)}
                />
              </div>
              <div className="form-col">
                <label>Visitor Region</label>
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
                <label>Optional If-None-Match (ETag 304 Test)</label>
                <input
                  className="input mono"
                  value={simIfNoneMatch}
                  onChange={(e) => setSimIfNoneMatch(e.target.value)}
                  placeholder='Leave empty or click "Use Last ETag"'
                />
              </div>
            </div>

            <div className="form-row">
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => handleSingleFetch()}
              >
                <Play size={15} /> Send Request
              </button>
              <button
                className="btn btn-violet"
                disabled={busy}
                onClick={handleBurstFetch}
              >
                <Flame size={15} /> Burst 20 Concurrent
              </button>
              {simResult?.etag && (
                <button
                  className="btn"
                  onClick={() => setSimIfNoneMatch(simResult.etag)}
                >
                  Use Last ETag
                </button>
              )}
              {simIfNoneMatch && (
                <button className="btn" onClick={() => setSimIfNoneMatch("")}>
                  Clear ETag
                </button>
              )}
            </div>

            {burstSummary && (
              <div
                className="badge badge-blue"
                style={{
                  marginBottom: 10,
                  padding: "7px 12px",
                  textTransform: "none",
                }}
              >
                {burstSummary}
              </div>
            )}

            {simResult && (
              <div className="result-card">
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    marginBottom: 10,
                  }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                    <span className={statusBadgeClass(simResult.cacheStatus)}>
                      X-Cache: {simResult.cacheStatus}
                    </span>
                    <span className="badge badge-blue">
                      HTTP {simResult.status}
                    </span>
                    <span className="badge badge-purple">
                      {simResult.routedEdge} ({simResult.routedRegion})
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

                  {canVisualRender && (
                    <div className="tabs">
                      <button
                        className={`tab-btn ${
                          previewMode === "visual" ? "active" : ""
                        }`}
                        style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                        onClick={() => setPreviewMode("visual")}
                      >
                        <Eye size={13} /> Visual
                      </button>
                      <button
                        className={`tab-btn ${
                          previewMode === "raw" ? "active" : ""
                        }`}
                        style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                        onClick={() => setPreviewMode("raw")}
                      >
                        <Code2 size={13} /> Code
                      </button>
                    </div>
                  )}
                </div>

                <div
                  className="mono"
                  style={{
                    fontSize: "0.75rem",
                    color: "var(--muted)",
                    marginBottom: 10,
                  }}
                >
                  ETag: {simResult.etag || "—"} · Cache-Control:{" "}
                  {simResult.cacheControl || "—"} · Age: {simResult.age}s
                  {simResult.warning ? ` · Warning: ${simResult.warning}` : ""}
                </div>

                {canVisualRender && previewMode === "visual" ? (
                  simPath.endsWith(".svg") ? (
                    <div
                      className="visual-preview-box"
                      dangerouslySetInnerHTML={{ __html: simResult.bodyPreview }}
                    />
                  ) : (
                    <iframe
                      title="CDN HTML Preview"
                      sandbox=""
                      srcDoc={simResult.bodyPreview}
                      style={{
                        width: "100%",
                        height: 170,
                        border: "1px solid var(--border)",
                        borderRadius: 10,
                        background: "#0f172a",
                      }}
                    />
                  )
                ) : (
                  <div className="code-box">{simResult.bodyPreview}</div>
                )}
              </div>
            )}
          </section>

          {/* Chaos Engineering & Origin Content Studio */}
          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <ShieldAlert size={18} /> Chaos Studio & Origin Content
              </h2>
            </div>

            <div
              className="node-card"
              style={{
                marginBottom: 16,
                borderColor: isOriginDown
                  ? "rgba(239, 68, 68, 0.55)"
                  : "var(--border)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <div>
                  <strong style={{ fontFamily: "var(--font-display)" }}>
                    Origin Fault & Latency Injection
                  </strong>
                  <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                    Demonstrate Stale-If-Error & Edge Latency speedups live
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <select
                    className="select"
                    value={originStats?.simulated_delay_ms ?? 0}
                    onChange={(e) =>
                      handleSetOriginDelay(Number(e.target.value))
                    }
                  >
                    <option value={0}>Origin Delay: 0ms</option>
                    <option value={400}>Origin Delay: 400ms</option>
                    <option value={1200}>Origin Delay: 1200ms</option>
                  </select>
                  <button
                    className={isOriginDown ? "btn btn-warn" : "btn btn-danger"}
                    disabled={busy}
                    onClick={handleToggleOriginOutage}
                  >
                    {isOriginDown
                      ? "Restore Origin Online"
                      : "Simulate Origin Outage (503)"}
                  </button>
                </div>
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
                <label>Cache-Control Directive</label>
                <input
                  className="input mono"
                  value={editCacheControl}
                  onChange={(e) => setEditCacheControl(e.target.value)}
                />
              </div>
            </div>

            <div className="form-row">
              <div className="form-col">
                <label>File Content (creates or updates ETag + version)</label>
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
                <Trash2 size={15} /> Purge File Across Edges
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
                      above to populate its persistent SQLite cache.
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
                      <td className="mono" style={{ fontSize: "0.75rem" }}>
                        {entry.cache_control}
                      </td>
                      <td className="mono" style={{ fontSize: "0.75rem" }}>
                        {entry.etag ? `${entry.etag.slice(0, 14)}...` : "—"}
                      </td>
                      <td>
                        <button
                          className="btn"
                          style={{ padding: "4px 9px", fontSize: "0.75rem" }}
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

        {/* Request Analytics Audit Stream */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Database size={18} /> Gateway Request Audit Stream (SQLite)
            </h2>
            <button
              className="btn"
              onClick={async () => {
                await clearAnalytics(adminKey);
                showToast("Gateway audit log cleared");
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
                  <th>Asset</th>
                  <th>Visitor Region</th>
                  <th>Routed Edge</th>
                  <th>Cache Status</th>
                  <th>HTTP</th>
                  <th>Origin Contacted?</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {recentRequests.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ color: "var(--muted)" }}>
                      No gateway requests recorded yet. Click{" "}
                      <strong>Live Flow Tour</strong> in the header to watch it
                      in action.
                    </td>
                  </tr>
                ) : (
                  recentRequests.map((req) => (
                    <tr key={req.id}>
                      <td>
                        {new Date(req.timestamp * 1000).toLocaleTimeString()}
                      </td>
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
                      <td>
                        {req.origin_contacted ? (
                          <span style={{ color: "#c4b5fd" }}>Yes (Origin)</span>
                        ) : (
                          <span style={{ color: "#4ade80" }}>No (Edge)</span>
                        )}
                      </td>
                      <td className="mono">{req.latency_ms} ms</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
