// Jarvis "presence": a holographic wireframe head drawn on a 2D canvas.
// The head is a procedural mesh (no model files to download). Its mouth opens
// with Jarvis's voice level, the eyes glow and blink, and color and motion
// follow Jarvis's state. Same interface as the old orb: setState, setLevel.

const STATES = {
  offline:    { color: [70, 90, 110],   eyes: 0.0, mesh: 0.35, scan: 0.25, spin: 0.3 },
  connecting: { color: [57, 140, 255],  eyes: 0.3, mesh: 0.6,  scan: 1.4,  spin: 1.6 },
  asleep:     { color: [40, 120, 210],  eyes: 0.35, mesh: 0.55, scan: 0.35, spin: 0.4 },
  listening:  { color: [57, 198, 255],  eyes: 0.9, mesh: 0.8,  scan: 0.6,  spin: 0.8 },
  user:       { color: [120, 230, 255], eyes: 1.0, mesh: 0.9,  scan: 0.8,  spin: 1.0 },
  thinking:   { color: [170, 120, 255], eyes: 0.8, mesh: 0.85, scan: 2.2,  spin: 2.4 },
  speaking:   { color: [255, 190, 90],  eyes: 1.0, mesh: 0.95, scan: 0.7,  spin: 1.0 },
};

const ROWS = 54;       // horizontal contour lines
const COLS = 72;       // vertices per contour
const THETA_MAX = 1.9; // how far around the sides the mesh wraps (radians)
const A = 0.8, B = 1.05, C = 0.95; // head radii: width, height, depth
const MOUTH_Y = -0.52;
const EYE = { x: 0.3, y: 0.14 };
const BUCKETS = 8;

const lerp = (a, b, t) => a + (b - a) * t;
const g = (x, y, cx, cy, sx, sy) => Math.exp(-(((x - cx) / sx) ** 2) - (((y - cy) / sy) ** 2));

// Facial relief: how far the surface rises (+) or sinks (-) at (x, y).
function relief(x, y) {
  const ax = Math.abs(x);
  return (
    0.24 * g(x, y, 0, -0.14, 0.065, 0.24) +   // nose bridge
    0.12 * g(x, y, 0, -0.3, 0.09, 0.07) +     // nose tip
    0.06 * g(ax, y, 0.1, -0.33, 0.05, 0.045) + // nostril wings
    0.09 * g(ax, y, 0.3, 0.32, 0.22, 0.07) -   // brow ridge
    0.14 * g(ax, y, EYE.x, EYE.y, 0.13, 0.09) + // eye sockets
    0.07 * g(ax, y, 0.45, -0.08, 0.14, 0.14) + // cheekbones
    0.07 * g(x, y, 0, MOUTH_Y, 0.2, 0.07) -    // lips
    0.03 * g(x, y, 0, -0.66, 0.18, 0.04) +     // groove under the lip
    0.07 * g(x, y, 0, -0.82, 0.16, 0.1) -      // chin
    0.04 * g(ax, y, 0.62, 0.25, 0.1, 0.15)     // temples
  );
}

// Narrow the lower half toward the jaw and chin.
function taper(y) {
  if (y >= -0.35) return 1;
  const t = Math.min(1, (-y - 0.35) / (B - 0.35));
  return 1 - 0.42 * t ** 1.8; // straighter cheeks, then a defined jaw
}

// A point on the front of the face at (x, y), for overlays like eyes and mouth.
function frontPoint(x, y, lift = 0) {
  const tx = x / (A * taper(y));
  const ty = y / B;
  const z = C * Math.sqrt(Math.max(0, 1 - tx * tx - ty * ty)) + relief(x, y) + lift;
  return [x, y, z];
}

export class Face {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = "offline";
    this.cur = { ...STATES.offline, color: [...STATES.offline.color] };
    this.level = 0;
    this.target = 0;
    this.mouth = 0;
    this.t = 0;
    this.nextBlink = 2 + Math.random() * 3;
    this.blink = 0;
    this.verts = new Float32Array(ROWS * COLS * 3);   // object space
    this.proj = new Float32Array(ROWS * COLS * 3);    // screen x, y, light
    this.rot = new Float32Array(ROWS * COLS * 3);     // view space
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
    const k = 1 - Math.pow(0.02, dt);
    for (const key of ["eyes", "mesh", "scan", "spin"]) this.cur[key] = lerp(this.cur[key], goal[key], k);
    this.cur.color = this.cur.color.map((c, i) => lerp(c, goal.color[i], k));
    this.level = lerp(this.level, this.target, this.target > this.level ? 0.5 : 0.08);

