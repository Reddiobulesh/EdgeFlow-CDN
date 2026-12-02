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
  theme: "light" | "dark";
}

const EDGE_POSITIONS: Record<string, { y: number; label: string }> = {
  "edge-1": { y: 68, label: "US-East" },
  "edge-2": { y: 165, label: "EU-West" },
  "edge-3": { y: 262, label: "AP-South" },
};

function packetColor(cacheStatus: string): string {
  const s = cacheStatus.toUpperCase();
  if (s === "HIT" || s === "HIT-COALESCED" || s === "REVALIDATED") {
    return "#059669";
  }
  if (s === "STALE") return "#d97706";
  if (s === "MISS" || s === "BYPASS") return "#4f46e5";
  return "#2563eb";
}

export function TopologyCanvas({
  health,
  originOutage,
  activePacket,
  selectedEdge,
  onSelectEdge,
  theme,
}: TopologyCanvasProps) {
  const isLight = theme === "light";
  const nodeFill = isLight ? "#ffffff" : "rgba(15, 23, 42, 0.94)";
  const nodeTitle = isLight ? "#0f172a" : "#ffffff";
  const nodeSub = isLight ? "#475569" : "#94a3b8";
  const nodeStroke = isLight
    ? "rgba(37, 99, 235, 0.25)"
    : "rgba(56, 189, 248, 0.35)";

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
    : "#2563eb";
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
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <linearGradient id="gw-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#2563eb" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
          <linearGradient id="origin-grad" x1="0" y1="0" x2="1" y2="1">
            <stop
              offset="0%"
              stopColor={originOutage ? "#e11d48" : "#4f46e5"}
            />
            <stop
              offset="100%"
              stopColor={originOutage ? "#be123c" : "#2563eb"}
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
                style={
                  isCurrent
                    ? { color: pulseColor, stroke: pulseColor }
                    : undefined
                }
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
          const pos = EDGE_POSITIONS[edge.edge_id] || {
            y: 165,
            label: edge.region,
          };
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
                className={isTarget ? "flow-line-active" : "flow-line-idle"}
                style={
                  !isHealthy
                    ? {
                        stroke: "rgba(225, 29, 72, 0.55)",
                        strokeDasharray: "4 6",
                      }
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
                    ? { color: "#4f46e5", stroke: "#4f46e5" }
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
                  fill="#4f46e5"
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
              fill={nodeFill}
              stroke={nodeStroke}
              strokeWidth="1.2"
            />
            <text
              x="12"
              y="21"
              fill={nodeTitle}
              fontSize="11.5"
              fontWeight="600"
              fontFamily="Space Grotesk, sans-serif"
            >
              {v.title}
            </text>
            <text x="12" y="37" fill={nodeSub} fontSize="10">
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
            fill={nodeFill}
            stroke="url(#gw-grad)"
            strokeWidth="2"
          />
          <circle
            cx="52.5"
            cy="32"
            r="14"
            fill={
              isLight
                ? "rgba(37, 99, 235, 0.1)"
                : "rgba(56, 189, 248, 0.16)"
            }
            stroke="#2563eb"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
          <circle cx="52.5" cy="32" r="5" fill="#2563eb" />
          <text
            x="52.5"
            y="64"
            textAnchor="middle"
            fill={nodeTitle}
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
            fill={isLight ? "#2563eb" : "#38bdf8"}
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
          >
            :8000 HRW
          </text>
        </g>

        {/* 3 Edge PoP Nodes */}
        {edges.map((edge) => {
          const pos = EDGE_POSITIONS[edge.edge_id] || {
            y: 165,
            label: edge.region,
          };
          const healthy = edge.status === "healthy";
          const isSelected = selectedEdge === edge.edge_id;
          const isPulseTarget = activeEdgeId === edge.edge_id;
          const strokeColor = !healthy
            ? "#e11d48"
            : isPulseTarget
              ? pulseColor
              : isSelected
                ? "#2563eb"
                : nodeStroke;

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
                fill={nodeFill}
                stroke={strokeColor}
                strokeWidth={isPulseTarget || isSelected ? "2" : "1.2"}
              />
              <circle
                cx="16"
                cy="18"
                r="5"
                fill={healthy ? "#10b981" : "#e11d48"}
              />
              <text
                x="28"
                y="22"
                fill={nodeTitle}
                fontSize="12"
                fontWeight="700"
                fontFamily="Space Grotesk, sans-serif"
              >
                {edge.edge_id}
              </text>
              <text
                x="14"
                y="41"
                fill={nodeSub}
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
            fill={nodeFill}
            stroke="url(#origin-grad)"
            strokeWidth="2"
          />
          <circle
            cx="57.5"
            cy="34"
            r="14"
            fill={
              originOutage
                ? "rgba(225, 29, 72, 0.16)"
                : isLight
                  ? "rgba(79, 70, 229, 0.1)"
                  : "rgba(96, 165, 250, 0.18)"
            }
            stroke={originOutage ? "#e11d48" : "#4f46e5"}
            strokeWidth="1.5"
          />
          <circle
            cx="57.5"
            cy="34"
            r="6"
            fill={originOutage ? "#e11d48" : "#4f46e5"}
          />
          <text
            x="57.5"
            y="67"
            textAnchor="middle"
            fill={nodeTitle}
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
            fill={originOutage ? "#e11d48" : isLight ? "#4f46e5" : "#93c5fd"}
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
          color: "var(--text-soft)",
        }}
      >
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          <span>
            <strong style={{ color: "var(--emerald)" }}>●</strong> Edge HIT /
            Revalidated (Origin untouched)
          </span>
          <span>
            <strong style={{ color: "var(--indigo)" }}>●</strong> Cache MISS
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
            : "Click any Edge PoP or send a request to watch live packet flow"}
        </span>
      </div>
    </div>
  );
}
