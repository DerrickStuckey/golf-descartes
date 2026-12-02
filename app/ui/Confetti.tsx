"use client";

import { useEffect, useState } from "react";
import { PLANE } from "../levels";
import { type Point, clamp01 } from "../types";
import { PAD } from "./Plane";

/* ---------------- Celebration confetti ---------------- */

export const CONFETTI_MS = 1600;
export const CONFETTI_GRAVITY = 14;
export const CONFETTI_MIXED = ["#34d399", "#7dd3fc", "#fbbf24", "#fb7185", "#c4b5fd"];
export const CONFETTI_GOLD = ["#fbbf24", "#fde68a", "#f59e0b"];

export type Particle = { vx: number; vy: number; spin: number; rot0: number; color: string; w: number; h: number };

/**
 * A burst from the hole, drawn in its own SVG layer above the score card so it isn't
 * dimmed by the overlay. Positions are a closed-form function of time, so the only
 * state is the clock. Not mounted under reduced motion.
 */
export function Confetti({ at, count, gold }: { at: Point; count: number; gold: boolean }) {
  const [particles] = useState<Particle[]>(() => {
    const colors = gold ? CONFETTI_GOLD : CONFETTI_MIXED;
    return Array.from({ length: count }, () => {
      const ang = Math.random() * Math.PI * 2;
      const speed = 5 + Math.random() * 7;
      return {
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 7, // screen y is down: bias upward
        spin: (Math.random() - 0.5) * 900,
        rot0: Math.random() * 360,
        color: colors[Math.floor(Math.random() * colors.length)],
        w: 0.25,
        h: 0.12,
      };
    });
  });
  const [t, setT] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const loop = () => {
      const ms = performance.now() - start;
      setT(Math.min(ms, CONFETTI_MS) / 1000);
      if (ms < CONFETTI_MS) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  if (t * 1000 >= CONFETTI_MS) return null;
  const fade = clamp01((CONFETTI_MS / 1000 - t) / 0.4);
  return (
    <svg
      viewBox={`${-PLANE - PAD} ${-PLANE - PAD} ${2 * (PLANE + PAD)} ${2 * (PLANE + PAD)}`}
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      aria-hidden="true"
    >
      <g opacity={fade}>
        {particles.map((p, i) => {
          const x = at.x + p.vx * t;
          const y = -at.y + p.vy * t + 0.5 * CONFETTI_GRAVITY * t * t;
          return (
            <rect
              key={i}
              x={-p.w / 2}
              y={-p.h / 2}
              width={p.w}
              height={p.h}
              fill={p.color}
              transform={`translate(${x} ${y}) rotate(${p.rot0 + p.spin * t})`}
            />
          );
        })}
      </g>
    </svg>
  );
}
