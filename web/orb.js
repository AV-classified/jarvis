// Jarvis "presence": a rotating particle sphere inside HUD rings, drawn on a 2D canvas.
// It reacts to audio level and changes color and motion with Jarvis's state.

const STATES = {
  offline:    { color: [70, 90, 110],   speed: 0.15, spin: 0.3, ring: 0.2, noise: 0.0 },
  connecting: { color: [57, 140, 255],  speed: 0.6,  spin: 1.6, ring: 0.5, noise: 0.05 },
  asleep:     { color: [40, 110, 200],  speed: 0.25, spin: 0.4, ring: 0.35, noise: 0.0 },
  listening:  { color: [57, 198, 255],  speed: 0.5,  spin: 0.8, ring: 0.8, noise: 0.04 },
  user:       { color: [120, 230, 255], speed: 0.6,  spin: 1.0, ring: 1.0, noise: 0.1 },
  thinking:   { color: [170, 120, 255], speed: 1.4,  spin: 2.6, ring: 0.9, noise: 0.18 },
  speaking:   { color: [255, 190, 90],  speed: 0.7,  spin: 1.0, ring: 1.0, noise: 0.08 },
};

const lerp = (a, b, t) => a + (b - a) * t;

export class Orb {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = "offline";
    this.cur = { ...STATES.offline, color: [...STATES.offline.color] };
    this.level = 0;      // smoothed audio level 0..1
    this.target = 0;     // incoming audio level
    this.t = 0;
    this.points = this.#makeSphere(900);
    this.#resize();
    window.addEventListener("resize", () => this.#resize());
    requestAnimationFrame((ts) => this.#frame(ts));
  }

  setState(name) {
    if (STATES[name]) this.state = name;
  }

  setLevel(level) {
    this.target = Math.max(0, Math.min(1, level * 2.2));
  }

  #makeSphere(n) {
    // Fibonacci sphere for an even spread of points.
    const pts = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const th = golden * i;
      pts.push({ x: Math.cos(th) * r, y, z: Math.sin(th) * r, seed: Math.random() * Math.PI * 2 });
    }
    return pts;
  }

  #resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr;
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

    // Ease toward the target state's look.
    const goal = STATES[this.state];
    const k = 1 - Math.pow(0.02, dt);
    for (const key of ["speed", "spin", "ring", "noise"]) this.cur[key] = lerp(this.cur[key], goal[key], k);
    this.cur.color = this.cur.color.map((c, i) => lerp(c, goal.color[i], k));
    this.level = lerp(this.level, this.target, this.target > this.level ? 0.5 : 0.08);

    this.#draw();
    requestAnimationFrame((t) => this.#frame(t));
  }

  #draw() {
    const { ctx, w, h, cur, t, level } = this;
    const [r, g, b] = cur.color.map(Math.round);
    const rgba = (a) => `rgba(${r},${g},${b},${a})`;
    const cx = w / 2;
    const cy = h / 2 - h * 0.06;
    const base = Math.min(w * 0.19, h * 0.14);
    const breathe = 1 + Math.sin(t * cur.speed * 2) * 0.03;
    const radius = base * breathe * (1 + level * 0.35);

    ctx.clearRect(0, 0, w, h);

    // Core glow
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 2.2);
    glow.addColorStop(0, rgba(0.35 + level * 0.3));
    glow.addColorStop(0.35, rgba(0.12));
    glow.addColorStop(1, rgba(0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 2.2, 0, Math.PI * 2);
    ctx.fill();

    // HUD rings
    ctx.lineCap = "round";
    const rings = [
      { rr: 1.55, width: 1.5, segs: 3, gap: 0.5, dir: 1, sp: 0.3 },
      { rr: 1.75, width: 3, segs: 5, gap: 0.35, dir: -1, sp: 0.18 },
      { rr: 2.0, width: 1, segs: 60, gap: 0.6, dir: 1, sp: 0.06 },
    ];
    for (const ring of rings) {
      const rad = radius * ring.rr;
      const rot = t * ring.sp * ring.dir * cur.spin;
      const seg = (Math.PI * 2) / ring.segs;
      ctx.strokeStyle = rgba(0.25 + cur.ring * 0.45);
      ctx.lineWidth = ring.width;
      for (let i = 0; i < ring.segs; i++) {
        const a0 = rot + i * seg;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, a0, a0 + seg * (1 - ring.gap));
        ctx.stroke();
      }
    }

    // Level arc (audio meter)
    if (level > 0.02) {
      ctx.strokeStyle = rgba(0.9);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.35, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, level));
      ctx.stroke();
    }

    // Particle sphere
    const rotY = t * 0.35 * cur.spin;
    const rotX = Math.sin(t * 0.2) * 0.4;
    const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
    const cosX = Math.cos(rotX), sinX = Math.sin(rotX);
    for (const p of this.points) {
      const wobble = 1 + Math.sin(t * 3 * cur.speed + p.seed) * cur.noise + level * 0.25 * Math.sin(p.seed * 3 + t * 8);
      let x = p.x * wobble, y = p.y * wobble, z = p.z * wobble;
      const x1 = x * cosY - z * sinY;
      const z1 = x * sinY + z * cosY;
      const y1 = y * cosX - z1 * sinX;
      const z2 = y * sinX + z1 * cosX;
      const depth = (z2 + 1.6) / 2.6; // 0.23..1
      const sx = cx + x1 * radius;
      const sy = cy + y1 * radius;
      const size = 0.6 + depth * 1.6;
      ctx.fillStyle = rgba(0.15 + depth * 0.75);
      ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
    }
  }
}
