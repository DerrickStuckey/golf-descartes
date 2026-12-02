"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { nudge, type Slider } from "../levels";
import * as sfx from "../sfx";
import { fmt } from "./format";

/**
 * Text box for a slider value: focusing clears it for typing; leaving it empty (or
 * invalid) keeps the old value. Valid numbers apply as you type.
 */
export function NumberBox({
  s,
  value,
  disabled,
  onChange,
}: {
  s: Slider;
  value: number;
  disabled: boolean;
  onChange: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const n = Number(text);
    if (text.trim() !== "" && text.trim() !== "-" && Number.isFinite(n)) onChange(nudge(s, n, 0));
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft ?? fmt(value)}
      disabled={disabled}
      onFocus={() => setDraft("")}
      onChange={(e) => {
        setDraft(e.target.value);
        commit(e.target.value);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
      className="w-20 rounded-md border border-white/10 bg-black/40 px-2 py-1 text-right font-mono text-sm text-white placeholder:text-white/25 disabled:opacity-50"
      placeholder={fmt(value)}
      aria-label={`${s.name} value`}
    />
  );
}

export const REPEAT_DELAY_MS = 350;
export const REPEAT_EVERY_MS = 60;

/** A − or + button: one step on press, then auto-repeats while held. */
export function StepButton({
  label,
  disabled,
  onStep,
  children,
}: {
  label: string;
  disabled: boolean;
  onStep: () => void;
  children: React.ReactNode;
}) {
  const timers = useRef<{ delay?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> }>({});
  const stepRef = useRef(onStep);
  useEffect(() => {
    stepRef.current = onStep;
  });
  const stop = useCallback(() => {
    clearTimeout(timers.current.delay);
    clearInterval(timers.current.every);
    timers.current = {};
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled, stop]);
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // keep focus where it is and avoid text selection on long press
        sfx.unlock();
        stop();
        stepRef.current();
        timers.current.delay = setTimeout(() => {
          timers.current.every = setInterval(() => stepRef.current(), REPEAT_EVERY_MS);
        }, REPEAT_DELAY_MS);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      // Pointer presses step in onPointerDown; this only handles keyboard activation (detail 0).
      onClick={(e) => {
        if (e.detail === 0) stepRef.current();
      }}
      className="flex h-8 w-8 shrink-0 touch-manipulation select-none items-center justify-center rounded-lg border border-white/10 font-mono text-base text-white/60 transition-colors hover:border-white/25 hover:text-white active:bg-white/10 disabled:opacity-40 disabled:hover:border-white/10 disabled:hover:text-white/60"
    >
      {children}
    </button>
  );
}

export function SliderControl({
  s,
  value,
  disabled,
  onChange,
  onStep,
}: {
  s: Slider;
  value: number;
  disabled: boolean;
  onChange: (n: number) => void;
  /** Move by k grid steps (applied to the latest value, so held buttons don't go stale). */
  onStep: (k: number) => void;
}) {
  return (
    <div className="flex items-center gap-2 sm:gap-3">
      <span className="w-5 font-mono text-lg italic text-sky-300">{s.name}</span>
      <StepButton label={`decrease ${s.name}`} disabled={disabled || value <= s.min} onStep={() => onStep(-1)}>
        −
      </StepButton>
      <input
        type="range"
        min={s.min}
        max={s.max}
        step={s.step}
        value={value}
        disabled={disabled}
        aria-label={s.name}
        onPointerDown={() => sfx.unlock()}
        onChange={(e) => {
          const v = Number(e.target.value);
          sfx.tick((v - s.min) / (s.max - s.min));
          onChange(v);
        }}
        className="h-3 min-w-0 flex-1 cursor-pointer accent-emerald-400 disabled:opacity-50 [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5"
      />
      <StepButton label={`increase ${s.name}`} disabled={disabled || value >= s.max} onStep={() => onStep(1)}>
        +
      </StepButton>
      <NumberBox s={s} value={value} disabled={disabled} onChange={onChange} />
    </div>
  );
}
