import { useEffect, useRef } from "react";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  color: string;
  phase: number;
}

interface PulsePacket {
  ribbonIdx: number;
  offset: number;
  speed: number;
  color: string;
}

interface ClickShockwave {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  color: string;
}

const LIGHT_COLORS = ["#2563eb", "#0ea5e9", "#059669", "#4f46e5"];
const DARK_COLORS = ["#38bdf8", "#10b981", "#818cf8", "#fbbf24"];

export function ParticleField({ theme }: { theme: "light" | "dark" }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palette = theme === "light" ? LIGHT_COLORS : DARK_COLORS;
    const isLight = theme === "light";
    let animId = 0;
    let t = 0;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const pointer = { x: -9999, y: -9999, active: false };
    const shockwaves: ClickShockwave[] = [];
    const particleCount = width < 768 ? 18 : 36;
    const maxLinkDist = width < 768 ? 120 : 145;
    const maxLinkDistSq = maxLinkDist * maxLinkDist;

    const particles: Particle[] = Array.from({ length: particleCount }, (_, idx) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.55,
      vy: (Math.random() - 0.5) * 0.55,
      r: 1.7 + Math.random() * 2.2,
      color: palette[idx % palette.length],
      phase: Math.random() * Math.PI * 2,
    }));

    const ribbons = [
      { ratioY: 0.22, amp: 36, freq: 0.0042, speed: 1.15, color: palette[0] },
      { ratioY: 0.5, amp: 44, freq: 0.0033, speed: -0.9, color: palette[1] },
      { ratioY: 0.78, amp: 32, freq: 0.0048, speed: 1.0, color: palette[2] },
    ];

    const packets: PulsePacket[] = [
      { ribbonIdx: 0, offset: 0.1, speed: 0.14, color: palette[1] },
      { ribbonIdx: 0, offset: 0.62, speed: 0.14, color: palette[3] },
      { ribbonIdx: 1, offset: 0.35, speed: -0.11, color: palette[0] },
      { ribbonIdx: 2, offset: 0.2, speed: 0.16, color: palette[2] },
      { ribbonIdx: 2, offset: 0.75, speed: 0.16, color: palette[1] },
    ];

    const ribbonY = (idx: number, x: number): number => {
      const rb = ribbons[idx];
      return (
        height * rb.ratioY +
        Math.sin(x * rb.freq + t * rb.speed) * rb.amp +
        Math.cos(x * rb.freq * 0.55 - t * rb.speed * 0.7) * (rb.amp * 0.5)
      );
    };

    const handleResize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };

    const handleMove = (e: MouseEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    };

    const handleLeave = () => {
      pointer.active = false;
    };

    const handlePointerDown = (e: PointerEvent) => {
      shockwaves.push({
        x: e.clientX,
        y: e.clientY,
        radius: 6,
        alpha: isLight ? 0.55 : 0.78,
        color: palette[Math.floor(Math.random() * palette.length)],
      });
      if (shockwaves.length > 8) shockwaves.shift();
    };

    window.addEventListener("resize", handleResize);
    window.addEventListener("mousemove", handleMove, { passive: true });
    window.addEventListener("mouseleave", handleLeave);
    window.addEventListener("pointerdown", handlePointerDown, { passive: true });

    const render = () => {
      if (document.hidden) {
        animId = requestAnimationFrame(render);
        return;
      }
      t += 0.016;
      ctx.clearRect(0, 0, width, height);

      // Smooth looping fiber-optic wave streams
      for (let rIdx = 0; rIdx < ribbons.length; rIdx++) {
        ctx.beginPath();
        for (let x = 0; x <= width; x += 22) {
          const y = ribbonY(rIdx, x);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = ribbons[rIdx].color;
        ctx.globalAlpha = isLight ? 0.14 : 0.22;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      // Glowing light packets gliding along fiber ribbons
      for (const pkt of packets) {
        pkt.offset = (pkt.offset + pkt.speed * 0.012 + 1) % 1;
        const px = pkt.offset * width;
        const py = ribbonY(pkt.ribbonIdx, px);

        // Luminous tail
        const tailDir = pkt.speed >= 0 ? -1 : 1;
        const grad = ctx.createLinearGradient(px, py, px + tailDir * 68, py);
        grad.addColorStop(0, pkt.color);
        grad.addColorStop(1, "transparent");
        ctx.beginPath();
        ctx.strokeStyle = grad;
        ctx.lineWidth = 3.2;
        ctx.globalAlpha = isLight ? 0.52 : 0.85;
        ctx.moveTo(px, py);
        for (let step = 1; step <= 4; step++) {
          const tx = px + tailDir * step * 16;
          ctx.lineTo(tx, ribbonY(pkt.ribbonIdx, tx));
        }
        ctx.stroke();

        // Bright core orb
        ctx.beginPath();
        ctx.arc(px, py, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = pkt.color;
        ctx.globalAlpha = isLight ? 0.78 : 0.96;
        ctx.fill();
      }

      // Constellation nodes + cursor-reactive fiber filaments
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > width) p.vx *= -1;
        if (p.y < 0 || p.y > height) p.vy *= -1;

        const pulseR = p.r + Math.sin(t * 2.4 + p.phase) * 0.55;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1, pulseR), 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = isLight ? 0.44 : 0.72;
        ctx.fill();

        if (pointer.active) {
          const pdx = pointer.x - p.x;
          const pdy = pointer.y - p.y;
          const pdist = Math.hypot(pdx, pdy);
          if (pdist < 175) {
            // Subtle magnetic pull toward cursor
            p.x += (pdx / Math.max(1, pdist)) * 0.22;
            p.y += (pdy / Math.max(1, pdist)) * 0.22;

            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.strokeStyle = palette[0];
            ctx.globalAlpha = (1 - pdist / 175) * (isLight ? 0.28 : 0.45);
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        }

        for (let j = i + 1; j < particles.length; j++) {
          const q = particles[j];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < maxLinkDistSq) {
            const dist = Math.sqrt(distSq);
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.strokeStyle = p.color;
            ctx.globalAlpha = (1 - dist / maxLinkDist) * (isLight ? 0.14 : 0.22);
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }

      // Click photon shockwave rings
      for (let s = shockwaves.length - 1; s >= 0; s--) {
        const sw = shockwaves[s];
        sw.radius += 4.2;
        sw.alpha *= 0.92;
        if (sw.alpha <= 0.02) {
          shockwaves.splice(s, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
        ctx.strokeStyle = sw.color;
        ctx.globalAlpha = sw.alpha;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseleave", handleLeave);
      window.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [theme]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        zIndex: 0,
      }}
    />
  );
}
