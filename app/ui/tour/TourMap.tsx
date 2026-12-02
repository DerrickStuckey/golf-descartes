"use client";

import { useEffect, useRef } from "react";
import { BAG_COLORS, bagLabel, type Bag, type BagKey } from "../../run/bag";
import { budgetLeft, starCount, strokesUsed, type RunState } from "../../run/run";
import { COURSES } from "../../run/tour";
import { prefersReducedMotion } from "../../types";
import { fmt } from "../format";
import { StarIcon } from "./Stars";

/** What the map needs to know about each hole (a TourSlot satisfies this). */
export type MapSlot = { level: { name: string; par: number }; course: string; boss: boolean };

/** Per course: fairway tint, accent and a short subtitle. */
export const COURSE_THEME: Record<string, { fill: string; accent: string; ink: string }> = {
  "Cartesian Links": { fill: "#064e3b", accent: "#34d399", ink: "text-emerald-300" },
  "Polar Dunes": { fill: "#4a3410", accent: "#fbbf24", ink: "text-amber-300" },
  "Back Nine": { fill: "#1e1b4b", accent: "#a5b4fc", ink: "text-indigo-300" },
};
const themeOf = (course: string) => COURSE_THEME[course] ?? COURSE_THEME["Cartesian Links"];

const W = 300;
const H = 150;
/** Flag bases within one course panel (3 holes). */
const BASES = [
  { x: 58, y: 104 },
  { x: 150, y: 90 },
  { x: 242, y: 106 },
];

const CROWN = "M-9 0 L-9 -9 L-4.5 -4 L0 -12 L4.5 -4 L9 -9 L9 0 Z";

/**
 * The tour map: three course panels of three flags. Played flags show their score and
 * stars, the current flag waves (and pulses, unless reduced motion), boss flags wear a
 * crown. Below: the stroke budget, the star total and the Bag (pencilled when confirmed).
 * Pass the FROZEN view while a ball is in the air so nothing changes before it lands.
 */
