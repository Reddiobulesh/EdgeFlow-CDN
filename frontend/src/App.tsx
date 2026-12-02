import { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  Clock,
  Code2,
  Database,
  Download,
  Eye,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Flame,
  Globe,
  HardDrive,
  Layers,
  Lock,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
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
  PurgeLogItem,
  RequestLogItem,
  clearAnalytics,
  deleteOriginAsset,
  getAnalyticsSummary,
  getClusterHealth,
  getEdgeCaches,
  getOriginAssets,
  getOriginStats,
  getRecentPurges,
  getRecentRequests,
  purgeCdn,
  saveOriginAsset,
  simulateClientFetch,
  simulateOriginFault,
  updateAssetCacheControl,
} from "./api";
import { ParticleField } from "./components/ParticleField";
import { PacketPulse, TopologyCanvas } from "./components/TopologyCanvas";

type PageId = "overview" | "lab" | "caches" | "origin" | "analytics";

const PAGES: { id: PageId; label: string }[] = [
  { id: "overview", label: "Overview & Topology" },
  { id: "lab", label: "Request Lab" },
  { id: "caches", label: "Edge Caches & Purge" },
  { id: "origin", label: "Origin & Chaos" },
  { id: "analytics", label: "Live Analytics" },
];

function readHashPage(): PageId {
  const hash = window.location.hash.replace("#", "") as PageId;
  return PAGES.some((p) => p.id === hash) ? hash : "overview";
}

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
    return <FileJson size={14} color="#fbbf24" />;
  }
  if (path.endsWith(".html") || path.endsWith(".css") || path.endsWith(".js")) {
    return <FileCode2 size={14} color="#c084fc" />;
  }
  if (path.includes("private")) {
    return <Lock size={14} color="#f87171" />;
  }
  return <FileText size={14} color="#34d399" />;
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
        stroke="rgba(148, 163, 184, 0.2)"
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
        fill="#ffffff"
        fontSize="11"
        fontWeight="700"
        fontFamily="Space Grotesk, sans-serif"
      >
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}

function segmentColor(cacheStatus: string): string {
  const s = cacheStatus.toUpperCase();
  if (s === "HIT" || s === "HIT-COALESCED") return "#34d399";
  if (s === "REVALIDATED" || s === "NEGATIVE-HIT") return "#38bdf8";
  if (s === "STALE" || s === "BYPASS") return "#fbbf24";
  if (s === "MISS") return "#c084fc";
  return "#f87171";
}

