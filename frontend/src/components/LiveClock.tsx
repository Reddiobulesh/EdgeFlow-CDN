import { useEffect, useState } from "react";
import { Clock } from "lucide-react";

interface LiveClockProps {
  showDate?: boolean;
}

export function LiveClock({ showDate = true }: LiveClockProps) {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const dateLabel = now.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  const timeLabel = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (
    <div
      className="live-clock-pill"
      title={`Live Local Time: ${now.toLocaleString()}`}
      aria-label="Live Real-Time Clock"
    >
      <span className="live-dot" />
      <Clock size={13} color="var(--primary)" />
      <span className="mono">
        {showDate ? `${dateLabel} · ${timeLabel}` : timeLabel}
      </span>
    </div>
  );
}
