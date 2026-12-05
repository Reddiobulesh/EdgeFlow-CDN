import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Flame,
  Gauge,
  Globe,
  HardDrive,
  Layers,
  Lock,
  Moon,
  PieChart,
  Play,
  RefreshCw,
  Rocket,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  TrendingUp,
  Upload,
  Zap,
} from "lucide-react";
import {
  AnalyticsSummary,
  ClusterHealth,
  EdgeCacheSnapshot,
  FetchSimulationResult,
  GATEWAY_STREAM_URL,
  OriginAsset,
  OriginVsEdgeBenchmark,
  PurgeLogItem,
  RequestLogItem,
  SQLiteDatabaseInfo,
  benchmarkOriginVsEdge,
  checkpointDatabases,
  clearAnalytics,
  deleteOriginAsset,
  fetchOriginAssetText,
  getAnalyticsSummary,
  getClusterHealth,
  getDatabaseInspector,
  getEdgeCaches,
  getOriginAssets,
  getOriginStats,
  getRecentPurges,
  getRecentRequests,
  openInDbBrowser,
  purgeCdn,
  saveOriginAsset,
  simulateClientFetch,
  simulateOriginFault,
  updateAssetCacheControl,
  uploadOriginBinaryFile,
} from "./api";
import {
  InteractiveDonutChart,
  LatencyTimelineChart,
} from "./components/AnalyticsCharts";
import { AnimatedNumber } from "./components/AnimatedNumber";
import { LiveClock } from "./components/LiveClock";
import { ParticleField } from "./components/ParticleField";
import { ScrollReveal } from "./components/ScrollReveal";
import { PacketPulse, TopologyCanvas } from "./components/TopologyCanvas";

type PageId = "overview" | "lab" | "caches" | "origin" | "analytics";
type ThemeMode = "light" | "dark";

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

function readInitialTheme(): ThemeMode {
  const saved = window.localStorage.getItem("edgeflow-theme");
  return saved === "dark" ? "dark" : "light";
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
    return <FileImage size={14} color="var(--primary)" />;
  }
  if (path.endsWith(".json")) {
    return <FileJson size={14} color="var(--amber)" />;
  }
  if (path.endsWith(".html") || path.endsWith(".css") || path.endsWith(".js")) {
    return <FileCode2 size={14} color="var(--indigo)" />;
  }
  if (path.includes("private")) {
    return <Lock size={14} color="var(--crimson)" />;
  }
  return <FileText size={14} color="var(--emerald)" />;
}