export default function App() {
  const [activePage, setActivePage] = useState<PageId>(readHashPage);
  const [adminKey, setAdminKey] = useState("edgeflow-admin-key");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [pollIntervalMs, setPollIntervalMs] = useState(2500);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>("—");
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
  const [recentPurges, setRecentPurges] = useState<PurgeLogItem[]>([]);

  // Request Lab state
  const [simPath, setSimPath] = useState("images/logo.svg");
  const [simRegion, setSimRegion] = useState("auto");
  const [simMethod, setSimMethod] = useState<"GET" | "HEAD">("GET");
  const [simIfNoneMatch, setSimIfNoneMatch] = useState("");
  const [simRange, setSimRange] = useState("");
  const [previewMode, setPreviewMode] = useState<"visual" | "raw">("visual");
  const [simResult, setSimResult] = useState<FetchSimulationResult | null>(null);
  const [burstSummary, setBurstSummary] = useState<string | null>(null);
  const [activePacket, setActivePacket] = useState<PacketPulse | null>(null);

  // Caches & Purge page state
  const [prefixPurge, setPrefixPurge] = useState("styles/");

  // Origin Asset Editor state
  const [editPath, setEditPath] = useState("docs/guide.txt");
  const [editContent, setEditContent] = useState(
    "EdgeFlow CDN Quick Guide (Updated)\n- Live update propagated after purge or TTL!\n"
  );
  const [editCacheControl, setEditCacheControl] = useState(
    "public, max-age=15, stale-if-error=300"
  );

  // Analytics filter
  const [logFilter, setLogFilter] = useState("ALL");

  const navigate = useCallback((page: PageId) => {
    setActivePage(page);
    window.location.hash = page;
  }, []);

  useEffect(() => {
    const onHash = () => setActivePage(readHashPage());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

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
      const [h, caches, assets, stats, sum, reqs, purges] = await Promise.all([
        getClusterHealth(),
        getEdgeCaches(),
        getOriginAssets().catch(() => ({ assets: [] })),
        getOriginStats().catch(() => null),
        getAnalyticsSummary(),
        getRecentRequests(50),
        getRecentPurges(15),
      ]);
      setHealth(h);
      setEdgeCaches(caches.edges);
      setOriginAssets(assets.assets);
      setOriginStats(stats);
      setSummary(sum);
      setRecentRequests(reqs.requests);
      setRecentPurges(purges.purges);
      setLastSyncedAt(new Date().toLocaleTimeString());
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
    const timer = setInterval(refreshAll, pollIntervalMs);
    return () => clearInterval(timer);
  }, [autoRefresh, pollIntervalMs, refreshAll]);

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
      clientRegion: regionUsed === "auto" ? res.routedRegion : regionUsed,
    });
  };

  const handleSingleFetch = async (
    overridePath?: string,
    overrideRegion?: string
  ) => {
    const path = overridePath ?? simPath;
    const region = overrideRegion ?? simRegion;
    setBusy(true);
    setBurstSummary(null);
    try {
      const res = await simulateClientFetch(
        path,
        region,
        simMethod,
        simIfNoneMatch,
        simRange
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

      showToast("Live Flow Tour completed: MISS -> HIT -> Regional Routing!");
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
      showToast(`Saved ${editPath} to Origin with updated ETag`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Save asset failed");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAsset = async (filePath: string) => {
    setBusy(true);
    try {
      await deleteOriginAsset(adminKey, filePath);
      showToast(`Deleted ${filePath} from Origin`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  };

  const handleQuickUpdateTTL = async (filePath: string, currentCC: string) => {
    const nextCC = currentCC.includes("max-age=60")
      ? "public, max-age=10, stale-if-error=300"
      : "public, max-age=60, stale-if-error=600";
    setBusy(true);
    try {
      await updateAssetCacheControl(adminKey, filePath, nextCC);
      showToast(`Updated Cache-Control for ${filePath}`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Update failed");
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

  const handleExportLogsJson = () => {
    const blob = new Blob([JSON.stringify(recentRequests, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `edgeflow-requests-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported Gateway request logs as JSON");
  };

  const activeEdgeCache = edgeCaches.find((e) => e.edge_id === selectedEdgeTab);
  const isOriginDown = Boolean(originStats?.simulated_outage);
  const healthyEdgesCount = (health?.edges || []).filter(
    (e) => e.status === "healthy"
  ).length;
  const totalEdgesCount = (health?.edges || []).length || 3;

  const canVisualRender =
    simResult &&
    simResult.status === 200 &&
    (simPath.endsWith(".svg") || simPath.endsWith(".html"));

  const totalByStatus = (summary?.by_status || []).reduce(
    (acc, item) => acc + item.count,
    0
  );

  const maxTopFileReq = Math.max(
    1,
    ...(summary?.top_files || []).map((f) => f.requests)
  );
  const maxEdgeReq = Math.max(
    1,
    ...(summary?.by_edge || []).map((e) => e.requests)
  );

  const filteredRequests =
    logFilter === "ALL"
      ? recentRequests
      : recentRequests.filter((r) => r.cache_status === logFilter);

  const pageIcon = (id: PageId) => {
    if (id === "overview") return <Globe size={15} />;
    if (id === "lab") return <Zap size={15} />;
    if (id === "caches") return <HardDrive size={15} />;
    if (id === "origin") return <ShieldAlert size={15} />;
    return <BarChart3 size={15} />;
  };

  return (
    <>
      <div className="ambient-backdrop">
        <div className="ambient-grid" />
        <div className="aurora-orb orb-1" />
        <div className="aurora-orb orb-2" />
        <div className="aurora-orb orb-3" />
      </div>
      <ParticleField />

      {toastMsg && <div className="toast-banner">{toastMsg}</div>}

      {/* Sticky Real-Time Header Navigation */}
      <header className="top-navbar">
        <div className="navbar-inner">
          <div className="nav-brand" onClick={() => navigate("overview")}>
            <div className="nav-logo-badge">
              <Layers size={20} />
            </div>
            <div>
              <div className="nav-brand-title">EdgeFlow CDN</div>
              <div className="nav-brand-sub">
                {healthyEdgesCount}/{totalEdgesCount} Edges ·{" "}
                {isOriginDown ? "Origin 503" : "Origin OK"}
              </div>
            </div>
          </div>

          <nav className="nav-links" aria-label="Main Control Plane Pages">
            {PAGES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`nav-tab ${activePage === p.id ? "active" : ""}`}
                onClick={() => navigate(p.id)}
              >
                {pageIcon(p.id)}
                {p.label}
              </button>
            ))}
          </nav>

          <div className="nav-actions">
            <select
              className="select"
              style={{ padding: "6px 9px", fontSize: "0.78rem" }}
              value={autoRefresh ? String(pollIntervalMs) : "off"}
              onChange={(e) => {
                if (e.target.value === "off") {
                  setAutoRefresh(false);
                } else {
                  setAutoRefresh(true);
                  setPollIntervalMs(Number(e.target.value));
                }
              }}
              title="Real-time polling interval"
            >
              <option value="1500">Live 1.5s</option>
              <option value="2500">Live 2.5s</option>
              <option value="5000">Live 5s</option>
              <option value="off">Paused</option>
            </select>
            <button
              className="btn btn-primary"
              style={{ padding: "7px 12px", fontSize: "0.8rem" }}
              onClick={refreshAll}
            >
              <RefreshCw size={14} /> Sync
            </button>
            <button
              className="btn btn-emerald"
              style={{ padding: "7px 12px", fontSize: "0.8rem" }}
              disabled={busy}
              onClick={handleVisualShowcase}
            >
              <Sparkles size={14} /> Live Flow Tour
            </button>
          </div>
        </div>
      </header>

      <div className="app-shell">
        {errorMsg && <div className="banner-error">{errorMsg}</div>}

        {/* PAGE 1: OVERVIEW & LIVE TOPOLOGY */}
        {activePage === "overview" && (
          <div className="page-stage">
            <section className="hero-banner">
              <div className="hero-inner">
                <div className="hero-copy">
                  <div className="hero-kicker">
                    <span className={`live-dot ${isOriginDown ? "danger" : ""}`} />
                    {isOriginDown
                      ? "ORIGIN FAULT SIMULATION ACTIVE"
                      : `REAL-TIME EDGE NETWORK · SYNCED ${lastSyncedAt}`}
                  </div>
                  <h1 className="hero-title">EdgeFlow CDN Control Plane</h1>
                  <p className="hero-subtitle">
                    <span className="hl-cyan">1 Authoritative Origin</span> ·{" "}
                    <span className="hl-emerald">3 Regional Edge PoPs</span>{" "}
                    (US-East, EU-West, AP-South) ·{" "}
                    <span className="hl-violet">Rendezvous Hashing</span>,{" "}
                    <span className="hl-gold">Singleflight Stampede Shield</span>{" "}
                    & SQLite WAL Persistence.
                  </p>
                </div>

                <div className="hero-controls">
                  <div className="control-strip">
                    <span
                      style={{
                        fontSize: "0.75rem",
                        color: "#bae6fd",
                        fontWeight: 600,
                      }}
                    >
                      Admin Key:
                    </span>
                    <input
                      className="input mono"
                      style={{ width: 170, padding: "7px 10px" }}
                      value={adminKey}
                      onChange={(e) => setAdminKey(e.target.value)}
                      placeholder="Admin Key"
                    />
                    <button
                      className="btn btn-violet"
                      onClick={() => navigate("lab")}
                    >
                      <Zap size={14} /> Open Request Lab
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* KPI Cards */}
            <section className="kpi-grid">
              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Total Gateway Requests</div>
                  <div className="kpi-value">{summary?.total_requests ?? 0}</div>
                  <div className="kpi-sub">
                    <span className="hl-cyan">
                      {formatBytes(summary?.total_bytes_served ?? 0)}
                    </span>{" "}
                    delivered globally
                  </div>
                </div>
                <Zap size={30} color="#38bdf8" />
              </div>

              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Edge Cache Hit Ratio</div>
                  <div
                    className="kpi-value"
                    style={{ color: "var(--emerald)" }}
                  >
                    {summary?.hit_ratio_pct ?? 0}%
                  </div>
                  <div className="kpi-sub">
                    <span className="hl-emerald">
                      {summary?.cache_hits ?? 0}
                    </span>{" "}
                    edge hits ·{" "}
                    <span className="hl-gold">
                      {summary?.stale_served ?? 0}
                    </span>{" "}
                    stale
                  </div>
                </div>
                <RingGauge
                  percent={summary?.hit_ratio_pct ?? 0}
                  color="#34d399"
                />
              </div>

              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Origin Load Offload</div>
                  <div className="kpi-value" style={{ color: "var(--cyan)" }}>
                    {summary?.origin_offload_pct ?? 0}%
                  </div>
                  <div className="kpi-sub">
                    <span className="hl-violet">
                      {originStats?.file_fetches ?? 0}
                    </span>{" "}
                    full fetches ·{" "}
                    <span className="hl-cyan">
                      {originStats?.not_modified_304 ?? 0}
                    </span>{" "}
                    304s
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
                    Origin delay sim:{" "}
                    <span className="hl-gold">
                      {originStats?.simulated_delay_ms ?? 0} ms
                    </span>
                  </div>
                </div>
                <Flame size={30} color="#c084fc" />
              </div>
            </section>

            {/* Executive Shield & Live Outcome Mix */}
            <section className="exec-showcase">
              <div className="exec-banner-card">
                <img
                  src="/images/shield-analytics.jpg"
                  alt="EdgeFlow Origin Shield"
                  className="exec-thumb"
                />
                <div className="exec-copy">
                  <h3>
                    <ShieldCheck
                      size={18}
                      color="#34d399"
                      style={{ verticalAlign: "text-bottom", marginRight: 6 }}
                    />
                    Origin Shield & High-Availability Guarantees
                  </h3>
                  <p>
                    Every repeat visit is served from{" "}
                    <span className="hl-emerald">regional Edge PoPs</span>,{" "}
                    concurrent bursts collapse via{" "}
                    <span className="hl-cyan">Singleflight Coalescing</span>, and{" "}
                    <span className="hl-gold">Stale-If-Error</span> keeps pages
                    live during Origin outages.
                  </p>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <span className="badge badge-green">
                      SQLite WAL Persistent
                    </span>
                    <span className="badge badge-blue">LRU Bounded Cache</span>
                    <span className="badge badge-purple">
                      Circuit Breaker Failover
                    </span>
                  </div>
                </div>
              </div>

              <div className="breakdown-card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <strong
                    style={{
                      fontFamily: "var(--font-display)",
                      fontSize: "1rem",
                      color: "#ffffff",
                    }}
                  >
                    Live Cache Outcome Mix
                  </strong>
                  <span className="badge badge-blue">
                    {totalByStatus} Total
                  </span>
                </div>

                <div className="segment-bar">
                  {totalByStatus === 0 ? (
                    <div
                      className="segment-part"
                      style={{
                        width: "100%",
                        background: "rgba(56, 189, 248, 0.25)",
                      }}
                    />
                  ) : (
                    (summary?.by_status || []).map((item) => (
                      <div
                        key={item.cache_status}
                        className="segment-part"
                        title={`${item.cache_status}: ${item.count}`}
                        style={{
                          width: `${(item.count / totalByStatus) * 100}%`,
                          background: segmentColor(item.cache_status),
                        }}
                      />
                    ))
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {(summary?.by_status || []).length === 0 ? (
                    <span style={{ fontSize: "0.82rem", color: "#cbd5e1" }}>
                      Click <span className="hl-emerald">Live Flow Tour</span>{" "}
                      above to stream live packets.
                    </span>
                  ) : (
                    (summary?.by_status || []).map((item) => (
                      <span
                        key={item.cache_status}
                        className={statusBadgeClass(item.cache_status)}
                      >
                        {item.cache_status}: {item.count} ({item.avg_latency_ms}
                        ms)
                      </span>
                    ))
                  )}
                </div>
              </div>
            </section>

            {/* Live Network Topology & Packet Flow (Preserved Intact) */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Server size={17} />
                  </span>
                  Live Network Topology & Packet Flow
                </h2>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    alignItems: "center",
                    flexWrap: "wrap",
                  }}
                >
                  <span
                    className={statusBadgeClass(
                      isOriginDown
                        ? "UNHEALTHY"
                        : health?.origin.status || "unavailable"
                    )}
                  >
                    Origin:{" "}
                    {isOriginDown
                      ? "503 SIMULATED"
                      : health?.origin.status || "unknown"}
                  </span>
                  <span
                    className={statusBadgeClass(health?.gateway || "unknown")}
                  >
                    Gateway: {health?.gateway || "unknown"}
                  </span>
                </div>
              </div>

              <TopologyCanvas
                health={health}
                originOutage={isOriginDown}
                activePacket={activePacket}
                selectedEdge={selectedEdgeTab}
                onSelectEdge={(edgeId) => {
                  setSelectedEdgeTab(edgeId);
                  navigate("caches");
                }}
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
                      onClick={() => {
                        setSelectedEdgeTab(edge.edge_id);
                        navigate("caches");
                      }}
                    >
                      <div className="node-visual-header">
                        <img
                          src="/images/edge-node.jpg"
                          alt={`${edge.edge_id} hardware node`}
                          className="node-thumb"
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <strong
                              style={{
                                fontFamily: "var(--font-display)",
                                fontSize: "1.02rem",
                                color: "#ffffff",
                              }}
                            >
                              {edge.edge_id}
                            </strong>
                            <span className={statusBadgeClass(edge.status)}>
                              {edge.status}
                            </span>
                          </div>
                          <div
                            className="mono"
                            style={{ fontSize: "0.78rem", color: "#7dd3fc" }}
                          >
                            {edge.region} · {edge.url.replace("http://", "")}
                          </div>
                        </div>
                      </div>

                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="stat-row">
                        <span>
                          Disk Cache:{" "}
                          <strong style={{ color: "#7dd3fc" }}>
                            {formatBytes(used)}
                          </strong>{" "}
                          / {formatBytes(max)}
                        </span>
                        <span className="hl-emerald">
                          {edge.details?.cached_items ?? 0} objects
                        </span>
                      </div>
                      <div className="stat-row">
                        <span>
                          Hits:{" "}
                          <strong style={{ color: "#34d399" }}>
                            {m.hits ?? 0}
                          </strong>
                        </span>
                        <span>
                          Misses:{" "}
                          <strong style={{ color: "#c084fc" }}>
                            {m.misses ?? 0}
                          </strong>
                        </span>
                        <span>
                          304s:{" "}
                          <strong style={{ color: "#38bdf8" }}>
                            {m.revalidations ?? 0}
                          </strong>
                        </span>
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
          </div>
        )}

        {/* PAGE 2: REQUEST LAB & SIMULATOR */}
        {activePage === "lab" && (
          <div className="page-stage">
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Zap size={17} />
                  </span>
                  Interactive Client Request Lab & Visual Preview
                </h2>
                <button
                  className="btn btn-emerald"
                  disabled={busy}
                  onClick={handleVisualShowcase}
                >
                  <Sparkles size={15} /> Run 3-Step Visual Tour
                </button>
              </div>

              <TopologyCanvas
                health={health}
                originOutage={isOriginDown}
                activePacket={activePacket}
                selectedEdge={selectedEdgeTab}
                onSelectEdge={(edgeId) => setSelectedEdgeTab(edgeId)}
              />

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
                  missing-404.png (Negative Cache)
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
                <div className="form-col" style={{ maxWidth: 110 }}>
                  <label>Method</label>
                  <select
                    className="select"
                    value={simMethod}
                    onChange={(e) =>
                      setSimMethod(e.target.value as "GET" | "HEAD")
                    }
                  >
                    <option value="GET">GET</option>
                    <option value="HEAD">HEAD</option>
                  </select>
                </div>
                <div className="form-col">
                  <label>Byte Range (206 Test)</label>
                  <input
                    className="input mono"
                    value={simRange}
                    onChange={(e) => setSimRange(e.target.value)}
                    placeholder="e.g. bytes=0-60"
                  />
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
                <button
                  className="btn"
                  onClick={() =>
                    setSimRange(simRange ? "" : "bytes=0-60")
                  }
                >
                  {simRange ? "Clear Range" : "Try Range: bytes=0-60"}
                </button>
                {simResult?.etag && (
                  <button
                    className="btn btn-emerald"
                    onClick={() => setSimIfNoneMatch(simResult.etag)}
                  >
                    Use Last ETag
                  </button>
                )}
                {simIfNoneMatch && (
                  <button
                    className="btn btn-warn"
                    onClick={() => setSimIfNoneMatch("")}
                  >
                    Clear ETag
                  </button>
                )}
              </div>

              {burstSummary && (
                <div
                  className="badge badge-blue"
                  style={{
                    marginBottom: 10,
                    padding: "8px 13px",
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
                      {simResult.contentRange && (
                        <span className="badge badge-amber">
                          {simResult.contentRange}
                        </span>
                      )}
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
                          style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                          onClick={() => setPreviewMode("visual")}
                        >
                          <Eye size={13} /> Visual
                        </button>
                        <button
                          className={`tab-btn ${
                            previewMode === "raw" ? "active" : ""
                          }`}
                          style={{ padding: "5px 10px", fontSize: "0.76rem" }}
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
                      fontSize: "0.78rem",
                      color: "#cbd5e1",
                      marginBottom: 10,
                    }}
                  >
                    <span className="hl-cyan">ETag:</span>{" "}
                    {simResult.etag || "—"} ·{" "}
                    <span className="hl-violet">Cache-Control:</span>{" "}
                    {simResult.cacheControl || "—"} ·{" "}
                    <span className="hl-emerald">Age:</span> {simResult.age}s
                    {simResult.warning
                      ? ` · Warning: ${simResult.warning}`
                      : ""}
                  </div>

                  {canVisualRender && previewMode === "visual" ? (
                    simPath.endsWith(".svg") ? (
                      <div
                        className="visual-preview-box"
                        dangerouslySetInnerHTML={{
                          __html: simResult.bodyPreview,
                        }}
                      />
                    ) : (
                      <iframe
                        title="CDN HTML Preview"
                        sandbox=""
                        srcDoc={simResult.bodyPreview}
                        style={{
                          width: "100%",
                          height: 190,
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
          </div>
        )}

        {/* PAGE 3: EDGE CACHES & MULTI-EDGE PURGE */}
        {activePage === "caches" && (
          <div className="page-stage">
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <HardDrive size={17} />
                  </span>
                  Edge SQLite Cache Inspector & Cluster Purge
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

              <div className="form-row" style={{ alignItems: "flex-end" }}>
                <div className="form-col" style={{ maxWidth: 340 }}>
                  <label>Purge by Prefix Wildcard (All Edges)</label>
                  <input
                    className="input mono"
                    value={prefixPurge}
                    onChange={(e) => setPrefixPurge(e.target.value)}
                    placeholder="e.g. styles/ or docs/"
                  />
                </div>
                <button
                  className="btn btn-warn"
                  disabled={busy || !prefixPurge.trim()}
                  onClick={() => handlePurge({ prefix: prefixPurge.trim() })}
                >
                  <Trash2 size={15} /> Purge Prefix Across Cluster
                </button>
                <button
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => handlePurge({ purge_all: true })}
                >
                  <Trash2 size={15} /> Purge Entire CDN Cache
                </button>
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
                    {!activeEdgeCache ||
                    activeEdgeCache.entries.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ color: "#cbd5e1" }}>
                          No entries cached on{" "}
                          <span className="hl-cyan">{selectedEdgeTab}</span> yet.
                          Visit{" "}
                          <span
                            className="hl-emerald"
                            style={{ cursor: "pointer" }}
                            onClick={() => navigate("lab")}
                          >
                            Request Lab
                          </span>{" "}
                          to warm the cache.
                        </td>
                      </tr>
                    ) : (
                      activeEdgeCache.entries.map((entry) => (
                        <tr key={entry.file_path}>
                          <td className="mono hl-cyan">{entry.file_path}</td>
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
                          <td className="hl-gold">
                            {entry.ttl_remaining_sec}s
                          </td>
                          <td>{formatBytes(entry.size_bytes)}</td>
                          <td className="hl-emerald">{entry.hit_count}</td>
                          <td className="mono" style={{ fontSize: "0.77rem" }}>
                            {entry.cache_control}
                          </td>
                          <td className="mono" style={{ fontSize: "0.77rem" }}>
                            {entry.etag
                              ? `${entry.etag.slice(0, 14)}...`
                              : "—"}
                          </td>
                          <td>
                            <button
                              className="btn btn-warn"
                              style={{
                                padding: "5px 10px",
                                fontSize: "0.76rem",
                              }}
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

            {/* Live Purge Audit History */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Clock size={17} />
                  </span>
                  Cluster Purge Audit Log (SQLite)
                </h2>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Mode</th>
                      <th>Target</th>
                      <th>Edge Fan-Out Results</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentPurges.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ color: "#cbd5e1" }}>
                          No cluster purges triggered yet.
                        </td>
                      </tr>
                    ) : (
                      recentPurges.map((p) => (
                        <tr key={p.id}>
                          <td>
                            {new Date(p.timestamp * 1000).toLocaleTimeString()}
                          </td>
                          <td>
                            <span className="badge badge-amber">{p.mode}</span>
                          </td>
                          <td className="mono hl-cyan">{p.target}</td>
                          <td>
                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                gap: 6,
                              }}
                            >
                              {Object.entries(p.results).map(([eid, res]) => (
                                <span
                                  key={eid}
                                  className={
                                    res.ok
                                      ? "badge badge-green"
                                      : "badge badge-red"
                                  }
                                >
                                  {eid}: {res.ok ? "OK" : res.error || "ERR"}
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* PAGE 4: ORIGIN VAULT & CHAOS ENGINEERING */}
        {activePage === "origin" && (
          <div className="page-stage">
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <ShieldAlert size={17} />
                  </span>
                  Origin Vault, Chaos Controls & Asset Manager
                </h2>
              </div>

              <div
                className={`origin-vault-banner ${isOriginDown ? "outage" : ""}`}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    minWidth: 0,
                  }}
                >
                  <img
                    src="/images/origin-vault.jpg"
                    alt="Origin Data Vault"
                    className="vault-thumb"
                  />
                  <div>
                    <strong
                      style={{
                        fontFamily: "var(--font-display)",
                        fontSize: "1.05rem",
                        color: "#ffffff",
                      }}
                    >
                      Origin Vault & Fault Injection
                    </strong>
                    <div style={{ fontSize: "0.82rem", color: "#e2e8f0" }}>
                      Inject <span className="hl-gold">503 Outages</span> or{" "}
                      <span className="hl-cyan">Latency Delays</span> to prove
                      Edge resilience live
                    </div>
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
                    className={
                      isOriginDown ? "btn btn-emerald" : "btn btn-danger"
                    }
                    disabled={busy}
                    onClick={handleToggleOriginOutage}
                  >
                    {isOriginDown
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
                  <label>
                    File Content (creates or updates ETag + SQLite version)
                  </label>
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
              </div>
            </section>

            {/* Authoritative Origin Asset Table */}
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Database size={17} />
                  </span>
                  Authoritative Origin Assets ({originAssets.length})
                </h2>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Asset Path</th>
                      <th>Version</th>
                      <th>Size</th>
                      <th>Cache-Control</th>
                      <th>ETag</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {originAssets.map((asset) => (
                      <tr key={asset.file_path}>
                        <td className="mono hl-cyan">{asset.file_path}</td>
                        <td>
                          <span className="badge badge-purple">
                            v{asset.version}
                          </span>
                        </td>
                        <td>{formatBytes(asset.size_bytes)}</td>
                        <td className="mono" style={{ fontSize: "0.77rem" }}>
                          {asset.cache_control}
                        </td>
                        <td className="mono" style={{ fontSize: "0.77rem" }}>
                          {asset.etag.slice(0, 14)}...
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button
                              className="btn"
                              style={{
                                padding: "4px 9px",
                                fontSize: "0.75rem",
                              }}
                              onClick={() =>
                                handleQuickUpdateTTL(
                                  asset.file_path,
                                  asset.cache_control
                                )
                              }
                            >
                              Toggle TTL
                            </button>
                            <button
                              className="btn btn-primary"
                              style={{
                                padding: "4px 9px",
                                fontSize: "0.75rem",
                              }}
                              onClick={() => {
                                setSimPath(asset.file_path);
                                navigate("lab");
                              }}
                            >
                              Test
                            </button>
                            <button
                              className="btn btn-danger"
                              style={{
                                padding: "4px 9px",
                                fontSize: "0.75rem",
                              }}
                              onClick={() => handleDeleteAsset(asset.file_path)}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* PAGE 5: LIVE ANALYTICS & AUDIT STREAM */}
        {activePage === "analytics" && (
          <div className="page-stage">
            <div className="grid-2">
              <section className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">
                    <span className="title-icon-box">
                      <BarChart3 size={17} />
                    </span>
                    Top Requested Assets
                  </h2>
                </div>
                <div className="bar-list">
                  {(summary?.top_files || []).length === 0 ? (
                    <span style={{ color: "#cbd5e1", fontSize: "0.85rem" }}>
                      No traffic recorded yet.
                    </span>
                  ) : (
                    (summary?.top_files || []).map((f) => (
                      <div className="bar-item" key={f.file_path}>
                        <div className="bar-label-row">
                          <span className="mono hl-cyan">{f.file_path}</span>
                          <span>
                            <strong className="hl-emerald">{f.hits}</strong>{" "}
                            hits / {f.requests} reqs
                          </span>
                        </div>
                        <div className="bar-track">
                          <div
                            className="bar-fill-cyan"
                            style={{
                              width: `${(f.requests / maxTopFileReq) * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">
                    <span className="title-icon-box">
                      <Server size={17} />
                    </span>
                    Per-Edge Traffic Load
                  </h2>
                </div>
                <div className="bar-list">
                  {(summary?.by_edge || []).length === 0 ? (
                    <span style={{ color: "#cbd5e1", fontSize: "0.85rem" }}>
                      No edge routing telemetry yet.
                    </span>
                  ) : (
                    (summary?.by_edge || []).map((e) => (
                      <div className="bar-item" key={e.edge_id}>
                        <div className="bar-label-row">
                          <span className="mono hl-violet">{e.edge_id}</span>
                          <span>
                            <strong className="hl-emerald">{e.hits}</strong>{" "}
                            hits / {e.requests} reqs
                          </span>
                        </div>
                        <div className="bar-track">
                          <div
                            className="bar-fill-violet"
                            style={{
                              width: `${(e.requests / maxEdgeReq) * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>

            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Database size={17} />
                  </span>
                  Gateway Request Audit Stream (SQLite)
                </h2>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    flexWrap: "wrap",
                    alignItems: "center",
                  }}
                >
                  <select
                    className="select"
                    value={logFilter}
                    onChange={(e) => setLogFilter(e.target.value)}
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="HIT">HIT</option>
                    <option value="MISS">MISS</option>
                    <option value="REVALIDATED">REVALIDATED</option>
                    <option value="STALE">STALE</option>
                    <option value="BYPASS">BYPASS</option>
                    <option value="NEGATIVE-HIT">NEGATIVE-HIT</option>
                  </select>
                  <button className="btn btn-primary" onClick={handleExportLogsJson}>
                    <Download size={14} /> Export JSON
                  </button>
                  <button
                    className="btn btn-danger"
                    onClick={async () => {
                      await clearAnalytics(adminKey);
                      showToast("Gateway audit log cleared");
                      await refreshAll();
                    }}
                  >
                    Clear Log
                  </button>
                </div>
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
                    {filteredRequests.length === 0 ? (
                      <tr>
                        <td colSpan={9} style={{ color: "#cbd5e1" }}>
                          No matching gateway requests recorded yet.
                        </td>
                      </tr>
                    ) : (
                      filteredRequests.map((req) => (
                        <tr key={req.id}>
                          <td>
                            {new Date(req.timestamp * 1000).toLocaleTimeString()}
                          </td>
                          <td className="mono">{req.method}</td>
                          <td className="mono hl-cyan">{req.file_path}</td>
                          <td>{req.client_region}</td>
                          <td className="mono hl-violet">{req.edge_id}</td>
                          <td>
                            <span className={statusBadgeClass(req.cache_status)}>
                              {req.cache_status}
                            </span>
                          </td>
                          <td>{req.status_code}</td>
                          <td>
                            {req.origin_contacted ? (
                              <span className="hl-violet">Yes (Origin)</span>
                            ) : (
                              <span className="hl-emerald">No (Edge)</span>
                            )}
                          </td>
                          <td className="mono hl-gold">{req.latency_ms} ms</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Dynamic Real-Time Footer */}
      <footer className="app-footer">
        <div className="footer-inner">
          <div className="footer-meta">
            <span className={`live-dot ${isOriginDown ? "danger" : ""}`} />
            <strong style={{ color: "#ffffff" }}>EdgeFlow CDN v2.0</strong>
            <span>·</span>
            <span>
              Last Sync: <span className="hl-cyan">{lastSyncedAt}</span>
            </span>
            <span>·</span>
            <span>
              Hit Ratio:{" "}
              <span className="hl-emerald">
                {summary?.hit_ratio_pct ?? 0}%
              </span>
            </span>
            <span>·</span>
            <span className="mono" style={{ color: "#bae6fd" }}>
              GW :8000 | Origin :8001 | PoPs :8101–8103
            </span>
          </div>

          <div className="footer-links">
            {PAGES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`tab-btn ${activePage === p.id ? "active" : ""}`}
                style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                onClick={() => navigate(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </footer>
    </>
  );
}
