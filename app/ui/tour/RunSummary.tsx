"use client";

import { useEffect, useState } from "react";
import { PLANE } from "../../levels";
import * as sfx from "../../sfx";
import { PICKED_UP, prefersReducedMotion, type Point } from "../../types";
import type { FlightShot } from "../../engine/types";
import { pinFor } from "../../engine/pins";
import { BAG_COLORS, BAG_KEYS, bagLabel, type BagKey } from "../../run/bag";
import { bagReveal, runScore, starCount, type RunState } from "../../run/run";
import { guessVerdict, parseGuess } from "../../engine/guess";
import { Confetti } from "../Confetti";
import { PAD } from "../Plane";
import { NextCourse, ShareButton, scoreEmoji, shotDot } from "../Share";
import { fmt, relPar } from "../format";
import { StarIcon, StarRow } from "./Stars";
import { BagIcon, COURSE_THEME } from "./TourMap";

/** What the summary needs per hole (a TourHole satisfies this). */
export type SummaryHole = {
  level: { name: string; par: number };
  course: string;
  boss: boolean;
  hole: { target: Point; pins?: Point[] };
  bagUsed: Record<string, BagKey>;
};

/** The pin stroke k aimed at (moving-pin holes), else the hole's target. */
const pinAt = (h: SummaryHole["hole"], k: number): Point => (h.pins?.length ? pinFor(h.pins, k) : h.target);

/**
 * Spoiler-free share text: the header, then one row per finished hole with its score
 * emoji, a dot per swing (how close it came to its own pin), the stars and a crown on
 * boss holes. Never constants, settings or coordinates.
 */
export function tourShareText(s: RunState, holes: readonly (SummaryHole | null)[]): string {
  const { score, par } = runScore(s);
  const label = s.daily ? s.seed : `#${s.seed}`;
  const lines = [`Golf DesCartes · Grand Tour ${label} ★${starCount(s)}/27`];
  const tail = s.phase === "abandoned" ? " · retired" : !s.scored ? " · played on" : "";
  lines.push(`${relPar(score - par)} (${score}/${par})${tail}`);
  s.holes.forEach((h, i) => {
    if (!h.done || h.score === null) return;
    const th = holes[i];
    const dots = th ? h.shots.map((x: FlightShot, k) => shotDot(x, pinAt(th.hole, k))).join("") : "";
    const st = (h.stars ?? [false, false, false]).map((b) => (b ? "★" : "☆")).join("");
    lines.push(`${i + 1} ${scoreEmoji(h.score, s.pars[i])} ${dots} ${st}${th?.boss ? " 👑" : ""}`.replace(/\s+/g, " ").trimEnd());
  });
  return lines.join("\n");
}

