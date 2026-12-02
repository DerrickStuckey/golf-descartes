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
          // A leafy canopy seen from above: olive lobes (a different hue from the emerald
          // green and the dark cup), a bright rim on the exact collision circle, no centre
          // dot or rings, so it never reads as a hole or a target.
          const cx = h.c.x;
          const cy = -h.c.y;
          const lobes = Array.from({ length: 7 }, (_, k) => (k * 2 * Math.PI) / 7 + 0.4);
          return (
            <g key={`s${i}`}>
              <circle cx={cx + 0.14} cy={cy + 0.14} r={h.r} fill="rgba(0,0,0,0.45)" />
              <circle cx={cx} cy={cy} r={h.r} fill="#3f6212" stroke="#bef264" strokeOpacity={0.8} strokeWidth={0.07} />
              {lobes.map((a, k) => (
                <circle
                  key={k}
                  cx={cx + Math.cos(a) * h.r * 0.52}
                  cy={cy + Math.sin(a) * h.r * 0.52}
                  r={h.r * 0.4}
                  fill={k % 2 ? "#4d7c0f" : "#65a30d"}
                  fillOpacity={0.9}
                />
              ))}
              <circle cx={cx - h.r * 0.22} cy={cy - h.r * 0.22} r={h.r * 0.34} fill="#84cc16" fillOpacity={0.55} />
            </g>
          );
        }
        return null;
      })}
    </g>
  );
}
