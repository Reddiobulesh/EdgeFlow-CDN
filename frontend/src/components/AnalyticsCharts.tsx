import { AnalyticsSummary, RequestLogItem } from "../api";

const SLICE_COLORS: Record<string, string> = {
  HIT: "#10b981",
  "HIT-COALESCED": "#14b8a6",
  REVALIDATED: "#2563eb",
  MISS: "#6366f1",
  STALE: "#f59e0b",
  BYPASS: "#f97316",
  "NEGATIVE-HIT": "#0891b2",
  ERROR: "#e11d48",
};

const STATUS_DESCRIPTIONS: Record<string, string> = {
  HIT: "Served directly from Edge SQLite + disk cache — Origin was not contacted.",
  "HIT-COALESCED":
    "Protected Origin from a concurrent stampede via Singleflight coalescing.",
  REVALIDATED:
    "TTL expired; Edge validated ETag with Origin (304) without re-downloading payload.",
  MISS: "Cold or purged asset; fetched once from Origin and cached at the Edge PoP.",
  STALE:
    "Origin was unreachable/5xx; Edge served resilient Stale-If-Error fallback.",
  BYPASS:
    "Respected Cache-Control: no-store/private; streamed directly without caching.",
  "NEGATIVE-HIT":
    "404 shielded by short-TTL negative cache to protect Origin from missing-file floods.",
  ERROR: "All Edge PoPs failed or timed out while serving this request.",
};

