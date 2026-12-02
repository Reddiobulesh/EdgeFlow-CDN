import { ClusterHealth } from "../api";

export interface PacketPulse {
  id: number;
  edgeId: string;
  cacheStatus: string;
  originHit: boolean;
  failoverAttempts: number;
  clientRegion: string;
}

interface TopologyCanvasProps {
  health: ClusterHealth | null;
  originOutage: boolean;
  activePacket: PacketPulse | null;
  selectedEdge: string;
  onSelectEdge: (edgeId: string) => void;
}

const EDGE_POSITIONS: Record<string, { y: number; label: string }> = {
  "edge-1": { y: 68, label: "US-East" },
  "edge-2": { y: 165, label: "EU-West" },
  "edge-3": { y: 262, label: "AP-South" },
};

function packetColor(cacheStatus: string): string {
  const s = cacheStatus.toUpperCase();
  if (s === "HIT" || s === "HIT-COALESCED" || s === "REVALIDATED") {
    return "#22c55e";
  }
  if (s === "STALE") return "#f59e0b";
  if (s === "MISS" || s === "BYPASS") return "#a78bfa";
  return "#38bdf8";
}

export function TopologyCanvas({
  health,
  originOutage,
  activePacket,
  selectedEdge,
  onSelectEdge,
}: TopologyCanvasProps) {
  const edges = health?.edges || [
    {
      edge_id: "edge-1",
      region: "us-east",
      url: "http://127.0.0.1:8101",
      status: "unknown",
      consecutive_failures: 0,
      last_error: null,
      details: null,
    },
    {
      edge_id: "edge-2",
      region: "eu-west",
      url: "http://127.0.0.1:8102",
      status: "unknown",
      consecutive_failures: 0,
      last_error: null,
      details: null,
    },
    {
      edge_id: "edge-3",
      region: "ap-south",
      url: "http://127.0.0.1:8103",
      status: "unknown",
      consecutive_failures: 0,
      last_error: null,
      details: null,
    },
  ];

  const pulseColor = activePacket
    ? packetColor(activePacket.cacheStatus)
    : "#38bdf8";
  const activeEdgeId = activePacket?.edgeId || "";
  const showOriginFlow = Boolean(activePacket?.originHit);

  const visitorY =
    activePacket?.clientRegion === "us-east"
      ? 68
      : activePacket?.clientRegion === "eu-west"
        ? 165
        : activePacket?.clientRegion === "ap-south"
          ? 262
          : 165;

  return (
    <div className="topology-wrap">
      <svg
        viewBox="0 0 1000 330"
        className="topology-svg"
        role="img"
        aria-label="Live EdgeFlow CDN Topology and Packet Animation"
      >
        <defs>
          <filter id="glow-cyan" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <linearGradient id="gw-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#6366f1" />
          </linearGradient>
          <linearGradient id="origin-grad" x1="0" y1="0" x2="1" y2="1">
            <stop
              offset="0%"
              stopColor={originOutage ? "#ef4444" : "#8b5cf6"}
            />
            <stop
              offset="100%"
              stopColor={originOutage ? "#b91c1c" : "#0284c7"}
            />
          </linearGradient>
        </defs>

        {/* Visitor -> Gateway Paths */}
        {[68, 165, 262].map((vy, idx) => {
          const pathId = `v-to-gw-${idx}`;
          const isCurrent = Boolean(activePacket && visitorY === vy);
          return (
            <g key={pathId}>
              <path
                id={pathId}
                d={`M 145 ${vy} C 225 ${vy}, 240 165, 325 165`}
                fill="none"
                className={
                  isCurrent ? "flow-line-active" : "flow-line-idle"
                }
                style={isCurrent ? { color: pulseColor, stroke: pulseColor } : undefined}
              />
              {isCurrent && activePacket && (
                <circle
                  key={`pkt-v-${activePacket.id}`}
                  r="6"
                  fill={pulseColor}
                  filter="url(#glow-cyan)"
                >
                  <animateMotion dur="0.7s" repeatCount="1" fill="freeze">
                    <mpath href={`#${pathId}`} />
                  </animateMotion>
                </circle>
              )}
            </g>
          );
        })}

        {/* Gateway -> Edge & Edge -> Origin Paths */}
        {edges.map((edge) => {
          const pos = EDGE_POSITIONS[edge.edge_id] || { y: 165, label: edge.region };
          const isTarget = activeEdgeId === edge.edge_id;
          const isHealthy = edge.status === "healthy";
          const gwToEdgeId = `gw-to-${edge.edge_id}`;
          const edgeToOriginId = `${edge.edge_id}-to-origin`;

          return (
            <g key={edge.edge_id}>
              <path
                id={gwToEdgeId}
                d={`M 425 165 C 495 165, 505 ${pos.y}, 580 ${pos.y}`}
                fill="none"
                className={
                  isTarget ? "flow-line-active" : "flow-line-idle"
                }
                style={
                  !isHealthy
                    ? { stroke: "rgba(239, 68, 68, 0.5)", strokeDasharray: "4 6" }
                    : isTarget
                      ? { color: pulseColor, stroke: pulseColor }
                      : undefined
                }
              />

              <path
                id={edgeToOriginId}
                d={`M 710 ${pos.y} C 785 ${pos.y}, 795 165, 865 165`}
                fill="none"
                className={
                  isTarget && showOriginFlow
                    ? "flow-line-active"
                    : "flow-line-idle"
                }
                style={
                  isTarget && showOriginFlow
                    ? { color: "#a78bfa", stroke: "#a78bfa" }
                    : { opacity: 0.45 }
                }
              />

              {isTarget && activePacket && (
                <circle
                  key={`pkt-e-${activePacket.id}`}
                  r="6"
                  fill={pulseColor}
                  filter="url(#glow-cyan)"
                >
                  <animateMotion
                    begin="0.25s"
                    dur="0.7s"
                    repeatCount="1"
                    fill="freeze"
                  >
                    <mpath href={`#${gwToEdgeId}`} />
                  </animateMotion>
                </circle>
              )}

              {isTarget && showOriginFlow && activePacket && (
                <circle
                  key={`pkt-o-${activePacket.id}`}
                  r="6"
                  fill="#a78bfa"
                  filter="url(#glow-cyan)"
                >
                  <animateMotion
                    begin="0.5s"
                    dur="0.75s"
                    repeatCount="1"
                    fill="freeze"
                  >
                    <mpath href={`#${edgeToOriginId}`} />
                  </animateMotion>
                </circle>
              )}
            </g>
          );
        })}

        {/* Visitor Region Nodes */}
        {[
          { y: 68, title: "Visitors · US-East", sub: "North America" },
          { y: 165, title: "Visitors · EU-West", sub: "Europe" },
          { y: 262, title: "Visitors · AP-South", sub: "India / APAC" },
        ].map((v) => (
          <g key={v.title} transform={`translate(22, ${v.y - 24})`}>
            <rect
              width="126"
              height="48"
              rx="11"
              fill="rgba(15, 23, 42, 0.9)"
              stroke="rgba(56, 189, 248, 0.32)"
            />
            <text
              x="12"
              y="21"
              fill="#f1f5f9"
              fontSize="11.5"
              fontWeight="600"
              fontFamily="Space Grotesk, sans-serif"
            >
              {v.title}
            </text>
            <text x="12" y="37" fill="#94a3b8" fontSize="10">
              {v.sub}
            </text>
          </g>
        ))}

        {/* Gateway Node */}
        <g transform="translate(325, 118)">
          <rect
            width="105"
            height="94"
            rx="16"
            fill="rgba(12, 22, 46, 0.96)"
            stroke="url(#gw-grad)"
            strokeWidth="2"
            filter="url(#glow-cyan)"
          />
          <circle
            cx="52.5"
            cy="32"
            r="14"
            fill="rgba(56, 189, 248, 0.14)"
            stroke="#38bdf8"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <circle cx="52.5" cy="32" r="5" fill="#38bdf8" />
          <text
            x="52.5"
            y="64"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="12"
            fontWeight="700"
            fontFamily="Space Grotesk, sans-serif"
          >
            Gateway
          </text>
          <text
            x="52.5"
            y="80"
            textAnchor="middle"
            fill="#38bdf8"
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
          >
            :8000 HRW
          </text>
        </g>

        {/* 3 Edge PoP Nodes (Click to inspect) */}
        {edges.map((edge) => {
          const pos = EDGE_POSITIONS[edge.edge_id] || { y: 165, label: edge.region };
          const healthy = edge.status === "healthy";
          const isSelected = selectedEdge === edge.edge_id;
          const isPulseTarget = activeEdgeId === edge.edge_id;
          const strokeColor = !healthy
            ? "#ef4444"
            : isPulseTarget
              ? pulseColor
              : isSelected
                ? "#38bdf8"
                : "rgba(94, 134, 194, 0.45)";

          return (
            <g
              key={edge.edge_id}
              transform={`translate(580, ${pos.y - 28})`}
              style={{ cursor: "pointer" }}
              onClick={() => onSelectEdge(edge.edge_id)}
            >
              <rect
                width="134"
                height="56"
                rx="13"
                fill="rgba(13, 24, 48, 0.94)"
                stroke={strokeColor}
                strokeWidth={isPulseTarget || isSelected ? "2" : "1.2"}
                filter={isPulseTarget ? "url(#glow-cyan)" : undefined}
              />
              <circle
                cx="16"
                cy="18"
                r="5"
                fill={healthy ? "#22c55e" : "#ef4444"}
              />
              <text
                x="28"
                y="22"
                fill="#ffffff"
                fontSize="12"
                fontWeight="700"
                fontFamily="Space Grotesk, sans-serif"
              >
                {edge.edge_id}
              </text>
              <text
                x="14"
                y="41"
                fill="#94a3b8"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                {edge.region} · {edge.details?.cached_items ?? 0} cached
              </text>
            </g>
          );
        })}

        {/* Origin Server Node */}
        <g transform="translate(865, 114)">
          <rect
            width="115"
            height="102"
            rx="16"
            fill="rgba(17, 16, 40, 0.95)"
            stroke="url(#origin-grad)"
            strokeWidth="2"
            filter="url(#glow-cyan)"
          />
          <circle
            cx="57.5"
            cy="34"
            r="14"
            fill={
              originOutage
                ? "rgba(239, 68, 68, 0.22)"
                : "rgba(167, 139, 250, 0.2)"
            }
            stroke={originOutage ? "#ef4444" : "#a78bfa"}
            strokeWidth="1.5"
          />
          <circle
            cx="57.5"
            cy="34"
            r="6"
            fill={originOutage ? "#ef4444" : "#a78bfa"}
          />
          <text
            x="57.5"
            y="67"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="12.5"
            fontWeight="700"
            fontFamily="Space Grotesk, sans-serif"
          >
            Origin
          </text>
          <text
            x="57.5"
            y="84"
            textAnchor="middle"
            fill={originOutage ? "#fca5a5" : "#c4b5fd"}
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
          >
            {originOutage ? "503 OUTAGE" : ":8001 STORE"}
          </text>
        </g>
      </svg>

      {/* Legend Bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          gap: 10,
          marginTop: 8,
          padding: "0 6px",
          fontSize: "0.78rem",
          color: "var(--muted)",
        }}
      >
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          <span>
            <strong style={{ color: "var(--emerald)" }}>●</strong> Edge HIT /
            Revalidated (Origin untouched)
          </span>
          <span>
            <strong style={{ color: "var(--violet)" }}>●</strong> Cache MISS
            (Fetched from Origin)
          </span>
          <span>
            <strong style={{ color: "var(--amber)" }}>●</strong> Stale-If-Error
            Fallback
          </span>
          <span>
            <strong style={{ color: "var(--crimson)" }}>●</strong> Offline /
            Open Circuit
          </span>
        </div>
        <span>
          {activePacket
            ? `Last Flow: ${activePacket.clientRegion} → ${activePacket.edgeId} (${activePacket.cacheStatus})`
            : "Click any Edge PoP or send a request below to watch live packet flow"}
        </span>
      </div>
    </div>
  );
}
