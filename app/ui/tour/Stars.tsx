"use client";

import { useEffect, useState } from "react";
import type { Stars as StarTriple } from "../../run/run";
import * as sfx from "../../sfx";

/** What each of a hole's three stars is for, in order. */
export const STAR_NAMES = ["Sunk it", "Par or better", "Detective"] as const;
export const STAR_HINTS = [
  "Holed out (not picked up).",
  "Holed in par strokes or fewer.",
  "Called every ? on the hole exactly, with every Bag constant it uses confirmed in your Notebook.",
] as const;

/** Delay between consecutive stars popping in. */
export const STAR_STAGGER_MS = 260;

const STAR_PATH = "M12 2.2l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z";

/** One star glyph: gold when earned, a faint outline when not. */
export function StarIcon({
  on,
  size = 16,
  className = "",
  style,
}: {
  on: boolean;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={className} style={style}>
      <path
        d={STAR_PATH}
        fill={on ? "#fbbf24" : "none"}
        stroke={on ? "#fde68a" : "rgba(255,255,255,0.25)"}
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * A hole's three stars. With `pop`, earned stars pop in one after another (after `delay`
 * ms) with a rising starPing each; mount it only once the result may be shown (the
 * frozen-scoreboard rule: nothing before the ball lands). Under reduced motion the CSS
 * swaps the pop for a fade; the chime still plays.
 */
export function StarRow({
  stars,
  size = "sm",
  pop = false,
  delay = 0,
}: {
  stars: StarTriple | null;
  size?: "sm" | "md" | "lg";
  pop?: boolean;
  delay?: number;
}) {
  // Fixed at mount: a later re-render never replays the chimes.
  const [chime] = useState(() => (pop && stars ? { stars, delay } : null));
  useEffect(() => {
    if (!chime) return;
    const ids: ReturnType<typeof setTimeout>[] = [];
    let n = 0;
    chime.stars.forEach((on, k) => {
      if (!on) return;
      const nth = ++n;
      ids.push(setTimeout(() => sfx.starPing(nth), chime.delay + k * STAR_STAGGER_MS + 120));
    });
    return () => ids.forEach(clearTimeout);
  }, [chime]);

  const px = size === "lg" ? 34 : size === "md" ? 20 : 12;
  const earned = stars?.filter(Boolean).length ?? 0;
  if (size === "lg") {
    return (
      <ul className="flex justify-center gap-4" aria-label={`${earned} of 3 stars`}>
        {STAR_NAMES.map((name, k) => {
          const on = !!stars?.[k];
          return (
            <li key={name} className="flex w-20 flex-col items-center gap-1" title={STAR_HINTS[k]}>
              <StarIcon
                on={on}
                size={px}
                className={pop ? "gd-star-pop" : ""}
                style={pop ? { animationDelay: `${delay + k * STAR_STAGGER_MS}ms` } : undefined}
              />
              <span className={`font-mono text-[10px] leading-tight ${on ? "text-amber-200" : "text-white/35"}`}>{name}</span>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={stars ? `${earned} of 3 stars` : "not played yet"}>
      {[0, 1, 2].map((k) => (
        <StarIcon
          key={k}
          on={!!stars?.[k]}
          size={px}
          className={pop ? "gd-star-pop" : ""}
          style={pop ? { animationDelay: `${delay + k * STAR_STAGGER_MS}ms` } : undefined}
        />
      ))}
    </span>
  );
}

export default StarRow;