/** All nine sinking paths on one small plane (misses dashed), each drawn in turn. */
function MiniPlane({ s, holes, animate }: { s: RunState; holes: readonly (SummaryHole | null)[]; animate: boolean }) {
  const lim = PLANE + PAD;
  const grid = [];
  for (let v = -PLANE; v <= PLANE; v += 2) {
    grid.push(<line key={`v${v}`} x1={v} y1={-PLANE} x2={v} y2={PLANE} stroke="#fff" strokeOpacity={v === 0 ? 0.2 : 0.05} strokeWidth={0.05} />);
    grid.push(<line key={`h${v}`} x1={-PLANE} y1={v} x2={PLANE} y2={v} stroke="#fff" strokeOpacity={v === 0 ? 0.2 : 0.05} strokeWidth={0.05} />);
  }
  return (
    <svg viewBox={`${-lim} ${-lim} ${2 * lim} ${2 * lim}`} className="w-full" role="img" aria-label="Every hole's path on one plane">
      <rect x={-PLANE} y={-PLANE} width={2 * PLANE} height={2 * PLANE} rx={0.6} fill="#06140d" stroke="#fff" strokeOpacity={0.1} strokeWidth={0.06} />
      {grid}
      {s.holes.map((h, i) => {
        const th = holes[i];
        if (!th || !h.done) return null;
        const k = h.shots.findIndex((x) => x.status === "in");
        const shot = k >= 0 ? h.shots[k] : h.shots[h.shots.length - 1];
        const pin = pinAt(th.hole, k >= 0 ? k : h.shots.length - 1);
        const color = COURSE_THEME[th.course]?.accent ?? "#34d399";
        const pts = (shot?.path ?? []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
        const d = pts.map((p, j) => `${j ? "L" : "M"} ${p.x.toFixed(3)} ${(-p.y).toFixed(3)}`).join(" ");
        return (
          <g key={i}>
            {d && (
              <path
                d={d}
                pathLength={k >= 0 ? 1 : undefined}
                className={animate && k >= 0 ? "gd-draw" : ""}
                style={animate && k >= 0 ? { animationDelay: `${300 + i * 260}ms` } : undefined}
                fill="none"
                stroke={k >= 0 ? color : "#fb7185"}
                strokeOpacity={k >= 0 ? 0.85 : 0.35}
                strokeWidth={0.12}
                strokeDasharray={k >= 0 ? undefined : "0.3 0.3"}
                strokeLinecap="round"
              />
            )}
            <circle cx={pin.x} cy={-pin.y} r={0.42} fill={k >= 0 ? color : "none"} stroke={k >= 0 ? "#fff" : "#fb7185"} strokeWidth={0.06} />
            <text x={pin.x + 0.55} y={-pin.y - 0.45} fontSize={0.85} fill="#fff" fillOpacity={0.8} fontFamily="var(--font-geist-mono), monospace">
              {i + 1}
              {th.boss ? "♛" : ""}
            </text>
          </g>
        );
      })}
      <circle cx={0} cy={0} r={0.25} fill="#fff" />
    </svg>
  );
}

/**
 * The end of a tour (finished or retired): total against par and the stars, every
 * sinking path on a mini plane, the Bag revealed beside your Notebook, the scorecard and
 * the share text. `fresh`: the run ended in this session (fanfare, confetti, path draw).
 */
export function RunSummary({
  state: s,
  holes,
  fresh,
  onNewTour,
  onReplay,
  onNextDaily,
}: {
  state: RunState;
  holes: readonly (SummaryHole | null)[];
  fresh: boolean;
  onNewTour?: () => void;
  onReplay?: () => void;
  onNextDaily?: () => void;
}) {
  const { score, par } = runScore(s);
  const stars = starCount(s);
  const bag = bagReveal(s);
  const done = s.phase === "done";
  const [celebrate] = useState(() => fresh && done);
  const [reduced] = useState(prefersReducedMotion);
  const gold = stars >= 21;
  useEffect(() => {
    if (!celebrate) return;
    const id = setTimeout(() => sfx.fanfare(gold ? "ace" : stars >= 12 ? "under" : "par"), 250);
    return () => clearTimeout(id);
  }, [celebrate, gold, stars]);

  const used = new Set<BagKey>(holes.flatMap((h) => (h ? Object.values(h.bagUsed) : [])));
  const keys = BAG_KEYS.filter((k) => used.has(k));
  const share = tourShareText(s, holes);

  return (
    <section aria-label="Tour summary" className="gd-rise rounded-2xl border border-white/10 bg-white/[0.02] p-5 sm:p-8">
      <div className="text-center">
        <p className="font-mono text-[11px] tracking-[0.3em] text-white/45 uppercase">
          {s.daily ? `Daily Tour · ${s.seed}` : `Grand Tour · #${s.seed}`}
        </p>
        <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
          {done ? (stars >= 24 ? "A legendary tour!" : stars >= 18 ? "What a tour!" : "Tour complete") : "Run retired"}
        </h2>
        <p className="mt-2 font-mono text-lg text-white/80">
          {fmt(score, 1)} <span className="text-white/40">on par {par}</span>{" "}
          <span className={score <= par ? "text-emerald-300" : "text-rose-300"}>({relPar(score - par)})</span>
          {!s.scored && <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-xs text-white/60">played on · unscored</span>}
        </p>
        <p className="mt-3 inline-flex items-center gap-2 font-mono text-2xl text-amber-200" aria-label={`${stars} of 27 stars`}>
          <StarIcon on size={28} className={celebrate ? "gd-star-pop" : ""} />
          {stars}
          <span className="text-base text-white/40">/ 27</span>
        </p>
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="relative mx-auto w-full max-w-md">
          <MiniPlane s={s} holes={holes} animate={fresh} />
          {celebrate && !reduced && <Confetti at={{ x: 0, y: 0 }} count={gold ? 70 : 40} gold={gold} />}
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          {keys.length > 0 && bag && (
            <div>
              <h3 className="mb-2 font-mono text-xs tracking-widest text-amber-200/80 uppercase">The Bag, revealed</h3>
              <ul className="grid gap-2 sm:grid-cols-3">
                {keys.map((k, j) => {
                  const e = s.notebook[k];
                  const g = parseGuess(e?.guess);
                  const v = g === null ? null : guessVerdict(g, bag[k]);
                  return (
                    <li
                      key={k}
                      className={`rounded-xl border bg-black/30 p-3 ${fresh ? "gd-flip-in" : ""}`}
                      style={{ borderColor: `${BAG_COLORS[k]}55`, animationDelay: `${400 + j * 200}ms` }}
                    >
                      <p className="flex items-center gap-1.5 font-mono text-xs" style={{ color: BAG_COLORS[k] }}>
                        <BagIcon k={k} /> {bagLabel(k)}
                      </p>
                      <p className="mt-1 font-mono text-2xl text-white">{fmt(bag[k])}</p>
                      <p className="mt-1 font-mono text-[11px] text-white/50">
                        {e?.guess ? <>you: {e.guess} </> : "no guess "}
                        {e?.confirmed ? (
                          <span className="text-emerald-300">✓ confirmed</span>
                        ) : v === "exact" ? (
                          <span className="text-emerald-300">✓</span>
                        ) : v === "close" ? (
                          <span className="text-amber-300">≈</span>
                        ) : v === "miss" ? (
                          <span className="text-rose-300">✗</span>
                        ) : null}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div>
            <h3 className="mb-2 font-mono text-xs tracking-widest text-white/40 uppercase">Scorecard</h3>
            <table className="w-full font-mono text-xs">
              <thead className="text-white/35">
                <tr>
                  <th className="py-1 text-left font-normal">#</th>
                  <th className="py-1 text-left font-normal">Hole</th>
                  <th className="py-1 text-right font-normal">Par</th>
                  <th className="py-1 text-right font-normal">Score</th>
                  <th className="py-1 pl-3 text-left font-normal">Stars</th>
                </tr>
              </thead>
              <tbody>
                {s.holes.map((h, i) => {
                  const th = holes[i];
                  const sc = h.done ? h.score : null;
                  const theme = th ? COURSE_THEME[th.course] : undefined;
                  return (
                    <tr key={i} className={`border-t border-white/5 ${i % 3 === 0 && i ? "border-white/15" : ""}`}>
                      <td className="py-1 text-white/40">{i + 1}</td>
                      <td className="py-1 text-white/80">
                        <span className={theme?.ink}>{th?.boss ? "♛ " : ""}</span>
                        {th?.level.name ?? "?"}
                      </td>
                      <td className="py-1 text-right text-white/50">{s.pars[i]}</td>
                      <td
                        className={`py-1 text-right ${sc === null ? "text-white/25" : sc >= PICKED_UP ? "text-rose-300" : sc <= s.pars[i] ? "text-emerald-300" : "text-rose-300"}`}
                      >
                        {sc === null ? "–" : sc >= PICKED_UP ? `${sc} ✗` : sc}
                      </td>
                      <td className="py-1 pl-3">
                        <StarRow stars={h.stars} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-col items-center">
        <ShareButton text={share} />
        <div className="mt-4 flex flex-wrap justify-center gap-3">
          {onReplay && (
            <button type="button" onClick={onReplay} className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:text-white">
              Replay #{s.seed}
            </button>
          )}
          {onNewTour && (
            <button type="button" onClick={onNewTour} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400">
              New tour →
            </button>
          )}
        </div>
        {s.daily && onNextDaily && <NextCourse date={s.seed} onReady={onNextDaily} />}
      </div>
    </section>
  );
}

export default RunSummary;
