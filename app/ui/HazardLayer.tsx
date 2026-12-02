"use client";

import type { Hazard } from "../engine/hazards";

/** Pattern id for the water ripple; only emitted (inside <defs>) when a hole has water. */
export const WATER_PATTERN_ID = "gd-water-ripple";

/** The ripple pattern used to fill water polygons. Render inside the plane's <defs>. */
export function WaterPattern() {
  return (
    <pattern id={WATER_PATTERN_ID} width={1.2} height={0.8} patternUnits="userSpaceOnUse">
      <rect width={1.2} height={0.8} fill="#0e4f63" />
      <path d="M 0.05 0.3 q 0.25 -0.16 0.5 0" fill="none" stroke="#67e8f9" strokeOpacity={0.35} strokeWidth={0.04} strokeLinecap="round" />
      <path d="M 0.65 0.7 q 0.25 -0.16 0.5 0" fill="none" stroke="#67e8f9" strokeOpacity={0.25} strokeWidth={0.04} strokeLinecap="round" />
    </pattern>
  );
}

export const hasWater = (hazards: Hazard[] | undefined) => !!hazards?.some((h) => h.kind === "water");

/**
 * Trees, walls and water in plane units (SVG y is flipped, as everywhere on the plane).
 * Water is drawn first so trees and walls sit on top of it. Requires <WaterPattern/> in
 * the surrounding <defs> when any hazard is water.
 */
export function HazardLayer({ hazards }: { hazards: Hazard[] }) {
  const water = hazards.filter((h) => h.kind === "water");
  const solid = hazards.filter((h) => h.kind !== "water");
  return (
    <g pointerEvents="none" aria-hidden="true">
      {water.map((h, i) =>
        h.kind === "water" ? (
          <polygon
            key={`w${i}`}
            points={h.poly.map((p) => `${p.x},${-p.y}`).join(" ")}
            fill={`url(#${WATER_PATTERN_ID})`}
            fillOpacity={0.85}
            stroke="#67e8f9"
            strokeOpacity={0.5}
            strokeWidth={0.06}
            strokeLinejoin="round"
          />
        ) : null,
      )}
      {solid.map((h, i) => {
        if (h.kind === "wall") {
          return (
            <g key={`s${i}`}>
              <line x1={h.a.x} y1={-h.a.y} x2={h.b.x} y2={-h.b.y} stroke="rgba(0,0,0,0.45)" strokeWidth={0.34} strokeLinecap="round" />
              <line x1={h.a.x} y1={-h.a.y} x2={h.b.x} y2={-h.b.y} stroke="#d6d3d1" strokeWidth={0.24} strokeLinecap="round" />
              <line x1={h.a.x} y1={-h.a.y} x2={h.b.x} y2={-h.b.y} stroke="#a8a29e" strokeWidth={0.08} strokeLinecap="round" />
            </g>
          );
        }
        if (h.kind === "tree") {
          // The exact collision circle (dark olive, a bright lime rim and a dark outline so it
          // stands off the green), with a small fir drawn inside so it reads as a tree at any
          // size, never as a ball, a hole or a second green.
          const cx = h.c.x;
          const cy = -h.c.y;
          const r = h.r;
          const tri = (top: number, base: number, half: number) =>
            `${cx},${cy + top * r} ${cx - half * r},${cy + base * r} ${cx + half * r},${cy + base * r}`;
          return (
            <g key={`s${i}`}>
              <circle cx={cx + 0.14} cy={cy + 0.14} r={r} fill="rgba(0,0,0,0.45)" />
              <circle cx={cx} cy={cy} r={r + 0.05} fill="none" stroke="#0f1a05" strokeWidth={0.1} />
              <circle cx={cx} cy={cy} r={r} fill="#365314" stroke="#bef264" strokeOpacity={0.85} strokeWidth={0.07} />
              <rect x={cx - 0.09 * r} y={cy + 0.42 * r} width={0.18 * r} height={0.3 * r} fill="#78350f" />
              <polygon points={tri(-0.1, 0.48, 0.5)} fill="#84cc16" />
              <polygon points={tri(-0.42, 0.14, 0.4)} fill="#a3e635" />
              <polygon points={tri(-0.72, -0.2, 0.28)} fill="#bef264" />
            </g>
          );
        }
        return null;
      })}
    </g>
  );
}
