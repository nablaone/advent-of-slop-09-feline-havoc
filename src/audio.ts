// All sounds are synthesised with Web Audio: no sound files.
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let lastThud = 0;

export function initAudio(): void {
  if (ctx) {
    void ctx.resume();
    return;
  }
  ctx = new AudioContext();
  master = ctx.createGain();
  master.gain.value = 0.7;
  master.connect(ctx.destination);
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
}

function envelope(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function noiseBurst(t: number, type: BiquadFilterType, freq: number, q: number, peak: number, decay: number): void {
  if (!ctx || !master || !noise) return;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.playbackRate.value = 0.7 + Math.random() * 0.6;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  envelope(g, t, peak, 0.004, decay);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5);
  src.stop(t + decay + 0.05);
}

function tone(t: number, type: OscillatorType, f0: number, f1: number, peak: number, decay: number): void {
  if (!ctx || !master) return;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + decay);
  const g = ctx.createGain();
  envelope(g, t, peak, 0.004, decay);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + decay + 0.05);
}

/** Something knocks into something. strength: impact speed in m/s; near: 0..1 by distance. */
export function thud(strength: number, near: number, pitch = 1): void {
  if (!ctx) return;
  const t = ctx.currentTime;
  if (t - lastThud < 0.03) return;
  lastThud = t;
  const vol = Math.min(1, strength / 6) * near * 0.5;
  if (vol < 0.02) return;
  tone(t, 'sine', 110 * pitch, 45 * pitch, vol, 0.14);
  noiseBurst(t, 'lowpass', 500 * pitch, 0.7, vol * 0.6, 0.08);
}

export function crash(near: number, glassy: boolean): void {
  if (!ctx) return;
  const t = ctx.currentTime;
  const vol = 0.25 + near * 0.45;
  noiseBurst(t, 'bandpass', glassy ? 4200 : 1500, 0.8, vol, 0.35);
  noiseBurst(t, 'lowpass', 700, 0.5, vol * 0.5, 0.12);
  if (glassy) {
    for (let i = 0; i < 6; i++) tone(t + Math.random() * 0.18, 'sine', 2600 + Math.random() * 3800, 2400 + Math.random() * 3000, vol * 0.25, 0.12 + Math.random() * 0.2);
  }
}

export function swish(): void {
  if (!ctx) return;
  noiseBurst(ctx.currentTime, 'bandpass', 2200, 1.5, 0.12, 0.12);
}

export function boing(): void {
  if (!ctx) return;
  tone(ctx.currentTime, 'triangle', 300, 520, 0.08, 0.12);
}

export function chime(): void {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 'sine', 880, 880, 0.12, 0.25);
  tone(t + 0.08, 'sine', 1320, 1320, 0.1, 0.35);
}

export function meow(angry = false): void {
  if (!ctx || !master) return;
  const t = ctx.currentTime;
  const dur = angry ? 0.45 : 0.6;
  const base = angry ? 520 : 440;
  const o = ctx.createOscillator();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(base, t);
  o.frequency.exponentialRampToValueAtTime(base * 1.7, t + dur * 0.25);
  o.frequency.exponentialRampToValueAtTime(base * 0.8, t + dur);
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 6;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = 10;
  lfo.connect(lfoGain).connect(o.frequency);
  const out = ctx.createGain();
  envelope(out, t, 0.3, 0.04, dur);
  for (const [f0, f1, f2] of [
    [800, 1700, 700],
    [2400, 2900, 2200],
  ] as const) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 6;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.linearRampToValueAtTime(f1, t + dur * 0.3);
    bp.frequency.linearRampToValueAtTime(f2, t + dur);
    o.connect(bp).connect(out);
  }
  out.connect(master);
  o.start(t);
  lfo.start(t);
  o.stop(t + dur + 0.1);
  lfo.stop(t + dur + 0.1);
}
