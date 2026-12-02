"use client";

import { useEffect, useRef } from "react";
import { BAG_COLORS, bagLabel, levelBag, type BagKey } from "../../run/bag";
import { COURSES } from "../../run/tour";
import type { Level } from "../../levels";
import { isBoss } from "../../holes/bosses";
import { BagIcon, COURSE_THEME } from "./TourMap";

/** A course's slots, as much as the card needs (a TourSlot satisfies this). */
export type CardSlot = { i: number; level: Level; boss: boolean; role: string };

/**
 * The one-screen intro before holes 1, 4 and 7: the course, its lesson line, its three
 * holes (the boss crowned) and which Bag constants it puts in play. "Tee off" is focused,
 * so Enter or Space starts the first hole.
 */
export function CourseCard({ course, slots, onStart }: { course: number; slots: readonly CardSlot[]; onStart: () => void }) {
  const c = COURSES[course] ?? COURSES[0];
  const th = COURSE_THEME[c.name] ?? COURSE_THEME["Cartesian Links"];
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    btn.current?.focus({ preventScroll: true });
  }, []);
  const keys = [...new Set(slots.flatMap((s) => Object.values(levelBag(s.level))))] as BagKey[];
  const first = slots[0]?.i ?? course * 3;

  return (
    <section
      aria-label={`${c.name}: course ${course + 1} of 3`}
      className="gd-rise relative overflow-hidden rounded-2xl border p-6 sm:p-10"
      style={{ borderColor: `${th.accent}44`, background: `radial-gradient(120% 90% at 50% 0%, ${th.fill}cc, #0a0a0a 70%)` }}
    >
      <p className="font-mono text-[11px] tracking-[0.3em] text-white/45 uppercase">
        Course {course + 1} of 3 · holes {first + 1}–{first + 3}
      </p>
      <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-5xl" style={{ color: th.accent }}>
        {c.name}
      </h2>
      <p className="mt-4 max-w-2xl text-lg text-white/80 sm:text-xl">
        <span className="text-white/30">“</span>
        {c.lesson}
        <span className="text-white/30">”</span>
      </p>

      <ol className="mt-8 grid gap-3 sm:grid-cols-3">
        {slots.map((s, j) => {
          const boss = isBoss(s.level) ? s.level.boss : null;
          return (
            <li
              key={s.i}
              className="gd-rise rounded-xl border border-white/10 bg-black/30 p-4"
              style={{ animationDelay: `${150 + j * 120}ms`, ...(boss ? { borderColor: "#fbbf2455" } : {}) }}
            >
              <div className="flex items-baseline justify-between gap-2 font-mono text-xs text-white/45">
                <span>Hole {s.i + 1}</span>
                <span>par {s.level.par}</span>
              </div>
              <p className="mt-1 font-semibold text-white">
                {boss && (
                  <span className="mr-1.5 text-amber-300" aria-label="Boss hole">
                    ♛
                  </span>
                )}
                {s.level.name}
              </p>
              <p className="mt-1 text-xs text-white/50">
                {boss ? boss.blurb : s.role === "intro" ? "Warm-up: learn the shape." : "The twist: same idea, new turn."}
              </p>
              {boss?.signature && (
                <p className="mt-2 w-fit rounded-full bg-amber-400 px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest text-black uppercase">
                  Signature hole
                </p>
              )}
            </li>
          );
        })}
      </ol>

      {keys.length > 0 && (
        <p className="mt-6 flex flex-wrap items-center gap-2 text-sm text-white/60">
          In play from the Bag:
          {keys.map((k) => (
            <span key={k} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs" style={{ borderColor: `${BAG_COLORS[k]}55`, color: BAG_COLORS[k] }}>
              <BagIcon k={k} />
              {bagLabel(k)}
            </span>
          ))}
          <span className="text-xs text-white/40">(the same value every time it appears)</span>
        </p>
      )}

      <button
        ref={btn}
        type="button"
        onClick={onStart}
        className="mt-8 rounded-xl px-6 py-3 font-semibold text-black transition hover:brightness-110 active:scale-95 motion-reduce:active:scale-100"
        style={{ backgroundColor: th.accent }}
      >
        Tee off on hole {first + 1} →
      </button>
    </section>
  );
}

export default CourseCard;
