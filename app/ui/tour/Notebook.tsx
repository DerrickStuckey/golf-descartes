"use client";

import { BAG_COLORS, bagLabel, type Bag, type BagKey } from "../../run/bag";
import { GUESS_MAX, type Notebook as RunNotebook } from "../../run/run";
import { guessVerdict, parseGuess } from "../../engine/guess";
import { fmt } from "../format";

/**
 * The Notebook: one line per Bag constant the tour uses, with a guess box. It writes the
 * same run state as the GuessBox under the formula (both go through setGuess with the
 * bag label), so the ghost path and the formula box always agree.
 *
 * - `notebook`: the live entries (guess text);
 * - `confirmed`: which entries to SHOW as confirmed. TourScreen passes the frozen view
 *   while a ball is in the air, so a confirmation never shows before the landing (an entry
 *   the live state already locked renders read-only meanwhile).
 * - `reveal`: the Bag's true values, only once the run is over.
 */
export function Notebook({
  keys,
  notebook,
  confirmed,
  current,
  holesOf,
  reveal,
  onGuess,
}: {
  keys: readonly BagKey[];
  notebook: RunNotebook;
  confirmed: Partial<Record<BagKey, boolean>>;
  /** Bag keys the hole in play uses. */
  current: readonly BagKey[];
  /** 1-based hole numbers that use each key. */
  holesOf: Partial<Record<BagKey, number[]>>;
  reveal: Bag | null;
  onGuess?: (key: BagKey, value: string) => void;
}) {
  if (keys.length === 0) return null;
  return (
    <section aria-label="Notebook" className="rounded-2xl border border-white/10 bg-[#14110a]/60 p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-mono text-xs tracking-widest text-amber-200/80 uppercase">✎ Notebook · the Bag</h3>
        <p className="text-[11px] text-white/40">
          {reveal ? "The tour is over: here is what was in the Bag." : "Same values all tour. Confirmed when a hole that uses one ends and your guess is exact."}
        </p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-3">
        {keys.map((k) => {
          const label = bagLabel(k);
          const color = BAG_COLORS[k];
          const entry = notebook[k];
          const raw = entry?.guess ?? "";
          const isConfirmed = !!confirmed[k];
          const parsed = parseGuess(raw);
          const onHole = current.includes(k);
          const truth = reveal?.[k];
          const verdict = truth !== undefined && parsed !== null ? guessVerdict(parsed, truth) : null;
          return (
            <li
              key={k}
              className={`rounded-xl border p-3 transition-colors ${onHole && !reveal ? "bg-white/[0.04]" : "border-white/10"}`}
              style={onHole && !reveal ? { borderColor: `${color}66` } : undefined}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded px-1.5 font-mono text-sm font-semibold" style={{ color, backgroundColor: `${color}22` }}>
                  {label}
                </span>
                {isConfirmed ? (
                  <span className="gd-pop-in rounded-full border border-emerald-300/40 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                    ✓ confirmed
                  </span>
                ) : onHole && !reveal ? (
                  <span className="font-mono text-[10px]" style={{ color }}>
                    on this hole
                  </span>
                ) : null}
              </div>
              <div className="mt-2 flex items-center gap-2">
                {isConfirmed || reveal || !onGuess ? (
                  <span className="font-mono text-sm italic" style={{ color: isConfirmed ? color : "rgba(255,255,255,0.6)" }}>
                    {raw ? `✎ ${raw}` : "no guess"}
                  </span>
                ) : (
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={GUESS_MAX}
                    value={raw}
                    // Already locked by the swing in the air (shown once it lands): don't look editable.
                    readOnly={!!entry?.confirmed}
                    onChange={(e) => onGuess(k, e.target.value)}
                    placeholder="your guess"
                    aria-label={`Notebook guess for ${label}`}
                    className="w-full rounded border border-white/10 bg-black/40 px-2 py-1 font-mono text-sm text-white placeholder:text-white/25"
                  />
                )}
              </div>
              <p className="mt-1.5 min-h-4 font-mono text-[10px] text-white/40">
                {truth !== undefined ? (
                  <>
                    <span className="text-white/70">
                      {label} = {fmt(truth)}
                    </span>
                    {verdict === "exact" ? (
                      <span className="ml-2 text-emerald-300">✓ called it</span>
                    ) : verdict === "close" ? (
                      <span className="ml-2 text-amber-300">≈ close</span>
                    ) : verdict === "miss" ? (
                      <span className="ml-2 text-rose-300">✗</span>
                    ) : null}
                  </>
                ) : raw && parsed === null ? (
                  <span className="text-rose-300/80">can’t read that (try 1.5, 3/4 or π/2)</span>
                ) : raw && !isConfirmed ? (
                  <>reads as {fmt(parsed ?? NaN, 4)}</>
                ) : null}
                {truth === undefined && holesOf[k]?.length ? (
                  <span className={raw ? "ml-2" : ""}>
                    {holesOf[k]!.length === 1 ? "hole" : "holes"} {holesOf[k]!.join(", ")}
                  </span>
                ) : null}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default Notebook;