export function TourMap({
  slots,
  view,
  viewing,
  onPick,
  bagKeys,
  reveal,
}: {
  slots: readonly MapSlot[];
  view: RunState;
  /** The hole being reviewed (if not the current one). */
  viewing: number | null;
  /** Open a hole: finished holes (review) or the current one. */
  onPick?: (i: number) => void;
  bagKeys: readonly BagKey[];
  reveal: Bag | null;
}) {
  const over = view.phase === "done" || view.phase === "abandoned";
  const left = budgetLeft(view);
  const used = strokesUsed(view);
  const stars = starCount(view);
  const playedPar = view.holes.reduce((a, h, i) => a + (h.done ? view.pars[i] : 0), 0);
  const playedScore = view.holes.reduce((a, h) => a + (h.done && h.score !== null ? h.score : 0), 0);

  // On phones the three panels scroll sideways: keep the current course in view.
  const scroller = useRef<HTMLDivElement>(null);
  const course = Math.floor(view.idx / 3);
  useEffect(() => {
    const el = scroller.current?.children[course] as HTMLElement | undefined;
    if (!el || !scroller.current || scroller.current.scrollWidth <= scroller.current.clientWidth) return;
    scroller.current.scrollTo({
      left: el.offsetLeft - (scroller.current.clientWidth - el.clientWidth) / 2,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, [course]);

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3 sm:p-4">
      <div ref={scroller} className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1 sm:grid sm:grid-cols-3 sm:overflow-visible sm:pb-0">
        {COURSES.map((c, ci) => {
          const th = themeOf(c.name);
          const holes = slots.slice(ci * 3, ci * 3 + 3);
          const active = !over && course === ci;
          return (
            <svg
              key={c.name}
              viewBox={`0 0 ${W} ${H}`}
              className="w-[78vw] max-w-[320px] shrink-0 snap-center sm:w-full sm:max-w-none"
              role="group"
              aria-label={`${c.name}, holes ${ci * 3 + 1} to ${ci * 3 + 3}`}
            >
              <rect x={1} y={1} width={W - 2} height={H - 2} rx={16} fill={th.fill} fillOpacity={active ? 0.55 : 0.28} stroke={th.accent} strokeOpacity={active ? 0.45 : 0.12} />
              <text x={W / 2} y={24} textAnchor="middle" fill={th.accent} fillOpacity={0.9} fontSize={13} fontFamily="var(--font-geist-mono), monospace" letterSpacing={2}>
                {c.name.toUpperCase()}
              </text>
              {/* the fairway between the three flags */}
              <path
                d={`M 14 ${BASES[0].y + 6} Q ${BASES[0].x} ${BASES[0].y + 8} ${(BASES[0].x + BASES[1].x) / 2} ${(BASES[0].y + BASES[1].y) / 2 + 4} T ${BASES[1].x} ${BASES[1].y + 4} T ${(BASES[1].x + BASES[2].x) / 2} ${(BASES[1].y + BASES[2].y) / 2 + 4} T ${BASES[2].x} ${BASES[2].y + 4} T ${W - 14} ${BASES[2].y + 2}`}
                fill="none"
                stroke={th.accent}
                strokeOpacity={0.18}
                strokeWidth={10}
                strokeLinecap="round"
              />
              {holes.map((slot, j) => {
                const i = ci * 3 + j;
                const h = view.holes[i];
                const { x, y } = BASES[j];
                const isCur = !over && i === view.idx;
                const isView = viewing === i;
                const pickable = !!onPick && (h.done || i === view.idx);
                const sunk = h.done && h.score !== null && h.shots.some((s) => s.status === "in");
                const pennant = isCur ? "#fbbf24" : h.done ? (sunk ? "#34d399" : "#fb7185") : "rgba(255,255,255,0.22)";
                const scoreTxt = h.done && h.score !== null ? (sunk ? fmt(h.score, 1) : "✗") : "";
                const nStars = h.stars?.filter(Boolean).length ?? 0;
                const label = `Hole ${i + 1}, ${slot.level.name}${slot.boss ? ", boss" : ""}, par ${slot.level.par}${
                  h.done ? (sunk ? `, scored ${h.score}, ${nStars} of 3 stars` : ", picked up") : isCur ? ", playing now" : ""
                }`;
                return (
                  <g
                    key={i}
                    role={pickable ? "button" : "img"}
                    tabIndex={pickable ? 0 : undefined}
                    aria-label={label}
                    aria-current={isCur ? "step" : undefined}
                    onClick={pickable ? () => onPick?.(i) : undefined}
                    onKeyDown={
                      pickable
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onPick?.(i);
                            }
                          }
                        : undefined
                    }
                    className={pickable ? "cursor-pointer outline-none [&:focus-visible>.gd-focus]:opacity-100" : ""}
                  >
                    <title>{label}</title>
                    <circle className="gd-focus opacity-0" cx={x} cy={y - 20} r={34} fill="none" stroke="#fff" strokeOpacity={0.5} strokeDasharray="3 3" />
                    {isView && <circle cx={x} cy={y - 20} r={34} fill="#fff" fillOpacity={0.06} stroke="#fff" strokeOpacity={0.35} />}
                    {isCur && <circle className="gd-flag-pulse" cx={x} cy={y} r={9} fill="none" stroke="#fbbf24" strokeWidth={2} />}
                    <ellipse cx={x} cy={y} rx={10} ry={3.5} fill="#020617" stroke={h.done || isCur ? "#a7f3d0" : "rgba(255,255,255,0.25)"} strokeWidth={1} />
                    <line x1={x} y1={y} x2={x} y2={y - 46} stroke={h.done || isCur ? "#e5e7eb" : "rgba(255,255,255,0.35)"} strokeWidth={1.6} />
                    <path className={isCur ? "gd-wave" : ""} d={`M ${x + 0.8} ${y - 46} l 24 7.5 l -24 7.5 z`} fill={pennant} />
                    {slot.boss && (
                      <path d={CROWN} transform={`translate(${x} ${y - 52})`} fill={h.done || isCur ? "#fbbf24" : "rgba(251,191,36,0.45)"} stroke="#78350f" strokeWidth={0.8} />
                    )}
                    <text x={x - 6} y={y - 30} textAnchor="end" fontSize={12} fontWeight={700} fill="#fff" fillOpacity={h.done || isCur ? 0.9 : 0.4} fontFamily="var(--font-geist-mono), monospace">
                      {i + 1}
                    </text>
                    {scoreTxt && (
                      <text x={x + 28} y={y - 34} fontSize={12} fontWeight={700} fill={sunk ? (h.score! <= slot.level.par ? "#6ee7b7" : "#fda4af") : "#fda4af"} fontFamily="var(--font-geist-mono), monospace">
                        {scoreTxt}
                      </text>
                    )}
                    {[0, 1, 2].map((k) => (
                      <path
                        key={k}
                        d="M0-5 1.5-1.6 5.2-1.5 2.3.8 3.2 4.4 0 2.4-3.2 4.4-2.3.8-5.2-1.5-1.5-1.6Z"
                        transform={`translate(${x - 13 + k * 13} ${y + 17})`}
                        fill={h.stars?.[k] ? "#fbbf24" : "none"}
                        stroke={h.stars?.[k] ? "#fde68a" : "rgba(255,255,255,0.22)"}
                        strokeWidth={0.8}
                      />
                    ))}
                    <text x={x} y={y + 36} textAnchor="middle" fontSize={9.5} fill="#fff" fillOpacity={h.done || isCur ? 0.6 : 0.3} fontFamily="var(--font-geist-mono), monospace">
                      {slot.level.name.length > 14 ? `${slot.level.name.slice(0, 13)}…` : slot.level.name}
                    </text>
                  </g>
                );
              })}
            </svg>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3 font-mono text-xs text-white/60">
        <div className="flex min-w-44 flex-1 items-center gap-2" title="Every stroke (penalties too) comes out of the budget. A picked-up hole costs at least par + 2.">
          <span className="text-white/45">Budget</span>
          <div
            className="h-2 flex-1 overflow-hidden rounded-full bg-white/10"
            role="meter"
            aria-label="Stroke budget left"
            aria-valuemin={0}
            aria-valuemax={view.budget}
            aria-valuenow={Math.max(0, left)}
          >
            <div
              className={`h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${
                left <= 2 ? "bg-rose-400" : left <= 6 ? "bg-amber-400" : "bg-emerald-400"
              }`}
              style={{ width: `${Math.max(0, Math.min(100, (left / view.budget) * 100))}%` }}
            />
          </div>
          <span className={left <= 2 ? "text-rose-300" : left <= 6 ? "text-amber-300" : "text-white"}>
            {Math.max(0, left)}
            <span className="text-white/40">/{view.budget} left</span>
          </span>
          {!view.scored && <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">playing on · unscored</span>}
        </div>
        <span title={`${used} strokes charged so far`}>
          Score <span className="text-white">{fmt(playedScore, 1)}</span>
          <span className="text-white/40">/{playedPar} par</span>
        </span>
        <span className="inline-flex items-center gap-1" aria-label={`${stars} of 27 stars`}>
          <StarIcon on size={14} />
          <span className="text-amber-200">{stars}</span>
          <span className="text-white/40">/27</span>
        </span>
        {bagKeys.length > 0 && (
          <span className="flex flex-wrap items-center gap-1.5" aria-label="The Bag">
            <span className="text-white/45">Bag</span>
            {bagKeys.map((k) => {
              const e = view.notebook[k];
              const value = reveal ? fmt(reveal[k]) : e?.confirmed ? `✎ ${e.guess}` : "?";
              return (
                <span
                  key={k}
                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5"
                  style={{ borderColor: `${BAG_COLORS[k]}55`, color: BAG_COLORS[k] }}
                  title={e?.confirmed ? `${bagLabel(k)} confirmed in your Notebook` : `${bagLabel(k)}: not confirmed yet`}
                >
                  <BagIcon k={k} />
                  {bagLabel(k)}
                  <span className={e?.confirmed || reveal ? "italic text-white" : "text-white/40"}>{value}</span>
                </span>
              );
            })}
          </span>
        )}
      </div>
    </div>
  );
}

/** Tiny club icons for the Bag: carry (driver), slice (curve), loft (wedge). */
export function BagIcon({ k, size = 12 }: { k: BagKey; size?: number }) {
  const c = BAG_COLORS[k];
  return (
    <svg viewBox="0 0 12 12" width={size} height={size} aria-hidden="true">
      {k === "carry" ? (
        <>
          <line x1={2} y1={1.5} x2={7.5} y2={9} stroke={c} strokeWidth={1.3} strokeLinecap="round" />
          <ellipse cx={8.6} cy={9.6} rx={2.6} ry={1.5} fill={c} />
        </>
      ) : k === "slice" ? (
        <path d="M2 10.5 C 2 4, 9 7, 10 1.5" fill="none" stroke={c} strokeWidth={1.4} strokeLinecap="round" strokeDasharray="1.8 1.4" />
      ) : (
        <>
          <line x1={2} y1={1.5} x2={7} y2={8} stroke={c} strokeWidth={1.3} strokeLinecap="round" />
          <path d="M6 7.4 L10.5 7 L9.6 10.5 L5.8 10.2 Z" fill={c} />
        </>
      )}
    </svg>
  );
}

export default TourMap;