    // Mouth follows the voice only while speaking; snappy open, softer close.
    const mouthGoal = this.state === "speaking" ? Math.min(1, this.level * 1.4) : 0;
    this.mouth = lerp(this.mouth, mouthGoal, mouthGoal > this.mouth ? 0.55 : 0.25);

    // Blink every few seconds.
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) {
      this.blink = 1;
      this.nextBlink = 2.5 + Math.random() * 4;
    }
    this.blink = Math.max(0, this.blink - dt * 7);

    this.#build();
    this.#draw();
    requestAnimationFrame((t) => this.#frame(t));
  }

  // Rebuild the head mesh (mouth shape changes every frame).
  #build() {
    const o = this.mouth;
    const v = this.verts;
    const phiMin = -1.3, phiMax = 1.45;
    let n = 0;
    for (let i = 0; i < ROWS; i++) {
      const phi = phiMax - (i / (ROWS - 1)) * (phiMax - phiMin);
      const cp = Math.cos(phi), sp = Math.sin(phi);
      for (let j = 0; j < COLS; j++) {
        const th = -THETA_MAX + (j / (COLS - 1)) * 2 * THETA_MAX;
        let y = B * sp;
        const tp = taper(y);
        let x = A * cp * Math.sin(th) * tp;
        let z = C * cp * Math.cos(th) * (y < 0 ? 1 - 0.1 * (y / B) ** 2 : 1);
        const front = Math.max(0, Math.cos(th)) ** 2;
        z += relief(x, y) * front;
        if (o > 0.001 && front > 0) {
          const mx = Math.exp(-((x / 0.24) ** 2));
          if (y < MOUTH_Y) {
            // Lower lip drops most; the jaw follows a little.
            y -= o * front * (0.04 * Math.exp(-(((y - MOUTH_Y) / 0.5) ** 2)) + 0.1 * mx * g(0, y, 0, MOUTH_Y, 1, 0.12));
          } else {
            y += o * front * 0.03 * mx * g(0, y, 0, MOUTH_Y, 1, 0.08);
          }
        }
        v[n++] = x; v[n++] = y; v[n++] = z;
      }
    }
  }

  #project(x, y, z, view) {
    const { cy1, sy1, cp1, sp1, cx, cyS, S } = view;
    const x1 = x * cy1 + z * sy1;
    const z1 = -x * sy1 + z * cy1;
    const y2 = y * cp1 - z1 * sp1;
    const z2 = y * sp1 + z1 * cp1;
    const f = 4 / (4 - z2);
    return [cx + x1 * S * f, cyS - y2 * S * f, z2];
  }

  #draw() {
    const { ctx, w, h, cur, t, level } = this;
    const [r, gr, b] = cur.color.map(Math.round);
    const rgba = (a) => `rgba(${r},${gr},${b},${a})`;
    const cx = w / 2;
    const cyS = h * 0.43;
    const S = Math.min(w * 0.17, h * 0.2);

    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";

    // Soft glow behind the head.
    const glow = ctx.createRadialGradient(cx, cyS, 0, cx, cyS, S * 2.2);
    glow.addColorStop(0, rgba(0.16 + level * 0.12));
    glow.addColorStop(0.5, rgba(0.05));
    glow.addColorStop(1, rgba(0));
    ctx.fillStyle = glow;
    ctx.fillRect(cx - S * 2.2, cyS - S * 2.2, S * 4.4, S * 4.4);

    this.#rings(ctx, cx, cyS, S, rgba);

    // Head pose: slow idle sway, a darting gaze while thinking.
    const thinking = this.state === "thinking";
    const yaw = 0.2 * Math.sin(t * 0.37) + (thinking ? 0.12 * Math.sin(t * 1.3) : 0);
    const pitch = -0.04 + 0.05 * Math.sin(t * 0.23) + level * 0.03;
    const view = {
      cy1: Math.cos(yaw), sy1: Math.sin(yaw), cp1: Math.cos(pitch), sp1: Math.sin(pitch),
      cx, cyS, S,
    };

    // Project every vertex, then light it from its surface normal so the
    // nose, brows and cheeks read clearly, plus a rim glow and a scan sweep.
    const v = this.verts, p = this.proj, q = this.rot;
    const { cy1, sy1, cp1, sp1 } = view;
    for (let n = 0; n < v.length; n += 3) {
      const x = v[n], y = v[n + 1], z = v[n + 2];
      const x1 = x * cy1 + z * sy1;
      const z1 = -x * sy1 + z * cy1;
      const y2 = y * cp1 - z1 * sp1;
      const z2 = y * sp1 + z1 * cp1;
      const f = 4 / (4 - z2);
      q[n] = x1; q[n + 1] = y2; q[n + 2] = z2;
      p[n] = cx + x1 * S * f; p[n + 1] = cyS - y2 * S * f;
    }
    const L = [-0.42, 0.5, 0.76];
    const scanY = B - ((t * 0.35 * cur.scan) % 1) * 2.4 * B + 0.1;
    for (let i = 0; i < ROWS; i++) {
      const iu = Math.max(0, i - 1), id = Math.min(ROWS - 1, i + 1);
      for (let j = 0; j < COLS; j++) {
        const jl = Math.max(0, j - 1), jr = Math.min(COLS - 1, j + 1);
        const a = (i * COLS + jl) * 3, b2 = (i * COLS + jr) * 3;
        const c = (iu * COLS + j) * 3, d = (id * COLS + j) * 3;
        const ux = q[b2] - q[a], uy = q[b2 + 1] - q[a + 1], uz = q[b2 + 2] - q[a + 2];
        const vx = q[c] - q[d], vy = q[c + 1] - q[d + 1], vz = q[c + 2] - q[d + 2];
        let nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= -len; ny /= -len; nz /= -len; // flip: outward
        const n = (i * COLS + j) * 3;
        const visible = nz > -0.05 ? 1 : 0.12;
        const diffuse = Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
        const rim = (1 - Math.abs(nz)) ** 3;
        const scan = Math.exp(-(((v[n + 1] - scanY) / 0.07) ** 2));
        p[n + 2] = visible * (cur.mesh * (0.06 + 0.94 * diffuse ** 2.4) + 0.35 * rim + 0.5 * scan);
      }
    }

    // Draw contour rows and a sparser set of columns, batched by brightness.
    const paths = Array.from({ length: BUCKETS }, () => new Path2D());
    const seg = (a, c) => {
      const light = (p[a + 2] + p[c + 2]) / 2;
      if (light < 0.04) return;
      const bk = Math.min(BUCKETS - 1, Math.floor(light * BUCKETS));
      paths[bk].moveTo(p[a], p[a + 1]);
      paths[bk].lineTo(p[c], p[c + 1]);
    };
    for (let i = 0; i < ROWS; i++) {
      for (let j = 0; j < COLS - 1; j++) seg((i * COLS + j) * 3, (i * COLS + j + 1) * 3);
    }
    for (let j = 0; j < COLS; j += 3) {
      for (let i = 0; i < ROWS - 1; i++) seg((i * COLS + j) * 3, ((i + 1) * COLS + j) * 3);
    }
    ctx.lineWidth = 1;
    for (let bk = 0; bk < BUCKETS; bk++) {
      ctx.strokeStyle = rgba(((bk + 0.5) / BUCKETS) * 0.55);
      ctx.stroke(paths[bk]);
    }

    // Vertex glints on the brightest parts.
    ctx.fillStyle = rgba(0.8);
    for (let n = 0; n < p.length; n += 6) {
      if (p[n + 2] > 0.75) ctx.fillRect(p[n] - 0.75, p[n + 1] - 0.75, 1.5, 1.5);
    }

    this.#neck(ctx, view, rgba);
    this.#lipLine(ctx, view, rgba);
    this.#eyes(ctx, view, rgba);
    this.#mouthGlow(ctx, view, rgba);
    ctx.globalCompositeOperation = "source-over";
  }

  // A short fading neck, so the head reads as a bust rather than a mask.
  #neck(ctx, view, rgba) {
    const { cur } = this;
    const rows = 7, cols = 28;
    for (let i = 0; i < rows; i++) {
      const y = -0.95 - i * 0.1;
      const fade = cur.mesh * 0.4 * (1 - i / rows);
      ctx.strokeStyle = rgba(fade);
      ctx.beginPath();
      for (let j = 0; j <= cols; j++) {
        const th = -1.5 + (j / cols) * 3;
        const [sx, sy] = this.#project(0.36 * Math.sin(th), y, 0.32 * Math.cos(th) - 0.08, view);
        j ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy);
      }
      ctx.stroke();
    }
  }

  // A faint line where the lips meet, visible even with the mouth closed.
  #lipLine(ctx, view, rgba) {
    ctx.strokeStyle = rgba(0.25 + 0.3 * this.cur.mesh);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let k = 0; k <= 12; k++) {
      const x = -0.18 + (k / 12) * 0.36;
      const y = MOUTH_Y - 0.008 + 0.012 * (x / 0.18) ** 2;
      const [sx, sy] = this.#project(...frontPoint(x, y, 0.015), view);
      k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy);
    }
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  #eyes(ctx, view, rgba) {
    const { cur, t } = this;
    if (cur.eyes < 0.02) return;
    const look = this.state === "thinking" ? 0.05 * Math.sin(t * 2.1) : 0;
    const open = 1 - Math.sin(Math.min(1, this.blink) * Math.PI);
    for (const side of [-1, 1]) {
      const [ex, ey] = this.#project(...frontPoint(side * EYE.x, EYE.y, 0.03), view);
      const [rx] = this.#project(...frontPoint(side * EYE.x + 0.09, EYE.y, 0.03), view);
      const rw = Math.abs(rx - ex);
      const rh = rw * 0.34 * Math.max(0.08, open);
      const halo = ctx.createRadialGradient(ex, ey, 0, ex, ey, rw * 2.4);
      halo.addColorStop(0, rgba(0.5 * cur.eyes));
      halo.addColorStop(1, rgba(0));
      ctx.fillStyle = halo;
      ctx.fillRect(ex - rw * 2.4, ey - rw * 2.4, rw * 4.8, rw * 4.8);
      ctx.fillStyle = rgba(0.35 * cur.eyes);
      ctx.beginPath();
      ctx.ellipse(ex, ey, rw, rh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${0.85 * cur.eyes * open})`;
      ctx.beginPath();
      ctx.ellipse(ex + look * rw * 6, ey, rw * 0.28, rh * 0.75, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  #mouthGlow(ctx, view, rgba) {
    const o = this.mouth;
    if (o < 0.03) return;
    const pt = (x, y) => this.#project(...frontPoint(x, y, 0.02), view);
    const [lx, ly] = pt(-0.19, MOUTH_Y);
    const [rx, ry] = pt(0.19, MOUTH_Y);
    const [tx, ty] = pt(0, MOUTH_Y + 0.03 * o);
    const [bx, by] = pt(0, MOUTH_Y - 0.13 * o);
    ctx.fillStyle = rgba(0.25 + 0.4 * o);
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.quadraticCurveTo(tx, ty - (ty - ly) * 0.2, rx, ry);
    ctx.quadraticCurveTo(bx, by + (by - ry) * 0.3, lx, ly);
    ctx.fill();
  }

  #rings(ctx, cx, cy, S, rgba) {
    const { cur, t, level } = this;
    ctx.lineCap = "round";
    const rings = [
      { rr: 1.55, width: 1.5, segs: 3, gap: 0.55, dir: 1, sp: 0.3 },
      { rr: 1.72, width: 2.5, segs: 5, gap: 0.4, dir: -1, sp: 0.18 },
      { rr: 1.95, width: 1, segs: 72, gap: 0.6, dir: 1, sp: 0.05 },
    ];
    for (const ring of rings) {
      const rad = S * ring.rr;
      const rot = t * ring.sp * ring.dir * cur.spin;
      const seg = (Math.PI * 2) / ring.segs;
      ctx.strokeStyle = rgba(0.12 + cur.mesh * 0.22);
      ctx.lineWidth = ring.width;
      for (let i = 0; i < ring.segs; i++) {
        const a0 = rot + i * seg;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, a0, a0 + seg * (1 - ring.gap));
        ctx.stroke();
      }
    }
    if (level > 0.02) {
      ctx.strokeStyle = rgba(0.7);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, S * 1.4, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, level));
      ctx.stroke();
    }
  }
}
