'use strict';
/*
 * Gloopy — a squishy soft-body merge puzzle.
 *
 * Each blob is a ring of mass points (Verlet integration). Three constraints
 * keep it a blob: a pressure constraint holds its area (volume) constant, a
 * membrane keeps neighbouring points evenly spaced, and a weak shape-matching
 * pull slowly restores the round rest shape. Blobs collide point-vs-polygon,
 * so they compress, bulge and ooze into gaps while keeping their size.
 */
(() => {
  // ---------------------------------------------------------------- storage
  const store = {
    get(k, d) {
      try {
        const v = window.Android && Android.getItem ? Android.getItem(k) : localStorage.getItem(k);
        return v === null || v === undefined || v === '' ? d : v;
      } catch (e) { return d; }
    },
    set(k, v) {
      try {
        if (window.Android && Android.setItem) Android.setItem(k, String(v));
        else localStorage.setItem(k, String(v));
      } catch (e) { /* ignore */ }
    },
  };
  const vibrate = (ms) => {
    try {
      if (window.Android && Android.vibrate) Android.vibrate(ms);
      else if (navigator.vibrate) navigator.vibrate(ms);
    } catch (e) { /* ignore */ }
  };

  // ---------------------------------------------------------------- sound
  let actx = null;
  let soundOn = store.get('gloopy.sound', '1') === '1';
  let facesOn = store.get('gloopy.faces', '0') === '1';
  function audio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      actx = new AC();
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function tone(f0, f1, dur, type = 'sine', vol = 0.18, delay = 0) {
    if (!soundOn) return;
    const a = audio(); if (!a) return;
    const t = a.currentTime + delay;
    const o = a.createOscillator(), g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t); o.stop(t + dur + 0.02);
  }
  const sfx = {
    launch(power) { tone(420 + power * 400, 180, 0.12, 'sine', 0.14); },
    merge(k, chain) {
      const base = 200 * Math.pow(2, ((k + chain) % 12) / 6);
      tone(base, base * 1.9, 0.16, 'sine', 0.2);
      tone(base * 1.5, base * 2.6, 0.12, 'triangle', 0.07, 0.04);
    },
    squish() { tone(110, 60, 0.1, 'sine', 0.09); },
    warn() { tone(880, 860, 0.08, 'square', 0.035); },
    over() { tone(440, 110, 0.7, 'triangle', 0.18); tone(330, 80, 0.8, 'sine', 0.12, 0.1); },
    win() { [523, 659, 784, 1047].forEach((f, i) => tone(f, f * 1.01, 0.25, 'triangle', 0.14, i * 0.11)); },
  };

  // ---------------------------------------------------------------- seeded random (daily challenges)
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  // ---------------------------------------------------------------- canvas & layout
  const cv = document.getElementById('c');
  const ctx = cv.getContext('2d');
  const W = 400;           // world width (world units)
  let H = 760;             // world height, depends on screen aspect
  let scale = 1, offX = 0, offY = 0, dpr = 1;
  const JAR = { l: 16, r: W - 16, top: 0, bot: 0, rad: 22 };
  let jarWidth = 1;        // 1 = full width; daily "narrow jar" shrinks it
  let LAUNCH_Y = 122, DANGER_Y = 168, CEIL_Y = 60, BUMP_Y = 400;

  function layout() {
    const sw = window.innerWidth, sh = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    cv.width = Math.round(sw * dpr); cv.height = Math.round(sh * dpr);
    cv.style.width = sw + 'px'; cv.style.height = sh + 'px';
    scale = sw / W;
    H = sh / scale;
    if (H < 700) { scale = sh / 700; H = 700; }
    if (H > 960) H = 960;
    offX = (sw - W * scale) / 2;
    offY = (sh - H * scale) / 2;
    const hudWorld = 92 / scale;
    LAUNCH_Y = Math.max(140, hudWorld + 62);   // the shelf row
    CEIL_Y = LAUNCH_Y - 58;
    DANGER_Y = LAUNCH_Y + 70;
    JAR.top = DANGER_Y - 26;
    JAR.bot = H - 22;
    const half = (W / 2 - 16) * jarWidth;
    JAR.l = W / 2 - half; JAR.r = W / 2 + half;
    BUMP_Y = JAR.top + (JAR.bot - JAR.top) * 0.4;   // the two bumpers, one in each side wall
  }

  // ---------------------------------------------------------------- blob look
  // flat, bold colours on black
  const COLORS = [
    null,
    '#ff4d6d', // 2
    '#ff8a3d', // 4
    '#ffd23f', // 8
    '#b8f35a', // 16
    '#3ddc97', // 32
    '#2ec4f0', // 64
    '#4d7cff', // 128
    '#9b5cff', // 256
    '#f15bf7', // 512
    '#ff2e2e', // 1024
    '#ffffff', // 2048
    '#c8c8c8', // 4096
    '#8e8e8e', // 8192+
  ];
  const colorFor = (k) => COLORS[Math.min(k, COLORS.length - 1)];
  function shade(hex, f) { // f > 0 lightens, f < 0 darkens
    const n = parseInt(hex.slice(1), 16);
    let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    if (f >= 0) { r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
    else { r *= 1 + f; g *= 1 + f; b *= 1 + f; }
    return `rgb(${r | 0},${g | 0},${b | 0})`;
  }
  const PAL = COLORS.map((c) => c && { base: c, light: shade(c, 0.28), dark: shade(c, -0.35), rim: shade(c, -0.55) });
  const palFor = (k) => PAL[Math.min(k, PAL.length - 1)];
  const radiusFor = (k) => 19 + 7.6 * (k - 1); // k = log2(value)

  // ---------------------------------------------------------------- physics constants
  const GRAVITY = 1500;
  const SUB = 8;
  const DT = 1 / 60;
  const H_SUB = DT / SUB;
  const DAMP = 0.9997;
  // Thick water: every blob keeps its volume and holds together, but has almost no
  // stiffness of its own. Its skin can stretch a little for free, so under its own
  // weight it settles into a flat puddle (bigger blobs flatter), and nothing is sticky:
  // blobs slide off each other and off the glass.
  const PHYS = {
    shape: 0.0006,  // pull back to round: very low, and weaker still for big blobs
    pressure: 1,    // keep area / volume
    slack: 0.06,    // skin stretch that costs nothing...
    slackK: 0.015,  // ...plus this much per size step, so bigger blobs spread flatter
    stretch: 0.6,   // skin resisting stretch beyond the slack: surface tension
    crumple: 0.35,  // skin resisting compression: stops the outline wrinkling
    smooth: 0.08,   // irons out small bumps in the outline
    hydro: 0.008,   // liquid weight: flattens the top of a resting blob
    visc: 0.014,    // thickness: points are pulled towards their blob's own motion
    contactFr: 0.025, // blob on blob: sliding is barely slowed
    wallFr: 0.06,   // blob on glass
    floorFr: 0.12,  // blob on the floor
  };
  // bumpers: spring pistons in the side walls. Blobs press them back into the wall;
  // when both are pushed all the way in at the same time, the game is over.
  const BUMP = {
    depth: 22,      // how far a resting bumper sticks out of the wall
    half: 24,       // half the length of its straight face
    rad: 11,        // rounding of its ends
    mass: 320,      // heavier = harder to shove by a single impact
    spring: 110,    // pushes it back out (per unit of travel)
    preload: 4,     // extra push it already has when fully out
    hold: 0.4,      // seconds both must stay fully pushed in (not just bumped by a falling blob)
  };

  let nextId = 1;
  class Blob {
    constructor(x, y, k, vx = 0, vy = 0, startScale = 1) {
      this.id = nextId++;
      this.k = k;
      this.value = Math.pow(2, k);
      this.r = radiusFor(k);
      const n = this.n = 16 + Math.min(14, Math.round(k * 1.4));
      this.x = new Float64Array(n); this.y = new Float64Array(n);
      this.ox = new Float64Array(n); this.oy = new Float64Array(n);
      this.qx = new Float64Array(n); this.qy = new Float64Array(n);
      this.gx = new Float64Array(n); this.gy = new Float64Array(n);
      this.area0 = 0.5 * n * this.r * this.r * Math.sin(2 * Math.PI / n);
      this.edge0 = 2 * this.r * Math.sin(Math.PI / n);
      this.scale = startScale;
      this.mass = this.r * this.r;
      this.slack = 1 + PHYS.slack + PHYS.slackK * Math.min(k, 8);
      this.shapeK = PHYS.shape * (19 / this.r) * (19 / this.r);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        this.qx[i] = Math.cos(a); this.qy[i] = Math.sin(a);
        const px = x + this.qx[i] * this.r * startScale;
        const py = y + this.qy[i] * this.r * startScale;
        this.x[i] = px; this.y[i] = py;
        this.ox[i] = px - vx * H_SUB; this.oy[i] = py - vy * H_SUB;
      }
      this.cx = x; this.cy = y;
      this.minX = this.maxX = x; this.minY = this.maxY = y;
      this.age = 0;
      this.overT = 0;
      this.dead = false;
      this.blink = Math.random() * 4 + 1;
      this.landed = false;
      this.mode = 'jar';  // 'jar' (falls) or 'shelf' (floats on the top row)
      this.slot = -1;
      this.free = 0;      // seconds a shelf blob flies freely after a mixing shot
    }
    centroid() {
      let sx = 0, sy = 0; const n = this.n;
      for (let i = 0; i < n; i++) { sx += this.x[i]; sy += this.y[i]; }
      this.cx = sx / n; this.cy = sy / n;
    }
    velocity() {
      let vx = 0, vy = 0; const n = this.n;
      for (let i = 0; i < n; i++) { vx += this.x[i] - this.ox[i]; vy += this.y[i] - this.oy[i]; }
      return [vx / n / H_SUB, vy / n / H_SUB];
    }
    bounds() {
      let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; const n = this.n;
      for (let i = 0; i < n; i++) {
        const x = this.x[i], y = this.y[i];
        if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y;
      }
      this.minX = a; this.maxX = b; this.minY = c; this.maxY = d;
      // bounding circle around the box centre, for quick rejects
      const mx = (a + b) / 2, my = (c + d) / 2;
      let r2 = 0;
      for (let i = 0; i < n; i++) {
        const dx = this.x[i] - mx, dy = this.y[i] - my, q = dx * dx + dy * dy;
        if (q > r2) r2 = q;
      }
      this.bcx = mx; this.bcy = my; this.reach = Math.sqrt(r2);
    }
    area() {
      const n = this.n, x = this.x, y = this.y; let a = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) a += x[j] * y[i] - x[i] * y[j];
      return a * 0.5;
    }
    shapeMatch(stiff) {
      this.centroid();
      const n = this.n, cx = this.cx, cy = this.cy;
      let s = 0, c = 0;
      for (let i = 0; i < n; i++) {
        const px = this.x[i] - cx, py = this.y[i] - cy;
        const qx = this.qx[i], qy = this.qy[i];
        c += qx * px + qy * py;
        s += qx * py - qy * px;
      }
      const ang = Math.atan2(s, c);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const R = this.r * this.scale;
      for (let i = 0; i < n; i++) {
        const gx = cx + (ca * this.qx[i] - sa * this.qy[i]) * R;
        const gy = cy + (sa * this.qx[i] + ca * this.qy[i]) * R;
        this.x[i] += (gx - this.x[i]) * stiff;
        this.y[i] += (gy - this.y[i]) * stiff;
      }
    }
    // pressure: move every point along the outward normal so the area returns to rest
    pressure(stiff) {
      const n = this.n, x = this.x, y = this.y, gx = this.gx, gy = this.gy;
      const C = this.area() - this.area0 * this.scale * this.scale;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const p = i === 0 ? n - 1 : i - 1, q = i === n - 1 ? 0 : i + 1;
        gx[i] = 0.5 * (y[q] - y[p]); gy[i] = 0.5 * (x[p] - x[q]);
        sum += gx[i] * gx[i] + gy[i] * gy[i];
      }
      if (sum < 1e-9) return;
      const lam = -C / sum * stiff;
      for (let i = 0; i < n; i++) { x[i] += lam * gx[i]; y[i] += lam * gy[i]; }
    }
    // membrane: neighbouring points keep their rest spacing
    // liquid weight: pressure grows with depth, so the lower part of a resting blob
    // bulges out sideways and the area constraint pulls the top down: a flat puddle
    hydro(k) {
      const n = this.n, x = this.x, y = this.y, tx = this.gx;
      let top = Infinity; for (let i = 0; i < n; i++) if (y[i] < top) top = y[i];
      const s = k / this.r;
      let mx = 0;
      for (let i = 0; i < n; i++) {
        const p = i === 0 ? n - 1 : i - 1, q = i === n - 1 ? 0 : i + 1;
        const f = (y[i] - top) * s;
        tx[i] = 0.5 * (y[q] - y[p]) * f;
        mx += tx[i];
      }
      // sideways only, and purely internal: the blob spreads out, it is not pushed anywhere
      mx /= n;
      for (let i = 0; i < n; i++) x[i] += tx[i] - mx;
    }
    // membrane: neighbouring points stay between their rest spacing and a little more
    membrane(stretch, crumple) {
      const n = this.n, x = this.x, y = this.y, L = this.edge0 * this.scale;
      const Lmax = L * this.slack;
      for (let i = 0; i < n; i++) {
        const j = i === n - 1 ? 0 : i + 1;
        const dx = x[j] - x[i], dy = y[j] - y[i];
        const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
        let f;
        if (d > Lmax) f = (d - Lmax) / d * 0.5 * stretch;
        else if (d < L) f = (d - L) / d * 0.5 * crumple;
        else continue;
        x[i] += dx * f; y[i] += dy * f; x[j] -= dx * f; y[j] -= dy * f;
      }
    }
    // irons out small bumps and kinks in the outline without rounding the blob off
    // (a fourth-order smoothing: strong on short wiggles, almost nothing on the overall shape)
    smooth(k) {
      const n = this.n, x = this.x, y = this.y, lx = this.gx, ly = this.gy;
      for (let i = 0; i < n; i++) {
        const p = i === 0 ? n - 1 : i - 1, q = i === n - 1 ? 0 : i + 1;
        lx[i] = (x[p] + x[q]) * 0.5 - x[i]; ly[i] = (y[p] + y[q]) * 0.5 - y[i];
      }
      let px = lx[n - 1], py = ly[n - 1];
      const fx = lx[0], fy = ly[0];
      for (let i = 0; i < n; i++) {
        const qx = i === n - 1 ? fx : lx[i + 1], qy = i === n - 1 ? fy : ly[i + 1];
        const cx = lx[i], cy = ly[i];
        x[i] -= ((px + qx) * 0.5 - cx) * k; y[i] -= ((py + qy) * 0.5 - cy) * k;
        px = cx; py = cy;
      }
    }
    // viscosity: each point's velocity is drawn towards the blob's mean velocity,
    // so the blob flows as one thick body instead of wobbling like jelly
    viscous(k) {
      const n = this.n; let vx = 0, vy = 0;
      for (let i = 0; i < n; i++) { vx += this.x[i] - this.ox[i]; vy += this.y[i] - this.oy[i]; }
      vx /= n; vy /= n;
      for (let i = 0; i < n; i++) {
        this.ox[i] += ((this.x[i] - this.ox[i]) - vx) * k;
        this.oy[i] += ((this.y[i] - this.oy[i]) - vy) * k;
      }
    }
    // how far the outline is from round (drives the squint face and squish sound)
    deformation() {
      const n = this.n; let dev = 0; const R = this.r * this.scale;
      for (let i = 0; i < n; i++) dev += Math.abs(Math.hypot(this.x[i] - this.cx, this.y[i] - this.cy) - R);
      return dev / n / R;
    }
  }

  // ---------------------------------------------------------------- physics
  function integrate(b) {
    const shelf = b.mode === 'shelf';
    const n = b.n, g = shelf ? 0 : GRAVITY * H_SUB * H_SUB, damp = shelf ? 0.9985 : DAMP;
    for (let i = 0; i < n; i++) {
      const vx = (b.x[i] - b.ox[i]) * damp, vy = (b.y[i] - b.oy[i]) * damp;
      b.ox[i] = b.x[i]; b.oy[i] = b.y[i];
      b.x[i] += vx; b.y[i] += vy + g;
    }
  }

  // the glass is slippery: blobs slide down and along it
  function walls(b) {
    const n = b.n, L = JAR.l, R = JAR.r, B = JAR.bot;
    const jar = b.mode === 'jar';
    const fr = jar ? PHYS.floorFr : 0.3, wallFr = jar ? PHYS.wallFr : 0.3;
    let hit = 0;
    const C = b.mode === 'shelf' ? CEIL_Y : -1e9;
    for (let i = 0; i < n; i++) {
      if (b.y[i] < C) { b.y[i] = C; if (b.oy[i] < C) b.oy[i] = C + (C - b.oy[i]) * 0.4; }
      if (b.x[i] < L) {
        b.x[i] = L; b.oy[i] = b.y[i] - (b.y[i] - b.oy[i]) * (1 - wallFr);
        if (b.ox[i] < L) b.ox[i] = L;
      } else if (b.x[i] > R) {
        b.x[i] = R; b.oy[i] = b.y[i] - (b.y[i] - b.oy[i]) * (1 - wallFr);
        if (b.ox[i] > R) b.ox[i] = R;
      }
      if (b.y[i] > B) {
        const v = b.y[i] - b.oy[i]; if (v > hit) hit = v;
        b.y[i] = B; b.ox[i] = b.x[i] - (b.x[i] - b.ox[i]) * (1 - fr);
        if (b.oy[i] > B) b.oy[i] = B;
      }
    }
    return hit / H_SUB;
  }

  // Push points of A that are inside polygon B back out; returns true on contact.
  // Nothing sticks: touching blobs only push, and slide past each other easily.
  function collidePoints(A, B, wA, wB) {
    if (A.maxX < B.minX || A.minX > B.maxX || A.maxY < B.minY || A.minY > B.maxY) return false;
    const n = A.n, m = B.n;
    const bx = B.x, by = B.y;
    let contact = false;
    for (let i = 0; i < n; i++) {
      const px = A.x[i], py = A.y[i];
      if (px < B.minX || px > B.maxX || py < B.minY || py > B.maxY) continue;
      const qx = px - B.bcx, qy = py - B.bcy, rr = B.reach;
      if (qx * qx + qy * qy > rr * rr) continue;
      let inside = false;
      for (let j = 0, k = m - 1; j < m; k = j++) {
        const yj = by[j], yk = by[k];
        if ((yj > py) !== (yk > py)) {
          const xint = bx[j] + (py - yj) * (bx[k] - bx[j]) / (yk - yj);
          if (px < xint) inside = !inside;
        }
      }
      if (!inside) continue;
      contact = true;
      let best = Infinity, bj = 0, bt = 0, bcx = 0, bcy = 0;
      for (let j = 0; j < m; j++) {
        const j2 = j + 1 === m ? 0 : j + 1;
        const ex = bx[j2] - bx[j], ey = by[j2] - by[j];
        const len2 = ex * ex + ey * ey || 1e-9;
        let t = ((px - bx[j]) * ex + (py - by[j]) * ey) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = bx[j] + ex * t, cy = by[j] + ey * t;
        const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
        if (d2 < best) { best = d2; bj = j; bt = t; bcx = cx; bcy = cy; }
      }
      const dx = (bcx - px) * 1.02, dy = (bcy - py) * 1.02;
      A.x[i] += dx * wA; A.y[i] += dy * wA;
      const j2 = bj + 1 === m ? 0 : bj + 1;
      const lam = 1 / ((1 - bt) * (1 - bt) + bt * bt);
      const f0 = (1 - bt) * lam * wB, f1 = bt * lam * wB;
      B.x[bj] -= dx * f0; B.y[bj] -= dy * f0;
      B.x[j2] -= dx * f1; B.y[j2] -= dy * f1;
      // a touch of friction along the contact so piles can settle
      const evx = ((B.x[bj] - B.ox[bj]) * (1 - bt) + (B.x[j2] - B.ox[j2]) * bt);
      const evy = ((B.y[bj] - B.oy[bj]) * (1 - bt) + (B.y[j2] - B.oy[j2]) * bt);
      const rvx = (A.x[i] - A.ox[i]) - evx, rvy = (A.y[i] - A.oy[i]) - evy;
      A.ox[i] += rvx * PHYS.contactFr * wA * 2; A.oy[i] += rvy * PHYS.contactFr * wA * 2;
    }
    return contact;
  }

  // ---------------------------------------------------------------- bumpers
  // Each bumper is a rounded piston whose face sits `d` units out of its wall
  // (0 = pushed flush into the wall, BUMP.depth = fully out).
  const bumpers = [{ side: -1, d: BUMP.depth, od: BUMP.depth, t: 0 }, { side: 1, d: BUMP.depth, od: BUMP.depth, t: 0 }];
  function resetBumpers() { for (const p of bumpers) { p.d = p.od = BUMP.depth; p.t = 0; } }
  const bumpAxisX = (p) => p.side < 0 ? JAR.l + p.d - BUMP.rad : JAR.r - p.d + BUMP.rad;

  function moveBumpers() {
    const h2 = H_SUB * H_SUB;
    for (const p of bumpers) {
      const v = (p.d - p.od) * 0.95;
      p.od = p.d;
      p.d += v + BUMP.spring * (BUMP.depth + BUMP.preload - p.d) * h2;
      if (p.d > BUMP.depth) { p.d = BUMP.depth; if (p.od > p.d) p.od = p.d; }
      else if (p.d < 0) { p.d = 0; if (p.od < 0) p.od = 0; }
    }
  }

  function collideBumpers(b) {
    const rad = BUMP.rad, top = BUMP_Y - BUMP.half, bot = BUMP_Y + BUMP.half;
    if (b.maxY < top - rad || b.minY > bot + rad) return;
    const mp = b.mass / b.n, wP = BUMP.mass / (BUMP.mass + mp), wB = mp / (BUMP.mass + mp);
    for (const p of bumpers) {
      const ax = bumpAxisX(p);
      if (p.side < 0 ? b.minX > ax + rad : b.maxX < ax - rad) continue;
      for (let i = 0; i < b.n; i++) {
        const y = b.y[i], x = b.x[i];
        const cy = y < top ? top : y > bot ? bot : y;
        const dx = x - ax, dy = y - cy, d2 = dx * dx + dy * dy;
        if (d2 >= rad * rad) continue;
        const d = Math.sqrt(d2) || 1e-6, pen = rad - d;
        const nx = dx / d, ny = dy / d;
        b.x[i] += nx * pen * wP; b.y[i] += ny * pen * wP;
        const into = p.side < 0 ? nx : -nx;           // how square-on the push is
        if (into > 0) p.d = Math.max(0, p.d - pen * wB * into);
      }
    }
  }

  // Thick liquid doesn't splash: a blob that has been in the jar for a moment can't
  // be flung upwards (squeezed by a hard shot, or by a merge next to it) or move
  // faster than a long fall.
  const UP_MAX = 420, SPEED_MAX = 1700;
  function calm(b) {
    let [vx, vy] = b.velocity();
    let dvx = 0, dvy = 0;
    if (vy < -UP_MAX) { dvy = -UP_MAX - vy; vy = -UP_MAX; }
    const sp = Math.hypot(vx, vy);
    if (sp > SPEED_MAX) { const f = SPEED_MAX / sp; dvx += vx * (f - 1); dvy += vy * (f - 1); }
    if (!dvx && !dvy) return;
    const ox = dvx * H_SUB, oy = dvy * H_SUB;
    for (let i = 0; i < b.n; i++) { b.ox[i] -= ox; b.oy[i] -= oy; }
  }

  // safety net: if two centres get far too close, shove them apart
  function separateCores(A, B) {
    const dx = B.cx - A.cx, dy = B.cy - A.cy;
    const d = Math.hypot(dx, dy) || 0.001;
    const minD = (A.r * A.scale + B.r * B.scale) * 0.5;
    if (d >= minD) return;
    const push = (minD - d), nx = dx / d, ny = dy / d;
    const tot = A.mass + B.mass, wa = B.mass / tot, wb = A.mass / tot;
    // moved without gaining speed, so the correction can't fling a blob
    const ax = nx * push * wa, ay = ny * push * wa, bx = nx * push * wb, by = ny * push * wb;
    for (let i = 0; i < A.n; i++) { A.x[i] -= ax; A.y[i] -= ay; A.ox[i] -= ax; A.oy[i] -= ay; }
    for (let i = 0; i < B.n; i++) { B.x[i] += bx; B.y[i] += by; B.ox[i] += bx; B.oy[i] += by; }
  }

  // ---------------------------------------------------------------- daily challenges
  const DAILY_TYPES = [
    {
      id: 'reach', name: 'Grow big',
      make: (r) => ({ target: pick(r, [7, 8, 8, 9]) }),
      desc: (c) => `Make a ${2 ** c.target} blob.`,
    },
    {
      id: 'score', name: 'Point rush',
      make: (r) => { const drops = pick(r, [30, 40, 50]); return { drops, score: Math.round(drops * pick(r, [20, 24, 28]) / 10) * 10 }; },
      desc: (c) => `Score ${c.score} points in ${c.drops} shots.`,
    },
    {
      id: 'chain', name: 'Chain reaction',
      make: (r) => ({ chain: pick(r, [3, 3, 3, 4]) }),
      desc: (c) => `Set off ${c.chain} merges from a single shot.`,
    },
    {
      id: 'gentle', name: 'Soft touch',
      make: (r) => ({ target: pick(r, [7, 8]), noFlick: true }),
      desc: (c) => `Make a ${2 ** c.target} blob. Power is locked to 1, so every shot is gentle.`,
    },
    {
      id: 'slam', name: 'Slam jam',
      make: (r) => ({ target: pick(r, [7, 8]), allSlam: true }),
      desc: (c) => `Make a ${2 ** c.target} blob. Every shot fires at full power.`,
    },
    {
      id: 'narrow', name: 'Tight squeeze',
      make: (r) => ({ target: pick(r, [7, 8]), width: 0.74 }),
      desc: (c) => `Make a ${2 ** c.target} blob in a narrow jar.`,
    },
    {
      id: 'bigdrops', name: 'Heavy load',
      make: (r) => ({ target: pick(r, [8, 9]), minK: 2 }),
      desc: (c) => `Make a ${2 ** c.target} blob. No 2s today: blobs start at 4.`,
    },
  ];
  function pick(r, arr) { return arr[Math.floor(r() * arr.length) % arr.length]; }

  const rawTypeIndex = (key) => Math.floor(mulberry32(hashStr('gloopy-type-' + key))() * DAILY_TYPES.length);
  function todaysChallenge(date = new Date()) {
    const key = dayKey(date);
    const r = mulberry32(hashStr('gloopy-daily-' + key));
    // never the same kind of challenge two days in a row
    const prev = new Date(date); prev.setDate(prev.getDate() - 1);
    let ti = rawTypeIndex(key);
    if (ti === rawTypeIndex(dayKey(prev))) ti = (ti + 1 + Math.floor(r() * (DAILY_TYPES.length - 1))) % DAILY_TYPES.length;
    const type = DAILY_TYPES[ti];
    const c = Object.assign({ key, type: type.id, name: type.name }, type.make(r));
    c.text = type.desc(c);
    c.seed = hashStr('gloopy-seq-' + key);
    return c;
  }
  function doneDays() {
    try { return JSON.parse(store.get('gloopy.daily.done', '[]')) || []; } catch (e) { return []; }
  }
  function markDone(key) {
    const days = doneDays();
    if (!days.includes(key)) days.push(key);
    while (days.length > 400) days.shift();
    store.set('gloopy.daily.done', JSON.stringify(days));
  }
  function streak() {
    const set = new Set(doneDays());
    const d = new Date();
    if (!set.has(dayKey(d))) d.setDate(d.getDate() - 1); // today not done yet: streak still alive from yesterday
    let n = 0;
    while (set.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }

  // ---------------------------------------------------------------- game state
  const FONT = '"Unb", "Arial Black", sans-serif';
  const SPILL_TIME = 2;    // seconds a settled blob may sit above the jar's rim
  const SLOTS = 3;
  const POWER_LEN = [34, 72, 110, 148];      // arrow stretch needed for power 1..4 (world units)
  const POWER_SPEED = [420, 900, 1500, 2300];
  const S = {
    state: 'menu',     // menu | play | paused | over | won
    mode: 'classic',   // classic | daily
    daily: null,
    rng: Math.random,
    blobs: [],
    shelf: [null, null, null],
    slotT: [0, 0, 0],
    score: 0,
    best: parseInt(store.get('gloopy.best', '0'), 10) || 0,
    maxK: 1,
    aim: null,         // { blob, sx, sy, dx, dy, level }
    particles: [],
    rings: [],
    popups: [],
    danger: 0,
    warnT: 0,
    time: 0,
    shake: 0,
    chain: 0,
    bestChain: 0,
    dropsLeft: Infinity,
    quietT: 0,
    squishT: 0,
    spawnT: 0,
    knock: 0,
    hint: store.get('gloopy.hinted2', '') !== '1',
  };
  const attract = () => S.state === 'menu';
  const slotX = (i) => JAR.l + (JAR.r - JAR.l) * (i + 0.5) / SLOTS;

  function rollK() {
    const r = S.rng();
    const minK = S.daily && S.daily.minK ? S.daily.minK : 1;
    const top = Math.min(5, Math.max(3, S.maxK - 3));
    let k;
    if (r < 0.38) k = 1;
    else if (r < 0.66) k = 2;
    else if (r < 0.86) k = Math.min(3, top);
    else if (r < 0.97) k = Math.min(4, top);
    else k = top;
    return k + minK - 1;
  }

  function setVel(b, vx, vy) {
    for (let i = 0; i < b.n; i++) { b.ox[i] = b.x[i] - vx * H_SUB; b.oy[i] = b.y[i] - vy * H_SUB; }
  }

  function putOnShelf(i, k, grow = true) {
    const b = new Blob(slotX(i), LAUNCH_Y, k, 0, 0, grow ? 0.35 : 1);
    b.mode = 'shelf'; b.slot = i; b.landed = true;
    S.shelf[i] = b;
    S.blobs.push(b);
    return b;
  }

  function fillShelf() {
    for (let i = 0; i < SLOTS; i++) if (!S.shelf[i]) putOnShelf(i, rollK());
  }

  function resetBoard() {
    S.blobs = []; S.particles = []; S.popups = []; S.rings = [];
    S.shelf = [null, null, null]; S.slotT = [0, 0, 0];
    S.score = 0; S.maxK = 1; S.danger = 0; S.knock = 0; S.bothT = 0;
    resetBumpers();
    S.chain = 0; S.bestChain = 0; S.quietT = 0;
    S.aim = null;
  }

  function startPlay() {
    S.state = 'play';
    setState();
    updateHud();
  }

  function newGame() {
    S.mode = 'classic'; S.daily = null; S.rng = Math.random; S.dropsLeft = Infinity;
    jarWidth = 1; layout();
    resetBoard();
    fillShelf();
    store.set('gloopy.save', '');
    startPlay();
  }

  function newDaily() {
    const c = todaysChallenge();
    S.mode = 'daily'; S.daily = c; S.rng = mulberry32(c.seed);
    S.dropsLeft = c.drops || Infinity;
    jarWidth = c.width || 1; layout();
    resetBoard();
    S.maxK = c.minK || 1;
    fillShelf();
    startPlay();
  }

  function saveGame() {
    if (S.mode !== 'classic') return;
    if (S.state !== 'play' && S.state !== 'paused') return;
    const data = {
      v: 2, score: S.score, maxK: S.maxK,
      shelf: S.shelf.map(b => (b && !b.dead ? b.k : 0)),
      blobs: S.blobs.filter(b => !b.dead && b.mode === 'jar').map(b => [Math.round(b.cx * 10) / 10, Math.round(b.cy * 10) / 10, b.k]),
    };
    store.set('gloopy.save', JSON.stringify(data));
  }

  function loadGame() {
    try {
      const raw = store.get('gloopy.save', '');
      if (!raw) return false;
      const d = JSON.parse(raw);
      if (!d || d.v !== 2) return false;
      S.mode = 'classic'; S.daily = null; S.rng = Math.random; S.dropsLeft = Infinity;
      jarWidth = 1; layout();
      resetBoard();
      S.blobs = d.blobs.map(([x, y, k]) => {
        const r = radiusFor(k);
        const b = new Blob(Math.min(Math.max(x, JAR.l + r), JAR.r - r), Math.max(DANGER_Y + r, Math.min(y, JAR.bot - r)), k);
        b.age = 5; b.landed = true; return b;
      });
      S.score = d.score; S.maxK = d.maxK;
      d.shelf.forEach((k, i) => { if (k) putOnShelf(i, k, false); });
      fillShelf();
      startPlay();
      return true;
    } catch (e) { return false; }
  }

  // fire a shelf blob. Downward shots go into the jar; sideways/upward shots stay
  // on the shelf so they can mix with another shelf blob.
  function shoot(b, dirX, dirY, level) {
    if (S.daily && S.daily.noFlick) level = 1;
    if (S.daily && S.daily.allSlam) level = 4;
    const sp = POWER_SPEED[level - 1];
    if (dirY > 0.3) {
      if (S.dropsLeft <= 0) return;
      S.shelf[b.slot] = null; S.slotT[b.slot] = 0.5;
      b.mode = 'jar'; b.slot = -1; b.age = 0; b.landed = false; b.free = 0;
      setVel(b, dirX * sp, dirY * sp);
      S.chain = 0; S.quietT = 0;
      if (S.dropsLeft !== Infinity) S.dropsLeft--;
      if (S.hint) { S.hint = false; store.set('gloopy.hinted2', '1'); }
    } else {
      b.free = 0.75;
      setVel(b, dirX * sp, dirY * sp);
    }
    sfx.launch(level / 4);
    vibrate(8 + level * 4);
    updateHud();
  }

  function burst(x, y, k, r) {
    const col = colorFor(k);
    S.rings.push({ x, y, r0: r * 0.7, r1: r * 1.9, t: 0, life: 0.42, c: col, w: Math.max(3, r * 0.12) });
    const n = 6 + Math.min(10, k);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4, sp = 160 + Math.random() * 200;
      S.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.4 + Math.random() * 0.25, t: 0, r: 2.5 + Math.random() * 3, c: col });
    }
  }

  function merge(A, B) {
    A.dead = B.dead = true;
    const tot = A.mass + B.mass;
    const x = (A.cx * A.mass + B.cx * B.mass) / tot;
    const y = (A.cy * A.mass + B.cy * B.mass) / tot;
    const [avx, avy] = A.velocity(), [bvx, bvy] = B.velocity();
    const vx = (avx * A.mass + bvx * B.mass) / tot;
    const k = A.k + 1;
    let nb;
    if (A.mode === 'shelf') {
      // mixed on the shelf: the result stays up top, in the slot of the blob that was hit
      const keep = A.free > 0 && !(B.free > 0) ? B : A;
      const other = keep === A ? B : A;
      S.shelf[other.slot] = null; S.slotT[other.slot] = 0.6;
      nb = new Blob(x, y, k, vx * 0.3, 0, 0.72);
      nb.mode = 'shelf'; nb.slot = keep.slot; nb.landed = true;
      S.shelf[keep.slot] = nb;
      if (S.aim && (S.aim.blob === A || S.aim.blob === B)) S.aim = null;
    } else {
      const vy = (avy * A.mass + bvy * B.mass) / tot - 120;
      nb = new Blob(x, y, k, vx, vy, 0.72);
      nb.age = Math.max(A.age, B.age);
      nb.landed = true;
    }
    S.blobs.push(nb);
    burst(x, y, k, nb.r);
    if (attract()) return;
    S.score += nb.value;
    if (k > S.maxK) S.maxK = k;
    S.chain++; S.quietT = 0;
    if (S.chain > S.bestChain) S.bestChain = S.chain;
    S.popups.push({ x, y: y - nb.r * 0.5, text: '+' + nb.value, chain: S.chain, t: 0, k });
    if (k >= 7) S.shake = Math.min(10, 2 + k * 0.8);
    sfx.merge(k, S.chain);
    vibrate(k >= 8 ? 35 : 15);
    updateHud(true);
  }

  // shelf blobs float home to their slot unless they are flying after a mixing shot
  function anchor(b) {
    if (b.free > 0) return;
    b.centroid();
    let tx = slotX(b.slot), ty = LAUNCH_Y;
    const a = S.aim;
    if (a && a.blob === b && a.level > 0) {
      // slingshot: the blob pulls back against the stretched arrow
      const len = Math.hypot(a.dx, a.dy) || 1;
      tx -= a.dx / len * a.level * 4; ty -= a.dy / len * a.level * 4;
    }
    const dx = (tx - b.cx) * 0.012, dy = (ty - b.cy) * 0.012;
    for (let i = 0; i < b.n; i++) {
      b.x[i] += dx; b.y[i] += dy;
      b.ox[i] += (b.x[i] - b.ox[i]) * 0.02; b.oy[i] += (b.y[i] - b.oy[i]) * 0.02;
    }
  }

  function step() {
    const blobs = S.blobs;
    for (const b of blobs) {
      if (b.scale < 1) b.scale = Math.min(1, b.scale + DT * 1.6);
      b.age += DT;
      if (b.free > 0) b.free -= DT;
    }
    for (let i = 0; i < SLOTS; i++) {
      if (!S.shelf[i] && S.state === 'play') {
        S.slotT[i] -= DT;
        if (S.slotT[i] <= 0) putOnShelf(i, rollK());
      }
    }
    const mergeCand = [];
    let impact = 0;
    for (let s = 0; s < SUB; s++) {
      moveBumpers();
      for (const b of blobs) { integrate(b); if (b.mode === 'shelf') anchor(b); }
      for (const b of blobs) {
        b.viscous(PHYS.visc);
        b.membrane(PHYS.stretch, PHYS.crumple);
        b.smooth(PHYS.smooth);
        if (b.mode === 'jar') b.hydro(PHYS.hydro);
        b.pressure(PHYS.pressure);
        b.shapeMatch(b.shapeK);
        b.bounds();
      }
      const n = blobs.length;
      for (let i = 0; i < n; i++) {
        const A = blobs[i];
        for (let j = i + 1; j < n; j++) {
          const B = blobs[j];
          if (A.maxX < B.minX || A.minX > B.maxX || A.maxY < B.minY || A.minY > B.maxY) continue;
          // heavier blobs give way less, but never so little that a big blob crushes a small one
          const tot = A.mass + B.mass, wa = Math.min(0.75, Math.max(0.25, B.mass / tot)), wb = 1 - wa;
          const c1 = collidePoints(A, B, wa, wb);
          const c2 = collidePoints(B, A, wb, wa);
          if (c1 || c2) {
            if (s === SUB - 1) {
              A.centroid(); B.centroid(); separateCores(A, B);
              if (A.k === B.k && A.mode === B.mode) mergeCand.push([A, B]);
            }
            if (!A.landed || !B.landed) {
              const [, va] = A.velocity(), [, vb] = B.velocity();
              impact = Math.max(impact, Math.abs(va - vb));
              A.landed = B.landed = true;
            }
          }
        }
      }
      for (const b of blobs) {
        b.pressure(PHYS.pressure);   // second volume pass, after the pushing about
        if (b.mode === 'jar') collideBumpers(b);
        const hit = walls(b);
        if (hit > 0 && !b.landed) { impact = Math.max(impact, hit); b.landed = true; }
        b.bounds();
      }
    }
    for (const b of blobs) { b.centroid(); if (b.mode === 'jar' && b.age > 0.35) calm(b); }
    S.squishT -= DT;
    if (!attract() && impact > 500 && S.squishT <= 0) { sfx.squish(); S.squishT = 0.1; }

    for (let i = 0; i < blobs.length; i++) {
      for (let j = i + 1; j < blobs.length; j++) {
        const A = blobs[i], B = blobs[j];
        if (A.k !== B.k || A.mode !== B.mode) continue;
        // shelf blobs only mix when one of them was shot at the other
        if (A.mode === 'shelf' && !(A.free > 0 || B.free > 0)) continue;
        const d = Math.hypot(A.cx - B.cx, A.cy - B.cy);
        if (d < (A.r * A.scale + B.r * B.scale) + 1.5) mergeCand.push([A, B]);
      }
    }
    for (const [A, B] of mergeCand) {
      if (A.dead || B.dead) continue;
      if (A.mode === 'shelf' && !(A.free > 0 || B.free > 0)) continue;
      merge(A, B);
    }
    if (mergeCand.length) S.blobs = S.blobs.filter(b => !b.dead);
    S.quietT += DT;

    // loss check: both bumpers pushed all the way into the walls at the same time.
    // (Backstop: a settled blob heaped above the jar's rim also ends the game.)
    const pushL = 1 - bumpers[0].d / BUMP.depth, pushR = 1 - bumpers[1].d / BUMP.depth;
    const both = pushL > 0.97 && pushR > 0.97;
    S.bothT = both ? (S.bothT || 0) + DT : 0;
    let spill = 0;
    for (const b of S.blobs) {
      if (b.mode !== 'jar' || b.age < 1.3) { b.overT = 0; continue; }
      if (b.minY < JAR.top - 8) b.overT += DT; else b.overT = 0;
      if (b.overT > spill) spill = b.overT;
    }
    const lost = S.bothT >= BUMP.hold || spill >= SPILL_TIME;
    if (attract()) {
      if (lost) {
        for (const b of S.blobs) burst(b.cx, b.cy, b.k, b.r);
        S.blobs = []; S.bothT = 0;
      }
      return;
    }
    S.danger = Math.min(pushL, pushR);
    if (S.danger > 0.75 && S.state === 'play') {
      S.warnT -= DT;
      if (S.warnT <= 0) { sfx.warn(); S.warnT = 0.55 - (S.danger - 0.75) * 1.2; }
    }
    if (S.mode === 'daily') checkDaily();
    if (S.state === 'play' && lost) gameOver();
  }

  function dailyProgress() {
    const c = S.daily; if (!c) return null;
    if (c.type === 'score') return { label: `goal ${c.score} · shots left`, value: String(S.dropsLeft), done: S.score >= c.score };
    if (c.type === 'chain') return { label: 'best chain', value: `${S.bestChain} / ${c.chain}`, done: S.bestChain >= c.chain };
    return { label: 'goal', value: `${2 ** S.maxK} / ${2 ** c.target}`, done: S.maxK >= c.target };
  }

  function checkDaily() {
    const p = dailyProgress();
    if (p.done) { winDaily(); return; }
    if (S.dropsLeft <= 0 && S.quietT > 2.5) failDaily('out of shots');
  }

  function endScreen(id, delay) {
    S.aim = null;
    setState();
    setTimeout(() => { if (S.state === 'over' || S.state === 'won') show(id); }, delay);
  }

  function winDaily() {
    S.state = 'won';
    markDone(S.daily.key);
    sfx.win(); vibrate(60);
    $('wonStreak').textContent = streak();
    $('wonText').textContent = S.daily.text;
    endScreen('won', 700);
  }

  function failDaily(reason) {
    S.state = 'over';
    S.knock = reason === 'overflow' ? 1 : 0;
    sfx.over(); vibrate(120);
    $('overKicker').textContent = 'daily · failed';
    $('overTitle').textContent = reason;
    $('overTitle').className = 'word';
    $('overSub').textContent = S.daily.text;
    $('btnAgainLbl').textContent = 'retry';
    endScreen('over', 1100);
  }

  function gameOver() {
    if (S.mode === 'daily') { failDaily('overflow'); return; }
    S.state = 'over';
    S.knock = 1;
    store.set('gloopy.save', '');
    const isBest = S.score > S.best;
    if (isBest) { S.best = S.score; store.set('gloopy.best', S.best); }
    sfx.over(); vibrate(120);
    $('overKicker').textContent = isBest ? 'overflow · new best' : 'overflow';
    $('overTitle').textContent = S.score;
    $('overTitle').className = 'num';
    $('overSub').textContent = `biggest ${2 ** S.maxK}   ·   best ${S.best}`;
    $('btnAgainLbl').textContent = 'again';
    updateHud();
    endScreen('over', 1100);
  }

  // ---------------------------------------------------------------- rendering
  function drawBackground() {
    ctx.fillStyle = '#060606';
    ctx.fillRect(-offX / scale - 20, -offY / scale - 20, (cv.width / dpr) / scale + 40, (cv.height / dpr) / scale + 40);
  }

  function drawJar() {
    const { l, r, top, bot } = JAR;
    const rad = 26;
    ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.strokeStyle = '#262626';
    ctx.beginPath();
    ctx.moveTo(l - 2, top);
    ctx.lineTo(l - 2, bot - rad);
    ctx.quadraticCurveTo(l - 2, bot + 2, l + rad, bot + 2);
    ctx.lineTo(r - rad, bot + 2);
    ctx.quadraticCurveTo(r + 2, bot + 2, r + 2, bot - rad);
    ctx.lineTo(r + 2, top);
    ctx.stroke();
  }

  function mixHex(a, b, t) {
    const A = parseInt(a.slice(1), 16), B = parseInt(b.slice(1), 16);
    const ch = (sh) => Math.round(((A >> sh) & 255) + ((((B >> sh) & 255) - ((A >> sh) & 255)) * t));
    return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
  }

  // the bumpers: flat pistons in the walls that turn red as they are pushed in
  function drawBumpers() {
    const rad = BUMP.rad, hh = BUMP.half + rad, y0 = BUMP_Y - hh;
    const alarm = S.danger > 0.75 ? 0.5 + 0.5 * Math.sin(S.time * 22) : 0;
    for (const p of bumpers) {
      const push = 1 - p.d / BUMP.depth;
      // housing the piston slides into
      ctx.fillStyle = '#121212';
      const hx = p.side < 0 ? JAR.l - 16 : JAR.r + 2;
      roundRectPath(hx, y0 - 4, 14, hh * 2 + 8, 5); ctx.fill();
      // the piston itself
      let col = mixHex('#2c2c2c', '#ff2e2e', Math.min(1, push * push * 1.15));
      if (S.knock > 0) col = Math.sin(S.knock * 30) > 0 ? '#ff2e2e' : '#ffffff';
      else if (alarm && push > 0.75) col = mixHex('#ff2e2e', '#ffffff', alarm * 0.6);
      ctx.fillStyle = col;
      const face = p.side < 0 ? JAR.l + p.d : JAR.r - p.d;
      const x0 = p.side < 0 ? JAR.l - 12 : face, x1 = p.side < 0 ? face : JAR.r + 12;
      roundRectPath(x0, y0, Math.max(rad, x1 - x0), hh * 2, rad); ctx.fill();
      // travel mark: a notch on the housing that the piston face meets when fully in
      ctx.fillStyle = push > 0.97 ? '#ffffff' : '#3a3a3a';
      const mx = p.side < 0 ? JAR.l - 9 : JAR.r + 5;
      ctx.fillRect(mx, BUMP_Y - 1, 4, 2);
    }
  }

  function roundRectPath(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y);
    ctx.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    ctx.lineTo(x + w, y + h - r);
    ctx.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    ctx.lineTo(x + r, y + h);
    ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    ctx.lineTo(x, y + r);
    ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    ctx.closePath();
  }

  // smooth closed outline through the blob's points, optionally shrunk/offset
  function blobPath(b, s = 1, ox = 0, oy = 0) {
    const n = b.n, cx = b.cx, cy = b.cy;
    const X = (i) => cx + (b.x[i] - cx) * s + ox, Y = (i) => cy + (b.y[i] - cy) * s + oy;
    ctx.beginPath();
    let mx = (X(n - 1) + X(0)) / 2, my = (Y(n - 1) + Y(0)) / 2;
    ctx.moveTo(mx, my);
    for (let i = 0; i < n; i++) {
      const i2 = i + 1 === n ? 0 : i + 1;
      const xi = X(i), yi = Y(i);
      mx = (xi + X(i2)) / 2; my = (yi + Y(i2)) / 2;
      ctx.quadraticCurveTo(xi, yi, mx, my);
    }
    ctx.closePath();
  }

  function drawFace(b, cx, cy, R, squint, look) {
    const eyeY = cy - R * 0.4;
    const ex = R * 0.22, er = Math.max(1.8, R * 0.075);
    const blinking = (S.time + b.blink) % 4.2 < 0.12;
    const lx = Math.cos(look) * er * 0.4, ly = Math.sin(look) * er * 0.4;
    ctx.fillStyle = '#060606'; ctx.strokeStyle = '#060606';
    ctx.lineWidth = Math.max(1.6, er * 0.6); ctx.lineCap = 'round';
    for (const sx of [-1, 1]) {
      const x = cx + sx * ex;
      ctx.beginPath();
      if (squint) {
        ctx.moveTo(x + er * 0.9 * sx, eyeY - er * 0.8); ctx.lineTo(x - er * 0.6 * sx, eyeY);
        ctx.lineTo(x + er * 0.9 * sx, eyeY + er * 0.8); ctx.stroke();
      } else if (blinking) {
        ctx.moveTo(x - er, eyeY); ctx.lineTo(x + er, eyeY); ctx.stroke();
      } else {
        ctx.arc(x + lx, eyeY + ly, er, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function drawNumber(k, cx, cy, R) {
    const txt = String(2 ** k);
    const fs = R * (txt.length === 1 ? 0.92 : txt.length === 2 ? 0.72 : txt.length === 3 ? 0.55 : 0.42);
    ctx.font = `800 ${fs}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const y = (facesOn ? cy + R * 0.16 : cy) + fs * 0.06;
    ctx.fillStyle = '#060606';
    ctx.fillText(txt, cx, y);
  }

  function drawFlat(b) {
    ctx.fillStyle = colorFor(b.k);
    ctx.fill();
  }

  function drawBlob(b) {
    const R = b.r * b.scale;
    blobPath(b);
    drawFlat(b);
    if (facesOn) {
      const [vx, vy] = b.velocity();
      const fast = Math.hypot(vx, vy) > 60;
      drawFace(b, b.cx, b.cy, R, b.deformation() > 0.07 || b.scale < 0.95, fast ? Math.atan2(vy, vx) : Math.PI / 2);
    }
    drawNumber(b.k, b.cx, b.cy, R);
  }

  function drawShelf() {
    if (S.state !== 'play' && S.state !== 'paused') return;
    // empty slots show a faint ring while they refill
    for (let i = 0; i < SLOTS; i++) {
      if (S.shelf[i]) continue;
      ctx.strokeStyle = '#1e1e1e'; ctx.lineWidth = 2; ctx.setLineDash([3, 5]);
      ctx.beginPath(); ctx.arc(slotX(i), LAUNCH_Y, 18, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function powerFor(len) {
    let lv = 0;
    for (let i = 0; i < POWER_LEN.length; i++) if (len >= POWER_LEN[i]) lv = i + 1;
    return lv;
  }

  function drawAim() {
    const a = S.aim;
    if (!a || !a.blob || a.blob.dead) return;
    const b = a.blob;
    const len = Math.min(Math.hypot(a.dx, a.dy), POWER_LEN[3] + 10);
    if (len < 6) return;
    const ux = a.dx / Math.hypot(a.dx, a.dy), uy = a.dy / Math.hypot(a.dx, a.dy);
    const lv = a.level;
    const down = uy > 0.3;
    const col = lv === 0 ? '#3a3a3a' : down ? '#f2f2f2' : colorFor(b.k);
    const R = b.r * b.scale;
    const x0 = b.cx + ux * (R + 4), y0 = b.cy + uy * (R + 4);
    const x1 = x0 + ux * len, y1 = y0 + uy * len;
    // track: the full stretchable length with a notch per power level
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1c1c1c'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + ux * POWER_LEN[3], y0 + uy * POWER_LEN[3]); ctx.stroke();
    for (let i = 0; i < 4; i++) {
      const px = x0 + ux * POWER_LEN[i], py = y0 + uy * POWER_LEN[i];
      ctx.fillStyle = i < lv ? col : '#333';
      ctx.beginPath(); ctx.arc(px, py, i < lv ? 4.5 : 3, 0, Math.PI * 2); ctx.fill();
    }
    // stretched shaft + head
    ctx.strokeStyle = col; ctx.lineWidth = 4 + lv;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - ux * 8, y1 - uy * 8); ctx.stroke();
    const hw = 9 + lv * 1.5;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x1 + ux * 6, y1 + uy * 6);
    ctx.lineTo(x1 - ux * 10 - uy * hw, y1 - uy * 10 + ux * hw);
    ctx.lineTo(x1 - ux * 10 + uy * hw, y1 - uy * 10 - ux * hw);
    ctx.closePath(); ctx.fill();
    // power label
    ctx.font = `700 9px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = lv ? '#cfcfcf' : '#555';
    const label = lv === 0 ? 'stretch' : (down ? 'power ' + lv : 'mix · ' + lv);
    ctx.fillText(label.toUpperCase(), x1 + ux * 22 - uy * 0, y1 + uy * 22 + (Math.abs(uy) < 0.5 ? -14 : 0));
  }

  function drawHint() {
    if (!S.hint || S.state !== 'play' || S.aim) return;
    if (S.blobs.some(b => b.mode === 'jar')) return;
    const cy = (DANGER_Y + JAR.bot) / 2;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lines = [['drag from a blob', 'stretch the arrow for more power'], ['shoot down', 'to push it into the jar'], ['shoot sideways', 'into a matching blob to mix on top']];
    lines.forEach(([a, b], i) => {
      const y = cy - 50 + i * 50;
      ctx.font = `700 16px ${FONT}`; ctx.fillStyle = '#e8e8e8'; ctx.fillText(a, W / 2, y - 8);
      ctx.font = `400 9.5px ${FONT}`; ctx.fillStyle = '#5a5a5a'; ctx.fillText(b, W / 2, y + 11);
    });
  }

  function easeOutBack(t) { const c = 1.7; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }

  function drawFx(dt) {
    for (const g of S.rings) {
      g.t += dt;
      const p = Math.min(1, g.t / g.life), e = 1 - Math.pow(1 - p, 3);
      ctx.globalAlpha = 1 - p;
      ctx.lineWidth = g.w * (1 - p * 0.7); ctx.strokeStyle = g.c;
      ctx.beginPath(); ctx.arc(g.x, g.y, g.r0 + (g.r1 - g.r0) * e, 0, Math.PI * 2); ctx.stroke();
    }
    S.rings = S.rings.filter(g => g.t < g.life);
    for (const p of S.particles) {
      // slime droplets: fly out, then drip down
      p.t += dt; p.vx *= 0.94; p.vy = p.vy * 0.94 + 700 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      const a = Math.max(0, 1 - p.t / p.life);
      ctx.globalAlpha = a * 0.9; ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, p.r * (0.6 + a * 0.4), p.r * (0.6 + a * 0.4) * (1 + Math.min(1, Math.abs(p.vy) / 600) * 0.6), 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    S.particles = S.particles.filter(p => p.t < p.life);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const p of S.popups) {
      p.t += dt;
      const a = Math.max(0, 1 - Math.max(0, p.t - 0.35) / 0.5);
      const rise = 1 - Math.pow(1 - Math.min(1, p.t / 0.5), 3);
      const y = p.y - rise * 34;
      ctx.globalAlpha = a;
      ctx.font = `700 ${12 + p.k * 0.8}px ${FONT}`;
      ctx.fillStyle = '#f2f2f2';
      ctx.fillText(p.text, p.x, y);
      if (p.chain > 1) {
        ctx.font = `800 ${16 + p.chain * 3}px ${FONT}`;
        ctx.fillStyle = colorFor(p.k);
        ctx.fillText('×' + p.chain, p.x, y - 22 - p.chain);
      }
    }
    ctx.globalAlpha = 1;
    S.popups = S.popups.filter(p => p.t < 0.85);
  }

  function render(dt) {
    let sx = 0, sy = 0;
    if (S.shake > 0) {
      sx = (Math.random() - 0.5) * S.shake; sy = (Math.random() - 0.5) * S.shake;
      S.shake = Math.max(0, S.shake - dt * 30);
    }
    if (S.knock > 0) S.knock = Math.max(0, S.knock - dt * 0.9);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (offX + sx * scale), dpr * (offY + sy * scale));
    drawBackground();
    drawJar();
    drawBumpers();
    drawShelf();
    for (const b of S.blobs) if (b.mode === 'jar') drawBlob(b);
    for (const b of S.blobs) if (b.mode === 'shelf') drawBlob(b);
    drawAim();
    drawHint();
    drawFx(dt);
  }

  // ---------------------------------------------------------------- main loop
  let last = performance.now(), acc = 0;
  function frame(now) {
    let dt = (now - last) / 1000; last = now;
    if (dt > 0.1) dt = 0.1;
    S.time += dt;
    if (S.state === 'play' || attract()) {
      acc += dt;
      let steps = 0;
      while (acc >= DT && steps < 3) {
        if (attract()) {
          S.spawnT -= DT;
          if (S.spawnT <= 0) {
            const k = 1 + Math.floor(Math.random() * 4), r = radiusFor(k);
            const b = new Blob(JAR.l + r + Math.random() * (JAR.r - JAR.l - 2 * r), LAUNCH_Y - 40, k, 0, 300 + Math.random() * 700);
            S.blobs.push(b);
            S.spawnT = 0.5 + Math.random() * 0.6;
          }
        }
        step(); acc -= DT; steps++;
        if (S.state !== 'play' && !attract()) break;
      }
      if (steps === 3) acc = 0;
    } else {
      acc = 0;
    }
    render(dt);
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- input
  // touch near a shelf blob, drag to stretch the arrow, release to shoot
  const toWorld = (cx, cy) => [(cx - offX) / scale, (cy - offY) / scale];
  let pointerId = null;

  cv.addEventListener('pointerdown', (e) => {
    audio();
    if (S.state !== 'play' || pointerId !== null) return;
    const [x, y] = toWorld(e.clientX, e.clientY);
    let best = null, bd = Infinity;
    for (const b of S.shelf) {
      if (!b || b.dead || b.scale < 0.8) continue;
      const d = Math.hypot(b.cx - x, b.cy - y) - b.r;
      if (d < bd) { bd = d; best = b; }
    }
    if (!best || bd > 70) return;
    pointerId = e.pointerId;
    try { cv.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    S.aim = { blob: best, sx: x, sy: y, dx: 0, dy: 0, level: 0 };
  });
  cv.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointerId || !S.aim) return;
    const [x, y] = toWorld(e.clientX, e.clientY);
    const a = S.aim;
    a.dx = x - a.sx; a.dy = y - a.sy;
    const lv = powerFor(Math.hypot(a.dx, a.dy));
    if (lv !== a.level) { if (lv > a.level) { tone(300 + lv * 120, 320 + lv * 120, 0.04, 'sine', 0.06); vibrate(6); } a.level = lv; }
  });
  function release(e) {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    const a = S.aim; S.aim = null;
    if (!a || S.state !== 'play' || !a.blob || a.blob.dead || a.blob.mode !== 'shelf') return;
    if (a.level < 1) return; // not stretched enough: cancel
    const len = Math.hypot(a.dx, a.dy);
    shoot(a.blob, a.dx / len, a.dy / len, a.level);
  }
  cv.addEventListener('pointerup', release);
  cv.addEventListener('pointercancel', release);

  // ---------------------------------------------------------------- UI wiring
  const $ = (id) => document.getElementById(id);
  const screens = ['menu', 'how', 'pause', 'over', 'dailyCard', 'won'];
  function show(id) {
    for (const o of screens) $(o).classList.toggle('show', o === id);
  }
  function setState() { document.body.dataset.state = S.state; }
  let shownScore = 0;
  function updateHud(bump) {
    $('score').textContent = S.score;
    if (bump && S.score !== shownScore) {
      const el = $('score'); el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
    }
    shownScore = S.score;
    if (S.mode === 'daily' && S.daily) {
      const p = dailyProgress();
      $('hud2Label').textContent = p.label;
      $('hud2').textContent = p.value;
    } else {
      $('hud2Label').textContent = 'best';
      $('hud2').textContent = Math.max(S.best, S.score);
    }
    $('menuBest').textContent = S.best;
    $('btnSound').querySelector('em').textContent = soundOn ? 'on' : 'off';
    $('btnFaces').querySelector('em').textContent = facesOn ? 'on' : 'off';
  }
  function refreshMenu() {
    $('btnContinue').classList.toggle('hidden', !store.get('gloopy.save', ''));
    const c = todaysChallenge();
    const done = doneDays().includes(c.key);
    $('menuDaily').textContent = done ? c.name.toLowerCase() + ' · done' : c.name.toLowerCase();
    $('menuStreak').textContent = streak();
    updateHud();
  }
  function openDailyCard() {
    const c = todaysChallenge();
    const done = doneDays().includes(c.key);
    const d = new Date();
    $('dcDate').textContent = 'daily · ' + d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).toLowerCase();
    $('dcName').textContent = c.name.toLowerCase();
    $('dcText').textContent = c.text;
    $('dcStreak').textContent = streak();
    $('dcDone').classList.toggle('hidden', !done);
    $('btnDailyStartLbl').textContent = done ? 'play again' : 'start';
    show('dailyCard');
  }
  function toMenu() {
    saveGame();
    S.state = 'menu'; S.mode = 'classic'; S.daily = null;
    S.blobs = []; S.particles = []; S.rings = []; S.popups = [];
    S.shelf = [null, null, null]; S.aim = null;
    S.danger = 0; S.knock = 0; S.spawnT = 0; S.bothT = 0;
    resetBumpers();
    jarWidth = 1; layout();
    setState();
    refreshMenu();
    show('menu');
  }
  function go(fn) { return () => { audio(); fn(); }; }

  $('btnPlay').onclick = go(() => { newGame(); show(null); });
  $('btnContinue').onclick = go(() => { if (loadGame()) show(null); else refreshMenu(); });
  $('btnDaily').onclick = go(openDailyCard);
  $('btnHow').onclick = go(() => show('how'));
  $('btnHowBack').onclick = go(() => show('menu'));
  $('btnDailyStart').onclick = go(() => { newDaily(); show(null); });
  $('btnDailyBack').onclick = go(() => { refreshMenu(); show('menu'); });
  $('btnPause').onclick = () => { if (S.state === 'play') pause(); };
  $('btnResume').onclick = () => { S.state = 'play'; setState(); last = performance.now(); show(null); };
  $('btnRestart').onclick = () => { if (S.mode === 'daily') newDaily(); else newGame(); show(null); };
  $('btnSound').onclick = () => { soundOn = !soundOn; store.set('gloopy.sound', soundOn ? '1' : '0'); updateHud(); };
  $('btnFaces').onclick = () => { facesOn = !facesOn; store.set('gloopy.faces', facesOn ? '1' : '0'); updateHud(); };
  $('btnHome').onclick = toMenu;
  $('btnAgain').onclick = go(() => { if (S.mode === 'daily') newDaily(); else newGame(); show(null); });
  $('btnOverHome').onclick = toMenu;
  $('btnWonHome').onclick = toMenu;

  function pause() {
    if (S.state !== 'play') return;
    S.state = 'paused'; S.aim = null; pointerId = null;
    setState();
    saveGame();
    $('pauseGoal').classList.toggle('hidden', S.mode !== 'daily');
    if (S.daily) $('pauseGoal').textContent = S.daily.text;
    show('pause');
  }
  window.onAppPause = () => { pause(); saveGame(); };
  window.onBackPressed = () => {
    if (S.state === 'play') { pause(); return true; }
    if (S.state === 'paused') { $('btnResume').onclick(); return true; }
    if (S.state === 'over' || S.state === 'won') { toMenu(); return true; }
    if ($('dailyCard').classList.contains('show')) { $('btnDailyBack').onclick(); return true; }
    if ($('how').classList.contains('show')) { $('btnHowBack').onclick(); return true; }
    return false;
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  window.addEventListener('resize', layout);
  layout();
  setState();
  refreshMenu();
  show('menu');
  requestAnimationFrame(frame);
  if (document.fonts && document.fonts.load) document.fonts.load(`800 20px ${FONT}`);

  // test hooks
  window.__gloopy = { step, S, PHYS, BUMP, bumpers, BUMP_Y: () => BUMP_Y, Blob, radiusFor, newGame, newDaily, shoot, todaysChallenge, JAR: () => JAR, layout, streak, slotX, LAUNCH: () => LAUNCH_Y };
})();
