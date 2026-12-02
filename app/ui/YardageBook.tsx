"use client";

import { useId, useState } from "react";
import type { Level, Settings } from "../levels";
import type { FlightShot, Point } from "../engine/types";
import { CONTACT_DIGITS, describeSettings, fmt } from "./format";
import { controlChanges } from "./feedback";

/**
 * The Yardage Book: a table of every swing on the current hole, with the change from the
 * previous swing for every control and for x and y, plus a compare mode that diffs any two
 * swings. It only ever shows the player's own controls, landings and contacts (never the
 * hidden constants), so it is safe to show before the hole is over.
 *
 * Purely presentational: no storage. Works for classic shots too (they are FlightShots
 * without path or contact).
 */

const ONE_CONTROL_TIP = "one control changed: read its effect directly";

/** Where the ball ended up: the contact point for a blocked shot, otherwise the landing. */
export function restPoint(s: FlightShot): Point {
  return s.status === "blocked" && s.contact ? s.contact.at : s.landing;
}

function finitePoint(p: Point) {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** Decimals for a shot's x and y: contacts are clues to solve with, so they get one more. */
export const restDigits = (s: FlightShot) => (s.status === "blocked" ? CONTACT_DIGITS : 2);

/** Text for the contact / outcome cell. The contact point itself is the row's x and y. */
export function contactText(s: FlightShot) {
  if (s.contact && s.status === "blocked") {
    const { kind, t } = s.contact;
    return `${kind} @ t = ${fmt(t, CONTACT_DIGITS)}`;
  }
  if (s.status === "water") return `water +${s.penalty ?? 1}`;
  if (s.status === "in") return "in the cup";
  if (s.status === "ob") return "out of bounds";
  if (s.status === "lost") return "lost (undefined)";
  return "";
}

/** A change as the control cells show it: "+0.5", "−2", or "·" for no change. */
function deltaText(d: number, digits = 2) {
  const r = Math.round(d * 10 ** digits) / 10 ** digits;
  return r === 0 ? "·" : `${r > 0 ? "+" : "−"}${fmt(Math.abs(r), digits)}`;
}

/** One cell per control: how that control changed from a to b ("+0.5", "sin→cos", or "·"). */
function controlDeltas(level: Level, a: Settings, b: Settings) {
  const changes = controlChanges(level, a, b);
  return {
    count: changes.length,
    cells: level.free.map((c) => changes.find((ch) => ch.name === c.name)?.text ?? "·"),
  };
}

function axisDeltas(a: FlightShot, b: FlightShot) {
  const pa = restPoint(a);
  const pb = restPoint(b);
  if (!finitePoint(pa) || !finitePoint(pb)) return ["—", "—"];
  return [deltaText(pb.x - pa.x), deltaText(pb.y - pa.y)];
}

function controlValue(level: Level, s: Settings, i: number) {
  const c = level.free[i];
  return c.kind === "fn" ? s.fns[c.name] : fmt(s.values[c.name]);
}

const TH = "px-1.5 py-1 text-left font-normal";
const TD = "px-1.5 py-1 whitespace-nowrap";

export function YardageBook({
  level,
  shots,
  defaultOpen,
  onPick,
  disabled,
}: {
  level: Level;
  shots: FlightShot[];
  /** Expanded on first render? Defaults to collapsed on classic holes, expanded on flight holes. */
  defaultOpen?: boolean;
  /** Optional: clicking a row (outside compare mode) restores that swing's settings. */
  onPick?: (s: Settings) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? !!level.flight);
  const [compare, setCompare] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const bodyId = useId();

  // Drop stale picks if the shot list shrank (new hole, reset).
  const sel = picked.filter((i) => i < shots.length);
  const toggle = (i: number) =>
    setPicked((p) => {
      const cur = p.filter((j) => j < shots.length);
      if (cur.includes(i)) return cur.filter((j) => j !== i);
      return [...cur, i].slice(-2);
    });

  const pair = sel.length === 2 ? ([...sel].sort((a, b) => a - b) as [number, number]) : null;
  const pairDelta = pair ? controlDeltas(level, shots[pair[0]].settings, shots[pair[1]].settings) : null;
  const pairAxes = pair ? axisDeltas(shots[pair[0]], shots[pair[1]]) : null;
  const pairSingle = pairDelta?.count === 1;

  const names = level.free.map((c) => c.name);
  const cols = 2 + names.length + 2 + names.length + 2 + 1;

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((o) => !o)}
          className="font-mono text-xs tracking-widest text-white/40 uppercase hover:text-white/70"
        >
          {open ? "▾" : "▸"} Yardage book{shots.length > 0 && ` (${shots.length})`}
        </button>
        {open && shots.length > 1 && (
          <button
            type="button"
            aria-pressed={compare}
            onClick={() => {
              setCompare((c) => !c);
              setPicked([]);
            }}
            className={`rounded px-2 py-0.5 font-mono text-[11px] ${
              compare ? "bg-sky-400/20 text-sky-200" : "text-white/40 hover:text-white/70"
            }`}
          >
            compare
          </button>
        )}
      </div>

      {open && (
        <div id={bodyId} className="mt-2">
          {shots.length === 0 ? (
            <p className="font-mono text-xs text-white/30">No swings yet.</p>
          ) : (
            <div className="max-h-72 overflow-auto">
              <table className="w-full font-mono text-[11px] text-white/60 tabular-nums">
                <caption className="sr-only">
                  Every swing on this hole, with the change from the previous swing
                </caption>
                <thead className="text-white/35">
                  <tr>
                    <th className={TH}>{compare ? <span className="sr-only">Compare</span> : null}</th>
                    <th className={TH}>#</th>
                    {names.map((n) => (
                      <th key={n} className={TH}>
                        {n}
                      </th>
                    ))}
                    <th className={TH}>x</th>
                    <th className={TH}>y</th>
                    {names.map((n) => (
                      <th key={`d${n}`} className={TH}>
                        Δ{n}
                      </th>
                    ))}
                    <th className={TH}>Δx</th>
                    <th className={TH}>Δy</th>
                    <th className={TH}>result</th>
                  </tr>
                </thead>
                <tbody>
                  {shots.map((s, i) => {
                    const rest = restPoint(s);
                    const ok = finitePoint(rest);
                    const d = i > 0 ? controlDeltas(level, shots[i - 1].settings, s.settings) : null;
                    const axes = i > 0 ? axisDeltas(shots[i - 1], s) : null;
                    const single = d?.count === 1;
                    const isPicked = sel.includes(i);
                    const label = `Stroke ${i + 1}: ${describeSettings(level, s.settings)}`;
                    const act = () => (compare ? toggle(i) : onPick?.(s.settings));
                    return (
                      <tr
                        key={i}
                        title={single ? ONE_CONTROL_TIP : undefined}
                        className={`border-t border-white/5 ${
                          isPicked ? "bg-sky-400/10" : single ? "bg-amber-300/[0.04]" : ""
                        }`}
                      >
                        <td className={TD}>
                          {compare && (
                            <input
                              type="checkbox"
                              checked={isPicked}
                              onChange={() => toggle(i)}
                              aria-label={`Compare stroke ${i + 1}`}
                              className="accent-sky-400"
                            />
                          )}
                        </td>
                        <td className={TD}>
                          <button
                            type="button"
                            disabled={!compare && (!onPick || disabled)}
                            onClick={act}
                            aria-label={compare ? `${label}. Toggle compare` : `${label}. Restore these settings`}
                            className="text-white/70 hover:text-white disabled:hover:text-white/70"
                          >
                            {i + 1}
                          </button>
                        </td>
                        {names.map((n, k) => (
                          <td key={n} className={TD}>
                            {controlValue(level, s.settings, k)}
                          </td>
                        ))}
                        <td className={TD}>{ok ? fmt(rest.x, restDigits(s)) : "—"}</td>
                        <td className={TD}>{ok ? fmt(rest.y, restDigits(s)) : "—"}</td>
                        {names.map((n, k) => (
                          <td
                            key={`d${n}`}
                            className={`${TD} ${d && d.cells[k] !== "·" ? (single ? "text-amber-200" : "text-white/80") : "text-white/25"}`}
                          >
                            {d ? d.cells[k] : ""}
                          </td>
                        ))}
                        <td className={`${TD} text-white/50`}>{axes ? axes[0] : ""}</td>
                        <td className={`${TD} text-white/50`}>{axes ? axes[1] : ""}</td>
                        <td className={`${TD} ${s.status === "water" ? "text-sky-300/80" : s.status === "blocked" ? "text-amber-200/80" : s.status === "in" ? "text-emerald-300/80" : "text-white/40"}`}>
                          {contactText(s)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {compare && (
                  <tfoot>
                    <tr className={`border-t border-white/15 ${pairSingle ? "bg-amber-300/10" : ""}`}>
                      {pair && pairDelta && pairAxes ? (
                        <>
                          <td className={TD} colSpan={2 + names.length + 2}>
                            {pair[1] + 1} − {pair[0] + 1}
                            {pairSingle && <span className="ml-2 text-amber-200">{ONE_CONTROL_TIP}</span>}
                          </td>
                          {pairDelta.cells.map((c, k) => (
                            <td key={k} className={`${TD} ${c !== "·" ? "text-white/90" : "text-white/25"}`}>
                              {c}
                            </td>
                          ))}
                          <td className={`${TD} text-white/90`}>{pairAxes[0]}</td>
                          <td className={`${TD} text-white/90`}>{pairAxes[1]}</td>
                          <td className={TD} />
                        </>
                      ) : (
                        <td className={`${TD} text-white/35`} colSpan={cols}>
                          Tick two swings to see their difference.
                        </td>
                      )}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default YardageBook;
