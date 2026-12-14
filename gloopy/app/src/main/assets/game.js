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
    const hudWorld = 92 / scale;
    LAUNCH_Y = Math.max(118, hudWorld + 44);
    DANGER_Y = LAUNCH_Y + 48;
    JAR.top = DANGER_Y - 26;
    JAR.bot = H - 22;
    const half = (W / 2 - 16) * jarWidth;
    JAR.l = W / 2 - half; JAR.r = W / 2 + half;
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
  const FONT = '"Unb", "Arial Black", sans-serif';
  const LOSS_TIME = 3;     // seconds a blob may sit past the bumpers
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
    rings: [],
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
    spawnT: 0,         // menu background spawner
    knock: 0,          // bumper knock animation after a loss
    hint: store.get('gloopy.hinted', '') !== '1',
  };
  const attract = () => S.state === 'menu';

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
    S.blobs = []; S.particles = []; S.popups = []; S.rings = [];
    S.score = 0; S.maxK = 1; S.danger = 0; S.knock = 0;
    S.chain = 0; S.bestChain = 0; S.quietT = 0;
    S.aimX = W / 2; S.readyT = 0.2; S.holding = false;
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
    S.curK = rollK(); S.nextK = rollK();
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
    S.curK = rollK(); S.nextK = rollK();
    startPlay();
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
      startPlay();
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
    if (S.hint) { S.hint = false; store.set('gloopy.hinted', '1'); }
    sfx.launch(Math.min(1, vy / 2000));
    updateHud();
  }

  function burst(x, y, k, r) {
    const col = colorFor(k);
    S.rings.push({ x, y, r0: r * 0.7, r1: r * 1.9, t: 0, life: 0.42, c: col, w: Math.max(3, r * 0.12) });
    const n = 6 + Math.min(10, k);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4, sp = 160 + Math.random() * 200;
      S.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.35 + Math.random() * 0.2, t: 0, r: 2.5 + Math.random() * 2.5, c: col });
    }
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
    if (!attract() && impact > 500 && S.squishT <= 0) { sfx.squish(); S.squishT = 0.1; }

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

    // loss check: a settled blob past the bumpers fills the bumper meter
    let worst = 0;
    for (const b of S.blobs) {
      if (b.age < 1.3) { b.overT = 0; continue; }
      if (b.minY < DANGER_Y) b.overT += DT;
      else b.overT = Math.max(0, b.overT - DT * 2);
      if (b.overT > worst) worst = b.overT;
    }
    if (attract()) {
      // menu background: when the jar gets full, pop everything and start over
      if (worst > 0.2) {
        for (const b of S.blobs) burst(b.cx, b.cy, b.k, b.r);
        S.blobs = [];
      }
      return;
    }
    S.danger = Math.min(1, worst / LOSS_TIME);
    if (worst > 0) {
      S.warnT -= DT;
      if (S.warnT <= 0) { sfx.warn(); S.warnT = 0.5 - S.danger * 0.3; }
    }
    if (S.mode === 'daily') checkDaily();
    if (S.state === 'play' && worst >= LOSS_TIME) gameOver();
  }

  function dailyProgress() {
    const c = S.daily; if (!c) return null;
    if (c.type === 'score') return { label: `goal ${c.score} · drops left`, value: String(S.dropsLeft), done: S.score >= c.score };
    if (c.type === 'chain') return { label: 'best chain', value: `${S.bestChain} / ${c.chain}`, done: S.bestChain >= c.chain };
    return { label: 'goal', value: `${2 ** S.maxK} / ${2 ** c.target}`, done: S.maxK >= c.target };
  }

  function checkDaily() {
    const p = dailyProgress();
    if (p.done) { winDaily(); return; }
    // out of drops: wait for the jar to settle, then it's over
    if (S.dropsLeft <= 0 && S.quietT > 2.5) failDaily('out of drops');
  }

  function endScreen(id, delay) {
    setState();
    setTimeout(() => { if (S.state === 'over' || S.state === 'won') show(id); }, delay);
  }

  function winDaily() {
    S.state = 'won';
    markDone(S.daily.key);
    sfx.win(); vibrate(60);
    const n = streak();
    $('wonStreak').textContent = n;
    $('wonUnit').textContent = n === 1 ? 'day streak' : 'day streak';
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
    // U-shaped jar: two walls and a rounded floor, nothing else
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

  // the loss marker: two bumpers on the walls with a line between them.
  // They light up and fill while a blob sits past them, and knock on a loss.
  function drawBumpers() {
    const { l, r } = JAR;
    const y = DANGER_Y;
    const d = S.danger;
    const flash = d > 0 ? 0.5 + 0.5 * Math.sin(S.time * (10 + d * 14)) : 0;
    let push = d * 5; // bumpers lean in as the meter fills
    if (S.knock > 0) {
      push = 10 * S.knock * Math.abs(Math.sin(S.knock * 26));
    }
    const len = 26, th = 12;
    const lineCol = S.knock > 0 ? '#ff2e2e' : d > 0 ? `rgba(255,46,46,${0.35 + flash * 0.5})` : '#1d1d1d';
    // line between the bumpers
    ctx.save();
    if (d === 0 && S.knock === 0) ctx.setLineDash([3, 7]);
    ctx.lineWidth = d > 0 || S.knock > 0 ? 2 : 1.5;
    ctx.strokeStyle = lineCol;
    ctx.beginPath(); ctx.moveTo(l + len + push, y); ctx.lineTo(r - len - push, y); ctx.stroke();
    ctx.restore();
    for (const side of [-1, 1]) {
      const x0 = side < 0 ? l - 6 + push : r + 6 - len - push;
      // body
      ctx.fillStyle = S.knock > 0 ? '#ff2e2e' : '#1f1f1f';
      roundRectPath(x0, y - th / 2, len, th, th / 2);
      ctx.fill();
      // meter fill, from the wall inwards
      if (d > 0 && S.knock === 0) {
        const w = Math.max(th, len * d);
        const fx = side < 0 ? x0 : x0 + len - w;
        ctx.fillStyle = `rgba(255,46,46,${0.75 + flash * 0.25})`;
        roundRectPath(fx, y - th / 2, w, th, th / 2);
        ctx.fill();
      }
      // cap dot on the inner end
      ctx.fillStyle = d > 0 || S.knock > 0 ? '#ffffff' : '#3a3a3a';
      const cx = side < 0 ? x0 + len - th / 2 : x0 + th / 2;
      ctx.beginPath(); ctx.arc(cx, y, 2.2, 0, Math.PI * 2); ctx.fill();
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
    const fs = R * (txt.length === 1 ? 0.95 : txt.length === 2 ? 0.74 : txt.length === 3 ? 0.56 : 0.43);
    ctx.font = `800 ${fs}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#060606';
    ctx.fillText(txt, cx, (facesOn ? cy + R * 0.16 : cy) + fs * 0.06);
  }

  function drawBlob(b) {
    blobPath(b);
    const R = b.r * b.scale;
    ctx.fillStyle = colorFor(b.k);
    ctx.fill();
    if (facesOn) {
      const [vx, vy] = b.velocity();
      const fast = Math.hypot(vx, vy) > 60;
      drawFace(b, b.cx, b.cy, R, b.deformation() > 0.07 || b.scale < 0.95, fast ? Math.atan2(vy, vx) : Math.PI / 2);
    }
    drawNumber(b.k, b.cx, b.cy, R);
  }

  function drawDisc(k, x, y, R, sx = 1, sy = 1, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y); ctx.scale(sx, sy);
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.fillStyle = colorFor(k); ctx.fill();
    if (facesOn) drawFace({ blink: 0.5 }, 0, 0, R, false, Math.PI / 2);
    drawNumber(k, 0, 0, R);
    ctx.restore();
  }

  function drawLauncher() {
    if (S.state !== 'play' && S.state !== 'paused') return;
    const r = radiusFor(S.curK);
    const x = Math.min(Math.max(S.aimX, JAR.l + r + 1), JAR.r - r - 1);
    if (S.dropsLeft > 0) {
      ctx.save();
      ctx.lineWidth = 1.5; ctx.setLineDash([1, 9]); ctx.lineCap = 'round';
      ctx.strokeStyle = S.holding ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.13)';
      ctx.beginPath(); ctx.moveTo(x, LAUNCH_Y + r + 6); ctx.lineTo(x, JAR.bot - 6); ctx.stroke();
      ctx.restore();
      const ready = S.readyT <= 0;
      const t = ready ? 1 : Math.max(0, 1 - S.readyT / 0.45);
      const s = 0.4 + 0.6 * easeOutBack(t);
      // squash and stretch: tall while held, breathing while idle
      const breathe = Math.sin(S.time * 3) * 0.025;
      const sx = S.holding ? 0.92 : 1 + breathe, sy = S.holding ? 1.09 : 1 - breathe;
      drawDisc(S.curK, x, LAUNCH_Y, r * s, sx, sy, ready ? 1 : 0.5);
    }
    // next
    const nx = W - 30, ny = LAUNCH_Y;
    ctx.fillStyle = '#5a5a5a'; ctx.font = `600 8px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText('NEXT', nx, ny - 22);
    drawDisc(S.nextK, nx, ny, Math.min(14, radiusFor(S.nextK) * 0.6));
    if (S.mode === 'daily') {
      ctx.fillStyle = '#5a5a5a'; ctx.font = `600 8px ${FONT}`; ctx.textAlign = 'left';
      ctx.fillText(('daily · ' + S.daily.name).toUpperCase(), JAR.l, ny - 22);
    }
  }

  function drawHint() {
    if (!S.hint || S.state !== 'play' || S.blobs.length) return;
    const cy = (DANGER_Y + JAR.bot) / 2;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lines = [['drag', 'to aim'], ['release', 'to drop'], ['flick down', 'to slam']];
    lines.forEach(([a, b], i) => {
      const y = cy - 40 + i * 40;
      ctx.font = `700 17px ${FONT}`; ctx.fillStyle = '#e8e8e8'; ctx.fillText(a, W / 2, y - 7);
      ctx.font = `400 10px ${FONT}`; ctx.fillStyle = '#5a5a5a'; ctx.fillText(b, W / 2, y + 11);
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
      p.t += dt; p.vx *= 0.92; p.vy *= 0.92; p.x += p.vx * dt; p.y += p.vy * dt;
      const a = Math.max(0, 1 - p.t / p.life);
      ctx.globalAlpha = a; ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * a, 0, Math.PI * 2); ctx.fill();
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
    for (const b of S.blobs) drawBlob(b);
    drawBumpers();
    drawLauncher();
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
        if (S.readyT > 0) S.readyT -= DT;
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
    const flick = vy > 250;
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
    S.danger = 0; S.knock = 0; S.spawnT = 0;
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
    S.state = 'paused'; S.holding = false; pointerId = null;
    setState();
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
    if ($('how').classList.contains('show')) { $('btnHowBack').onclick(); return true; }
    return false; // on the main menu: let the app close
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
  window.__gloopy = { step, S, PHYS, Blob, radiusFor, newGame, newDaily, launch, todaysChallenge, JAR: () => JAR, layout, streak };
})();
