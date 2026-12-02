"use client";

import { useEffect, useRef, useState } from "react";
import { LEVELS, type Level } from "../levels";
import type { FlightShot } from "../engine/types";
import { localDate } from "../store";
import { type Point, PICKED_UP } from "../types";
import { relPar } from "./format";

export function scoreEmoji(score: number, par: number) {
  if (score >= PICKED_UP) return "❌";
  const d = score - par;
  return score === 1 || d <= -2 ? "🦅" : d === -1 ? "🐦" : d === 0 ? "⛳" : d === 1 ? "🟨" : "🟥";
}

export function shotDot(s: FlightShot, target: Point) {
  if (s.status === "in") return "⛳";
  if (s.status === "blocked") return "🌳";
  if (s.status === "water") return "💧";
  if (s.status === "lost" || s.status === "ob") return "⚫";
  const d = Math.hypot(s.landing.x - target.x, s.landing.y - target.y);
  return d < 1 ? "🟢" : d < 3 ? "🟡" : d < 6 ? "🟠" : "🔴";
}

/** Spoiler-free result: scores and how close each swing came, never constants or coordinates. */
export function shareText(
  label: string,
  card: (number | null)[],
  history: ({ shots: FlightShot[]; target: Point; detective?: boolean } | null)[],
  levels: Level[] = LEVELS,
) {
  const total = card.reduce<number>((a, v) => a + (v ?? 0), 0);
  const par = card.reduce<number>((a, v, i) => a + (v === null ? 0 : levels[i].par), 0);
  const lines = [`Golf DesCartes ${label} ${relPar(total - par)} (${total}/${par})`];
  card.forEach((sc, i) => {
    if (sc === null) return;
    const h = history[i];
    const dots = h ? h.shots.map((s) => shotDot(s, h.target)).join("") : "";
    lines.push(`${i + 1} ${scoreEmoji(sc, levels[i].par)} ${dots}${h?.detective ? " 🔍" : ""}`.trimEnd());
  });
  return lines.join("\n");
}

export function msToMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** `date`: the course the player is on. Once the local date differs, a new course is ready. */
export function NextCourse({ date, onReady }: { date: string; onReady: () => void }) {
  const [now, setNow] = useState(() => ({ left: msToMidnight(), day: localDate() }));
  useEffect(() => {
    const id = setInterval(() => setNow({ left: msToMidnight(), day: localDate() }), 1000);
    return () => clearInterval(id);
  }, []);
  const left = now.left;
  if (now.day !== date) {
    return (
      <button type="button" onClick={onReady} className="mt-2 font-mono text-xs text-emerald-300 underline">
        A new course is ready. Play it
      </button>
    );
  }
  const s = Math.floor(left / 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    <p className="mt-2 font-mono text-xs text-white/50">
      Next course in {p(Math.floor(s / 3600))}:{p(Math.floor(s / 60) % 60)}:{p(s % 60)}
    </p>
  );
}

export function ShareButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      // Older browsers / insecure contexts: the hidden-textarea copy trick.
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    setState(ok ? "copied" : "manual");
    if (ok) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 1500);
    }
  };
  return (
    <div className="mt-3 flex flex-col items-center gap-2">
      <pre className="rounded-lg bg-black/40 px-3 py-2 text-left font-mono text-xs leading-relaxed text-white/80">{text}</pre>
      <button
        type="button"
        onClick={copy}
        className="rounded-lg border border-emerald-300/40 px-4 py-1.5 text-sm text-emerald-200 hover:border-emerald-300/70 hover:text-emerald-100"
      >
        <span aria-live="polite">{state === "copied" ? "Copied!" : "Copy result"}</span>
      </button>
      {state === "manual" && (
        <textarea
          readOnly
          autoFocus
          rows={Math.min(11, text.split("\n").length)}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="Result to copy"
          className="w-64 rounded border border-white/15 bg-black/40 p-2 font-mono text-xs text-white"
        />
      )}
    </div>
  );
}
