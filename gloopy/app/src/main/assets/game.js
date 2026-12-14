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
  let LAUNCH_Y = 122, DANGER_Y = 168;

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
    const hudWorld = 70 / scale;
    LAUNCH_Y = Math.max(108, hudWorld + 52);
    DANGER_Y = LAUNCH_Y + 48;
    JAR.top = DANGER_Y - 26;
    JAR.bot = H - 22;
    const half = (W / 2 - 16) * jarWidth;
    JAR.l = W / 2 - half; JAR.r = W / 2 + half;
  }

  // ---------------------------------------------------------------- blob look
  // vivid flat colours that pop on the dark background
  const COLORS = [
    null,
    '#ff4f81', // 2
    '#ff9636', // 4
    '#ffd02e', // 8
    '#7ee05a', // 16
    '#22d8b8', // 32
    '#3aa0ff', // 64
    '#6d63ff', // 128
    '#b45cff', // 256
    '#ff4fd1', // 512
    '#ff3b3b', // 1024
    '#f4f1e8', // 2048
    '#9fe8ff', // 4096
    '#ffb3d1', // 8192+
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
  const DAMP = 0.9995;
  const PHYS = {
    shape: 0.006,   // pull back to round (low = very squishy)
    pressure: 0.9,  // keep area / volume
    membrane: 0.5,  // keep the skin evenly stretched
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
    membrane(stiff) {
      const n = this.n, x = this.x, y = this.y, L = this.edge0 * this.scale;
      for (let i = 0; i < n; i++) {
        const j = i === n - 1 ? 0 : i + 1;
        const dx = x[j] - x[i], dy = y[j] - y[i];
        const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
        const f = (d - L) / d * 0.5 * stiff;
        x[i] += dx * f; y[i] += dy * f; x[j] -= dx * f; y[j] -= dy * f;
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
    const n = b.n, g = GRAVITY * H_SUB * H_SUB;
    for (let i = 0; i < n; i++) {
      const vx = (b.x[i] - b.ox[i]) * DAMP, vy = (b.y[i] - b.oy[i]) * DAMP;
      b.ox[i] = b.x[i]; b.oy[i] = b.y[i];
      b.x[i] += vx; b.y[i] += vy + g;
    }
  }

  function walls(b) {
    const n = b.n, L = JAR.l, R = JAR.r, B = JAR.bot, fr = 0.3;
    let hit = 0;
    for (let i = 0; i < n; i++) {
      if (b.x[i] < L) {
        b.x[i] = L; b.oy[i] = b.y[i] - (b.y[i] - b.oy[i]) * (1 - fr);
        if (b.ox[i] < L) b.ox[i] = L;
      } else if (b.x[i] > R) {
        b.x[i] = R; b.oy[i] = b.y[i] - (b.y[i] - b.oy[i]) * (1 - fr);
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

  // push points of A that are inside polygon B back out; returns true on contact
  function collidePoints(A, B, wA, wB) {
    if (A.maxX < B.minX || A.minX > B.maxX || A.maxY < B.minY || A.minY > B.maxY) return false;
    const n = A.n, m = B.n;
    const bx = B.x, by = B.y;
    let contact = false;
    for (let i = 0; i < n; i++) {
      const px = A.x[i], py = A.y[i];
      if (px < B.minX || px > B.maxX || py < B.minY || py > B.maxY) continue;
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
      // gooey friction: blobs stick a little to each other
      const vx = A.x[i] - A.ox[i], vy = A.y[i] - A.oy[i];
      A.ox[i] += vx * 0.06; A.oy[i] += vy * 0.06;
    }
    return contact;
  }

  // safety net: if two centres get far too close, shove them apart
  function separateCores(A, B) {
    const dx = B.cx - A.cx, dy = B.cy - A.cy;
    const d = Math.hypot(dx, dy) || 0.001;
    const minD = (A.r * A.scale + B.r * B.scale) * 0.5;
    if (d >= minD) return;
    const push = (minD - d), nx = dx / d, ny = dy / d;
    const tot = A.mass + B.mass, wa = B.mass / tot, wb = A.mass / tot;
    for (let i = 0; i < A.n; i++) { A.x[i] -= nx * push * wa; A.y[i] -= ny * push * wa; }
    for (let i = 0; i < B.n; i++) { B.x[i] += nx * push * wb; B.y[i] += ny * push * wb; }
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
      desc: (c) => `Score ${c.score} points in ${c.drops} drops.`,
    },
    {
      id: 'chain', name: 'Chain reaction',
      make: (r) => ({ chain: pick(r, [3, 3, 3, 4]) }),
      desc: (c) => `Set off ${c.chain} merges from a single drop.`,
    },
    {
      id: 'gentle', name: 'Soft touch',
      make: (r) => ({ target: pick(r, [7, 8]), noFlick: true }),
      desc: (c) => `Make a ${2 ** c.target} blob. Flicks are switched off — every drop is gentle.`,
    },
    {
      id: 'slam', name: 'Slam jam',
      make: (r) => ({ target: pick(r, [7, 8]), allSlam: true }),
      desc: (c) => `Make a ${2 ** c.target} blob. Every drop is a full-power slam!`,
    },
    {
      id: 'narrow', name: 'Tight squeeze',
      make: (r) => ({ target: pick(r, [7, 8]), width: 0.74 }),
      desc: (c) => `Make a ${2 ** c.target} blob in a narrow jar.`,
    },
    {
      id: 'bigdrops', name: 'Heavy load',
      make: (r) => ({ target: pick(r, [8, 9]), minK: 2 }),
      desc: (c) => `Make a ${2 ** c.target} blob. No 2s today — drops start at 4.`,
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
  const S = {
    state: 'menu',     // menu | play | paused | over | won
    mode: 'classic',   // classic | daily
    daily: null,
    rng: Math.random,
    blobs: [],
    score: 0,
    best: parseInt(store.get('gloopy.best', '0'), 10) || 0,
    maxK: 1,
    curK: 1, nextK: 1,
    aimX: W / 2,
    readyT: 0,
    holding: false,
    particles: [],
    popups: [],
    danger: 0,
    warnT: 0,
    time: 0,
    shake: 0,
    chain: 0,
    bestChain: 0,
    dropsLeft: Infinity,
    quietT: 0,         // time since last launch or merge
    squishT: 0,
  };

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

  function resetBoard() {
    S.blobs = []; S.particles = []; S.popups = [];
    S.score = 0; S.maxK = 1; S.danger = 0;
    S.chain = 0; S.bestChain = 0; S.quietT = 0;
    S.aimX = W / 2; S.readyT = 0.2; S.holding = false;
  }

  function newGame() {
    S.mode = 'classic'; S.daily = null; S.rng = Math.random; S.dropsLeft = Infinity;
    jarWidth = 1; layout();
    resetBoard();
    S.curK = rollK(); S.nextK = rollK();
    S.state = 'play';
    store.set('gloopy.save', '');
    updateHud();
  }

  function newDaily() {
    const c = todaysChallenge();
    S.mode = 'daily'; S.daily = c; S.rng = mulberry32(c.seed);
    S.dropsLeft = c.drops || Infinity;
    jarWidth = c.width || 1; layout();
    resetBoard();
    S.maxK = c.minK || 1;
    S.curK = rollK(); S.nextK = rollK();
    S.state = 'play';
    updateHud();
  }

  function saveGame() {
    if (S.mode !== 'classic') return;
    if (S.state !== 'play' && S.state !== 'paused') return;
    const data = {
      v: 1, score: S.score, maxK: S.maxK, curK: S.curK, nextK: S.nextK,
      blobs: S.blobs.filter(b => !b.dead).map(b => [Math.round(b.cx * 10) / 10, Math.round(b.cy * 10) / 10, b.k]),
    };
    store.set('gloopy.save', JSON.stringify(data));
  }

  function loadGame() {
    try {
      const raw = store.get('gloopy.save', '');
      if (!raw) return false;
      const d = JSON.parse(raw);
      if (!d || d.v !== 1) return false;
      S.mode = 'classic'; S.daily = null; S.rng = Math.random; S.dropsLeft = Infinity;
      jarWidth = 1; layout();
      resetBoard();
      S.blobs = d.blobs.map(([x, y, k]) => {
        const r = radiusFor(k);
        const b = new Blob(Math.min(Math.max(x, JAR.l + r), JAR.r - r), Math.min(y, JAR.bot - r), k);
        b.age = 5; b.landed = true; return b;
      });
      S.score = d.score; S.maxK = d.maxK; S.curK = d.curK; S.nextK = d.nextK;
      S.state = 'play';
      updateHud();
      return true;
    } catch (e) { return false; }
  }

  function launch(vx, vy) {
    if (S.dropsLeft <= 0) return;
    const k = S.curK;
    const r = radiusFor(k);
    const x = Math.min(Math.max(S.aimX, JAR.l + r + 1), JAR.r - r - 1);
    const b = new Blob(x, LAUNCH_Y, k, vx, vy);
    S.blobs.push(b);
    S.curK = S.nextK; S.nextK = rollK();
    S.readyT = 0.45;
    S.chain = 0; S.quietT = 0;
    if (S.dropsLeft !== Infinity) S.dropsLeft--;
    sfx.launch(Math.min(1, vy / 2000));
    updateHud();
  }

  function merge(A, B) {
    A.dead = B.dead = true;
    const tot = A.mass + B.mass;
    const x = (A.cx * A.mass + B.cx * B.mass) / tot;
    const y = (A.cy * A.mass + B.cy * B.mass) / tot;
    const [avx, avy] = A.velocity(), [bvx, bvy] = B.velocity();
    const vx = (avx * A.mass + bvx * B.mass) / tot;
    const vy = (avy * A.mass + bvy * B.mass) / tot - 120;
    const k = A.k + 1;
    const nb = new Blob(x, y, k, vx, vy, 0.72);
    nb.age = Math.max(A.age, B.age);
    nb.landed = true;
    S.blobs.push(nb);
    S.score += nb.value;
    if (k > S.maxK) S.maxK = k;
    S.chain++; S.quietT = 0;
    if (S.chain > S.bestChain) S.bestChain = S.chain;
    const col = palFor(k).light;
    for (let i = 0; i < 14 + k * 2; i++) {
      const a = Math.random() * Math.PI * 2, sp = 120 + Math.random() * 260;
      S.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120, life: 0.5 + Math.random() * 0.3, t: 0, r: 2 + Math.random() * 3.5, c: col });
    }
    S.popups.push({ x, y: y - nb.r * 0.6, text: (S.chain > 1 ? `x${S.chain}  ` : '') + '+' + nb.value, t: 0, k });
    if (k >= 7) S.shake = Math.min(10, 2 + k * 0.8);
    sfx.merge(k, S.chain);
    vibrate(k >= 8 ? 35 : 15);
    updateHud();
  }

  function step() {
    const blobs = S.blobs;
    for (const b of blobs) {
      if (b.scale < 1) b.scale = Math.min(1, b.scale + DT * 1.6);
      b.age += DT;
    }
    const mergeCand = [];
    let impact = 0;
    for (let s = 0; s < SUB; s++) {
      for (const b of blobs) integrate(b);
      for (const b of blobs) {
        b.membrane(PHYS.membrane);
        b.pressure(PHYS.pressure);
        b.shapeMatch(PHYS.shape);
        b.bounds();
      }
      const n = blobs.length;
      for (let i = 0; i < n; i++) {
        const A = blobs[i];
        for (let j = i + 1; j < n; j++) {
          const B = blobs[j];
          if (A.maxX < B.minX || A.minX > B.maxX || A.maxY < B.minY || A.minY > B.maxY) continue;
          const tot = A.mass + B.mass, wa = B.mass / tot, wb = A.mass / tot;
          const c1 = collidePoints(A, B, wa, wb);
          const c2 = collidePoints(B, A, wb, wa);
          if (c1 || c2) {
            if (s === SUB - 1) {
              A.centroid(); B.centroid(); separateCores(A, B);
              if (A.k === B.k) mergeCand.push([A, B]);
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
        const hit = walls(b);
        if (hit > 0 && !b.landed) { impact = Math.max(impact, hit); b.landed = true; }
        b.bounds();
      }
    }
    for (const b of blobs) b.centroid();
    S.squishT -= DT;
    if (impact > 500 && S.squishT <= 0) { sfx.squish(); S.squishT = 0.1; }

    for (let i = 0; i < blobs.length; i++) {
      for (let j = i + 1; j < blobs.length; j++) {
        const A = blobs[i], B = blobs[j];
        if (A.k !== B.k) continue;
        const d = Math.hypot(A.cx - B.cx, A.cy - B.cy);
        if (d < (A.r * A.scale + B.r * B.scale) + 1.5) mergeCand.push([A, B]);
      }
    }
    for (const [A, B] of mergeCand) {
      if (A.dead || B.dead) continue;
      merge(A, B);
    }
    if (mergeCand.length) S.blobs = S.blobs.filter(b => !b.dead);
    S.quietT += DT;

    // overflow check
    let worst = 0;
    for (const b of S.blobs) {
      if (b.age < 1.3) { b.overT = 0; continue; }
      if (b.minY < DANGER_Y) b.overT += DT;
      else b.overT = Math.max(0, b.overT - DT * 2);
      if (b.overT > worst) worst = b.overT;
    }
    S.danger = Math.min(1, worst / 3);
    if (worst > 0) {
      S.warnT -= DT;
      if (S.warnT <= 0) { sfx.warn(); S.warnT = 0.5 - S.danger * 0.3; }
    }
    if (S.mode === 'daily') checkDaily();
    if (S.state === 'play' && worst >= 3) gameOver();
  }

  function dailyProgress() {
    const c = S.daily; if (!c) return null;
    if (c.type === 'score') return { label: 'DROPS LEFT', value: String(S.dropsLeft), done: S.score >= c.score };
    if (c.type === 'chain') return { label: 'BEST CHAIN', value: `${S.bestChain}/${c.chain}`, done: S.bestChain >= c.chain };
    return { label: 'GOAL', value: `${2 ** S.maxK}/${2 ** c.target}`, done: S.maxK >= c.target };
  }

  function checkDaily() {
    const p = dailyProgress();
    if (p.done) { winDaily(); return; }
    // out of drops: wait for the jar to settle, then it's over
    if (S.dropsLeft <= 0 && S.quietT > 2.5) failDaily('Out of drops!');
  }

  function winDaily() {
    S.state = 'won';
    const first = !doneDays().includes(S.daily.key);
    markDone(S.daily.key);
    sfx.win(); vibrate(60);
    $('wonStreak').textContent = streak();
    $('wonText').textContent = S.daily.text;
    $('wonFirst').classList.toggle('hidden', !first);
    setTimeout(() => show('won'), 500);
  }

  function failDaily(reason) {
    S.state = 'over';
    sfx.over(); vibrate(120);
    $('overTitle').textContent = reason;
    $('overScore').classList.add('hidden');
    $('overGoal').classList.remove('hidden');
    $('overGoal').textContent = S.daily.text;
    $('newBest').classList.add('hidden');
    $('btnAgain').textContent = 'Try again';
    setTimeout(() => show('over'), 600);
  }

  function gameOver() {
    if (S.mode === 'daily') { failDaily('Jar overflowed!'); return; }
    S.state = 'over';
    store.set('gloopy.save', '');
    const isBest = S.score > S.best;
    if (isBest) { S.best = S.score; store.set('gloopy.best', S.best); }
    sfx.over(); vibrate(120);
    $('overTitle').textContent = 'Jar overflowed!';
    $('overScore').classList.remove('hidden');
    $('overGoal').classList.add('hidden');
    $('finalScore').textContent = S.score;
    $('finalMax').textContent = Math.pow(2, S.maxK);
    $('newBest').classList.toggle('hidden', !isBest);
    $('btnAgain').textContent = 'Play again';
    updateHud();
    setTimeout(() => show('over'), 600);
  }

  // ---------------------------------------------------------------- rendering
  function roundRectPath(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  let bgGrad = null, bgH = 0;
  function drawBackground() {
    if (!bgGrad || bgH !== H) {
      bgGrad = ctx.createLinearGradient(0, 0, 0, H);
      bgGrad.addColorStop(0, '#171a26'); bgGrad.addColorStop(1, '#0c0d13');
      bgH = H;
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(-offX / scale - 20, -offY / scale - 20, (cv.width / dpr) / scale + 40, (cv.height / dpr) / scale + 40);
  }

  function drawJar() {
    const { l, r, top, bot } = JAR;
    const pad = 5;
    roundRectPath(l - pad, top, r - l + pad * 2, bot - top + pad, JAR.rad);
    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#2b3044'; ctx.stroke();
    // danger line
    const pulse = S.danger > 0 ? 0.5 + 0.5 * Math.sin(S.time * 18) : 0;
    ctx.save();
    ctx.setLineDash([8, 8]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = S.danger > 0 ? `rgba(255,70,90,${0.55 + pulse * 0.45})` : 'rgba(255,80,110,0.28)';
    ctx.beginPath(); ctx.moveTo(l, DANGER_Y); ctx.lineTo(r, DANGER_Y); ctx.stroke();
    ctx.restore();
    if (S.danger > 0) {
      ctx.fillStyle = `rgba(255,50,70,${0.05 + S.danger * 0.14 * pulse})`;
      ctx.fillRect(l, top, r - l, DANGER_Y - top);
    }
  }

  function blobPath(b) {
    const n = b.n, x = b.x, y = b.y;
    ctx.beginPath();
    let mx = (x[n - 1] + x[0]) / 2, my = (y[n - 1] + y[0]) / 2;
    ctx.moveTo(mx, my);
    for (let i = 0; i < n; i++) {
      const i2 = i + 1 === n ? 0 : i + 1;
      mx = (x[i] + x[i2]) / 2; my = (y[i] + y[i2]) / 2;
      ctx.quadraticCurveTo(x[i], y[i], mx, my);
    }
    ctx.closePath();
  }

  function fillBlob(k, cx, cy, R) {
    const p = palFor(k);
    const g = ctx.createLinearGradient(0, cy - R, 0, cy + R);
    g.addColorStop(0, p.light); g.addColorStop(0.55, p.base); g.addColorStop(1, p.dark);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = p.rim; ctx.stroke();
  }

  function drawFace(b, cx, cy, R, squint, look) {
    const eyeY = cy - R * 0.36;
    const ex = R * 0.26, er = Math.max(2, R * 0.09);
    const blinking = (S.time + b.blink) % 4.2 < 0.12;
    const lx = Math.cos(look) * er * 0.35, ly = Math.sin(look) * er * 0.35;
    ctx.fillStyle = '#12141c'; ctx.strokeStyle = '#12141c';
    ctx.lineWidth = Math.max(1.6, er * 0.55); ctx.lineCap = 'round';
    for (const sx of [-1, 1]) {
      const x = cx + sx * ex;
      ctx.beginPath();
      if (squint) {
        ctx.moveTo(x + er * 0.9 * sx, eyeY - er * 0.8); ctx.lineTo(x - er * 0.6 * sx, eyeY);
        ctx.lineTo(x + er * 0.9 * sx, eyeY + er * 0.8); ctx.stroke();
      } else if (blinking) {
        ctx.moveTo(x - er, eyeY); ctx.lineTo(x + er, eyeY); ctx.stroke();
      } else {
        ctx.ellipse(x + lx, eyeY + ly, er, er * 1.25, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function drawNumber(k, cx, cy, R) {
    const txt = String(2 ** k);
    const fs = R * (txt.length <= 2 ? 0.8 : txt.length === 3 ? 0.64 : 0.5);
    ctx.font = `900 ${fs}px "Trebuchet MS", "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const ty = facesOn ? cy + R * 0.18 : cy + fs * 0.04;
    ctx.fillStyle = palFor(k).rim;
    ctx.globalAlpha = 0.9;
    ctx.fillText(txt, cx, ty + fs * 0.05);
    ctx.globalAlpha = 1;
  }

  function drawBlob(b) {
    blobPath(b);
    const R = b.r * b.scale;
    fillBlob(b.k, b.cx, b.cy, R);
    if (facesOn) {
      const [vx, vy] = b.velocity();
      const fast = Math.hypot(vx, vy) > 60;
      drawFace(b, b.cx, b.cy, R, b.deformation() > 0.07 || b.scale < 0.95, fast ? Math.atan2(vy, vx) : Math.PI / 2);
    }
    drawNumber(b.k, b.cx, b.cy, R);
  }

  function drawPreviewBlob(k, x, y, sc, alpha) {
    const R = radiusFor(k) * sc;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    fillBlob(k, x, y, R);
    if (facesOn) drawFace({ blink: 0.5 }, x, y, R, false, Math.PI / 2);
    drawNumber(k, x, y, R);
    ctx.restore();
  }

  function drawLauncher() {
    if (S.state !== 'play' && S.state !== 'paused') return;
    const r = radiusFor(S.curK);
    const x = Math.min(Math.max(S.aimX, JAR.l + r + 1), JAR.r - r - 1);
    if (S.dropsLeft > 0) {
      ctx.save();
      ctx.setLineDash([2, 10]); ctx.lineCap = 'round';
      ctx.lineWidth = 3; ctx.strokeStyle = S.holding ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.1)';
      ctx.beginPath(); ctx.moveTo(x, LAUNCH_Y + r + 4); ctx.lineTo(x, JAR.bot - 4); ctx.stroke();
      ctx.restore();
      const ready = S.readyT <= 0;
      const t = ready ? 1 : Math.max(0, 1 - S.readyT / 0.45);
      const bob = Math.sin(S.time * 4) * 2;
      drawPreviewBlob(S.curK, x, LAUNCH_Y + bob, 0.5 + 0.5 * easeOutBack(t), ready ? 1 : 0.55);
    }
    // next preview
    const nx = W - 34, ny = LAUNCH_Y - 4;
    ctx.fillStyle = '#1b1f2d';
    ctx.beginPath(); ctx.arc(nx, ny, 25, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#2b3044'; ctx.stroke();
    ctx.fillStyle = '#6f7690'; ctx.font = '800 10px "Trebuchet MS", sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('NEXT', nx, ny - 32);
    drawPreviewBlob(S.nextK, nx, ny, Math.min(1, 19 / radiusFor(S.nextK)), 1);
    // daily modifier tag
    if (S.mode === 'daily') {
      ctx.fillStyle = '#6f7690'; ctx.font = '800 11px "Trebuchet MS", sans-serif'; ctx.textAlign = 'left';
      ctx.fillText('DAILY · ' + S.daily.name.toUpperCase(), JAR.l, LAUNCH_Y - 36);
    }
  }

  function easeOutBack(t) { const c = 1.7; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }

  function drawFx(dt) {
    for (const p of S.particles) {
      p.t += dt; p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      const a = Math.max(0, 1 - p.t / p.life);
      ctx.globalAlpha = a; ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.5 + a * 0.5), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    S.particles = S.particles.filter(p => p.t < p.life);
    for (const p of S.popups) {
      p.t += dt;
      const a = Math.max(0, 1 - p.t / 0.9);
      ctx.globalAlpha = a;
      const fs = 15 + p.k * 1.4;
      ctx.font = `900 ${fs}px "Trebuchet MS", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(12,13,19,0.85)';
      ctx.strokeText(p.text, p.x, p.y - p.t * 50);
      ctx.fillStyle = palFor(p.k).light;
      ctx.fillText(p.text, p.x, p.y - p.t * 50);
    }
    ctx.globalAlpha = 1;
    S.popups = S.popups.filter(p => p.t < 0.9);
  }

  function render(dt) {
    let sx = 0, sy = 0;
    if (S.shake > 0) {
      sx = (Math.random() - 0.5) * S.shake; sy = (Math.random() - 0.5) * S.shake;
      S.shake = Math.max(0, S.shake - dt * 30);
    }
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (offX + sx * scale), dpr * (offY + sy * scale));
    drawBackground();
    drawJar();
    for (const b of S.blobs) drawBlob(b);
    drawLauncher();
    drawFx(dt);
  }

  // ---------------------------------------------------------------- main loop
  let last = performance.now(), acc = 0;
  function frame(now) {
    let dt = (now - last) / 1000; last = now;
    if (dt > 0.1) dt = 0.1;
    S.time += dt;
    if (S.state === 'play') {
      acc += dt;
      let steps = 0;
      while (acc >= DT && steps < 3) {
        step(); acc -= DT; steps++;
        if (S.readyT > 0) S.readyT -= DT;
        if (S.state !== 'play') break;
      }
      if (steps === 3) acc = 0;
    } else {
      acc = 0;
    }
    render(dt);
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- input
  const toWorld = (cx, cy) => [(cx - offX) / scale, (cy - offY) / scale];
  let samples = [];
  let pointerId = null;

  cv.addEventListener('pointerdown', (e) => {
    audio();
    if (S.state !== 'play' || pointerId !== null) return;
    pointerId = e.pointerId;
    try { cv.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    const [x, y] = toWorld(e.clientX, e.clientY);
    S.aimX = x; S.holding = true;
    samples = [{ t: performance.now(), x, y }];
  });
  cv.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointerId || !S.holding) return;
    const [x, y] = toWorld(e.clientX, e.clientY);
    S.aimX = x;
    const t = performance.now();
    samples.push({ t, x, y });
    while (samples.length > 2 && t - samples[0].t > 120) samples.shift();
  });
  function release(e) {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    if (!S.holding) return;
    S.holding = false;
    if (S.state !== 'play' || S.readyT > 0) return;
    const t = performance.now();
    while (samples.length > 2 && t - samples[0].t > 120) samples.shift();
    let vx = 0, vy = 0;
    if (samples.length >= 2) {
      const a = samples[0], b = samples[samples.length - 1];
      const dt = Math.max(0.016, (b.t - a.t) / 1000);
      if (t - b.t < 80) { vx = (b.x - a.x) / dt; vy = (b.y - a.y) / dt; }
    }
    // flick down = fast launch; gentle release = soft drop
    let flick = vy > 250;
    let lvy = flick ? Math.min(2600, vy * 1.1) : 40;
    let lvx = flick ? Math.max(-600, Math.min(600, vx * 0.35)) : 0;
    if (S.daily && S.daily.noFlick) { lvy = 40; lvx = 0; }
    if (S.daily && S.daily.allSlam) { lvy = Math.max(lvy, 2200); }
    launch(lvx, lvy);
  }
  cv.addEventListener('pointerup', release);
  cv.addEventListener('pointercancel', release);

  // ---------------------------------------------------------------- UI wiring
  const $ = (id) => document.getElementById(id);
  const overlays = ['menu', 'pause', 'over', 'dailyCard', 'won'];
  function show(id) { for (const o of overlays) $(o).classList.toggle('show', o === id); }
  function updateHud() {
    $('score').textContent = S.score;
    if (S.mode === 'daily' && S.daily) {
      const p = dailyProgress();
      $('hud2Label').textContent = p.label;
      $('hud2').textContent = p.value;
    } else {
      $('hud2Label').textContent = 'BEST';
      $('hud2').textContent = Math.max(S.best, S.score);
    }
    $('menuBest').textContent = S.best;
    $('btnSound').textContent = 'Sound: ' + (soundOn ? 'On' : 'Off');
    $('btnFaces').textContent = 'Blob faces: ' + (facesOn ? 'On' : 'Off');
  }
  function refreshMenu() {
    $('btnContinue').classList.toggle('hidden', !store.get('gloopy.save', ''));
    const c = todaysChallenge();
    const done = doneDays().includes(c.key);
    $('menuDaily').textContent = done ? `✓ ${c.name} — done!` : c.name;
    $('menuStreak').textContent = streak();
    updateHud();
  }
  function openDailyCard() {
    const c = todaysChallenge();
    const done = doneDays().includes(c.key);
    const d = new Date();
    $('dcDate').textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    $('dcName').textContent = c.name;
    $('dcText').textContent = c.text;
    $('dcStreak').textContent = streak();
    $('dcDone').classList.toggle('hidden', !done);
    $('btnDailyStart').textContent = done ? 'Play again' : 'Start';
    S.state = 'menu';
    show('dailyCard');
  }
  function toMenu() { saveGame(); S.state = 'menu'; S.blobs = []; jarWidth = 1; layout(); refreshMenu(); show('menu'); }

  $('btnPlay').onclick = () => { audio(); newGame(); show(null); };
  $('btnContinue').onclick = () => { audio(); if (loadGame()) show(null); else refreshMenu(); };
  $('btnDaily').onclick = () => { audio(); openDailyCard(); };
  $('btnDailyStart').onclick = () => { audio(); newDaily(); show(null); };
  $('btnDailyBack').onclick = () => { refreshMenu(); show('menu'); };
  $('btnPause').onclick = () => { if (S.state === 'play') pause(); };
  $('btnResume').onclick = () => { S.state = 'play'; last = performance.now(); show(null); };
  $('btnRestart').onclick = () => { if (S.mode === 'daily') newDaily(); else newGame(); show(null); };
  $('btnSound').onclick = () => { soundOn = !soundOn; store.set('gloopy.sound', soundOn ? '1' : '0'); updateHud(); };
  $('btnFaces').onclick = () => { facesOn = !facesOn; store.set('gloopy.faces', facesOn ? '1' : '0'); updateHud(); };
  $('btnHome').onclick = toMenu;
  $('btnAgain').onclick = () => { if (S.mode === 'daily') newDaily(); else newGame(); show(null); };
  $('btnOverHome').onclick = toMenu;
  $('btnWonHome').onclick = toMenu;

  function pause() {
    if (S.state !== 'play') return;
    S.state = 'paused'; S.holding = false; pointerId = null;
    saveGame();
    $('pauseGoal').classList.toggle('hidden', S.mode !== 'daily');
    if (S.daily) $('pauseGoal').textContent = S.daily.text;
    show('pause');
  }
  // called by the Android activity
  window.onAppPause = () => { pause(); saveGame(); };
  window.onBackPressed = () => {
    if (S.state === 'play') { pause(); return true; }
    if (S.state === 'paused') { $('btnResume').onclick(); return true; }
    if (S.state === 'over' || S.state === 'won') { toMenu(); return true; }
    if ($('dailyCard').classList.contains('show')) { $('btnDailyBack').onclick(); return true; }
    return false; // on the main menu: let the app close
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  window.addEventListener('resize', layout);
  layout();
  refreshMenu();
  show('menu');
  requestAnimationFrame(frame);

  // test hooks
  window.__gloopy = { step, S, PHYS, Blob, radiusFor, newGame, newDaily, launch, todaysChallenge, JAR: () => JAR, layout, streak };
})();
