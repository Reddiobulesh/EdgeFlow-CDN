import { useEffect, useRef } from "react";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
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

    const particles: Particle[] = Array.from({ length: 48 }, (_, idx) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.48,
      vy: (Math.random() - 0.5) * 0.48,
      r: 1.6 + Math.random() * 2.1,
      color: palette[idx % palette.length],
    }));

    const handleResize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };
    window.addEventListener("resize", handleResize);

    const drawRibbon = (
      baseY: number,
      amp: number,
      freq: number,
      speed: number,
      color: string,
      alpha: number
    ) => {
      ctx.beginPath();
      for (let x = 0; x <= width; x += 24) {
        const y =
          baseY +
          Math.sin(x * freq + t * speed) * amp +
          Math.cos(x * freq * 0.55 - t * speed * 0.7) * (amp * 0.5);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    };

    const render = () => {
      t += 0.016;
      ctx.clearRect(0, 0, width, height);

      // Smooth looping fiber-optic wave streams (video-like kinetic backdrop)
      drawRibbon(height * 0.22, 34, 0.0042, 1.1, palette[0], isLight ? 0.14 : 0.2);
      drawRibbon(height * 0.48, 42, 0.0033, -0.85, palette[1], isLight ? 0.12 : 0.18);
      drawRibbon(height * 0.76, 30, 0.0048, 0.95, palette[2], isLight ? 0.12 : 0.18);

      // Constellation nodes + fiber links
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > width) p.vx *= -1;
        if (p.y < 0 || p.y > height) p.vy *= -1;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = isLight ? 0.42 : 0.65;
        ctx.fill();

        for (let j = i + 1; j < particles.length; j++) {
          const q = particles[j];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 145) {
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.strokeStyle = p.color;
            ctx.globalAlpha = (1 - dist / 145) * (isLight ? 0.14 : 0.2);
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", handleResize);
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
