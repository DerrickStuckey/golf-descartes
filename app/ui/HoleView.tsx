"use client";

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { type Hole } from "../levels";
import * as sfx from "../sfx";
import { MAX_SHOTS } from "../types";
import { Confetti } from "./Confetti";
import { SliderControl } from "./Controls";
import { firstMarks, FormulaLine, MarkOwners } from "./Formula";
import { Plane } from "./Plane";
import { DELTA_EPS, SwingDelta } from "./feedback";
import { CONTACT_DIGITS, fmt, scoreName, describeSettings } from "./format";
import { GuessContext } from "./guess";
import { useHole, type UseHoleOpts } from "./useHole";
import { YardageBook } from "./YardageBook";

/**
 * One hole: the plane, the formulas, the controls, the swing list and the finish overlay.
 * Mount it with a `key` per hole: all per-hole state lives in useHole and starts fresh.
 */
export function HoleView({
  hole,
  title,
  best,
  newBest,
  roundNote,
  nextLabel = "Next hole →",
  hideDetective = false,
  ...opts
}: UseHoleOpts & {
  hole: Hole;
  /** Card heading, e.g. "Hole 3: Parabola". */
  title: string;
  /** Stored best for this hole (frozen by the shell while a ball is in the air). */
  best?: number;
  /** This hole's score just beat a stored best. */
  newBest?: boolean;
  /** Shown at the bottom of the finish overlay (e.g. "Round complete …"). */
  roundNote?: ReactNode;
  /** Text of the finish overlay's next button. */
  nextLabel?: string;
  /** Hide the overlay's own Detective badge (the Tour awards its own detective star). */
  hideDetective?: boolean;
}) {
  const H = useHole(hole, opts);
  const { level, target, settings, shots, flight, hold, setHold, strokes, holed, finished, busy, exploring, locked } = H;
  const { sweep, curve, shown, ghost, ghostMiss, ghostBlocked, calls, detective, ace, lastShot, listShots, hc } = H;
  const { onNext, onNewPin } = opts;
  const isFlight = !!H.flightHole;
  const markOwners = useMemo(() => firstMarks([...shown.defs.map((d) => d.expr), shown.x, shown.y]), [shown]);

  // When a hole ends, bring the finish overlay into view: on a phone the Swing button sits
  // below the plane, so the overlay (score, stars, next) would otherwise pop up off screen.
  const planeBox = useRef<HTMLDivElement>(null);
  const { replay, reducedMotion } = H;
  useEffect(() => {
    if (!finished || replay) return;
    const el = planeBox.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.top > window.innerHeight * 0.5) el.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
  }, [finished, replay, reducedMotion]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      {/* left: plane */}
      <div ref={planeBox} className={`relative self-start scroll-mt-4 ${finished && ace && !H.replay ? "gd-shake" : ""}`}>
        <Plane
          level={level}
          hole={target}
          shots={shots}
          flight={flight}
          onFlightDone={H.onFlightDone}
          onLand={H.onLand}
          onCup={sfx.cup}
          curve={curve}
          feedback={H.feedback}
          ghost={ghost}
          hazards={H.hazards}
          paths={H.paths}
          flightPath={H.flightPath}
          contact={H.contact}
          ghostPath={isFlight ? H.ghostPath : undefined}
          mirrorAt={H.mirrorAt}
          nextPin={H.nextPin}
        />
        {finished && !exploring && (
          <div className="gd-fade-in absolute inset-0 flex items-center justify-center rounded-2xl bg-black/55 backdrop-blur-[2px]">
            <div className="gd-pop-in mx-4 max-h-full overflow-y-auto rounded-2xl border border-white/10 bg-[#111] p-6 text-center shadow-xl">
              {holed ? (
                <>
                  {newBest && (
                    <p className="mx-auto mb-2 w-fit rounded-full bg-amber-400 px-3 py-0.5 font-mono text-[11px] font-bold tracking-widest text-black uppercase">
                      New best!
                    </p>
                  )}
                  <p
                    className={`text-2xl font-bold ${
                      ace || strokes - level.par <= -3
                        ? "text-amber-300"
                        : strokes < level.par
                          ? "text-emerald-300"
                          : strokes === level.par
                            ? "text-white"
                            : "text-rose-300"
                    }`}
                  >
                    {scoreName(strokes, level.par)}
                  </p>
                  <p className="mt-1 font-mono text-sm text-white/60">
                    {fmt(strokes, 1)} {strokes === 1 ? "stroke" : "strokes"} · par {level.par}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-2xl font-bold text-white">Picked up</p>
                  <p className="mt-1 font-mono text-sm text-white/60">
                    {shots.length >= MAX_SHOTS ? "Out of swings." : "You picked up."} Scored {MAX_SHOTS + 2}.
                  </p>
                </>
              )}
              {calls.length > 0 && (
                <ul className="mt-3 space-y-0.5 font-mono text-sm text-amber-200 [perspective:400px]">
                  {calls.map((c, i) => (
                    <li key={c.label} className="gd-flip-in" style={{ animationDelay: `${200 + i * 150}ms` }}>
                      {c.label} = {fmt(c.value)}
                      {c.verdict === "exact" && <span className="ml-2 text-emerald-300">✓ called it</span>}
                      {c.verdict === "close" && <span className="ml-2 text-amber-300/80">≈ you guessed {c.raw}</span>}
                      {c.verdict === "miss" && <span className="ml-2 text-rose-300">✗ you guessed {c.raw}</span>}
                    </li>
                  ))}
                </ul>
              )}
              {detective && !hideDetective && (
                <p
                  className="gd-flip-in mx-auto mt-2 w-fit rounded-full border border-emerald-300/40 px-3 py-0.5 font-mono text-[11px] text-emerald-300"
                  style={{ animationDelay: `${200 + calls.length * 150}ms` }}
                >
                  Detective: called every {calls.length > 1 ? "?" : "constant"}
                </p>
              )}
              <div className="mt-4 flex flex-wrap justify-center gap-3">
                {holed && !opts.noExplore && (
                  <button
                    type="button"
                    onClick={() => setHold(level.free[0].name)}
                    className="rounded-lg border border-amber-300/40 px-4 py-2 text-sm text-amber-200 hover:border-amber-300/70 hover:text-amber-100"
                  >
                    Explore curves
                  </button>
                )}
                {onNewPin && (
                  <button
                    type="button"
                    onClick={onNewPin}
                    className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/70 hover:text-white"
                  >
                    New pin
                  </button>
                )}
                {onNext && (
                  <button
                    type="button"
                    onClick={onNext}
                    className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400"
                  >
                    {nextLabel}
                  </button>
                )}
              </div>
              {roundNote && <div className="mt-4 font-mono text-sm text-white/70">{roundNote}</div>}
            </div>
          </div>
        )}
        {finished && H.confettiCount > 0 && !H.reducedMotion && !H.replay && (
          <Confetti key={`${target.x},${target.y},${strokes}`} at={target} count={H.confettiCount} gold={ace} />
        )}
      </div>

      {/* right: controls */}
      <div className="flex min-w-0 flex-col gap-5">
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 className="font-mono text-sm tracking-widest text-emerald-300/90 uppercase">{title}</h2>
            <span className="font-mono text-xs text-white/40">
              par {level.par}
              {best !== undefined && ` · best ${fmt(best, 1)}`}
            </span>
          </div>
          {isFlight && level.lesson && <p className="-mt-2 mb-3 text-xs text-white/45">{level.lesson}</p>}
          {H.pinRule && (
            <p className="-mt-1 mb-3 font-mono text-[11px] text-amber-200/80">
              {H.pinRule} Pin {H.pinIndex + 1}/{H.pins?.length ?? 0}; the faint flag shows the next one.
            </p>
          )}
          <GuessContext.Provider value={H.guessCtx}>
            <MarkOwners.Provider value={markOwners}>
            <div className="space-y-3">
              {shown.defs.map((d) => (
                <FormulaLine key={d.name} label={d.name} e={d.expr} />
              ))}
              {/* x and y sit side by side on narrow screens when they fit; always stacked on desktop. */}
              <div className="flex flex-wrap gap-x-8 gap-y-3 lg:flex-col">
                <FormulaLine label={isFlight ? "x(t)" : "x"} e={shown.x} />
                <FormulaLine label={isFlight ? "y(t)" : "y"} e={shown.y} />
              </div>
            </div>
            </MarkOwners.Provider>
          </GuessContext.Provider>
          {isFlight && (
            <p className="mt-3 text-[11px] text-white/40">
              The ball flies from the tee as <i>t</i> runs from 0 to 1 and lands at <i>t</i> = 1. A tree or wall stops it
              on its own curve (a point you can use); water costs a penalty stroke.
            </p>
          )}
          {!finished && H.hole.hidden.length > 0 && (
            <p className="mt-3 text-[11px] text-white/40" aria-live="polite">
              {!ghost ? (
                <>
                  Guess every <span className="text-amber-300">?</span> (decimals, fractions or π) and a dashed amber{" "}
                  {isFlight ? "route" : "ring"} shows where your theory says this swing {isFlight ? "flies" : "lands"}.
                </>
              ) : ghostBlocked ? (
                <>
                  Your model says a {ghostBlocked.hazard.kind} stops this at <i>t</i> = {fmt(ghostBlocked.t, 2)}. Swing to
                  test it.
                </>
              ) : ghostMiss !== null && ghostMiss <= level.radius ? (
                <>Your model says this swing drops in. Swing to test it.</>
              ) : (
                <>
                  Your model says this misses by {fmt(ghostMiss ?? 0, 1)}. Swing to test it.
                </>
              )}
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
          <div className="space-y-4">
            {level.free.map((c, ci) => (
              <div
                key={c.name}
                onFocusCapture={() => H.setActiveControl(ci)}
                onPointerDownCapture={() => H.setActiveControl(ci)}
                className={`-ml-3 border-l-2 pl-2.5 transition-colors ${
                  H.activeControl === ci && !locked ? "border-emerald-400/50" : "border-transparent"
                }`}
              >
              {c.kind === "fn" ? (
                <div className="flex items-center gap-3" role="radiogroup" aria-label={`Choose ${c.name}`}>
                  <span className="w-5 font-mono text-lg italic text-rose-300">{c.name}</span>
                  <div className="flex flex-1 flex-wrap gap-2">
                    {c.options.map((o) => {
                      const on = settings.fns[c.name] === o;
                      return (
                        <button
                          key={o}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          disabled={locked}
                          onClick={() => H.setSettings((s) => ({ ...s, fns: { ...s.fns, [c.name]: o } }))}
                          className={`rounded-lg border px-3 py-1 font-mono text-sm transition-colors disabled:opacity-50 ${
                            on
                              ? "border-rose-300/60 bg-rose-300/15 text-white"
                              : "border-white/10 text-white/50 hover:border-white/25 hover:text-white"
                          }`}
                        >
                          {o}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <SliderControl
                  s={c}
                  value={settings.values[c.name]}
                  disabled={locked}
                  onChange={(n) => H.setSettings((s) => ({ ...s, values: { ...s.values, [c.name]: n } }))}
                  onStep={(k) => H.stepControl(ci, k)}
                />
              )}
              </div>
            ))}
          </div>
          {exploring && sweep && hold ? (
            <div className="mt-5 space-y-3">
              <div className="flex flex-wrap items-center gap-2 font-mono text-sm text-white/60">
                Hold fixed:
                {level.free.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    aria-pressed={hold === c.name}
                    onClick={() => setHold(c.name)}
                    className={`rounded-lg border px-3 py-1 italic transition-colors ${
                      hold === c.name
                        ? "border-amber-300/60 bg-amber-300/15 text-white"
                        : "border-white/10 text-white/50 hover:border-white/25 hover:text-white"
                    }`}
                  >
                    {c.name}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setHold(null)}
                  className="ml-auto rounded-lg border border-white/15 px-3 py-1 text-white/60 hover:text-white"
                >
                  Done
                </button>
              </div>
              <p className="font-mono text-xs text-white/50">
                The <span className="text-amber-300">curve</span> is every landing{isFlight ? " (t = 1)" : ""} as{" "}
                <i>{sweep.name}</i> {sweep.kind === "fn" ? "takes each option" : "sweeps its whole range"} with <i>{hold}</i> held
                where it is. Move <i>{hold}</i> to move the curve; move <i>{sweep.name}</i> to slide along it.
                {curve?.current
                  ? ` Now: (${fmt(curve.current.x)}, ${fmt(curve.current.y)}).`
                  : " Now: undefined."}
              </p>
            </div>
          ) : (
          <div className="mt-5 flex items-center justify-between gap-4">
            <div className="font-mono text-sm text-white/60">
              Strokes <span className="text-white">{fmt(strokes, 1)}</span>
              <span className="text-white/35"> · swing {Math.min(shots.length + 1, MAX_SHOTS)}/{MAX_SHOTS}</span>
            </div>
            <button
              type="button"
              onClick={H.swing}
              disabled={busy}
              className="rounded-xl bg-emerald-500 px-6 py-2.5 font-semibold text-black transition hover:bg-emerald-400 active:scale-95 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Swing
            </button>
          </div>
          )}
          <p className="mt-3 hidden font-mono text-[11px] text-white/30 sm:block">
            {exploring
              ? "←/→ nudge (Shift ×10) · 1/2 pick control · Esc done"
              : finished
                ? [onNext && `N ${nextLabel.replace(/\s*→\s*$/, "").toLowerCase()}`, onNewPin && "R new pin", holed && !opts.noExplore && "E explore"].filter(Boolean).join(" · ")
                : "Space swing · ←/→ or [ ] nudge (Shift ×10) · 1/2 pick control · Z last swing"}
          </p>
          {lastShot && !holed && hc && (
            <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-xs text-white/50" aria-live="polite">
              <span className="font-semibold" style={{ color: hc.color }}>
                {hc.text}
              </span>
              <span>
                {lastShot.status === "lost"
                  ? "Undefined at those settings: the ball vanished."
                  : lastShot.status === "blocked" && lastShot.contact
                    ? `Hit a ${lastShot.contact.kind} at (${fmt(lastShot.contact.at.x, CONTACT_DIGITS)}, ${fmt(lastShot.contact.at.y, CONTACT_DIGITS)}), t = ${fmt(lastShot.contact.t, CONTACT_DIGITS)}: a point on this swing's curve.`
                    : lastShot.status === "water"
                      ? `Splashed down at (${fmt(lastShot.landing.x)}, ${fmt(lastShot.landing.y)}), ${fmt(hc.dist ?? NaN)} from the pin. +1 penalty stroke.`
                      : `Landed at (${fmt(lastShot.landing.x)}, ${fmt(lastShot.landing.y)})${
                          lastShot.status === "ob" ? ", out of bounds" : ""
                        }, ${fmt(hc.dist ?? NaN)} from the pin.`}
              </span>
              {hc.delta !== null &&
                (Math.abs(hc.delta) < DELTA_EPS ? (
                  <span className="rounded bg-white/5 px-1.5 py-0.5 text-white/45">same distance</span>
                ) : hc.delta < 0 ? (
                  <span className="rounded bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300">↓ {fmt(-hc.delta, 1)} closer</span>
                ) : (
                  <span className="rounded bg-rose-400/10 px-1.5 py-0.5 text-rose-300">↑ {fmt(hc.delta, 1)} farther</span>
                ))}
            </div>
          )}
        </div>

        {!isFlight && listShots.length > 0 && (
          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
            <h3 className="mb-2 font-mono text-xs tracking-widest text-white/40 uppercase">Swings</h3>
            <ul className="max-h-56 space-y-1 overflow-y-auto font-mono text-xs">
              {listShots.map((s, i) => (
                <li key={i}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => H.restore(s.settings)}
                    title="Restore these settings"
                    className="w-full text-left text-white/60 hover:text-white disabled:hover:text-white/60"
                  >
                    {i + 1}. {describeSettings(level, s.settings)}
                    <span className="text-white/35">
                      {" → "}
                      {s.status === "lost" ? "undefined" : `(${fmt(s.landing.x, 1)}, ${fmt(s.landing.y, 1)})`}
                    </span>
                    {i > 0 && <SwingDelta level={level} prev={listShots[i - 1]} cur={s} />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {listShots.length > 0 && (
          <YardageBook level={level} shots={listShots} defaultOpen={isFlight} onPick={H.restore} disabled={busy} />
        )}
      </div>
    </div>
  );
}

export default HoleView;