function sliceColor(status: string): string {
  return SLICE_COLORS[status.toUpperCase()] || "#3b82f6";
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180.0;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeDonutSlice(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const safeEnd =
    endAngle - startAngle >= 359.99 ? startAngle + 359.9 : endAngle;
  const p1 = polarToCartesian(cx, cy, outerR, safeEnd);
  const p2 = polarToCartesian(cx, cy, outerR, startAngle);
  const p3 = polarToCartesian(cx, cy, innerR, startAngle);
  const p4 = polarToCartesian(cx, cy, innerR, safeEnd);
  const largeArc = safeEnd - startAngle <= 180 ? "0" : "1";

  return [
    `M ${p1.x} ${p1.y}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 0 ${p2.x} ${p2.y}`,
    `L ${p3.x} ${p3.y}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 1 ${p4.x} ${p4.y}`,
    "Z",
  ].join(" ");
}

interface InteractiveDonutProps {
  summary: AnalyticsSummary | null;
  selectedSlice: string | null;
  onSelectSlice: (status: string | null) => void;
}

export function InteractiveDonutChart({
  summary,
  selectedSlice,
  onSelectSlice,
}: InteractiveDonutProps) {
  const items = summary?.by_status || [];
  const total = items.reduce((acc, i) => acc + i.count, 0);

  let currentAngle = 0;
  const slices = items.map((item) => {
    const share = total > 0 ? item.count / total : 0;
    const sweep = share * 360;
    const start = currentAngle;
    const end = currentAngle + sweep;
    const mid = start + sweep / 2;
    currentAngle = end;
    return {
      ...item,
      sharePct: total > 0 ? (share * 100).toFixed(1) : "0.0",
      start,
      end,
      mid,
      color: sliceColor(item.cache_status),
    };
  });

  const activeItem =
    slices.find((s) => s.cache_status === selectedSlice) || slices[0] || null;

  return (
    <div className="donut-layout">
      <div className="donut-svg-wrap">
        <svg viewBox="0 0 240 240" className="donut-svg">
          {total === 0 ? (
            <circle
              cx="120"
              cy="120"
              r="78"
              fill="none"
              stroke="var(--border)"
              strokeWidth="32"
            />
          ) : (
            slices.map((s) => {
              const isSelected = activeItem?.cache_status === s.cache_status;
              const popDist = isSelected ? 7 : 0;
              const rad = ((s.mid - 90) * Math.PI) / 180;
              const tx = Math.cos(rad) * popDist;
              const ty = Math.sin(rad) * popDist;

              return (
                <path
                  key={s.cache_status}
                  d={describeDonutSlice(120, 120, 94, 56, s.start, s.end)}
                  fill={s.color}
                  transform={`translate(${tx}, ${ty})`}
                  style={{
                    cursor: "pointer",
                    opacity: selectedSlice && !isSelected ? 0.45 : 1,
                    transition: "transform 0.25s ease, opacity 0.25s ease",
                    filter: isSelected
                      ? `drop-shadow(0 0 10px ${s.color})`
                      : undefined,
                  }}
                  onClick={() =>
                    onSelectSlice(
                      selectedSlice === s.cache_status ? null : s.cache_status
                    )
                  }
                />
              );
            })
          )}
          <text
            x="120"
            y="115"
            textAnchor="middle"
            fill="var(--text)"
            fontSize="24"
            fontWeight="700"
            fontFamily="Space Grotesk, sans-serif"
          >
            {activeItem ? `${activeItem.sharePct}%` : "0%"}
          </text>
          <text
            x="120"
            y="136"
            textAnchor="middle"
            fill="var(--primary)"
            fontSize="11"
            fontWeight="700"
            fontFamily="JetBrains Mono, monospace"
          >
            {activeItem ? activeItem.cache_status : "NO DATA"}
          </text>
        </svg>
      </div>

      <div className="donut-details">
        {activeItem ? (
          <div
            className="slice-spotlight"
            style={{ borderColor: activeItem.color }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                marginBottom: 8,
              }}
            >
              <span
                className="badge"
                style={{
                  background: `${activeItem.color}22`,
                  color: activeItem.color,
                  border: `1px solid ${activeItem.color}`,
                }}
              >
                {activeItem.cache_status}
              </span>
              {selectedSlice && (
                <button
                  className="btn"
                  style={{ padding: "3px 9px", fontSize: "0.74rem" }}
                  onClick={() => onSelectSlice(null)}
                >
                  Clear Filter
                </button>
              )}
            </div>
            <div className="spotlight-stats">
              <div>
                <div className="spotlight-num">{activeItem.count}</div>
                <div className="spotlight-lbl">Requests</div>
              </div>
              <div>
                <div className="spotlight-num">{activeItem.sharePct}%</div>
                <div className="spotlight-lbl">Traffic Share</div>
              </div>
              <div>
                <div className="spotlight-num">
                  {activeItem.avg_latency_ms} ms
                </div>
                <div className="spotlight-lbl">Avg Latency</div>
              </div>
            </div>
            <p className="spotlight-desc">
              {STATUS_DESCRIPTIONS[activeItem.cache_status] ||
                "Click any circle slice to inspect traffic metrics and filter logs."}
            </p>
          </div>
        ) : (
          <div className="slice-spotlight">
            <p className="spotlight-desc">
              No requests recorded yet. Run <strong>Live Flow Tour</strong> to
              populate the interactive circle chart.
            </p>
          </div>
        )}

        <div className="donut-legend">
          {slices.map((s) => {
            const active = selectedSlice === s.cache_status;
            return (
              <button
                key={s.cache_status}
                type="button"
                className={`legend-pill ${active ? "active" : ""}`}
                style={
                  active
                    ? {
                        borderColor: s.color,
                        background: `${s.color}20`,
                      }
                    : undefined
                }
                onClick={() =>
                  onSelectSlice(active ? null : s.cache_status)
                }
              >
                <span
                  className="legend-dot"
                  style={{ background: s.color }}
                />
                <span>{s.cache_status}</span>
                <strong>{s.count}</strong>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function LatencyTimelineChart({
  requests,
}: {
  requests: RequestLogItem[];
}) {
  const ordered = [...requests].slice(0, 30).reverse();
  if (ordered.length === 0) {
    return (
      <div
        style={{
          padding: "38px 16px",
          textAlign: "center",
          color: "var(--text-soft)",
          fontSize: "0.86rem",
        }}
      >
        Send requests in Request Lab or click Live Flow Tour to render the
        real-time latency timeline graph.
      </div>
    );
  }

  const w = 620;
  const h = 210;
  const padX = 36;
  const padY = 24;
  const maxLat = Math.max(20, ...ordered.map((r) => r.latency_ms));
  const avgLat =
    ordered.reduce((acc, r) => acc + r.latency_ms, 0) / ordered.length;

  const points = ordered.map((r, idx) => {
    const x =
      ordered.length === 1
        ? w / 2
        : padX + (idx / (ordered.length - 1)) * (w - padX * 2);
    const y = h - padY - (r.latency_ms / maxLat) * (h - padY * 2);
    return { x, y, req: r };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(
    h - padY
  ).toFixed(1)} L ${points[0].x.toFixed(1)} ${(h - padY).toFixed(1)} Z`;
  const avgY = h - padY - (avgLat / maxLat) * (h - padY * 2);

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="timeline-svg">
        <defs>
          <linearGradient id="latArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.32" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal grid lines */}
        {[0, 0.5, 1].map((frac) => {
          const gy = h - padY - frac * (h - padY * 2);
          const label = `${Math.round(frac * maxLat)}ms`;
          return (
            <g key={frac}>
              <line
                x1={padX}
                y1={gy}
                x2={w - padX}
                y2={gy}
                stroke="var(--border)"
                strokeDasharray="3 4"
              />
              <text
                x={4}
                y={gy + 4}
                fill="var(--muted)"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                {label}
              </text>
            </g>
          );
        })}

        {/* Average baseline */}
        <line
          x1={padX}
          y1={avgY}
          x2={w - padX}
          y2={avgY}
          stroke="var(--emerald)"
          strokeWidth="1.4"
          strokeDasharray="6 4"
        />
        <text
          x={w - padX}
          y={avgY - 5}
          textAnchor="end"
          fill="var(--emerald)"
          fontSize="10"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
        >
          avg {avgLat.toFixed(1)}ms
        </text>

        <path d={areaPath} fill="url(#latArea)" />
        <path
          d={linePath}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {points.map((p) => (
          <circle
            key={p.req.id}
            cx={p.x}
            cy={p.y}
            r="4.5"
            fill={sliceColor(p.req.cache_status)}
            stroke="var(--bg-card)"
            strokeWidth="1.5"
          >
            <title>
              {`${p.req.file_path} · ${p.req.edge_id} · ${p.req.cache_status} · ${p.req.latency_ms}ms`}
            </title>
          </circle>
        ))}
      </svg>
    </div>
  );
}
