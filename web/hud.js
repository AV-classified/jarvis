// Jarvis "presence": an original holographic HUD drawn on a 2D canvas.
// A glowing core with a circular voice waveform, wrapped in rotating rings,
// tick scales and arc segments. The waveform is fed from the audio actually
// playing (or the mic while you talk), so it moves in step with the voice.
// Interface: setState(name), setLevel(0..1), setBands(Float32Array).

const STATES = {
  offline:    { color: [80, 100, 120],  accent: [80, 100, 120],  energy: 0.2, spin: 0.25, glow: 0.25 },
  connecting: { color: [60, 170, 255],  accent: [60, 170, 255],  energy: 0.6, spin: 2.2,  glow: 0.5 },
  asleep:     { color: [45, 150, 230],  accent: [45, 150, 230],  energy: 0.45, spin: 0.35, glow: 0.45 },
  listening:  { color: [70, 210, 255],  accent: [70, 210, 255],  energy: 0.8, spin: 0.7,  glow: 0.7 },
  user:       { color: [110, 230, 255], accent: [190, 250, 255], energy: 0.9, spin: 0.9,  glow: 0.8 },
  thinking:   { color: [70, 200, 255],  accent: [255, 180, 70],  energy: 0.9, spin: 2.6,  glow: 0.75 },
  speaking:   { color: [120, 225, 255], accent: [230, 250, 255], energy: 1.0, spin: 1.0,  glow: 1.0 },
};

const N_BANDS = 64;
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;

export class Hud {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = "offline";
    const s = STATES.offline;
    this.cur = { ...s, color: [...s.color], accent: [...s.accent] };
    this.level = 0;
    this.target = 0;
    this.bands = new Float32Array(N_BANDS);
    this.bandTarget = new Float32Array(N_BANDS);
    this.t = 0;
    this.#resize();
    window.addEventListener("resize", () => this.#resize());
    requestAnimationFrame((ts) => this.#frame(ts));
  }

  static get bandCount() {
    return N_BANDS;
  }

  setState(name) {
    if (STATES[name]) this.state = name;
  }

  setLevel(level) {
    this.target = Math.max(0, Math.min(1, level * 2.2));
  }

  setBands(bands) {
    if (bands) this.bandTarget.set(bands.subarray ? bands.subarray(0, N_BANDS) : bands);
    else this.bandTarget.fill(0);
  }

  #resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = this.w * dpr;
    this.canvas.height = this.h * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  #frame(ts) {
    const dt = Math.min(0.05, (ts - (this.last || ts)) / 1000);
    this.last = ts;
    this.t += dt;
    const goal = STATES[this.state];
    const k = 1 - Math.pow(0.03, dt);
    for (const key of ["energy", "spin", "glow"]) this.cur[key] = lerp(this.cur[key], goal[key], k);
    this.cur.color = this.cur.color.map((c, i) => lerp(c, goal.color[i], k));
    this.cur.accent = this.cur.accent.map((c, i) => lerp(c, goal.accent[i], k));
    // Fast attack, quick release: tracks syllables without flicker.
    this.level = lerp(this.level, this.target, this.target > this.level ? 0.6 : 0.2);
    for (let i = 0; i < N_BANDS; i++) {
      const tgt = this.bandTarget[i];
      this.bands[i] = lerp(this.bands[i], tgt, tgt > this.bands[i] ? 0.6 : 0.18);
    }
    this.#draw();
    requestAnimationFrame((t) => this.#frame(t));
  }

  #draw() {
    const { ctx, w, h, cur, t, level } = this;
    const [r, g, b] = cur.color.map(Math.round);
    const [ar, ag, ab] = cur.accent.map(Math.round);
    const col = (a) => `rgba(${r},${g},${b},${a})`;
    const acc = (a) => `rgba(${ar},${ag},${ab},${a})`;
    const cx = w / 2;
    const cy = h * 0.44;
    const R = Math.min(w * 0.2, h * 0.215); // reference radius
    const E = cur.energy;
    const spin = cur.spin;

    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "butt";

    // Ambient glow.
    const amb = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 2.3);
    amb.addColorStop(0, col(0.1 * cur.glow + level * 0.08));
    amb.addColorStop(0.45, col(0.04 * cur.glow));
    amb.addColorStop(1, col(0));
    ctx.fillStyle = amb;
    ctx.fillRect(cx - R * 2.3, cy - R * 2.3, R * 4.6, R * 4.6);

    // Outer scale: 180 ticks, every 15th long, slowly turning.
    this.#ticks(cx, cy, R * 1.86, 180, 15, R * 0.035, R * 0.075, t * 0.02 * spin, col(0.28 * E + 0.1));

    // Outer bracket arcs with end caps, sweeping opposite ways.
    for (const [start, len, dir, sp] of [[0.2, 1.1, 1, 0.12], [3.4, 0.7, -1, 0.09]]) {
      const a0 = start + dir * t * sp * spin;
      this.#arc(cx, cy, R * 1.72, a0, a0 + len, 2, col(0.5 * E + 0.15));
      for (const a of [a0, a0 + len]) {
        this.#radial(cx, cy, R * 1.67, R * 1.77, a, 2, col(0.6 * E + 0.15));
      }
    }

