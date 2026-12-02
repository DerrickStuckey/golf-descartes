"use client";

import { useState } from "react";
import * as sfx from "../sfx";

export function MuteButton() {
  const [muted, setMutedState] = useState(() => sfx.isMuted());
  const toggle = () => {
    const next = !muted;
    sfx.setMuted(next);
    setMutedState(next);
    if (!next) {
      sfx.unlock();
      sfx.tick(0.5);
    }
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={muted}
      aria-label="Mute sound"
      title={muted ? "Sound off" : "Sound on"}
      className="rounded-lg border border-white/10 p-1.5 text-white/60 transition-colors hover:border-white/25 hover:text-white"
    >
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor" fillOpacity={0.15} />
        {muted ? (
          <path d="m16 9 5 6m0-6-5 6" />
        ) : (
          <>
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path d="M18.5 5.5a9 9 0 0 1 0 13" />
          </>
        )}
      </svg>
    </button>
  );
}
