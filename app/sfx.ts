/**
 * Tiny synthesized sound kit (WebAudio, no assets). Client-only: every entry point
 * is a no-op on the server, when muted, or when WebAudio is unavailable.
 */

const MUTE_KEY = "golf-descartes-muted";
const MASTER_GAIN = 0.25;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let muted = readMuted();
/** When unlock() last asked a suspended context to resume (performance.now() ms). */
let resumeAskedAt = -Infinity;
/** Sounds are queued on a still-suspended context only this soon after a gesture asked it to resume. */
const RESUME_GRACE_MS = 1000;

function nowMs() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function readMuted(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function isMuted() {
  return muted;
}

export function setMuted(b: boolean) {
  muted = b;
  try {
    localStorage.setItem(MUTE_KEY, b ? "1" : "0");
  } catch {
    /* ignore */
  }
  if (master && ctx) master.gain.setTargetAtTime(b ? 0 : MASTER_GAIN, ctx.currentTime, 0.02);
}

/** Create or resume the audio context. Call from a user gesture (click, keydown, pointerdown). */
export function unlock() {
  if (typeof window === "undefined" || muted) return;
  try {
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(ctx.destination);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && ctx?.state === "suspended") void ctx.resume().catch(() => {});
      });
    }
    if (ctx.state === "suspended") {
      resumeAskedAt = nowMs();
      void ctx.resume().catch(() => {});
    }
  } catch {
    ctx = null;
    master = null;
  }
}

/** The context, if sound may play right now. */
function ready(): AudioContext | null {
  if (muted || !ctx || !master) return null;
  if (ctx.state === "closed") return null;
  if (ctx.state !== "running") {
    // resume() is async, so the state is still "suspended" right after a gesture asked
    // for it (Safari creates contexts suspended even inside one). Schedule anyway: the
    // nodes are queued and play once the context runs. Outside that grace window, drop
    // the sound so a long-suspended context doesn't burst out a backlog later.
    void ctx.resume().catch(() => {});
    if (nowMs() - resumeAskedAt > RESUME_GRACE_MS) return null;
  }
  return ctx;
}

type ToneOpts = { to?: number; gain?: number; delay?: number; attack?: number; lowpass?: number };

function tone(freq: number, dur: number, type: OscillatorType, { to, gain = 0.3, delay = 0, attack = 0.005, lowpass }: ToneOpts = {}) {
  const c = ready();
  if (!c || !master) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node: AudioNode = osc;
  if (lowpass) {
    const f = c.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = lowpass;
    osc.connect(f);
    node = f;
  }
  node.connect(g);
  g.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

type NoiseOpts = { filter: BiquadFilterType; f0: number; f1?: number; gain?: number; delay?: number; q?: number };

function noise(dur: number, { filter, f0, f1, gain = 0.3, delay = 0, q = 1 }: NoiseOpts) {
  const c = ready();
  if (!c || !master) return;
  if (!noiseBuf || noiseBuf.sampleRate !== c.sampleRate) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t0 = c.currentTime + delay;
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  const f = c.createBiquadFilter();
  f.type = filter;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, t0);
  if (f1 !== undefined) f.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f);
  f.connect(g);
  g.connect(master);
  src.start(t0, Math.random() * 0.5);
  src.stop(t0 + dur + 0.05);
}

/* ---------------- Sounds ---------------- */

/** Club meets ball. */
export function thwack() {
  noise(0.06, { filter: "bandpass", f0: 2200, gain: 0.5, q: 1.2 });
  tone(140, 0.09, "sine", { to: 60, gain: 0.45 });
}

/** A ball landing on the grass; `dist01` in [0, 1] (longer shots land a little harder). */
export function thud(dist01 = 0.5) {
  const d = Math.min(1, Math.max(0, dist01));
  tone(90, 0.08, "sine", { to: 70, gain: 0.25 + 0.25 * d });
  noise(0.05, { filter: "lowpass", f0: 400, gain: 0.08 + 0.08 * d });
}

