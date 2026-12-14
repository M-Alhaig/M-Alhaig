'use strict';
/*
 * Gloopy — a squishy soft-body merge puzzle.
 * Each blob is a ring of mass points (Verlet integration) kept round by
 * shape matching; blobs collide point-vs-polygon so they squish and squeeze.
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
    launch(power) { tone(520 + power * 300, 260, 0.12, 'sine', 0.14); },
    merge(k) {
      const base = 220 * Math.pow(2, (k % 12) / 6);
      tone(base, base * 1.9, 0.16, 'sine', 0.2);
      tone(base * 1.5, base * 2.6, 0.12, 'triangle', 0.08, 0.04);
    },
    thud() { tone(150, 70, 0.08, 'sine', 0.08); },
    warn() { tone(880, 860, 0.08, 'square', 0.04); },
    over() { tone(440, 110, 0.7, 'triangle', 0.18); tone(330, 80, 0.8, 'sine', 0.12, 0.1); },
  };

  // ---------------------------------------------------------------- canvas & layout
  const cv = document.getElementById('c');
  const ctx = cv.getContext('2d');
  const W = 400;           // world width (world units)
  let H = 760;             // world height, depends on screen aspect
  let scale = 1, offX = 0, offY = 0, dpr = 1;
  const JAR = { l: 16, r: W - 16, top: 0, bot: 0, rad: 26 };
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
    // keep launcher clear of the HUD (HUD is ~64 css px tall)
    const hudWorld = 70 / scale;
    LAUNCH_Y = Math.max(108, hudWorld + 52);
    DANGER_Y = LAUNCH_Y + 48;
    JAR.top = DANGER_Y - 26;
    JAR.bot = H - 22;
  }

  // ---------------------------------------------------------------- blob definitions
  const COLORS = [
    null,
    ['#ff9eb5', '#e0607f'], // 2
    ['#ffb86b', '#e4862f'], // 4
    ['#ffe066', '#d9a91a'], // 8
    ['#9be36d', '#5aa835'], // 16
    ['#5fd6c8', '#249c8f'], // 32
    ['#6cb8ff', '#2f7fd0'], // 64
    ['#9a8cff', '#6253d6'], // 128
    ['#d38cff', '#9a4fd0'], // 256
    ['#ff7fcf', '#d1449b'], // 512
    ['#ff6f6f', '#cc3b3b'], // 1024
    ['#ffcf3f', '#d18f00'], // 2048
    ['#5c6a7a', '#2f3946'], // 4096
    ['#3a3a52', '#16162a'], // 8192+
  ];
  const colorFor = (k) => COLORS[Math.min(k, COLORS.length - 1)];
  const radiusFor = (k) => 19 + 7.6 * (k - 1); // k = log2(value)

  const GRAVITY = 1500;
  const SUB = 8;
  const DT = 1 / 60;
  const H_SUB = DT / SUB;
  const DAMP = 0.9993;
  let STIFF = 0.032;

  let nextId = 1;
  class Blob {
    constructor(x, y, k, vx = 0, vy = 0, startScale = 1) {
      this.id = nextId++;
      this.k = k;
      this.value = Math.pow(2, k);
      this.r = radiusFor(k);
      const n = this.n = 12 + Math.min(14, Math.round(k * 1.3));
      this.x = new Float64Array(n); this.y = new Float64Array(n);
      this.ox = new Float64Array(n); this.oy = new Float64Array(n);
      this.qx = new Float64Array(n); this.qy = new Float64Array(n);
      this.scale = startScale;
      this.mass = this.r * this.r;
      this.angle = 0;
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
      this.squish = 0;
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
      this.angle = ang;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const R = this.r * this.scale;
      for (let i = 0; i < n; i++) {
        const gx = cx + (ca * this.qx[i] - sa * this.qy[i]) * R;
        const gy = cy + (sa * this.qx[i] + ca * this.qy[i]) * R;
        this.x[i] += (gx - this.x[i]) * stiff;
        this.y[i] += (gy - this.y[i]) * stiff;
      }
    }
    // how far the current shape is from round (used for the squish face)
    deformation() {
      const n = this.n; let dev = 0; const R = this.r * this.scale;
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(this.x[i] - this.cx, this.y[i] - this.cy);
        dev += Math.abs(d - R);
      }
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
    const n = b.n, L = JAR.l, R = JAR.r, B = JAR.bot, fr = 0.35;
    let hit = false;
    for (let i = 0; i < n; i++) {
      if (b.x[i] < L) {
        b.x[i] = L; b.oy[i] = b.y[i] - (b.y[i] - b.oy[i]) * (1 - fr);
        if (b.ox[i] < L) b.ox[i] = L;
      } else if (b.x[i] > R) {
        b.x[i] = R; b.oy[i] = b.y[i] - (b.y[i] - b.oy[i]) * (1 - fr);
        if (b.ox[i] > R) b.ox[i] = R;
      }
      if (b.y[i] > B) {
        if (b.y[i] - b.oy[i] > 6) hit = true;
        b.y[i] = B; b.ox[i] = b.x[i] - (b.x[i] - b.ox[i]) * (1 - fr);
        if (b.oy[i] > B) b.oy[i] = B;
      }
    }
    return hit;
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
      // crossing-number point-in-polygon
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
      // nearest edge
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
      // a little friction: damp relative tangential motion of the point
      const vx = A.x[i] - A.ox[i], vy = A.y[i] - A.oy[i];
      A.ox[i] += vx * 0.04; A.oy[i] += vy * 0.04;
    }
    return contact;
  }

  // safety net: if two centers get far too close, shove them apart
  function separateCores(A, B) {
    const dx = B.cx - A.cx, dy = B.cy - A.cy;
    const d = Math.hypot(dx, dy) || 0.001;
    const minD = (A.r * A.scale + B.r * B.scale) * 0.55;
    if (d >= minD) return;
    const push = (minD - d), nx = dx / d, ny = dy / d;
    const tot = A.mass + B.mass, wa = B.mass / tot, wb = A.mass / tot;
    for (let i = 0; i < A.n; i++) { A.x[i] -= nx * push * wa; A.y[i] -= ny * push * wa; }
    for (let i = 0; i < B.n; i++) { B.x[i] += nx * push * wb; B.y[i] += ny * push * wb; }
  }

  // ---------------------------------------------------------------- game state
  const S = {
    state: 'menu',     // menu | play | paused | over
    blobs: [],
    score: 0,
    best: parseInt(store.get('gloopy.best', '0'), 10) || 0,
    maxK: 1,
    curK: 1, nextK: 1,
    aimX: W / 2,
    readyT: 0,         // time until next blob is ready
    holding: false,
    particles: [],
    popups: [],
    danger: 0,
    warnT: 0,
    time: 0,
    shake: 0,
  };

  function rollK() {
    // spawn small values, occasionally a bigger one as the game progresses
    const r = Math.random();
    const top = Math.min(5, Math.max(3, S.maxK - 3));
    if (r < 0.38) return 1;
    if (r < 0.66) return 2;
    if (r < 0.86) return Math.min(3, top);
    if (r < 0.97) return Math.min(4, top);
    return top;
  }

  function newGame() {
    S.blobs = []; S.particles = []; S.popups = [];
    S.score = 0; S.maxK = 1; S.danger = 0;
    S.curK = rollK(); S.nextK = rollK();
    S.aimX = W / 2; S.readyT = 0.2; S.holding = false;
    S.state = 'play';
    store.set('gloopy.save', '');
    updateHud();
  }

  function saveGame() {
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
      S.blobs = d.blobs.map(([x, y, k]) => {
        const b = new Blob(Math.min(Math.max(x, JAR.l + radiusFor(k)), JAR.r - radiusFor(k)), Math.min(y, JAR.bot - radiusFor(k)), k);
        b.age = 5; b.landed = true; return b;
      });
      S.particles = []; S.popups = [];
      S.score = d.score; S.maxK = d.maxK; S.curK = d.curK; S.nextK = d.nextK;
      S.readyT = 0.2; S.holding = false; S.danger = 0;
      S.state = 'play';
      updateHud();
      return true;
    } catch (e) { return false; }
  }

  function launch(vx, vy) {
    const k = S.curK;
    const r = radiusFor(k);
    const x = Math.min(Math.max(S.aimX, JAR.l + r + 1), JAR.r - r - 1);
    const b = new Blob(x, LAUNCH_Y, k, vx, vy);
    S.blobs.push(b);
    S.curK = S.nextK; S.nextK = rollK();
    S.readyT = 0.45;
    sfx.launch(Math.min(1, vy / 2000));
  }

  function merge(A, B) {
    A.dead = B.dead = true;
    const tot = A.mass + B.mass;
    const x = (A.cx * A.mass + B.cx * B.mass) / tot;
    const y = (A.cy * A.mass + B.cy * B.mass) / tot;
    const [avx, avy] = A.velocity(), [bvx, bvy] = B.velocity();
    const vx = (avx * A.mass + bvx * B.mass) / tot;
    const vy = (avy * A.mass + bvy * B.mass) / tot - 120; // little hop
    const k = A.k + 1;
    const nb = new Blob(x, y, k, vx, vy, 0.72);
    nb.age = Math.max(A.age, B.age);
    nb.landed = true;
    nb.squish = 1;
    S.blobs.push(nb);
    S.score += nb.value;
    if (k > S.maxK) S.maxK = k;
    const col = colorFor(k)[0];
    for (let i = 0; i < 14 + k * 2; i++) {
      const a = Math.random() * Math.PI * 2, sp = 120 + Math.random() * 260;
      S.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120, life: 0.5 + Math.random() * 0.3, t: 0, r: 2.5 + Math.random() * 4, c: col });
    }
    S.popups.push({ x, y: y - nb.r * 0.6, text: '+' + nb.value, t: 0, k });
    if (k >= 7) S.shake = Math.min(10, 2 + k * 0.8);
    sfx.merge(k);
    vibrate(k >= 8 ? 35 : 15);
    updateHud();
  }

  function step() {
    const blobs = S.blobs;
    // growth after merges
    for (const b of blobs) {
      if (b.scale < 1) b.scale = Math.min(1, b.scale + DT * 1.6);
      b.age += DT;
    }
    const mergeCand = [];
    let thud = false;
    for (let s = 0; s < SUB; s++) {
      for (const b of blobs) integrate(b);
      for (const b of blobs) { b.shapeMatch(STIFF); b.bounds(); }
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
            separateCores(A, B);
            if (A.k === B.k && s === SUB - 1) mergeCand.push([A, B]);
            if (!A.landed) A.landed = true;
            if (!B.landed) B.landed = true;
          }
        }
      }
      for (const b of blobs) {
        if (walls(b) && !b.landed) { b.landed = true; thud = true; }
        b.bounds();
      }
    }
    for (const b of blobs) b.centroid();
    if (thud) sfx.thud();

    // near-touching same values also merge (so resting neighbours don't get stuck)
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
    if (worst >= 3) gameOver();
  }

  function gameOver() {
    S.state = 'over';
    store.set('gloopy.save', '');
    const isBest = S.score > S.best;
    if (isBest) { S.best = S.score; store.set('gloopy.best', S.best); }
    sfx.over(); vibrate(120);
    $('finalScore').textContent = S.score;
    $('finalMax').textContent = Math.pow(2, S.maxK);
    $('newBest').classList.toggle('hidden', !isBest);
    updateHud();
    setTimeout(() => show('over'), 600);
  }

  // ---------------------------------------------------------------- rendering
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function drawBackground() {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#fdf3e7'); g.addColorStop(1, '#f9e3d3');
    ctx.fillStyle = g;
    ctx.fillRect(-offX / scale - 2, -offY / scale - 2, (cv.width / dpr) / scale + 4, (cv.height / dpr) / scale + 4);
    // soft polka dots
    ctx.fillStyle = 'rgba(255,170,190,0.12)';
    for (let i = 0; i < 18; i++) {
      const x = (i * 97) % W, y = ((i * 173) % H);
      ctx.beginPath(); ctx.arc(x, y, 10 + (i % 4) * 6, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawJar() {
    const { l, r, top, bot } = JAR;
    const pad = 7;
    // glass body
    ctx.save();
    roundRect(l - pad, top, r - l + pad * 2, bot - top + pad, JAR.rad);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fill();
    ctx.lineWidth = 6; ctx.strokeStyle = '#ead6c2'; ctx.stroke();
    ctx.restore();
    // glass shine
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(l + 8, top + 30); ctx.lineTo(l + 8, top + 30 + (bot - top) * 0.25); ctx.stroke();
    // danger line
    const pulse = S.danger > 0 ? 0.5 + 0.5 * Math.sin(S.time * 18) : 0;
    ctx.save();
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = S.danger > 0 ? `rgba(240,60,80,${0.5 + pulse * 0.5})` : 'rgba(240,110,120,0.35)';
    ctx.beginPath(); ctx.moveTo(l, DANGER_Y); ctx.lineTo(r, DANGER_Y); ctx.stroke();
    ctx.restore();
    if (S.danger > 0) {
      ctx.fillStyle = `rgba(255,60,80,${0.08 + S.danger * 0.18 * pulse})`;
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

  function drawBlobBody(b, cx, cy, R) {
    const [c1, c2] = colorFor(b.k);
    const g = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R * 1.15);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.18, c1); g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(70,40,30,0.35)'; ctx.stroke();
  }

  function drawFace(b, cx, cy, R, squish, angleLook) {
    // eyes
    const eyeY = cy - R * 0.32;
    const ex = R * 0.26, er = Math.max(2.2, R * 0.1);
    const blinking = (S.time + b.blink) % 4.2 < 0.12;
    const lx = Math.cos(angleLook) * er * 0.35, ly = Math.sin(angleLook) * er * 0.35;
    ctx.fillStyle = '#2b1d16';
    for (const sx of [-1, 1]) {
      const x = cx + sx * ex;
      if (blinking || squish > 0.12) {
        ctx.lineWidth = Math.max(1.6, er * 0.55); ctx.strokeStyle = '#2b1d16'; ctx.lineCap = 'round';
        ctx.beginPath();
        if (squish > 0.12) { // >< squeezed eyes
          ctx.moveTo(x - er * 0.9 * sx * -1, eyeY - er * 0.8); ctx.lineTo(x + er * 0.6 * sx, eyeY);
          ctx.lineTo(x - er * 0.9 * sx * -1, eyeY + er * 0.8);
        } else {
          ctx.moveTo(x - er, eyeY); ctx.lineTo(x + er, eyeY);
        }
        ctx.stroke();
      } else {
        ctx.beginPath(); ctx.ellipse(x + lx, eyeY + ly, er, er * 1.25, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(x + lx - er * 0.35, eyeY + ly - er * 0.45, er * 0.38, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#2b1d16';
      }
    }
    // cheeks
    if (R > 20) {
      ctx.fillStyle = 'rgba(255,90,120,0.28)';
      for (const sx of [-1, 1]) {
        ctx.beginPath(); ctx.ellipse(cx + sx * R * 0.48, cy - R * 0.12, R * 0.12, R * 0.07, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function drawNumber(b, cx, cy, R) {
    const txt = String(b.value);
    let fs = R * (txt.length <= 2 ? 0.78 : txt.length === 3 ? 0.62 : 0.5);
    ctx.font = `900 ${fs}px "Trebuchet MS", "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const ty = cy + R * 0.22;
    ctx.lineWidth = Math.max(2.5, fs * 0.16); ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(60,30,20,0.55)';
    ctx.strokeText(txt, cx, ty);
    ctx.fillStyle = '#fff';
    ctx.fillText(txt, cx, ty);
  }

  function drawBlob(b) {
    blobPath(b);
    const R = b.r * b.scale;
    drawBlobBody(b, b.cx, b.cy, R);
    // gloss
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath(); ctx.ellipse(b.cx - R * 0.42, b.cy - R * 0.5, R * 0.2, R * 0.11, -0.6, 0, Math.PI * 2); ctx.fill();
    const def = b.deformation();
    const [vx, vy] = b.velocity();
    const look = Math.atan2(vy, vx);
    const lookAmt = Math.min(1, Math.hypot(vx, vy) / 300);
    drawFace(b, b.cx, b.cy, R, Math.max(def * 2.2, b.scale < 0.95 ? 0.2 : 0), lookAmt > 0.2 ? look : Math.PI / 2);
    drawNumber(b, b.cx, b.cy, R);
  }

  function drawPreviewBlob(k, x, y, sc, alpha) {
    const R = radiusFor(k) * sc;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    const fake = { k, value: Math.pow(2, k), blink: 0.5 };
    drawBlobBody(fake, x, y, R);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath(); ctx.ellipse(x - R * 0.42, y - R * 0.5, R * 0.2, R * 0.11, -0.6, 0, Math.PI * 2); ctx.fill();
    drawFace(fake, x, y, R, 0, Math.PI / 2);
    drawNumber(fake, x, y, R);
    ctx.restore();
  }

  function drawLauncher() {
    if (S.state !== 'play') return;
    const r = radiusFor(S.curK);
    const x = Math.min(Math.max(S.aimX, JAR.l + r + 1), JAR.r - r - 1);
    // aim guide
    ctx.save();
    ctx.setLineDash([2, 9]); ctx.lineCap = 'round';
    ctx.lineWidth = 3; ctx.strokeStyle = S.holding ? 'rgba(255,122,162,0.6)' : 'rgba(160,130,110,0.25)';
    ctx.beginPath(); ctx.moveTo(x, LAUNCH_Y + r + 4); ctx.lineTo(x, JAR.bot - 4); ctx.stroke();
    ctx.restore();
    const ready = S.readyT <= 0;
    const t = ready ? 1 : Math.max(0, 1 - S.readyT / 0.45);
    const bob = Math.sin(S.time * 4) * 2;
    drawPreviewBlob(S.curK, x, LAUNCH_Y + bob, 0.5 + 0.5 * easeOutBack(t), ready ? 1 : 0.6);
    // next preview
    const nx = W - 34, ny = LAUNCH_Y - 4;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath(); ctx.arc(nx, ny, 25, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#ead6c2'; ctx.stroke();
    ctx.fillStyle = '#b49a82'; ctx.font = '800 10px "Trebuchet MS", sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('NEXT', nx, ny - 32);
    drawPreviewBlob(S.nextK, nx, ny, Math.min(1, 19 / radiusFor(S.nextK)), 1);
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
      const fs = 16 + p.k * 1.6;
      ctx.font = `900 ${fs}px "Trebuchet MS", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 4; ctx.strokeStyle = '#fff';
      const y = p.y - p.t * 50;
      ctx.strokeText(p.text, p.x, y);
      ctx.fillStyle = colorFor(p.k)[1];
      ctx.fillText(p.text, p.x, y);
    }
    ctx.globalAlpha = 1;
    S.popups = S.popups.filter(p => p.t < 0.9);
  }

  function render(dt) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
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
    } else if (S.state === 'over') {
      // keep things settling under the overlay
      acc += dt; while (acc >= DT) { acc -= DT; }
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
    if (S.state !== 'play') return;
    const t = performance.now();
    while (samples.length > 2 && t - samples[0].t > 120) samples.shift();
    let vx = 0, vy = 0;
    if (samples.length >= 2) {
      const a = samples[0], b = samples[samples.length - 1];
      const dt = Math.max(0.016, (b.t - a.t) / 1000);
      if (t - b.t < 80) { vx = (b.x - a.x) / dt; vy = (b.y - a.y) / dt; }
    }
    // flick down = fast launch; gentle release = soft drop
    let lvy = vy > 250 ? Math.min(2600, vy * 1.1) : 40;
    let lvx = vy > 250 ? Math.max(-600, Math.min(600, vx * 0.35)) : 0;
    if (S.readyT > 0) return; // still reloading
    launch(lvx, lvy);
  }
  cv.addEventListener('pointerup', release);
  cv.addEventListener('pointercancel', release);

  // ---------------------------------------------------------------- UI wiring
  const $ = (id) => document.getElementById(id);
  const overlays = ['menu', 'pause', 'over'];
  function show(id) { for (const o of overlays) $(o).classList.toggle('show', o === id); }
  function updateHud() {
    $('score').textContent = S.score;
    $('best').textContent = Math.max(S.best, S.score);
    $('menuBest').textContent = S.best;
    $('btnSound').textContent = 'Sound: ' + (soundOn ? 'On' : 'Off');
  }
  function refreshMenu() {
    $('btnContinue').classList.toggle('hidden', !store.get('gloopy.save', ''));
    updateHud();
  }

  $('btnPlay').onclick = () => { audio(); newGame(); show(null); };
  $('btnContinue').onclick = () => { audio(); if (loadGame()) show(null); else refreshMenu(); };
  $('btnPause').onclick = () => { if (S.state === 'play') pause(); };
  $('btnResume').onclick = () => { S.state = 'play'; last = performance.now(); show(null); };
  $('btnRestart').onclick = () => { newGame(); show(null); };
  $('btnSound').onclick = () => { soundOn = !soundOn; store.set('gloopy.sound', soundOn ? '1' : '0'); updateHud(); };
  $('btnHome').onclick = () => { saveGame(); S.state = 'menu'; refreshMenu(); show('menu'); };
  $('btnAgain').onclick = () => { newGame(); show(null); };
  $('btnOverHome').onclick = () => { S.state = 'menu'; S.blobs = []; refreshMenu(); show('menu'); };

  function pause() {
    if (S.state !== 'play') return;
    S.state = 'paused'; S.holding = false; pointerId = null;
    saveGame();
    show('pause');
  }
  // called by the Android activity
  window.onAppPause = () => { pause(); saveGame(); };
  window.onBackPressed = () => {
    if (S.state === 'play') { pause(); return true; }
    if (S.state === 'paused') { $('btnResume').onclick(); return true; }
    if (S.state === 'over') { $('btnOverHome').onclick(); return true; }
    return false; // on the main menu: let the app close
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  window.addEventListener('resize', layout);
  layout();
  refreshMenu();
  show('menu');
  requestAnimationFrame(frame);

  // test hooks
  window.__gloopy = { setStiff: (v) => { STIFF = v; }, S, Blob, radiusFor, newGame, launch, JAR: () => JAR, layout };
})();
