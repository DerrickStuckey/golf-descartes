"use client";

import { useEffect, useRef, useState } from "react";
import {
  appendRow, challengeHash, cleanName, dotCodeOf, dotsEmoji, MAX_NAME, numberToBeat, rowTotal,
  type Challenge, type ChallengeRow, type HoleRef,
} from "../codec";
import type { FlightShot } from "../engine/types";
import type { Point } from "../types";
import { relPar } from "./format";
import { linkTo } from "./hashRoute";
import { shotDot } from "./Share";

// Challenge links (#x=...). Every name here comes from a link, so it is only ever rendered
// as React text. Rows carry strokes and dot codes only, never swing settings (they would
// give away the hidden constants). Scores are on the honour system.

/** A finished result as a challenge row needs it (one entry per hole). */
export type Result = { strokes: number[]; dots: string[] };

/** Dot codes for a hole's swings, each against the pin it was aimed at. */
export function dotCodes(shots: readonly FlightShot[], pinOf: (k: number) => Point): string {
  return shots.map((s, k) => dotCodeOf(shotDot(s, pinOf(k)))).join("");
}

/* ---------------- Name (a per-viewer convenience) ---------------- */

const NAME_KEY = "golf-descartes-name";
function readName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}
function saveName(n: string) {
  try {
    localStorage.setItem(NAME_KEY, n);
  } catch {
    /* ignore */
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** A button that copies `text`; if the clipboard is unavailable, shows it to copy by hand. */
export function CopyButton({ text, label, primary }: { text: string | (() => string); label: string; primary?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const [shown, setShown] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const go = async () => {
    const t = typeof text === "function" ? text() : text;
    setShown(t);
    const ok = await copyText(t);
    setState(ok ? "copied" : "manual");
    if (ok) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 1600);
    }
  };
  return (
    <span className="inline-flex flex-col gap-2">
      <button
        type="button"
        onClick={go}
        className={
          primary
            ? "rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-300"
            : "rounded-lg border border-white/15 px-3 py-1.5 font-mono text-xs text-white/70 hover:text-white"
        }
      >
        <span aria-live="polite">{state === "copied" ? "Link copied!" : label}</span>
      </button>
      {state === "manual" && (
        <input
          readOnly
          autoFocus
          value={shown}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="Link to copy"
          className="w-full max-w-md rounded border border-white/15 bg-black/40 p-2 font-mono text-xs text-white"
        />
      )}
    </span>
  );
}

function NameField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 font-mono text-xs text-white/50">
      Your name
      <input
        value={value}
        onChange={(e) => onChange(e.target.value.slice(0, MAX_NAME))}
        maxLength={MAX_NAME}
        placeholder="Golfer"
        spellCheck={false}
        autoComplete="nickname"
        className="w-32 rounded border border-white/15 bg-black/40 px-2 py-1 text-sm text-white placeholder:text-white/25"
      />
    </label>
  );
}

/* ---------------- Rows ---------------- */

function Dots({ row, holes }: { row: Pick<ChallengeRow, "dots" | "strokes">; holes: number }) {
  if (holes === 1) return <span className="tracking-tight">{dotsEmoji(row.dots[0] ?? "")}</span>;
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
      {row.strokes.map((s, i) => (
        <span key={i} title={`Hole ${i + 1}: ${s} strokes`} className="whitespace-nowrap">
          <span className="text-white/35">{i + 1}</span> {row.dots[i] ? dotsEmoji(row.dots[i]) : `(${s})`}
        </span>
      ))}
    </span>
  );
}

const totalText = (n: number, par: number) => `${n} (${relPar(n - par)})`;