    // Degree ring with small labels.
    const rot = -t * 0.04 * spin;
    this.#arc(cx, cy, R * 1.52, 0, TAU, 1, col(0.18 * E + 0.08));
    ctx.font = `${Math.max(8, Math.round(R * 0.045))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = col(0.35 * E + 0.1);
    for (let d = 0; d < 360; d += 30) {
      const a = rot + (d * Math.PI) / 180;
      ctx.fillText(String(d).padStart(3, "0"), cx + Math.cos(a) * R * 1.6, cy + Math.sin(a) * R * 1.6);
    }
    this.#ticks(cx, cy, R * 1.52, 72, 6, R * 0.02, R * 0.045, rot, col(0.3 * E + 0.1));

    // Thick segmented band.
    const segs = 4, segRot = t * 0.25 * spin;
    for (let i = 0; i < segs; i++) {
      const a0 = segRot + (i * TAU) / segs;
      this.#arc(cx, cy, R * 1.33, a0, a0 + (TAU / segs) * 0.62, R * 0.05, col(0.16 * E + 0.06));
      this.#arc(cx, cy, R * 1.33, a0, a0 + (TAU / segs) * 0.08, R * 0.05, acc(0.55 * E + 0.1));
    }

    // Thinking: a radar sweep inside the band.
    if (this.state === "thinking" || this.state === "connecting") {
      const a = t * 2.4;
      const sweep = ctx.createConicGradient ? ctx.createConicGradient(a - 0.9, cx, cy) : null;
      if (sweep) {
        sweep.addColorStop(0, acc(0));
        sweep.addColorStop(0.14, acc(0.22));
        sweep.addColorStop(0.145, acc(0));
        sweep.addColorStop(1, acc(0));
        ctx.fillStyle = sweep;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 1.26, 0, TAU);
        ctx.arc(cx, cy, R * 0.62, 0, TAU, true);
        ctx.fill();
      }
    }

    // Circular voice waveform: bars mirrored around the core.
    const base = R * 0.78;
    const n = N_BANDS;
    const idle = 0.04 + 0.03 * Math.sin(t * 1.6);
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(1.5, R * 0.018);
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < n; i++) {
        const v = Math.min(1, this.bands[i] * 1.15 + idle * E);
        const a = -Math.PI / 2 + (side ? -1 : 1) * (Math.PI * (i + 0.5)) / n;
        const len = R * (0.02 + 0.36 * v);
        ctx.strokeStyle = v > 0.35 ? acc(0.5 + 0.5 * v) : col(0.35 + 0.6 * v);
        this.#radial(cx, cy, base, base + len, a, null);
      }
    }
    ctx.lineCap = "butt";

    // Inner rings.
    this.#arc(cx, cy, R * 0.72, 0, TAU, 1.5, col(0.45 * E + 0.15));
    this.#ticks(cx, cy, R * 0.66, 60, 5, R * 0.015, R * 0.035, -t * 0.3 * spin, col(0.4 * E + 0.1));

    // Core: pulses with the voice.
    const coreR = R * (0.42 + level * 0.08);
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
    core.addColorStop(0, acc(0.55 * cur.glow + level * 0.4));
    core.addColorStop(0.35, col(0.22 * cur.glow + level * 0.2));
    core.addColorStop(1, col(0));
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, TAU);
    ctx.fill();
    this.#arc(cx, cy, R * 0.3, 0, TAU, 1, acc(0.35 * E + 0.15));
    const k = R * 0.09;
    for (let i = 0; i < 3; i++) {
      const a0 = t * 0.9 * spin + (i * TAU) / 3;
      this.#arc(cx, cy, R * 0.24, a0, a0 + 1.1, 2, acc(0.5 * E + 0.15));
    }
    ctx.fillStyle = acc(0.7 * cur.glow + level * 0.3);
    ctx.beginPath();
    ctx.arc(cx, cy, k * (0.55 + level * 0.5), 0, TAU);
    ctx.fill();

    ctx.globalCompositeOperation = "source-over";
  }

  #arc(cx, cy, rad, a0, a1, width, style) {
    const { ctx } = this;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, a0, a1);
    ctx.stroke();
  }

  #radial(cx, cy, r0, r1, a, width, style) {
    const { ctx } = this;
    if (style) ctx.strokeStyle = style;
    if (width) ctx.lineWidth = width;
    const c = Math.cos(a), s = Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(cx + c * r0, cy + s * r0);
    ctx.lineTo(cx + c * r1, cy + s * r1);
    ctx.stroke();
  }

  #ticks(cx, cy, rad, count, every, short, long, rot, style) {
    const { ctx } = this;
    ctx.strokeStyle = style;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = rot + (i * TAU) / count;
      const l = i % every === 0 ? long : short;
      const c = Math.cos(a), s = Math.sin(a);
      ctx.moveTo(cx + c * rad, cy + s * rad);
      ctx.lineTo(cx + c * (rad - l), cy + s * (rad - l));
    }
    ctx.stroke();
  }
}