/** Into the cup: two bright pings, a rattle of clicks, then a hollow drop. */
export function cup() {
  tone(1320, 0.18, "triangle", { gain: 0.18 });
  tone(1760, 0.22, "triangle", { gain: 0.16, delay: 0.07 });
  let t = 0.12;
  for (let i = 0; i < 3; i++) {
    t += 0.03 + Math.random() * 0.03;
    noise(0.012, { filter: "bandpass", f0: 3200, gain: 0.25 - i * 0.06, delay: t, q: 4 });
  }
  tone(200, 0.18, "sine", { to: 80, gain: 0.35, delay: t + 0.05 });
}

/** Ball catches the rim and spins out. */
export function lipOut() {
  noise(0.012, { filter: "bandpass", f0: 3000, gain: 0.22, q: 4 });
  noise(0.012, { filter: "bandpass", f0: 2600, gain: 0.16, delay: 0.06, q: 4 });
  tone(600, 0.12, "triangle", { to: 900, gain: 0.12, delay: 0.1 });
}

/** Out of bounds; also water hazards. */
export function splash() {
  noise(0.4, { filter: "lowpass", f0: 2000, f1: 300, gain: 0.35 });
}

/** An undefined shot: the ball vanishes. */
export function vanish() {
  tone(600, 0.45, "sine", { to: 1500, gain: 0.15, attack: 0.04 });
}

let lastTick = 0;
/** A short slider click; pitch rises with `frac` in [0, 1]. Throttled to one per 30ms. */
export function tick(frac: number) {
  const now = nowMs();
  if (now - lastTick < 30) return;
  lastTick = now;
  const f = Number.isFinite(frac) ? Math.min(1, Math.max(0, frac)) : 0.5;
  tone(300 + 600 * f, 0.015, "square", { gain: 0.04, attack: 0.002 });
}

export type FanfareTier = "ace" | "under" | "par" | "over";

/** End-of-hole flourish. Called by the celebration feature. */
export function fanfare(tier: FanfareTier) {
  const C5 = 523.25, E5 = 659.25, G5 = 783.99, A5 = 880, C6 = 1046.5;
  switch (tier) {
    case "ace":
      [C5, E5, G5, C6].forEach((f, i) => tone(f, 0.25, "triangle", { gain: 0.16, delay: i * 0.09 }));
      [C5, E5, G5, C6].forEach((f) => tone(f, 0.9, "triangle", { gain: 0.09, delay: 0.4, attack: 0.02 }));
      break;
    case "under":
      tone(E5, 0.3, "triangle", { gain: 0.16 });
      tone(A5, 0.5, "triangle", { gain: 0.16, delay: 0.12 });
      break;
    case "par":
      tone(G5, 0.15, "sine", { to: 700, gain: 0.15 });
      break;
    case "over":
      tone(220, 0.35, "sawtooth", { to: 110, gain: 0.12, lowpass: 900 });
      break;
  }
}

/** Ball hits a tree or wall: a low knock plus a short woody burst. (Water reuses splash().) */
export function thunk() {
  tone(120, 0.14, "triangle", { to: 70, gain: 0.4 });
  noise(0.05, { filter: "bandpass", f0: 900, gain: 0.3, q: 1.5 });
}

/** A boss hole begins: a low, rising two-note sting. */
export function bossSting() {
  tone(110, 0.5, "sawtooth", { to: 98, gain: 0.12, lowpass: 700, attack: 0.02 });
  tone(146.83, 0.6, "sawtooth", { to: 155.56, gain: 0.1, lowpass: 900, delay: 0.25, attack: 0.02 });
  noise(0.3, { filter: "lowpass", f0: 300, gain: 0.08 });
}

/** A star is earned; `n` (1..3) raises the pitch for each further star. */
export function starPing(n = 1) {
  const k = Math.min(3, Math.max(1, Math.round(n))) - 1;
  const f = 1318.5 * Math.pow(2, (k * 4) / 12);
  tone(f, 0.2, "triangle", { gain: 0.15 });
  tone(f * 1.5, 0.3, "sine", { gain: 0.08, delay: 0.05 });
}