/** Above the hole / tour: who sent it, the number to beat, and the sender's dot row. */
export function ChallengeBanner({ challenge, par, what }: { challenge: Challenge; par: number; what: string }) {
  const sender = challenge.rows[challenge.rows.length - 1];
  const best = numberToBeat(challenge);
  const holes = challenge.ref.kind === "tour" ? 9 : 1;
  return (
    <section
      aria-label="Challenge"
      className="gd-rise mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/30 bg-amber-300/[0.06] px-4 py-3"
    >
      <div className="min-w-0">
        <p className="font-mono text-[11px] tracking-widest text-amber-200 uppercase">Challenge · {what}</p>
        <p className="mt-0.5 text-sm text-white/80">
          <span className="font-semibold text-white">{sender.name}</span> scored {totalText(rowTotal(sender), par)}
          {challenge.rows.length > 1 && <span className="text-white/50"> · {challenge.rows.length} players so far</span>}
        </p>
        <div className="mt-1 font-mono text-xs text-white/70">
          <Dots row={sender} holes={holes} />
        </div>
      </div>
      <div className="text-right">
        <p className="font-mono text-[11px] text-white/45 uppercase">Number to beat</p>
        <p className="font-mono text-3xl font-bold text-amber-200">{best}</p>
        <p className="font-mono text-[10px] text-white/35">scores are on the honour system</p>
      </div>
    </section>
  );
}

/**
 * After a finished hole / tour: with a challenge, the comparison card and "Send it back"
 * (appends your row); without one, "Challenge a friend" (a fresh link with your row).
 */
export function ChallengeCard({
  challenge,
  target,
  mine,
  par,
}: {
  challenge: Challenge | null;
  target: { ref: HoleRef; seed: number | null };
  mine: Result;
  par: number;
}) {
  const [name, setName] = useState(readName);
  const setAndSave = (v: string) => {
    setName(v);
    saveName(v);
  };
  const holes = target.ref.kind === "tour" ? 9 : 1;
  const myTotal = mine.strokes.reduce((a, v) => a + v, 0);
  const link = () => {
    const row: ChallengeRow = { name: cleanName(name), strokes: mine.strokes, dots: mine.dots };
    const c = challenge ? appendRow(challenge, row) : { ref: target.ref, seed: target.seed, rows: [{ ...row }] };
    return linkTo(challengeHash(c));
  };

  if (!challenge) {
    return (
      <section aria-label="Challenge a friend" className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
        <p className="font-mono text-xs text-white/60">
          Challenge a friend to beat <span className="text-white">{myTotal}</span> on this exact {holes === 1 ? "pin" : "tour"}.
        </p>
        <NameField value={name} onChange={setAndSave} />
        <CopyButton text={link} label="Copy challenge link" />
      </section>
    );
  }

  const best = numberToBeat(challenge);
  const verdict = myTotal < best ? "You beat it!" : myTotal === best ? "A tie." : `${myTotal - best} over the number to beat.`;
  const rows = [...challenge.rows.map((r, i) => ({ r, me: false, i })), { r: { name: cleanName(name), ...mine }, me: true, i: -1 }].sort(
    (a, b) => rowTotal(a.r) - rowTotal(b.r),
  );
  return (
    <section aria-label="Challenge result" className="gd-rise mt-4 rounded-2xl border border-amber-300/30 bg-amber-300/[0.04] p-4 sm:p-5">
      <p className="font-mono text-[11px] tracking-widest text-amber-200 uppercase">Challenge result</p>
      <p className={`mt-1 text-xl font-bold ${myTotal <= best ? "text-emerald-300" : "text-white"}`}>{verdict}</p>
      <ol className="mt-3 space-y-1 font-mono text-xs">
        {rows.map(({ r, me, i }) => (
          <li key={me ? "me" : i} className={`grid grid-cols-[1.5rem_minmax(0,8rem)_4.5rem_1fr] items-baseline gap-2 ${me ? "text-white" : "text-white/65"}`}>
            <span className="text-white/35">{rows.findIndex((x) => rowTotal(x.r) === rowTotal(r)) + 1}.</span>
            <span className="truncate">{me ? `${r.name} (you)` : r.name}</span>
            <span>{totalText(rowTotal(r), par)}</span>
            <Dots row={r} holes={holes} />
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <NameField value={name} onChange={setAndSave} />
        <CopyButton text={link} label="Send it back" primary />
      </div>
      <p className="mt-2 text-[11px] text-white/35">The link adds your row (strokes and dots only, never your swings). Scores are on the honour system.</p>
    </section>
  );
}