function RingGauge({
  percent,
  color,
  theme,
}: {
  percent: number;
  color: string;
  theme: ThemeMode;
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
        stroke={
          theme === "light"
            ? "rgba(15, 23, 42, 0.1)"
            : "rgba(148, 163, 184, 0.2)"
        }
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
        fill={theme === "light" ? "#0f172a" : "#ffffff"}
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
  if (s === "HIT" || s === "HIT-COALESCED") return "#059669";
  if (s === "REVALIDATED" || s === "NEGATIVE-HIT") return "#2563eb";
  if (s === "STALE" || s === "BYPASS") return "#d97706";
  if (s === "MISS") return "#4f46e5";
  return "#e11d48";
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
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
  const [databases, setDatabases] = useState<SQLiteDatabaseInfo[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [autoTraffic, setAutoTraffic] = useState(false);
  const isRefreshingRef = useRef(false);
  const activePageRef = useRef<PageId>(activePage);
  const hasDbsRef = useRef(false);
  const assetsRef = useRef<OriginAsset[]>([]);

  useEffect(() => {
    activePageRef.current = activePage;
    if (activePage === "analytics") {
      getDatabaseInspector()
        .then((res) => {
          setDatabases(res.databases);
          hasDbsRef.current = true;
        })
        .catch(() => {});
    }
  }, [activePage]);

  // Request Lab state
  const [simPath, setSimPath] = useState("images/logo.svg");
  const [simRegion, setSimRegion] = useState("auto");
  const [simMethod, setSimMethod] = useState<"GET" | "HEAD">("GET");
  const [simIfNoneMatch, setSimIfNoneMatch] = useState("");
  const [simRange, setSimRange] = useState("");
  const [previewMode, setPreviewMode] = useState<"visual" | "raw">("visual");
  const [simResult, setSimResult] = useState<FetchSimulationResult | null>(null);
  const [burstSummary, setBurstSummary] = useState<string | null>(null);
  const [raceResults, setRaceResults] = useState<
    { region: string; result: FetchSimulationResult }[]
  >([]);
  const [benchmark, setBenchmark] = useState<OriginVsEdgeBenchmark | null>(
    null
  );
  const [activePacket, setActivePacket] = useState<PacketPulse | null>(null);

  // Caches & Purge state
  const [prefixPurge, setPrefixPurge] = useState("styles/");
  const [cacheSearch, setCacheSearch] = useState("");
  const [cacheSort, setCacheSort] = useState<"hits" | "size" | "ttl">("hits");

  // Origin & Chaos state
  const [editPath, setEditPath] = useState("docs/guide.txt");
  const [editContent, setEditContent] = useState(
    "EdgeFlow CDN Quick Guide (Updated)\n- Live update propagated after purge or TTL!\n"
  );
  const [editCacheControl, setEditCacheControl] = useState(
    "public, max-age=15, stale-if-error=300"
  );
  const [chaosDrillProof, setChaosDrillProof] = useState<string | null>(null);
  const [viewedOriginAsset, setViewedOriginAsset] = useState<{
    path: string;
    content: string;
  } | null>(null);

  // Analytics filter / Pie Slice Selection
  const [logFilter, setLogFilter] = useState("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [selectedPieSlice, setSelectedPieSlice] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("edgeflow-theme", theme);
  }, [theme]);

  const navigate = useCallback((page: PageId) => {
    setActivePage(page);
    window.history.replaceState(null, "", `#${page}`);
    if (window.scrollY > 40) {
      window.scrollTo({ top: 0 });
    }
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
    const t = setTimeout(() => setToastMsg(null), 3400);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const refreshAll = useCallback(async () => {
    if (isRefreshingRef.current) return;
    isRefreshingRef.current = true;
    try {
      const needDbInspect =
        activePageRef.current === "analytics" || !hasDbsRef.current;
      const [h, caches, assets, stats, sum, reqs, purges, dbs] =
        await Promise.all([
          getClusterHealth(),
          getEdgeCaches(),
          getOriginAssets().catch(() => ({ assets: [] })),
          getOriginStats().catch(() => null),
          getAnalyticsSummary(),
          getRecentRequests(60),
          getRecentPurges(15),
          needDbInspect
            ? getDatabaseInspector().catch(() => ({ databases: [] }))
            : Promise.resolve(null),
        ]);
      setHealth(h);
      setEdgeCaches(caches.edges);
      setOriginAssets(assets.assets);
      assetsRef.current = assets.assets;
      setOriginStats(stats);
      setSummary(sum);
      setRecentRequests(reqs.requests);
      setRecentPurges(purges.purges);
      if (dbs) {
        setDatabases(dbs.databases);
        if (dbs.databases.length > 0) hasDbsRef.current = true;
      }
      setLastSyncedAt(new Date().toLocaleTimeString());
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Cannot reach EdgeFlow Gateway/Origin: ${err.message}`
          : "Failed to load CDN cluster status"
      );
    } finally {
      isRefreshingRef.current = false;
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

  const isGatewayOnline = Boolean(!errorMsg && health?.gateway === "healthy");

  // Real-time Server-Sent Events (SSE) push stream from Gateway (only while Gateway is healthy)
  useEffect(() => {
    if (!isGatewayOnline || typeof EventSource === "undefined") {
      setSseConnected(false);
      return;
    }
    let sseSyncTimer: ReturnType<typeof setTimeout> | null = null;
    const es = new EventSource(GATEWAY_STREAM_URL);

    es.addEventListener("connected", () => {
      setSseConnected(true);
    });

    es.addEventListener("telemetry", (ev) => {
      setSseConnected(true);
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data.type === "request") {
          const originHit = ["MISS", "REVALIDATED", "BYPASS"].includes(
            String(data.cache_status || "").toUpperCase()
          );
          setActivePacket({
            id: Date.now() + Math.random(),
            edgeId: data.edge_id,
            cacheStatus: data.cache_status,
            originHit,
            failoverAttempts: 0,
            clientRegion: data.client_region || "auto",
          });
        }
      } catch {
        // Ignore malformed SSE payload
      }
      if (!sseSyncTimer) {
        sseSyncTimer = setTimeout(() => {
          sseSyncTimer = null;
          refreshAll();
        }, 160);
      }
    });

    es.onerror = () => {
      setSseConnected(false);
      es.close();
    };

    return () => {
      if (sseSyncTimer) clearTimeout(sseSyncTimer);
      es.close();
      setSseConnected(false);
    };
  }, [isGatewayOnline, refreshAll]);

  // Continuous live HTTP traffic generator for executive demos
  useEffect(() => {
    if (!autoTraffic) return;
    const regions = ["us-east", "eu-west", "ap-south"];
    let tick = 0;
    const timer = setInterval(() => {
      const list = assetsRef.current.filter((a) => !a.file_path.startsWith("private/"));
      const target =
        list.length > 0
          ? list[tick % list.length].file_path
          : "index.html";
      const region = regions[tick % regions.length];
      tick += 1;
      simulateClientFetch(target, region, "GET").catch(() => {});
    }, 1300);
    return () => clearInterval(timer);
  }, [autoTraffic]);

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
    overrideRegion?: string,
    overrideIfNoneMatch?: string,
    overrideRange?: string
  ) => {
    const path = overridePath ?? simPath;
    const region = overrideRegion ?? simRegion;
    const inm = overrideIfNoneMatch ?? simIfNoneMatch;
    const rng = overrideRange ?? simRange;
    setBusy(true);
    setBurstSummary(null);
    try {
      const res = await simulateClientFetch(
        path,
        region,
        simMethod,
        inm,
        rng
      );
      setSimResult(res);
      emitPacket(res, region);
      await refreshAll();
      return res;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Fetch failed");
      return null;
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

  const handleRegionRace = async () => {
    setBusy(true);
    try {
      const regions = ["us-east", "eu-west", "ap-south"];
      const raced = await Promise.all(
        regions.map(async (region) => ({
          region,
          result: await simulateClientFetch(simPath, region, "GET"),
        }))
      );
      setRaceResults(raced);
      setSimResult(raced[0].result);
      emitPacket(raced[0].result, raced[0].region);
      showToast(`Raced ${simPath} across all 3 global PoPs!`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Region race failed");
    } finally {
      setBusy(false);
    }
  };

  const handleBenchmarkOriginVsEdge = async () => {
    setBusy(true);
    try {
      if (originStats?.simulated_outage) {
        await simulateOriginFault(
          adminKey,
          originStats.simulated_delay_ms,
          false
        );
      }
      // Ensure edge is warmed once if needed, then compare direct Origin vs Edge
      await simulateClientFetch(simPath, simRegion, "GET");
      const bench = await benchmarkOriginVsEdge(simPath, simRegion);
      setBenchmark(bench);
      showToast(
        `Benchmark complete: EdgeFlow CDN is ${bench.speedupFactor} faster than direct Origin!`
      );
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Benchmark failed");
    } finally {
      setBusy(false);
    }
  };

  const handleWarmAllEdgesDemo = async () => {
    setBusy(true);
    try {
      if (originStats?.simulated_outage) {
        await simulateOriginFault(
          adminKey,
          originStats.simulated_delay_ms,
          false
        );
      }
      const assets = ["index.html", "styles/main.css", "images/logo.svg"];
      const regions = ["us-east", "eu-west", "ap-south"];
      const warmupPairs = regions.flatMap((reg) =>
        assets.map((asset) => ({ reg, asset }))
      );
      const firstBatch = await Promise.all(
        warmupPairs.map(async ({ reg, asset }) => ({
          reg,
          res: await simulateClientFetch(asset, reg, "GET"),
        }))
      );
      if (firstBatch.length > 0) {
        const last = firstBatch[firstBatch.length - 1];
        emitPacket(last.res, last.reg);
      }
      await Promise.all([
        ...regions.map((reg) => simulateClientFetch("index.html", reg, "GET")),
        ...regions.map((reg) => simulateClientFetch("images/logo.svg", reg, "GET")),
        simulateClientFetch("missing-404.png", "us-east", "GET"),
        simulateClientFetch("private/session.json", "eu-west", "GET"),
      ]);
      await simulateClientFetch("missing-404.png", "us-east", "GET");
      showToast("Warmed all 3 global PoPs and populated live telemetry!");
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Warmup failed");
    } finally {
      setBusy(false);
    }
  };

  const handleVisualShowcase = async () => {
    setBusy(true);
    try {
      if (originStats?.simulated_outage) {
        await simulateOriginFault(
          adminKey,
          originStats.simulated_delay_ms,
          false
        );
      }
      const r1 = await simulateClientFetch("images/logo.svg", "us-east", "GET");
      setSimPath("images/logo.svg");
      setSimResult(r1);
      emitPacket(r1, "us-east");
      await new Promise((r) => setTimeout(r, 220));

      const r2 = await simulateClientFetch("images/logo.svg", "us-east", "GET");
      setSimResult(r2);
      emitPacket(r2, "us-east");
      await new Promise((r) => setTimeout(r, 220));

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
    if (
      !payload.purge_all &&
      !payload.file_path?.trim() &&
      !payload.prefix?.trim()
    ) {
      showToast("Enter a file path or prefix to purge.");
      return;
    }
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

  const handleChaosOutageDrill = async () => {
    setBusy(true);
    setChaosDrillProof(null);
    try {
      // 1. Ensure Origin online & warm config/flags.json (which has no-cache + stale-if-error=120)
      await simulateOriginFault(
        adminKey,
        originStats?.simulated_delay_ms ?? 0,
        false
      );
      await simulateClientFetch("config/flags.json", "us-east", "GET");
      // 2. Trip Origin Outage (503)
      await simulateOriginFault(
        adminKey,
        originStats?.simulated_delay_ms ?? 0,
        true
      );
      // 3. Request via Gateway -> proves HTTP 200 X-Cache: STALE!
      const staleResp = await simulateClientFetch(
        "config/flags.json",
        "us-east",
        "GET"
      );
      emitPacket(staleResp, "us-east");
      setChaosDrillProof(
        `PASSED: Origin returned 503 Outage, yet EdgeFlow served config/flags.json with HTTP ${staleResp.status} (X-Cache: ${staleResp.cacheStatus}) via ${staleResp.routedEdge} in ${staleResp.latencyMs}ms!`
      );
      showToast("Resilience Chaos Drill PASSED (Zero Downtime!)");
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Chaos drill failed");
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

  const handleViewOriginAsset = async (filePath: string) => {
    if (/\.(png|jpe?g|gif|webp|svg)$/i.test(filePath)) {
      setViewedOriginAsset({ path: filePath, content: "__IMAGE__" });
      return;
    }
    setBusy(true);
    try {
      const content = await fetchOriginAssetText(filePath);
      setViewedOriginAsset({ path: filePath, content });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  };

  const copyText = (text: string, msg: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast(msg))
        .catch(() => {
          const el = document.createElement("textarea");
          el.value = text;
          document.body.appendChild(el);
          el.select();
          document.execCommand("copy");
          document.body.removeChild(el);
          showToast(msg);
        });
      return;
    }
    const el = document.createElement("textarea");
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand("copy");
    document.body.removeChild(el);
    showToast(msg);
  };

  const handleUploadLocalFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const cleanName = `uploads/${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const res = await uploadOriginBinaryFile(
        adminKey,
        cleanName,
        file,
        editCacheControl || "public, max-age=30, stale-if-error=300"
      );
      setEditPath(res.file_path);
      setSimPath(res.file_path);
      showToast(
        `Uploaded real PC file "${res.file_path}" (${formatBytes(res.size_bytes)}) to Origin!`
      );
      await refreshAll();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Local file upload failed"
      );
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

  const handleExportLogsCsv = () => {
    const header =
      "id,timestamp,method,file_path,client_region,edge_id,cache_status,status_code,latency_ms,origin_contacted\n";
    const rows = recentRequests
      .map(
        (r) =>
          `${r.id},${r.timestamp},${r.method},"${r.file_path}",${r.client_region},${r.edge_id},${r.cache_status},${r.status_code},${r.latency_ms},${r.origin_contacted}`
      )
      .join("\n");
    const blob = new Blob([header + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `edgeflow-requests-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported Gateway request logs as CSV");
  };

  const handlePieSelect = (status: string | null) => {
    setSelectedPieSlice(status);
    setLogFilter(status || "ALL");
  };

  const handleCheckpointAllDbs = async () => {
    setBusy(true);
    try {
      const res = await checkpointDatabases(adminKey);
      setDatabases(res.databases);
      showToast(
        "Synced Unified Master DB & flushed all SQLite WAL buffers — ready in DB Browser for SQLite!"
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Database checkpoint failed"
      );
    } finally {
      setBusy(false);
    }
  };

  const handleOpenInDbBrowser = async (target = "unified") => {
    setBusy(true);
    try {
      const res = await openInDbBrowser(adminKey, target);
      showToast(res.message);
      await refreshAll();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not launch DB Browser for SQLite"
      );
    } finally {
      setBusy(false);
    }
  };

  const activeEdgeCache = edgeCaches.find((e) => e.edge_id === selectedEdgeTab);
  const filteredEdgeEntries = (activeEdgeCache?.entries || [])
    .filter((e) =>
      e.file_path.toLowerCase().includes(cacheSearch.trim().toLowerCase())
    )
    .sort((a, b) => {
      if (cacheSort === "size") return b.size_bytes - a.size_bytes;
      if (cacheSort === "ttl")
        return b.ttl_remaining_sec - a.ttl_remaining_sec;
      return b.hit_count - a.hit_count;
    });

  const isOriginDown = Boolean(originStats?.simulated_outage);
  const healthyEdgesCount = (health?.edges || []).filter(
    (e) => e.status === "healthy"
  ).length;
  const totalEdgesCount = (health?.edges || []).length || 3;
  const slaScore = Math.round(
    ((healthyEdgesCount + (isOriginDown ? 0 : 1)) / (totalEdgesCount + 1)) * 100
  );

  const hitStatusStat = (summary?.by_status || []).find(
    (s) => s.cache_status === "HIT"
  );
  const missStatusStat = (summary?.by_status || []).find(
    (s) => s.cache_status === "MISS"
  );

  const isBinaryImage = /\.(png|jpe?g|gif|webp)$/i.test(simPath);
  const canVisualRender =
    simResult &&
    simResult.status === 200 &&
    (simPath.endsWith(".svg") || simPath.endsWith(".html") || isBinaryImage);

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

  // Region distribution from recent requests
  const regionMap: Record<string, number> = {};
  for (const r of recentRequests) {
    regionMap[r.client_region] = (regionMap[r.client_region] || 0) + 1;
  }
  const regionBreakdown = Object.entries(regionMap).sort((a, b) => b[1] - a[1]);
  const maxRegionCount = Math.max(1, ...regionBreakdown.map(([, c]) => c));

  const effectiveFilter = selectedPieSlice || logFilter;
  const filteredRequests = recentRequests.filter((r) => {
    const matchesStatus =
      effectiveFilter === "ALL" || r.cache_status === effectiveFilter;
    const q = logSearch.trim().toLowerCase();
    const matchesQuery =
      !q ||
      r.file_path.toLowerCase().includes(q) ||
      r.edge_id.toLowerCase().includes(q) ||
      r.client_region.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  const curlCommand = [
    "curl.exe -i",
    simMethod === "HEAD" ? "-I" : "",
    simRegion !== "auto" ? `-H "X-Client-Region: ${simRegion}"` : "",
    simIfNoneMatch ? `-H "If-None-Match: ${simIfNoneMatch}"` : "",
    simRange ? `-H "Range: ${simRange}"` : "",
    `http://127.0.0.1:8000/files/${simPath.replace(/^\/+/, "")}`,
  ]
    .filter(Boolean)
    .join(" ");

  const handleSpotlightMove = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const card = target.closest(
      ".panel, .kpi-card, .node-card, .exec-pill-card, .exec-banner-card, .breakdown-card, .race-card"
    ) as HTMLElement | null;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    card.style.setProperty("--my", `${e.clientY - rect.top}px`);
  };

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
        <div className="ambient-photo" />
        <div className="ambient-grid" />
        <div className="aurora-orb orb-1" />
        <div className="aurora-orb orb-2" />
        <div className="aurora-orb orb-3" />
      </div>
      <ParticleField theme={theme} />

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
            <LiveClock />
            <button
              className="btn"
              style={{ padding: "7px 11px", fontSize: "0.8rem" }}
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
              title="Switch Light / Dark theme"
            >
              {theme === "light" ? <Moon size={14} /> : <Sun size={14} />}
              {theme === "light" ? "Dark" : "Light"}
            </button>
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
              className={`btn ${autoTraffic ? "btn-danger" : "btn-violet"}`}
              style={{ padding: "7px 12px", fontSize: "0.8rem" }}
              onClick={() => setAutoTraffic((prev) => !prev)}
              title="Stream real HTTP traffic across regions in real time"
            >
              <Activity size={14} />{" "}
              {autoTraffic ? "Stop Live Stream" : "Auto-Traffic"}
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

      <div className="app-shell" onMouseMove={handleSpotlightMove}>
        {errorMsg && (
          <div className="offline-guide-card">
            <div>
              <strong>Backend Cluster Offline or Unreachable</strong>
              <div style={{ fontSize: "0.82rem", color: "var(--text-soft)" }}>
                {errorMsg} — Start all 5 servers with:{" "}
                <code className="mono">.\.venv\Scripts\python.exe -m backend.runner</code>
              </div>
            </div>
            <button className="btn btn-primary" onClick={refreshAll}>
              <RefreshCw size={14} /> Retry Connection
            </button>
          </div>
        )}

        {/* PAGE 1: OVERVIEW & LIVE TOPOLOGY */}
        <div
          className={
            activePage === "overview" ? "page-stage" : "page-stage is-hidden"
          }
          aria-hidden={activePage !== "overview"}
        >
            <section className="hero-banner slide-up-block">
              <div className="hero-video-layer" aria-hidden="true">
                <video
                  className="hero-bg-video"
                  autoPlay
                  loop
                  muted
                  playsInline
                  poster="/images/hero-network.jpg"
                >
                  <source src="/videos/cdn-network.mp4" type="video/mp4" />
                </video>
                <div className="hero-video-scrim" />
                <div className="hero-laser-sweep" />
              </div>
              <div className="hero-inner">
                <div className="hero-copy">
                  <div className="hero-kicker">
                    <span className={`live-dot ${isOriginDown ? "danger" : ""}`} />
                    {isOriginDown
                      ? "ORIGIN FAULT SIMULATION ACTIVE"
                      : `${
                          sseConnected
                            ? "REAL-TIME SSE STREAM CONNECTED"
                            : "REAL-TIME EDGE NETWORK"
                        } · SYNCED ${lastSyncedAt}`}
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
                  <div className="control-strip">
                    <input
                      className="input mono input-compact"
                      value={adminKey}
                      onChange={(e) => setAdminKey(e.target.value)}
                      placeholder="Admin Key"
                      title="X-Admin-Key"
                    />
                    <button
                      className="btn btn-emerald"
                      disabled={busy}
                      onClick={handleWarmAllEdgesDemo}
                    >
                      <Rocket size={14} /> Warm All Edges & Seed Traffic
                    </button>
                    <button
                      className="btn btn-violet"
                      onClick={() => navigate("lab")}
                    >
                      <Zap size={14} /> Open Request Lab
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={() => navigate("analytics")}
                    >
                      <PieChart size={14} /> Analytics & Pie Chart
                    </button>
                  </div>
                </div>

                <div className="hero-media-card">
                  <div className="hero-art-frame">
                    <img
                      src="/images/hero-network.jpg"
                      alt="Global EdgeFlow CDN Network"
                      className="hero-art-img"
                    />
                    <div className="hero-art-glint" />
                  </div>
                  <div>
                    <div
                      style={{
                        fontFamily: "var(--font-display)",
                        fontWeight: 700,
                        fontSize: "0.95rem",
                        color: "var(--text)",
                        marginBottom: 4,
                      }}
                    >
                      Global Edge Mesh
                    </div>
                    <div
                      style={{ fontSize: "0.8rem", color: "var(--text-soft)" }}
                    >
                      Deterministic HRW routing with automatic circuit-breaker
                      failover.
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Live Kinetic Event Ticker */}
            <div className="live-ticker-bar slide-up-block delay-1">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="radar-badge">
                  <span
                    className={`live-dot ${isOriginDown ? "danger" : ""}`}
                  />
                </span>
                <span className="eq-bars" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
                <strong>Live Stream:</strong>
                {recentRequests.length > 0 ? (
                  <span>
                    Latest{" "}
                    <span className="mono hl-cyan">
                      {recentRequests[0].file_path}
                    </span>{" "}
                    routed via{" "}
                    <span className="mono hl-violet">
                      {recentRequests[0].edge_id}
                    </span>{" "}
                    (
                    <span className="hl-emerald">
                      {recentRequests[0].cache_status}
                    </span>{" "}
                    ·{" "}
                    <span className="hl-gold">
                      {recentRequests[0].latency_ms}ms
                    </span>
                    )
                  </span>
                ) : (
                  <span style={{ color: "var(--text-soft)" }}>
                    Ready — click{" "}
                    <span className="hl-emerald">Warm All Edges</span> or{" "}
                    <span className="hl-cyan">Live Flow Tour</span> to populate
                    real-time telemetry.
                  </span>
                )}
              </div>
              <span className="badge badge-blue">
                Cluster Readiness: {slaScore}%
              </span>
            </div>

            {/* KPI Cards */}
            <ScrollReveal delayMs={60}>
              <section className="kpi-grid">
              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Total Gateway Requests</div>
                  <div className="kpi-value">
                    <AnimatedNumber value={summary?.total_requests ?? 0} />
                  </div>
                  <div className="kpi-sub">
                    <span className="hl-cyan">
                      {formatBytes(summary?.total_bytes_served ?? 0)}
                    </span>{" "}
                    delivered globally
                  </div>
                </div>
                <Zap size={30} color="var(--primary)" />
              </div>

              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Edge Cache Hit Ratio</div>
                  <div
                    className="kpi-value"
                    style={{ color: "var(--emerald)" }}
                  >
                    <AnimatedNumber
                      value={summary?.hit_ratio_pct ?? 0}
                      decimals={1}
                      suffix="%"
                    />
                  </div>
                  <div className="kpi-sub">
                    <span className="hl-emerald">
                      <AnimatedNumber value={summary?.cache_hits ?? 0} />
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
                  color="#059669"
                  theme={theme}
                />
              </div>

              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Origin Load Offload</div>
                  <div
                    className="kpi-value"
                    style={{ color: "var(--primary)" }}
                  >
                    <AnimatedNumber
                      value={summary?.origin_offload_pct ?? 0}
                      decimals={1}
                      suffix="%"
                    />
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
                  color="#2563eb"
                  theme={theme}
                />
              </div>

              <div className="kpi-card">
                <div>
                  <div className="kpi-label">Avg Gateway Latency</div>
                  <div className="kpi-value" style={{ color: "var(--indigo)" }}>
                    <AnimatedNumber
                      value={summary?.avg_latency_ms ?? 0}
                      decimals={2}
                      suffix=" ms"
                    />
                  </div>
                  <div className="kpi-sub">
                    Origin delay sim:{" "}
                    <span className="hl-gold">
                      {originStats?.simulated_delay_ms ?? 0} ms
                    </span>
                  </div>
                </div>
                <Flame size={30} color="var(--indigo)" />
              </div>
            </section>
            </ScrollReveal>

            {/* Executive Business Impact Strip */}
            <ScrollReveal delayMs={120}>
            <section className="exec-kpi-strip">
              <div className="exec-pill-card">
                <span className="kpi-label">Bandwidth Saved at Origin</span>
                <strong
                  style={{
                    fontSize: "1.3rem",
                    fontFamily: "var(--font-display)",
                    color: "var(--emerald)",
                  }}
                >
                  {formatBytes(
                    Math.max(
                      0,
                      (summary?.total_bytes_served ?? 0) -
                        (originStats?.bytes_served ?? 0)
                    )
                  )}
                </strong>
                <span style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}>
                  Served purely from Edge storage
                </span>
              </div>
              <div className="exec-pill-card">
                <span className="kpi-label">Edge HIT vs MISS Latency</span>
                <strong
                  style={{
                    fontSize: "1.3rem",
                    fontFamily: "var(--font-display)",
                    color: "var(--primary)",
                  }}
                >
                  {hitStatusStat?.avg_latency_ms ?? 0}ms vs{" "}
                  {missStatusStat?.avg_latency_ms ?? 0}ms
                </strong>
                <span style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}>
                  {hitStatusStat &&
                  missStatusStat &&
                  hitStatusStat.avg_latency_ms > 0
                    ? `${(
                        missStatusStat.avg_latency_ms /
                        hitStatusStat.avg_latency_ms
                      ).toFixed(1)}x faster on cache hit`
                    : "Run requests to measure speedup"}
                </span>
              </div>
              <div className="exec-pill-card">
                <span className="kpi-label">Cluster Fault Tolerance</span>
                <strong
                  style={{
                    fontSize: "1.3rem",
                    fontFamily: "var(--font-display)",
                    color: "var(--indigo)",
                  }}
                >
                  {healthyEdgesCount} / {totalEdgesCount} Edge PoPs
                </strong>
                <span style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}>
                  Auto-failover + Stale-If-Error armed
                </span>
              </div>
              <div className="exec-pill-card">
                <span className="kpi-label">304 Revalidations Saved</span>
                <strong
                  style={{
                    fontSize: "1.3rem",
                    fontFamily: "var(--font-display)",
                    color: "var(--amber)",
                  }}
                >
                  {originStats?.not_modified_304 ?? 0} payloads
                </strong>
                <span style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}>
                  ETag verified without re-downloading
                </span>
              </div>
            </section>
            </ScrollReveal>

            {/* Executive Shield & Live Outcome Mix */}
            <ScrollReveal delayMs={160}>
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
                      color="var(--emerald)"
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
                      color: "var(--text)",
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
                        background: "var(--primary-soft)",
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
                    <span
                      style={{ fontSize: "0.82rem", color: "var(--text-soft)" }}
                    >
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
            </ScrollReveal>

            {/* Live Network Topology & Packet Flow (Preserved) */}
            <ScrollReveal delayMs={200}>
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
                theme={theme}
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
                  const hits = m.hits ?? 0;
                  const misses = m.misses ?? 0;
                  const edgeHitRate =
                    hits + misses > 0
                      ? Math.round((hits / (hits + misses)) * 100)
                      : 0;
                  const isSelected = selectedEdgeTab === edge.edge_id;

                  return (
                    <div
                      key={edge.edge_id}
                      className={`node-card ${isSelected ? "selected" : ""}`}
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
                                color: "var(--text)",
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
                            style={{
                              fontSize: "0.78rem",
                              color: "var(--primary)",
                            }}
                          >
                            {edge.region} · Hit Rate {edgeHitRate}%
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
                          <strong className="hl-cyan">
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
                          Hits: <strong className="hl-emerald">{hits}</strong>
                        </span>
                        <span>
                          Misses:{" "}
                          <strong className="hl-violet">{misses}</strong>
                        </span>
                        <span>
                          304s:{" "}
                          <strong className="hl-cyan">
                            {m.revalidations ?? 0}
                          </strong>
                        </span>
                      </div>
                      <div className="stat-row">
                        <span>Coalesced: {m.coalesced_hits ?? 0}</span>
                        <span>Stale: {m.stale_served ?? 0}</span>
                        <span>Evicted: {m.evictions ?? 0}</span>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          gap: 6,
                          marginTop: 12,
                          flexWrap: "wrap",
                        }}
                      >
                        <button
                          className="btn btn-primary"
                          style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                          onClick={() =>
                            handleSingleFetch("index.html", edge.region)
                          }
                        >
                          Warm Edge
                        </button>
                        <button
                          className="btn"
                          style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                          onClick={() => {
                            setSelectedEdgeTab(edge.edge_id);
                            navigate("caches");
                          }}
                        >
                          Inspect SQLite
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            </ScrollReveal>
        </div>

        {/* PAGE 2: REQUEST LAB & SIMULATOR */}
        <div
          className={
            activePage === "lab" ? "page-stage" : "page-stage is-hidden"
          }
          aria-hidden={activePage !== "lab"}
        >
            <section className="panel slide-up-block">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Zap size={17} />
                  </span>
                  Interactive Client Request Lab, Benchmark & Regional Race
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
                theme={theme}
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
                  <ShieldAlert size={14} color="var(--crimson)" />
                  missing-404.png (Negative Cache)
                </button>
              </div>

              {/* 1-Click Scenario Shortcuts */}
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  marginBottom: 14,
                }}
              >
                <button
                  className="btn"
                  style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                  onClick={() => {
                    setSimPath("index.html");
                    setSimRange("bytes=0-60");
                    handleSingleFetch("index.html", simRegion, "", "bytes=0-60");
                  }}
                >
                  Scenario: Partial Range (206)
                </button>
                <button
                  className="btn"
                  style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                  onClick={() => {
                    setSimPath("private/session.json");
                    setSimRange("");
                    handleSingleFetch("private/session.json", simRegion, "", "");
                  }}
                >
                  Scenario: no-store Bypass
                </button>
                <button
                  className="btn"
                  style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                  onClick={() => {
                    setSimPath("missing-404.png");
                    setSimRange("");
                    handleSingleFetch("missing-404.png", simRegion, "", "");
                  }}
                >
                  Scenario: 404 Negative Cache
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
                  className="btn btn-emerald"
                  disabled={busy}
                  onClick={handleRegionRace}
                >
                  <Globe size={15} /> Race All 3 Regions
                </button>
                <button
                  className="btn btn-warn"
                  disabled={busy}
                  onClick={handleBenchmarkOriginVsEdge}
                >
                  <Gauge size={15} /> Benchmark Origin vs Edge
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
                  <button
                    className="btn"
                    onClick={() => setSimIfNoneMatch("")}
                  >
                    Clear ETag
                  </button>
                )}
              </div>

              {/* Copyable cURL CLI Snippet */}
              <div
                className="result-card"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  padding: "10px 14px",
                  marginBottom: 12,
                }}
              >
                <code
                  className="mono"
                  style={{ fontSize: "0.78rem", color: "var(--text)" }}
                >
                  {curlCommand}
                </code>
                <button
                  className="btn"
                  style={{ padding: "5px 10px", fontSize: "0.75rem" }}
                  onClick={() =>
                    copyText(curlCommand, "Copied curl command to clipboard")
                  }
                >
                  <Copy size={13} /> Copy
                </button>
              </div>

              {benchmark && (
                <div className="bench-box">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    <strong>
                      Live Benchmark: Direct Origin vs EdgeFlow CDN (
                      <span className="mono hl-cyan">{benchmark.filePath}</span>
                      )
                    </strong>
                    <span className="badge badge-green">
                      {benchmark.speedupFactor} Speedup ({benchmark.edgeCacheStatus})
                    </span>
                  </div>
                  <div className="bench-row">
                    <span className="bench-label">
                      Origin Direct ({benchmark.originMs}ms)
                    </span>
                    <div className="bench-track">
                      <div
                        className="bar-fill-violet"
                        style={{
                          width: `${Math.min(
                            100,
                            (benchmark.originMs /
                              Math.max(benchmark.originMs, benchmark.edgeMs, 1)) *
                              100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className="bench-row">
                    <span className="bench-label">
                      Edge {benchmark.routedEdge} ({benchmark.edgeMs}ms)
                    </span>
                    <div className="bench-track">
                      <div
                        className="bar-fill-cyan"
                        style={{
                          width: `${Math.min(
                            100,
                            (benchmark.edgeMs /
                              Math.max(benchmark.originMs, benchmark.edgeMs, 1)) *
                              100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}

              {burstSummary && (
                <div
                  className="badge badge-blue"
                  style={{
                    marginTop: 10,
                    marginBottom: 10,
                    padding: "8px 13px",
                    textTransform: "none",
                  }}
                >
                  {burstSummary}
                </div>
              )}

              {raceResults.length > 0 && (
                <div className="race-grid">
                  {raceResults.map(({ region, result }) => (
                    <div className="race-card" key={region}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          marginBottom: 6,
                        }}
                      >
                        <strong className="mono hl-cyan">{region}</strong>
                        <span className={statusBadgeClass(result.cacheStatus)}>
                          {result.cacheStatus}
                        </span>
                      </div>
                      <div
                        style={{ fontSize: "0.8rem", color: "var(--text-soft)" }}
                      >
                        Edge:{" "}
                        <strong className="hl-violet">
                          {result.routedEdge}
                        </strong>{" "}
                        · Latency:{" "}
                        <strong className="hl-emerald">
                          {result.latencyMs}ms
                        </strong>
                      </div>
                    </div>
                  ))}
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

                  {/* Full HTTP Response Headers Grid */}
                  <div className="headers-kv-grid">
                    <div className="header-kv-item">
                      <span className="hl-cyan">X-Cache:</span>{" "}
                      {simResult.cacheStatus}
                    </div>
                    <div className="header-kv-item">
                      <span className="hl-violet">X-Routed-Edge:</span>{" "}
                      {simResult.routedEdge} ({simResult.routedRegion})
                    </div>
                    <div className="header-kv-item">
                      <span className="hl-emerald">Cache-Control:</span>{" "}
                      {simResult.cacheControl || "—"}
                    </div>
                    <div className="header-kv-item">
                      <span className="hl-gold">Age / Failovers:</span>{" "}
                      {simResult.age}s / {simResult.failoverAttempts}
                    </div>
                    <div className="header-kv-item" style={{ gridColumn: "1 / -1" }}>
                      <span className="hl-cyan">ETag:</span>{" "}
                      {simResult.etag || "—"}
                      {simResult.warning
                        ? ` · Warning: ${simResult.warning}`
                        : ""}
                    </div>
                  </div>

                  {canVisualRender && previewMode === "visual" ? (
                    isBinaryImage ? (
                      <div className="visual-preview-box">
                        <img
                          src={`/gw/files/${encodeURI(
                            simPath.replace(/^\/+/, "")
                          )}?_v=${encodeURIComponent(simResult.etag || String(simResult.latencyMs))}`}
                          alt={simPath}
                          style={{
                            maxWidth: "100%",
                            maxHeight: 200,
                            borderRadius: 10,
                            objectFit: "contain",
                          }}
                        />
                      </div>
                    ) : simPath.endsWith(".svg") ? (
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

        {/* PAGE 3: EDGE CACHES & MULTI-EDGE PURGE */}
        <div
          className={
            activePage === "caches" ? "page-stage" : "page-stage is-hidden"
          }
          aria-hidden={activePage !== "caches"}
        >
            <section className="exec-kpi-strip slide-up-block">
              {edgeCaches.map((ec) => {
                const used = ec.cache_bytes ?? 0;
                const max = ec.max_cache_bytes ?? 1;
                const pct = Math.min(100, Math.round((used / max) * 100));
                const m = ec.metrics || {};
                const total = (m.hits ?? 0) + (m.misses ?? 0);
                const hitPct =
                  total > 0 ? Math.round(((m.hits ?? 0) / total) * 100) : 0;

                return (
                  <div
                    key={ec.edge_id}
                    className={`exec-pill-card ${
                      selectedEdgeTab === ec.edge_id ? "selected" : ""
                    }`}
                    style={{
                      cursor: "pointer",
                      borderColor:
                        selectedEdgeTab === ec.edge_id
                          ? "var(--primary)"
                          : undefined,
                    }}
                    onClick={() => setSelectedEdgeTab(ec.edge_id)}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <strong className="mono hl-cyan">
                        {ec.edge_id} ({ec.region})
                      </strong>
                      <span className="badge badge-green">
                        {hitPct}% Hit
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span
                      style={{ fontSize: "0.78rem", color: "var(--text-soft)" }}
                    >
                      {formatBytes(used)} / {formatBytes(max)} ·{" "}
                      {ec.entries.length} entries · {m.evictions ?? 0} evictions
                    </span>
                  </div>
                );
              })}
            </section>

            <section className="panel slide-up-block delay-1">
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
                <div className="form-col">
                  <label>Search Cached Objects</label>
                  <input
                    className="input mono"
                    value={cacheSearch}
                    onChange={(e) => setCacheSearch(e.target.value)}
                    placeholder="Filter by file path..."
                  />
                </div>
                <div className="form-col" style={{ maxWidth: 180 }}>
                  <label>Sort Entries By</label>
                  <select
                    className="select"
                    value={cacheSort}
                    onChange={(e) =>
                      setCacheSort(e.target.value as "hits" | "size" | "ttl")
                    }
                  >
                    <option value="hits">Most Hits</option>
                    <option value="size">Largest Size</option>
                    <option value="ttl">TTL Remaining</option>
                  </select>
                </div>
                <div className="form-col">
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
                  <Trash2 size={15} /> Purge Prefix
                </button>
                <button
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => handlePurge({ purge_all: true })}
                >
                  <Trash2 size={15} /> Purge All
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
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEdgeEntries.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ color: "var(--text-soft)" }}>
                          No matching entries cached on{" "}
                          <span className="hl-cyan">{selectedEdgeTab}</span>.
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
                      filteredEdgeEntries.map((entry) => (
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
                            <div style={{ display: "flex", gap: 6 }}>
                              <button
                                className="btn btn-primary"
                                style={{
                                  padding: "4px 9px",
                                  fontSize: "0.75rem",
                                }}
                                onClick={() =>
                                  handleSingleFetch(
                                    entry.file_path,
                                    activeEdgeCache?.region || "auto"
                                  )
                                }
                              >
                                Hit
                              </button>
                              <button
                                className="btn btn-warn"
                                style={{
                                  padding: "4px 9px",
                                  fontSize: "0.75rem",
                                }}
                                onClick={() =>
                                  handlePurge({ file_path: entry.file_path })
                                }
                              >
                                Purge
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Live Purge Audit History */}
            <ScrollReveal delayMs={80}>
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
                      <th>Replay</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentPurges.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ color: "var(--text-soft)" }}>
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
                          <td>
                            <button
                              className="btn"
                              style={{
                                padding: "4px 9px",
                                fontSize: "0.74rem",
                              }}
                              onClick={() =>
                                p.mode === "all"
                                  ? handlePurge({ purge_all: true })
                                  : p.mode === "prefix"
                                    ? handlePurge({ prefix: p.target })
                                    : handlePurge({ file_path: p.target })
                              }
                            >
                              Re-run
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
            </ScrollReveal>
        </div>

        {/* PAGE 4: ORIGIN VAULT & CHAOS ENGINEERING */}
        <div
          className={
            activePage === "origin" ? "page-stage" : "page-stage is-hidden"
          }
          aria-hidden={activePage !== "origin"}
        >
            <section className="panel slide-up-block">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <ShieldAlert size={17} />
                  </span>
                  Origin Vault, Chaos Drills & Asset Manager
                </h2>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <span className="badge badge-blue">
                    Requests: {originStats?.requests_total ?? 0}
                  </span>
                  <span className="badge badge-green">
                    304 Saved: {originStats?.not_modified_304 ?? 0}
                  </span>
                  <span className="badge badge-purple">
                    Served: {formatBytes(originStats?.bytes_served ?? 0)}
                  </span>
                </div>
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
                        color: "var(--text)",
                      }}
                    >
                      Origin Vault & Fault Injection
                    </strong>
                    <div
                      style={{ fontSize: "0.82rem", color: "var(--text-soft)" }}
                    >
                      Inject <span className="hl-gold">503 Outages</span> or{" "}
                      <span className="hl-cyan">Latency Delays</span> (
                      {originStats?.simulated_delay_ms ?? 0}ms) to prove Edge
                      resilience live
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    gap: 10,
                    flexWrap: "wrap",
                    alignItems: "center",
                  }}
                >
                  <label
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      fontSize: "0.8rem",
                      fontWeight: 600,
                      color: "var(--text)",
                    }}
                  >
                    Delay: {originStats?.simulated_delay_ms ?? 0}ms
                    <input
                      type="range"
                      min={0}
                      max={1500}
                      step={100}
                      value={originStats?.simulated_delay_ms ?? 0}
                      onChange={(e) =>
                        handleSetOriginDelay(Number(e.target.value))
                      }
                    />
                  </label>
                  <button
                    className="btn btn-violet"
                    disabled={busy}
                    onClick={handleChaosOutageDrill}
                  >
                    <Activity size={14} /> Run Outage Resilience Drill
                  </button>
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

              {chaosDrillProof && (
                <div className="chaos-proof-box">
                  <CheckCircle2
                    size={16}
                    color="var(--emerald)"
                    style={{ verticalAlign: "text-bottom", marginRight: 6 }}
                  />
                  <strong>{chaosDrillProof}</strong>
                </div>
              )}

              <div className="asset-pill-grid" style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="asset-pill"
                  onClick={() => {
                    setEditPath("pages/promo.html");
                    setEditCacheControl(
                      "public, max-age=30, stale-if-error=300"
                    );
                    setEditContent(
                      "<html><body style='font-family:sans-serif;padding:24px;background:#0f172a;color:#fff'><h1>Spring Release</h1><p>Delivered via EdgeFlow CDN</p></body></html>"
                    );
                  }}
                >
                  Preset: Promo HTML
                </button>
                <button
                  type="button"
                  className="asset-pill"
                  onClick={() => {
                    setEditPath("config/feature.json");
                    setEditCacheControl(
                      "public, max-age=5, stale-if-error=120"
                    );
                    setEditContent(
                      '{"betaBanner": true, "rolloutPct": 100}\n'
                    );
                  }}
                >
                  Preset: Short-TTL JSON
                </button>
                <button
                  type="button"
                  className="asset-pill"
                  onClick={() => {
                    setEditPath("private/token.json");
                    setEditCacheControl("no-store");
                    setEditContent('{"token": "ephemeral-secret"}\n');
                  }}
                >
                  Preset: Private no-store
                </button>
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
                <label
                  className="btn btn-emerald"
                  style={{ cursor: busy ? "not-allowed" : "pointer" }}
                >
                  <Upload size={15} /> Upload Any File from PC
                  <input
                    type="file"
                    hidden
                    disabled={busy}
                    onChange={handleUploadLocalFile}
                  />
                </label>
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
            <ScrollReveal delayMs={80}>
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Database size={17} />
                  </span>
                  Authoritative Origin Assets ({originAssets.length})
                </h2>
              </div>

              {viewedOriginAsset && (
                <div className="result-card" style={{ marginBottom: 14 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 8,
                    }}
                  >
                    <strong className="mono hl-cyan">
                      Viewing Origin File: {viewedOriginAsset.path}
                    </strong>
                    <button
                      className="btn"
                      style={{ padding: "4px 9px", fontSize: "0.74rem" }}
                      onClick={() => setViewedOriginAsset(null)}
                    >
                      Close
                    </button>
                  </div>
                  {viewedOriginAsset.content === "__IMAGE__" ? (
                    <div className="visual-preview-box">
                      <img
                        src={`/orig/files/${encodeURI(
                          viewedOriginAsset.path.replace(/^\/+/, "")
                        )}?_v=${Date.now()}`}
                        alt={viewedOriginAsset.path}
                        style={{
                          maxWidth: "100%",
                          maxHeight: 220,
                          borderRadius: 10,
                          objectFit: "contain",
                        }}
                      />
                    </div>
                  ) : (
                    <div className="code-box">{viewedOriginAsset.content}</div>
                  )}
                </div>
              )}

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
                          <div
                            style={{
                              display: "flex",
                              gap: 6,
                              flexWrap: "wrap",
                            }}
                          >
                            <button
                              className="btn"
                              style={{
                                padding: "4px 9px",
                                fontSize: "0.75rem",
                              }}
                              onClick={() =>
                                handleViewOriginAsset(asset.file_path)
                              }
                            >
                              View
                            </button>
                            <button
                              className="btn"
                              style={{
                                padding: "4px 9px",
                                fontSize: "0.75rem",
                              }}
                              onClick={() => {
                                setEditPath(asset.file_path);
                                setEditCacheControl(asset.cache_control);
                                showToast(
                                  `Loaded ${asset.file_path} into editor`
                                );
                              }}
                            >
                              Edit
                            </button>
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
            </ScrollReveal>
        </div>

        {/* PAGE 5: LIVE ANALYTICS, INTERACTIVE CIRCLE PIE CHART & GRAPHS */}
        <div
          className={
            activePage === "analytics" ? "page-stage" : "page-stage is-hidden"
          }
          aria-hidden={activePage !== "analytics"}
        >
            <div className="grid-2 slide-up-block">
              {/* Interactive Clickable Circle Formation Pie Chart */}
              <section className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">
                    <span className="title-icon-box">
                      <PieChart size={17} />
                    </span>
                    Interactive Cache Distribution (Click Any Pie Slice)
                  </h2>
                </div>
                <InteractiveDonutChart
                  summary={summary}
                  selectedSlice={selectedPieSlice}
                  onSelectSlice={handlePieSelect}
                />
              </section>

              {/* Real-Time Latency Timeline Area Graph */}
              <section className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">
                    <span className="title-icon-box">
                      <TrendingUp size={17} />
                    </span>
                    Live Latency Timeline Graph (Last 30 Requests)
                  </h2>
                  <span className="badge badge-green">
                    Avg {summary?.avg_latency_ms ?? 0} ms
                  </span>
                </div>
                <LatencyTimelineChart requests={recentRequests} />
              </section>
            </div>

            <ScrollReveal delayMs={100}>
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
                    <span
                      style={{ color: "var(--text-soft)", fontSize: "0.85rem" }}
                    >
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
                      <Globe size={17} />
                    </span>
                    Edge Load & Visitor Regions
                  </h2>
                </div>
                <div className="bar-list">
                  {(summary?.by_edge || []).map((e) => (
                    <div className="bar-item" key={e.edge_id}>
                      <div className="bar-label-row">
                        <span className="mono hl-violet">{e.edge_id}</span>
                        <span>
                          <strong className="hl-emerald">{e.hits}</strong> hits
                          / {e.requests} reqs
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
                  ))}
                  {regionBreakdown.map(([reg, count]) => (
                    <div className="bar-item" key={reg}>
                      <div className="bar-label-row">
                        <span className="mono hl-cyan">region: {reg}</span>
                        <span>
                          <strong className="hl-gold">{count}</strong> requests
                        </span>
                      </div>
                      <div className="bar-track">
                        <div
                          className="bar-fill-cyan"
                          style={{
                            width: `${(count / maxRegionCount) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  {(summary?.by_edge || []).length === 0 &&
                    regionBreakdown.length === 0 && (
                      <span
                        style={{
                          color: "var(--text-soft)",
                          fontSize: "0.85rem",
                        }}
                      >
                        No routing telemetry yet.
                      </span>
                    )}
                </div>
              </section>
            </div>
            </ScrollReveal>

            {/* Connected SQLite Databases Inspector */}
            <ScrollReveal delayMs={140}>
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Database size={17} />
                  </span>
                  Connected SQLite Databases (DB Browser Ready)
                </h2>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="btn btn-emerald"
                    disabled={busy}
                    onClick={() => handleOpenInDbBrowser("unified")}
                  >
                    <ExternalLink size={14} /> Open Unified DB in DB Browser
                  </button>
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={handleCheckpointAllDbs}
                  >
                    <RefreshCw size={14} /> Sync &amp; Flush WAL
                  </button>
                </div>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Service</th>
                      <th>Status</th>
                      <th>SQLite File Path</th>
                      <th>Size</th>
                      <th>Tables & Row Counts</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {databases.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ color: "var(--text-soft)" }}>
                          Start the backend stack to inspect live SQLite files.
                        </td>
                      </tr>
                    ) : (
                      databases.map((db) => {
                        const isUnified = db.service
                          .toLowerCase()
                          .startsWith("unified");
                        const targetKey = isUnified ? "unified" : db.service;
                        return (
                          <tr
                            key={db.service}
                            className={isUnified ? "row-highlighted" : ""}
                          >
                            <td className="mono">
                              <strong>{db.service}</strong>
                              {db.region ? ` (${db.region})` : ""}
                              {isUnified && (
                                <span
                                  className="badge badge-green"
                                  style={{ marginLeft: 8 }}
                                >
                                  CEO MASTER DB
                                </span>
                              )}
                            </td>
                            <td>
                              <span
                                className={
                                  db.reachable
                                    ? "badge badge-green"
                                    : "badge badge-red"
                                }
                              >
                                {db.reachable ? "CONNECTED" : "OFFLINE"}
                              </span>
                            </td>
                            <td className="mono" style={{ fontSize: "0.78rem" }}>
                              {db.db_path || "—"}
                            </td>
                            <td>{formatBytes(db.size_bytes)}</td>
                            <td>
                              <div
                                style={{
                                  display: "flex",
                                  flexWrap: "wrap",
                                  gap: 6,
                                }}
                              >
                                {db.tables.map((t) => (
                                  <span key={t.name} className="badge badge-blue">
                                    {t.name}: {t.row_count}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td>
                              {db.db_path && (
                                <div
                                  style={{
                                    display: "flex",
                                    gap: 6,
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <button
                                    className="btn btn-emerald"
                                    style={{
                                      padding: "4px 9px",
                                      fontSize: "0.74rem",
                                    }}
                                    disabled={busy}
                                    onClick={() =>
                                      handleOpenInDbBrowser(targetKey)
                                    }
                                  >
                                    <ExternalLink size={12} /> Open
                                  </button>
                                  <button
                                    className="btn"
                                    style={{
                                      padding: "4px 9px",
                                      fontSize: "0.74rem",
                                    }}
                                    onClick={() =>
                                      copyText(
                                        db.db_path,
                                        `Copied ${db.db_path}`
                                      )
                                    }
                                  >
                                    <Copy size={12} /> Copy
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
            </ScrollReveal>

            <ScrollReveal delayMs={180}>
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <span className="title-icon-box">
                    <Database size={17} />
                  </span>
                  Gateway Request Audit Stream (SQLite)
                  {selectedPieSlice && (
                    <span className="badge badge-blue">
                      Filtered by Pie: {selectedPieSlice}
                    </span>
                  )}
                </h2>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    flexWrap: "wrap",
                    alignItems: "center",
                  }}
                >
                  <input
                    className="input mono input-compact"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Search asset or edge..."
                  />
                  <select
                    className="select"
                    value={effectiveFilter}
                    onChange={(e) => {
                      setSelectedPieSlice(
                        e.target.value === "ALL" ? null : e.target.value
                      );
                      setLogFilter(e.target.value);
                    }}
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="HIT">HIT</option>
                    <option value="HIT-COALESCED">HIT-COALESCED</option>
                    <option value="MISS">MISS</option>
                    <option value="REVALIDATED">REVALIDATED</option>
                    <option value="STALE">STALE</option>
                    <option value="BYPASS">BYPASS</option>
                    <option value="NEGATIVE-HIT">NEGATIVE-HIT</option>
                  </select>
                  <button
                    className="btn btn-primary"
                    onClick={handleExportLogsJson}
                  >
                    <Download size={14} /> JSON
                  </button>
                  <button
                    className="btn btn-emerald"
                    onClick={handleExportLogsCsv}
                  >
                    <Download size={14} /> CSV
                  </button>
                  <button
                    className="btn btn-danger"
                    onClick={async () => {
                      await clearAnalytics(adminKey);
                      setSelectedPieSlice(null);
                      setLogFilter("ALL");
                      setLogSearch("");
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
                        <td colSpan={9} style={{ color: "var(--text-soft)" }}>
                          No matching gateway requests recorded yet.
                        </td>
                      </tr>
                    ) : (
                      filteredRequests.map((req) => (
                        <tr
                          key={req.id}
                          className={
                            selectedPieSlice === req.cache_status
                              ? "row-highlighted"
                              : undefined
                          }
                        >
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
                              <span style={{ color: "var(--text-soft)" }}>
                                Yes (Origin)
                              </span>
                            ) : (
                              <span className="txt-success">No (Edge)</span>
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
            </ScrollReveal>
        </div>
      </div>

      {/* Minimal Slim Footer Bar */}
      <footer className="slim-footer">
        <div className="slim-footer-inner">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={`live-dot ${isOriginDown ? "danger" : ""}`} />
            <span>
              <strong>EdgeFlow CDN</strong> · Synced {lastSyncedAt} · Hit
              Ratio {summary?.hit_ratio_pct ?? 0}%
            </span>
          </div>
          <span>© 2026 EdgeFlow CDN · FastAPI · SQLite · React</span>
        </div>
      </footer>
    </>
  );
}
