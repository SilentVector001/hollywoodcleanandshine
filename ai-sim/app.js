/*
 * app.js — the window into the room.
 *
 *  Life        the agent living in real time with its current brain
 *  Practice    optional learning in this browser (Web Workers)
 *  Renderer    draws the room, the food and the body
 *  Charts      growth-over-time charts with hover
 *  App         saving, cloud sync, controls, journal, stats
 */
(function () {
  'use strict';
  const A = window.AISim;
  const CFG = window.AISIM_CONFIG || {};
  const LS_KEY = 'aisim.agent.v1';
  const LS_PREFS = 'aisim.prefs.v1';
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Math.round(n).toLocaleString();

  function ago(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400 * 2) return `${(s / 3600).toFixed(s < 36000 ? 1 : 0)} h ago`;
    return `${Math.round(s / 86400)} days ago`;
  }
  function when(ms) {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // ======================================================================
  // Storage & cloud
  // ======================================================================
  const Store = {
    load() {
      try {
        const raw = localStorage.getItem(LS_KEY);
        return raw ? A.deserializeState(JSON.parse(raw)) : null;
      } catch (e) {
        console.warn('Could not load saved agent', e);
        return null;
      }
    },
    save(state) {
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(A.serializeState(state)));
        return true;
      } catch (e) {
        console.warn('Could not save agent', e);
        return false;
      }
    },
    prefs() {
      try {
        return JSON.parse(localStorage.getItem(LS_PREFS) || '{}');
      } catch (e) {
        return {};
      }
    },
    setPrefs(p) {
      try {
        localStorage.setItem(LS_PREFS, JSON.stringify(p));
      } catch (e) {
        /* private mode etc. */
      }
    },
  };

  async function fetchCloud() {
    if (!CFG.cloudStateUrl) return { ok: false, reason: 'not configured' };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const sep = CFG.cloudStateUrl.includes('?') ? '&' : '?';
      const res = await fetch(`${CFG.cloudStateUrl}${sep}t=${Date.now()}`, { signal: ctrl.signal, cache: 'no-store' });
      if (res.status === 404) return { ok: false, reason: 'missing' };
      if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
      return { ok: true, state: A.deserializeState(await res.json()) };
    } catch (e) {
      return { ok: false, reason: 'unreachable' };
    } finally {
      clearTimeout(timer);
    }
  }

  // ======================================================================
  // Practice — learning rounds in this browser
  // ======================================================================
  class Practice {
    constructor(app) {
      this.app = app;
      this.running = false;
      this.busy = false;
      this.workers = [];
      this.pending = new Map();
      this.nextId = 1;
      this.inline = false;
    }
    ensureWorkers() {
      if (this.workers.length || this.inline) return;
      const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
      try {
        for (let i = 0; i < n; i++) {
          const w = new Worker('practice-worker.js');
          w.onmessage = (e) => this.onMessage(e.data);
          w.onerror = (e) => {
            console.warn('Practice worker failed; switching to main-thread practice', e);
            this.inline = true;
            for (const p of this.pending.values()) p.reject(new Error('worker failed'));
            this.pending.clear();
          };
          this.workers.push(w);
        }
      } catch (e) {
        console.warn('Web Workers unavailable; practising on the main thread', e);
        this.workers = [];
        this.inline = true;
      }
    }
    onMessage(msg) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.results);
    }
    async evaluate(job) {
      if (this.inline) {
        const out = [];
        for (const t of job.tasks) {
          out.push(...A.evaluateTasks(Object.assign({}, job, { tasks: [t] })));
          await new Promise((r) => setTimeout(r, 0));
        }
        return out;
      }
      const parts = A.splitJob(job, this.workers.length);
      const res = await Promise.all(
        parts.map(
          (p, i) =>
            new Promise((resolve, reject) => {
              const id = this.nextId++;
              this.pending.set(id, { resolve, reject });
              this.workers[i].postMessage({ id, job: p });
            })
        )
      );
      return res.flat();
    }
    start() {
      if (this.running) return;
      this.running = true;
      this.ensureWorkers();
      this.loop();
    }
    stop() {
      this.running = false;
    }
    async loop() {
      if (this.busy) return;
      this.busy = true;
      while (this.running) {
        const state = this.app.state;
        const t0 = performance.now();
        try {
          const res = await A.runGeneration(state, (job) => this.evaluate(job));
          if (state !== this.app.state) continue; // agent was replaced meanwhile
          state.stats.computeSeconds += (performance.now() - t0) / 1000;
          state.trainedBy.browser = (state.trainedBy.browser || 0) + 1;
          this.app.onGeneration(res);
        } catch (e) {
          console.warn('Practice round failed', e);
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
      this.busy = false;
    }
  }

  // ======================================================================
  // Life — the agent living in real time
  // ======================================================================
  class Life {
    constructor(app) {
      this.app = app;
      this.speed = 1;
      this.running = true;
      this.sessionMeals = 0;
      this.attempts = 0;
      this.particles = [];
      this.floaters = [];
      this.trail = [];
      this.turnFx = 0;
      this.acc = 0;
      this.newAttempt();
    }
    syncBrain() {
      const st = this.app.state;
      if (!this.brain || this.brain.layers.join() !== st.brain.layers.join()) {
        this.brain = new A.Brain(st.brain.layers, st.brain.theta);
      } else {
        this.brain.params.set(st.brain.theta);
      }
      if (this.hab) this.hab.assist = st.assist || 0;
    }
    newAttempt() {
      const st = this.app.state;
      this.syncBrain();
      this.stage = st.stage;
      this.hab = new A.Habitat({ stage: st.stage, seed: A.randomSeed(), assist: st.assist || 0 });
      this.trail = [];
      this.ballAppear = 0;
      this.attempts++;
    }
    tick(frameDt) {
      this.ballAppear += frameDt;
      this.turnFx = Math.max(0, this.turnFx - frameDt * 1.5);
      if (!this.running) return;
      if (this.app.state.stage !== this.stage) {
        this.newAttempt();
        this.app.flashStatus(`New challenge: ${A.STAGES[this.stage].title}!`);
      }
      const S = A.STAGES[this.stage];
      this.acc += Math.min(frameDt, 0.1) * this.speed;
      let n = 0;
      while (this.acc >= A.DT && n < 60) {
        this.hab.step(this.brain);
        this.acc -= A.DT;
        n++;
        this.drainEvents();
        if (this.hab.timeSinceMeal > S.episodeSeconds * 1.5) {
          this.newAttempt();
          this.app.flashStatus('Resting… then trying again from a new spot');
          break;
        }
      }
      const hp = this.hab.agent.parts.head.getPosition();
      this.trail.push({ x: hp.x, y: hp.y });
      if (this.trail.length > 80) this.trail.shift();
    }
    drainEvents() {
      for (const e of this.hab.events) {
        if (e.type === 'meal') {
          this.sessionMeals++;
          for (let i = 0; i < 22; i++) {
            const a = Math.random() * Math.PI * 2;
            const v = 0.6 + Math.random() * 1.6;
            this.particles.push({ x: e.x, y: e.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v + 0.8, life: 0.9 + Math.random() * 0.5 });
          }
          this.floaters.push({ x: e.x, y: e.y + 0.25, life: 1.3, text: e.lumen ? '+ Lumen ✨ brain food' : '+1 meal' });
          if (e.lumen) {
            for (const p of this.particles.slice(-22)) p.lumen = true;
            this.app.onLumen();
          }
          this.app.onMeal();
        } else if (e.type === 'spawn') {
          this.ballAppear = 0;
        } else if (e.type === 'turn') {
          this.turnFx = 1;
        }
      }
      this.hab.events.length = 0;
    }
    describe() {
      const hab = this.hab;
      const h = hab.agent;
      const name = this.app.state.name;
      const headY = h.parts.head.getPosition().y;
      const posture = hab.standing ? 'standing' : headY > 0.95 ? 'kneeling / sitting up' : 'on the floor';
      const b = hab.ball.getPosition();
      const c = h.parts.chest.getPosition();
      const dx = h.facing * (b.x - c.x);
      const dist = Math.hypot(b.x - c.x, b.y - c.y);
      const where = dx >= 0 ? 'ahead' : 'behind';
      const high = b.y > 1.0 ? ', up high' : '';
      const help = hab.assist > 0.01 ? ` · helping hand ${Math.round(hab.assist * 100)}%` : '';
      const food = hab.ballLumen ? 'Lumen ✨' : 'food';
      return `${name} is ${posture} · ${food} ${where}, ${dist.toFixed(1)} m away${high}${help}`;
    }
  }

  // ======================================================================
  // Renderer — the room seen from the side
  // ======================================================================
  const VIEW = { x0: -0.15, x1: 8.15, y0: -0.3, y1: 4.05 };
  const PART_BY_NAME = {};
  for (const p of A.PARTS) PART_BY_NAME[p.name] = p;

  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function mix(c1, c2, t) {
    const p = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
    const a = p(c1);
    const b = p(c2);
    return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.bg = document.createElement('canvas');
      this.resize();
      window.addEventListener('resize', () => this.resize());
    }
    resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = this.canvas.clientWidth || 800;
      const h = this.canvas.clientHeight || 420;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.dpr = dpr;
      this.w = w;
      this.h = h;
      this.s = w / (VIEW.x1 - VIEW.x0);
      this.bg.width = this.canvas.width;
      this.bg.height = this.canvas.height;
      this.drawBackground();
    }
    X(x) {
      return (x - VIEW.x0) * this.s;
    }
    Y(y) {
      return (VIEW.y1 - y) * this.s;
    }
    drawBackground() {
      const ctx = this.bg.getContext('2d');
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const { w, h } = this;
      const W = A.ROOM.w;
      const H = A.ROOM.h;
      ctx.fillStyle = '#070a12';
      ctx.fillRect(0, 0, w, h);
      const g = ctx.createLinearGradient(0, this.Y(H), 0, this.Y(0));
      g.addColorStop(0, '#0e1424');
      g.addColorStop(1, '#141d33');
      ctx.fillStyle = g;
      ctx.fillRect(this.X(0), this.Y(H), W * this.s, H * this.s);
      // grid
      for (let x = 0; x <= W + 1e-6; x += 0.5) {
        ctx.strokeStyle = Math.abs(x - Math.round(x)) < 1e-6 ? 'rgba(95,211,255,0.08)' : 'rgba(95,211,255,0.04)';
        ctx.beginPath();
        ctx.moveTo(this.X(x), this.Y(0));
        ctx.lineTo(this.X(x), this.Y(H));
        ctx.stroke();
      }
      for (let y = 0; y <= H + 1e-6; y += 0.5) {
        ctx.strokeStyle = Math.abs(y - Math.round(y)) < 1e-6 ? 'rgba(95,211,255,0.08)' : 'rgba(95,211,255,0.04)';
        ctx.beginPath();
        ctx.moveTo(this.X(0), this.Y(y));
        ctx.lineTo(this.X(W), this.Y(y));
        ctx.stroke();
      }
      // ceiling light strips
      for (const cx of [1.6, 4, 6.4]) {
        const lg = ctx.createRadialGradient(this.X(cx), this.Y(H), 2, this.X(cx), this.Y(H), 1.6 * this.s);
        lg.addColorStop(0, 'rgba(160,220,255,0.18)');
        lg.addColorStop(1, 'rgba(160,220,255,0)');
        ctx.fillStyle = lg;
        ctx.fillRect(this.X(cx - 1.8), this.Y(H), 3.6 * this.s, 1.8 * this.s);
        ctx.fillStyle = 'rgba(200,235,255,0.75)';
        rr(ctx, this.X(cx - 0.55), this.Y(H) + 1, 1.1 * this.s, 0.045 * this.s, 3);
        ctx.fill();
      }
      // walls
      ctx.fillStyle = '#0a0f1c';
      ctx.fillRect(0, 0, this.X(0), h);
      ctx.fillRect(this.X(W), 0, w - this.X(W), h);
      ctx.fillRect(0, 0, w, this.Y(H));
      ctx.strokeStyle = 'rgba(95,211,255,0.35)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(this.X(0), this.Y(H), W * this.s, H * this.s);
      // floor
      const fg = ctx.createLinearGradient(0, this.Y(0), 0, h);
      fg.addColorStop(0, '#16233a');
      fg.addColorStop(1, '#0a101d');
      ctx.fillStyle = fg;
      ctx.fillRect(0, this.Y(0), w, h - this.Y(0));
      ctx.strokeStyle = 'rgba(95,211,255,0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(this.X(0), this.Y(0));
      ctx.lineTo(this.X(W), this.Y(0));
      ctx.stroke();
      // metre marks
      ctx.fillStyle = 'rgba(154,166,186,0.55)';
      ctx.font = `${Math.max(9, 0.11 * this.s)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      for (let x = 1; x < W; x++) {
        ctx.fillRect(this.X(x) - 0.5, this.Y(0) + 2, 1, 0.06 * this.s);
        ctx.fillText(`${x} m`, this.X(x), this.Y(0) + 0.2 * this.s);
      }
    }

    draw(life, t) {
      const ctx = this.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.bg, 0, 0);
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const hab = life.hab;
      this.drawBall(ctx, hab, life, t);
      this.drawTrail(ctx, life);
      this.drawHelpingHand(ctx, hab);
      this.drawAgent(ctx, hab, t);
      this.drawFx(ctx, life);
    }

    drawBall(ctx, hab, life, t) {
      const b = hab.ball.getPosition();
      const appear = Math.min(1, life.ballAppear / 0.35);
      const ease = 1 - Math.pow(1 - appear, 3);
      const r = A.BALL_R * this.s * ease * (1 + 0.05 * Math.sin(t * 3));
      const x = this.X(b.x);
      const y = this.Y(b.y);
      // light pooling on the floor below
      const fl = ctx.createRadialGradient(x, this.Y(0), 1, x, this.Y(0), 0.9 * this.s);
      fl.addColorStop(0, `rgba(255,179,71,${(0.28 * ease) / (1 + b.y)})`);
      fl.addColorStop(1, 'rgba(255,179,71,0)');
      ctx.fillStyle = fl;
      ctx.beginPath();
      ctx.ellipse(x, this.Y(0), 0.9 * this.s, 0.12 * this.s, 0, 0, Math.PI * 2);
      ctx.fill();
      if (r <= 0.5) return;
      const lum = hab.ballLumen;
      const gc = lum ? '190,140,255' : '255,190,90';
      const glow = ctx.createRadialGradient(x, y, r * 0.5, x, y, r * (lum ? 5.5 : 4));
      glow.addColorStop(0, `rgba(${gc},${lum ? 0.6 : 0.45})`);
      glow.addColorStop(1, `rgba(${gc},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, r * (lum ? 5.5 : 4), 0, Math.PI * 2);
      ctx.fill();
      if (lum) {
        // orbiting sparkles
        ctx.fillStyle = 'rgba(235,220,255,0.9)';
        for (let i = 0; i < 5; i++) {
          const a = t * 1.7 + (i * Math.PI * 2) / 5;
          const rr2 = r * (1.9 + 0.3 * Math.sin(t * 3 + i));
          ctx.beginPath();
          ctx.arc(x + Math.cos(a) * rr2, y + Math.sin(a) * rr2, Math.max(1.2, r * 0.12), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const core = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      core.addColorStop(0, lum ? '#fbf6ff' : '#fffbe8');
      core.addColorStop(0.45, lum ? '#c9a2ff' : '#ffc56b');
      core.addColorStop(1, lum ? '#6a3fd0' : '#e07b1a');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // The helping hand: a soft tether from the ceiling to the chest whose
    // brightness shows how much support the agent still gets.
    drawHelpingHand(ctx, hab) {
      const a = hab.assist || 0;
      if (a <= 0.01) return;
      const c = hab.agent.parts.chest.getPosition();
      const x = this.X(c.x);
      const y = this.Y(c.y);
      const top = this.Y(A.ROOM.h);
      const g = ctx.createLinearGradient(0, top, 0, y);
      g.addColorStop(0, `rgba(255,220,160,${0.05 + 0.15 * a})`);
      g.addColorStop(1, `rgba(255,220,160,${0.15 + 0.6 * a})`);
      ctx.strokeStyle = g;
      ctx.lineWidth = 1 + 2 * a;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(255,220,160,${0.25 + 0.6 * a})`;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2.5, 0.035 * this.s), 0, Math.PI * 2);
      ctx.fill();
    }

    drawTrail(ctx, life) {
      const tr = life.trail;
      for (let i = 1; i < tr.length; i++) {
        ctx.strokeStyle = `rgba(95,211,255,${(i / tr.length) * 0.25})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(this.X(tr[i - 1].x), this.Y(tr[i - 1].y));
        ctx.lineTo(this.X(tr[i].x), this.Y(tr[i].y));
        ctx.stroke();
      }
    }

    drawAgent(ctx, hab, t) {
      const h = hab.agent;
      const f = h.facing;
      const near = f > 0 ? 'R' : 'L';
      const far = f > 0 ? 'L' : 'R';
      const s = this.s;
      // soft shadow
      const pv = h.parts.pelvis.getPosition();
      const sh = ctx.createRadialGradient(this.X(pv.x), this.Y(0), 1, this.X(pv.x), this.Y(0), 0.8 * s);
      sh.addColorStop(0, 'rgba(0,0,0,0.45)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath();
      ctx.ellipse(this.X(pv.x), this.Y(0) + 2, 0.8 * s, 0.09 * s, 0, 0, Math.PI * 2);
      ctx.fill();

      const order = [
        [`upperArm${far}`, 'far'], [`forearm${far}`, 'far'], [`thigh${far}`, 'far'], [`shin${far}`, 'far'], [`foot${far}`, 'far'],
        ['pelvis', 'torso'], ['abdomen', 'torso'], ['chest', 'torso'], ['neck', 'torso'], ['head', 'head'],
        [`thigh${near}`, 'near'], [`shin${near}`, 'near'], [`foot${near}`, 'near'],
        [`upperArm${near}`, 'near'], [`forearm${near}`, 'near'],
      ];
      const style = {
        far: ['#55627a', '#3a4558'],
        near: ['#dce5f0', '#8ea3bd'],
        torso: ['#c8d3e2', '#8396b0'],
      };
      for (const [name, kind] of order) {
        const body = h.parts[name];
        const P = PART_BY_NAME[name];
        const p = body.getPosition();
        const a = body.getAngle();
        ctx.save();
        ctx.translate(this.X(p.x), this.Y(p.y));
        ctx.rotate(-a);
        if (kind === 'head') {
          this.drawHead(ctx, P.circle * s, f, t, hab);
        } else {
          const [fill, stroke] = style[kind];
          const w = 2 * P.box[0] * s;
          const hh = 2 * P.box[1] * s;
          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.2;
          rr(ctx, -w / 2, -hh / 2, w, hh, Math.min(w, hh) * 0.45);
          ctx.fill();
          ctx.stroke();
          if (kind === 'torso') this.drawSpine(ctx, P, f, name, t, hab);
        }
        ctx.restore();
      }
      // joints glow with effort: calm blue → straining amber
      h.joints.forEach((j, idx) => {
        const name = A.JOINTS[idx].name;
        const isFar = name.endsWith(far);
        const e = A.jointEffort(h, hab.lastOut, idx);
        const p = j.getAnchorA();
        ctx.fillStyle = mix('#5fd3ff', '#ffb347', e);
        ctx.globalAlpha = isFar ? 0.35 : 0.9;
        ctx.beginPath();
        ctx.arc(this.X(p.x), this.Y(p.y), Math.max(2, 0.022 * s), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      });
    }

    // The glowing backbone along the back + a "heart" light that pulses with
    // the agent's inner rhythm.
    drawSpine(ctx, P, f, name, t, hab) {
      const s = this.s;
      if (name === 'neck') return;
      const hx = P.box[0];
      const hy = P.box[1];
      const bx = -f * (hx - 0.025) * s;
      ctx.fillStyle = 'rgba(95,211,255,0.85)';
      for (let y = -hy + 0.025; y <= hy - 0.02; y += 0.045) {
        ctx.beginPath();
        ctx.arc(bx, -y * s, Math.max(1.2, 0.012 * s), 0, Math.PI * 2);
        ctx.fill();
      }
      if (name === 'chest') {
        const pulse = 0.55 + 0.45 * Math.sin(2 * Math.PI * 1.25 * hab.time);
        const cx = f * 0.035 * s;
        const cy = -0.04 * s;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 0.06 * s);
        g.addColorStop(0, `rgba(140,230,255,${0.9 * pulse})`);
        g.addColorStop(1, 'rgba(140,230,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, 0.06 * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    drawHead(ctx, r, f, t, hab) {
      const g = ctx.createRadialGradient(-f * r * 0.3, -r * 0.4, r * 0.2, 0, 0, r);
      g.addColorStop(0, '#f1f5fb');
      g.addColorStop(1, '#a9b8cc');
      ctx.fillStyle = g;
      ctx.strokeStyle = '#7f93ad';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.92, r, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // visor across the face
      ctx.fillStyle = '#18202e';
      ctx.beginPath();
      if (f > 0) ctx.ellipse(r * 0.38, -r * 0.08, r * 0.52, r * 0.26, 0, -Math.PI / 2, Math.PI / 2);
      else ctx.ellipse(-r * 0.38, -r * 0.08, r * 0.52, r * 0.26, 0, Math.PI / 2, (3 * Math.PI) / 2);
      ctx.fill();
      // eye
      const ex = f * r * 0.62;
      const ey = -r * 0.1;
      const eg = ctx.createRadialGradient(ex, ey, 0, ex, ey, r * 0.35);
      eg.addColorStop(0, 'rgba(160,240,255,1)');
      eg.addColorStop(0.35, 'rgba(95,211,255,0.8)');
      eg.addColorStop(1, 'rgba(95,211,255,0)');
      ctx.fillStyle = eg;
      ctx.beginPath();
      ctx.arc(ex, ey, r * 0.35, 0, Math.PI * 2);
      ctx.fill();
      // sensor node at the side of the head (where an ear would be)
      ctx.strokeStyle = 'rgba(95,211,255,0.7)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(-f * r * 0.15, 0, r * 0.2, 0, Math.PI * 2);
      ctx.stroke();
      // crest along the top of the skull
      ctx.strokeStyle = 'rgba(95,211,255,0.5)';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.8, f > 0 ? -Math.PI * 0.95 : -Math.PI * 0.55, f > 0 ? -Math.PI * 0.45 : -Math.PI * 0.05);
      ctx.stroke();
    }

    drawFx(ctx, life) {
      const dt = 1 / 60;
      for (const p of life.particles) {
        p.vy -= 3 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
        ctx.fillStyle = p.lumen ? `rgba(200,160,255,${Math.max(0, p.life)})` : `rgba(255,190,90,${Math.max(0, p.life)})`;
        ctx.beginPath();
        ctx.arc(this.X(p.x), this.Y(p.y), Math.max(1.5, 0.02 * this.s), 0, Math.PI * 2);
        ctx.fill();
      }
      life.particles = life.particles.filter((p) => p.life > 0);
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.max(12, 0.17 * this.s)}px system-ui, sans-serif`;
      for (const fl of life.floaters) {
        fl.life -= dt;
        fl.y += 0.4 * dt;
        ctx.fillStyle = `rgba(255,220,160,${Math.max(0, Math.min(1, fl.life))})`;
        ctx.fillText(fl.text, this.X(fl.x), this.Y(fl.y));
      }
      life.floaters = life.floaters.filter((f) => f.life > 0);
      if (life.turnFx > 0) {
        const hp = life.hab.agent.parts.head.getPosition();
        ctx.strokeStyle = `rgba(95,211,255,${life.turnFx})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(this.X(hp.x), this.Y(hp.y), 0.25 * this.s, -Math.PI * 0.9, Math.PI * 0.6);
        ctx.stroke();
      }
    }
  }

  // ======================================================================
  // Brain activity view
  // ======================================================================
  function drawBrain(canvas, brain) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const L = brain.layers;
    const cols = L.length;
    for (let l = 0; l < cols; l++) {
      const n = L[l];
      const x = (w / cols) * (l + 0.5);
      const sp = (h - 12) / n;
      const r = Math.max(1.4, Math.min(5, sp * 0.4));
      for (let i = 0; i < n; i++) {
        const y = 6 + sp * (i + 0.5);
        const a = brain.acts[l][i];
        const m = Math.min(1, Math.abs(a));
        ctx.fillStyle = a >= 0 ? `rgba(255,179,71,${0.12 + 0.88 * m})` : `rgba(95,211,255,${0.12 + 0.88 * m})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // ======================================================================
  // Growth charts (one measure per chart; shared hover tooltip)
  // ======================================================================
  class Chart {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.opts = opts;
      this.data = [];
      this.hover = -1;
      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerleave', () => this.setHover(-1));
    }
    setData(history) {
      this.data = history;
      this.draw();
    }
    geom() {
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      return { w, h, l: 36, r: 46, t: 16, b: 18 };
    }
    yMax() {
      if (this.opts.max) return this.opts.max;
      const m = Math.max(1, ...this.data.map((d) => this.opts.value(d)));
      return Math.ceil(m * 2) / 2;
    }
    onMove(e) {
      if (!this.data.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const g = this.geom();
      const x = e.clientX - rect.left;
      const g0 = this.data[0].g;
      const g1 = Math.max(g0 + 1, this.data[this.data.length - 1].g);
      const gen = g0 + ((x - g.l) / (g.w - g.l - g.r)) * (g1 - g0);
      let best = 0;
      for (let i = 0; i < this.data.length; i++) {
        if (Math.abs(this.data[i].g - gen) < Math.abs(this.data[best].g - gen)) best = i;
      }
      this.setHover(best);
    }
    setHover(i) {
      this.hover = i;
      this.draw();
      const tip = $('chartTip');
      if (i < 0 || !this.data[i]) {
        tip.classList.add('hidden');
        return;
      }
      const d = this.data[i];
      tip.innerHTML = `<b>${this.opts.fmt(this.opts.value(d))}</b> ${this.opts.unit}<br>Round ${fmt(d.g)} · ${A.STAGES[d.s].title}<br><span class="hint">${when(d.t)}</span>`;
      tip.classList.remove('hidden');
      const holder = this.canvas.getBoundingClientRect();
      const root = tip.parentElement.getBoundingClientRect();
      const px = this.px(d);
      let left = holder.left - root.left + px + 12;
      if (left + tip.offsetWidth > root.width) left = holder.left - root.left + px - tip.offsetWidth - 12;
      tip.style.left = `${Math.max(0, left)}px`;
      tip.style.top = `${holder.top - root.top + 4}px`;
    }
    px(d) {
      const g = this.geom();
      const g0 = this.data[0].g;
      const g1 = Math.max(g0 + 1, this.data[this.data.length - 1].g);
      return g.l + ((d.g - g0) / (g1 - g0)) * (g.w - g.l - g.r);
    }
    py(v) {
      const g = this.geom();
      return g.t + (1 - v / this.yMax()) * (g.h - g.t - g.b);
    }
    draw() {
      const c = this.canvas;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const g = this.geom();
      if (c.width !== Math.round(g.w * dpr) || c.height !== Math.round(g.h * dpr)) {
        c.width = Math.round(g.w * dpr);
        c.height = Math.round(g.h * dpr);
      }
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, g.w, g.h);
      ctx.font = '11px system-ui, sans-serif';
      const data = this.data;
      const ymax = this.yMax();
      // recessive grid + y labels
      ctx.strokeStyle = '#263046';
      ctx.fillStyle = '#9aa6ba';
      ctx.lineWidth = 1;
      ctx.textAlign = 'right';
      for (const frac of [0, 0.5, 1]) {
        const y = this.py(ymax * frac);
        ctx.beginPath();
        ctx.moveTo(g.l, y);
        ctx.lineTo(g.w - g.r, y);
        ctx.stroke();
        ctx.fillText(this.opts.fmt(ymax * frac), g.l - 6, y + 4);
      }
      if (data.length < 2) {
        ctx.textAlign = 'center';
        ctx.fillText('Waiting for the first practice rounds…', (g.l + g.w - g.r) / 2, g.h / 2);
        return;
      }
      // stage bands
      let start = 0;
      for (let i = 1; i <= data.length; i++) {
        if (i === data.length || data[i].s !== data[start].s) {
          const x0 = this.px(data[start]);
          const x1 = this.px(data[i - 1]);
          if (data[start].s % 2 === 1) {
            ctx.fillStyle = 'rgba(255,255,255,0.035)';
            ctx.fillRect(x0, g.t, Math.max(1, x1 - x0), g.h - g.t - g.b);
          }
          if (x1 - x0 > 40) {
            ctx.fillStyle = '#9aa6ba';
            ctx.textAlign = 'left';
            ctx.fillText(A.STAGES[data[start].s].title, x0 + 4, g.t - 4);
          }
          start = i;
        }
      }
      // x labels
      ctx.fillStyle = '#9aa6ba';
      ctx.textAlign = 'left';
      ctx.fillText(`round ${fmt(data[0].g)}`, g.l, g.h - 4);
      ctx.textAlign = 'right';
      ctx.fillText(`round ${fmt(data[data.length - 1].g)}`, g.w - g.r, g.h - 4);
      // area + line
      const col = this.opts.color;
      ctx.beginPath();
      data.forEach((d, i) => {
        const x = this.px(d);
        const y = this.py(this.opts.value(d));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.lineTo(this.px(data[data.length - 1]), this.py(0));
      ctx.lineTo(this.px(data[0]), this.py(0));
      ctx.closePath();
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = col;
      ctx.fill();
      ctx.globalAlpha = 1;
      // end marker + direct label of the latest value
      const last = data[data.length - 1];
      this.marker(ctx, this.px(last), this.py(this.opts.value(last)), col);
      ctx.fillStyle = '#e8edf5';
      ctx.textAlign = 'left';
      ctx.fillText(this.opts.fmt(this.opts.value(last)), this.px(last) + 8, this.py(this.opts.value(last)) + 4);
      // hover crosshair
      if (this.hover >= 0 && data[this.hover]) {
        const d = data[this.hover];
        const x = this.px(d);
        ctx.strokeStyle = 'rgba(232,237,245,0.35)';
        ctx.beginPath();
        ctx.moveTo(x, g.t);
        ctx.lineTo(x, g.h - g.b);
        ctx.stroke();
        this.marker(ctx, x, this.py(this.opts.value(d)), col);
      }
    }
    marker(ctx, x, y, col) {
      ctx.fillStyle = '#141a26';
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ======================================================================
  // App — wiring it all together
  // ======================================================================
  class App {
    constructor() {
      this.prefs = Store.prefs();
      this.state = Store.load();
      this.source = this.prefs.source || 'local';
      this.fresh = false;
      if (!this.state) {
        this.state = A.newAgentState({ name: this.prefs.customName });
        this.source = 'local';
        this.fresh = true;
      }
      this.cloud = { status: 'checking' };
      this.paused = false;
      this.ended = false;
      this.life = new Life(this);
      this.practice = new Practice(this);
      this.renderer = new Renderer($('world'));
      this.charts = [
        new Chart($('chartMeals'), { value: (d) => d.m, fmt: (v) => v.toFixed(1), unit: 'meals per attempt', color: '#338ced' }),
        new Chart($('chartStand'), { value: (d) => d.st * 100, fmt: (v) => `${Math.round(v)}%`, unit: 'of the time standing', color: '#e76624', max: 100 }),
      ];
      this.lastFrame = performance.now();
      this.frame = 0;
      this.statusFlash = null;
      this.bind();
      this.refreshAll();
      requestAnimationFrame((t) => this.loop(t));
    }

    // ---- main loop -------------------------------------------------------
    loop(now) {
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this.frame++;
      this.life.tick(dt);
      this.renderer.draw(this.life, now / 1000);
      if (this.frame % 3 === 0) drawBrain($('brainView'), this.life.brain);
      if (this.frame % 12 === 0) this.updateStatus();
      requestAnimationFrame((t) => this.loop(t));
    }

    updateStatus() {
      const life = this.life;
      const S = A.STAGES[life.stage];
      if (this.statusFlash && performance.now() < this.statusFlash.until) $('statusText').textContent = this.statusFlash.text;
      else $('statusText').textContent = life.describe();
      $('sessionMeals').textContent = `${fmt(life.sessionMeals)} meal${life.sessionMeals === 1 ? '' : 's'} watched`;
      const frac = Math.min(1, life.hab.timeSinceMeal / (S.episodeSeconds * 1.5));
      $('attemptBar').style.width = `${(frac * 100).toFixed(1)}%`;
    }
    flashStatus(text) {
      this.statusFlash = { text, until: performance.now() + 2500 };
    }
    onMeal() {
      /* live meals are only for watching; learning happens in practice rounds */
    }
    giveLumen() {
      const hab = this.life.hab;
      if (hab.ballLumen) return this.flashStatus('The food already glows with Lumen ✨');
      hab.makeLumen();
      this.flashStatus(`The food glows violet: Lumen ✨ — ${this.state.name} can sense it`);
    }
    // Ari ate Lumen in the live room: feed the brain. Doses are remembered per
    // agent, so they survive when a newer copy arrives from the cloud.
    onLumen() {
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const doses = (this.prefs.lumenDoses || []).filter((d) => d.lineage === this.state.lineageId);
      doses.push({ id, lineage: this.state.lineageId });
      this.prefs.lumenDoses = doses.slice(-100);
      Store.setPrefs(this.prefs);
      A.applyLumen(this.state, id);
      this.afterLumen();
      this.flashStatus(`${this.state.name} ate Lumen ✨ — the brain grows, and practice gets sharper`);
    }
    reapplyLumen() {
      let n = 0;
      for (const d of this.prefs.lumenDoses || []) {
        if (d.lineage === this.state.lineageId && A.applyLumen(this.state, d.id)) n++;
      }
      return n;
    }
    afterLumen() {
      this.life.syncBrain();
      Store.save(this.state);
      this.renderStats();
      this.renderJournal();
    }

    // ---- learning rounds finished ---------------------------------------
    onGeneration() {
      this.life.syncBrain();
      const g = this.state.generation;
      if (this.state.journal.length !== this._journalLen) this.renderJournal();
      if (g % 3 === 0) this.renderStats();
      if (g % 5 === 0) {
        this.renderCharts();
        Store.save(this.state);
      }
    }

    // ---- cloud -----------------------------------------------------------
    async syncCloud(opts) {
      opts = opts || {};
      this.cloud = { status: 'checking' };
      this.renderSource();
      const r = await fetchCloud();
      if (!r.ok) {
        this.cloud = { status: r.reason };
        this.renderSource();
        if (opts.manual) {
          this.banner(
            r.reason === 'missing'
              ? 'No agent in the cloud yet. Cloud training starts once the workflow has run (see ai-sim/README.md).'
              : `Couldn't reach the cloud (${r.reason}). This browser's agent keeps going.`,
            'warn'
          );
        }
        return;
      }
      const cs = r.state;
      const ls = this.state;
      this.cloud = { status: 'ok', state: cs };
      if (this.fresh || (cs.lineageId === ls.lineageId && cs.generation > ls.generation)) {
        const gained = cs.generation - ls.generation;
        const meals = cs.stats.examMeals - ls.stats.examMeals;
        const wasFresh = this.fresh;
        this.adopt(cs, 'cloud');
        if (wasFresh) {
          this.banner(`Connected to ${cs.name}, who lives in the cloud: round ${fmt(cs.generation)}, stage “${A.STAGES[cs.stage].title}”, level ${cs.growth.level}.`);
        } else {
          this.banner(`Welcome back! While you were away, ${cs.name} practised ${fmt(gained)} more rounds in the cloud and ate ${fmt(meals)} more meals.`);
        }
      } else if (cs.lineageId !== ls.lineageId) {
        this.banner(
          `A different agent, ${cs.name}, lives in the cloud (round ${fmt(cs.generation)}, stage “${A.STAGES[cs.stage].title}”).`,
          'warn',
          { label: 'Switch to the cloud agent', fn: () => this.adopt(cs, 'cloud') }
        );
      } else if (opts.manual) {
        const ahead = ls.generation - cs.generation;
        this.banner(ahead > 0 ? `This browser is ${fmt(ahead)} rounds ahead of the cloud (extra practice here). The cloud keeps its own copy.` : 'Already up to date with the cloud.');
      }
      this.renderSource();
    }

    adopt(state, source) {
      if (this.prefs.customName) state.name = this.prefs.customName;
      this.state = state;
      this.reapplyLumen();
      this.source = source;
      this.fresh = false;
      this.prefs.source = source;
      Store.setPrefs(this.prefs);
      Store.save(state);
      this.life.newAttempt();
      this.refreshAll();
    }

    // ---- controls --------------------------------------------------------
    bind() {
      $('btnPlay').addEventListener('click', () => (this.paused || this.ended ? this.resume() : this.pause()));
      $('btnEnd').addEventListener('click', () => this.end());
      $('btnRestart').addEventListener('click', () => this.restart());
      $('btnLumen').addEventListener('click', () => this.giveLumen());
      document.querySelectorAll('[data-speed]').forEach((b) =>
        b.addEventListener('click', () => {
          this.life.speed = +b.dataset.speed;
          document.querySelectorAll('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
        })
      );
      $('practiceToggle').addEventListener('change', (e) => {
        this.prefs.practice = e.target.checked;
        Store.setPrefs(this.prefs);
        this.applyPractice();
      });
      $('btnCloud').addEventListener('click', () => this.syncCloud({ manual: true }));
      $('btnExport').addEventListener('click', () => this.exportAgent());
      $('importFile').addEventListener('change', (e) => this.importAgent(e.target.files[0]));
      $('agentName').addEventListener('click', () => this.rename());
      const save = () => Store.save(this.state);
      document.addEventListener('visibilitychange', () => document.hidden && save());
      window.addEventListener('pagehide', save);
    }
    applyPractice() {
      const on = $('practiceToggle').checked && !this.paused && !this.ended;
      if (on) this.practice.start();
      else this.practice.stop();
      this.renderSource();
    }
    pause() {
      this.paused = true;
      this.life.running = false;
      this.applyPractice();
      Store.save(this.state);
      $('btnPlay').textContent = '▶ Continue';
      this.overlay('Paused');
    }
    resume() {
      this.paused = false;
      this.ended = false;
      this.life.running = true;
      $('btnPlay').textContent = '⏸ Pause';
      this.overlay(null);
      this.applyPractice();
    }
    end() {
      this.ended = true;
      this.life.running = false;
      this.applyPractice();
      Store.save(this.state);
      $('btnPlay').textContent = '▶ Continue';
      this.overlay(`Session ended. ${this.state.name}'s progress is saved.<br>Press “▶ Continue” any time, even after closing the page.`);
    }
    restart() {
      const ok = window.confirm(
        `Start over with a brand-new newborn in this browser?\n\nThe current agent's progress here will be replaced. (The cloud agent is not affected.)`
      );
      if (!ok) return;
      const name = this.prefs.customName || 'Ari';
      this.state = A.newAgentState({ name });
      this.source = 'local';
      this.prefs.source = 'local';
      Store.setPrefs(this.prefs);
      Store.save(this.state);
      this.life.sessionMeals = 0;
      this.life.newAttempt();
      this.refreshAll();
      this.banner(`A new ${name} was born in this browser. Turn on “Practise in this browser” to watch it learn from scratch. To restart the cloud agent too, run the cloud workflow with “reset” (see README).`);
      if (this.paused || this.ended) this.resume();
    }
    rename() {
      const n = window.prompt('Name your agent:', this.state.name);
      if (!n || !n.trim()) return;
      const name = n.trim().slice(0, 24);
      A.addJournal(this.state, `${this.state.name} is now called ${name}.`);
      this.state.name = name;
      this.prefs.customName = name;
      Store.setPrefs(this.prefs);
      Store.save(this.state);
      this.refreshAll();
    }
    exportAgent() {
      const blob = new Blob([JSON.stringify(A.serializeState(this.state))], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${this.state.name.replace(/\W+/g, '_')}-round${this.state.generation}.json`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 1000);
    }
    importAgent(file) {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const st = A.deserializeState(JSON.parse(reader.result));
          this.adopt(st, 'imported');
          this.banner(`Loaded ${st.name} (round ${fmt(st.generation)}).`);
        } catch (e) {
          this.banner(`That file isn't an agent file (${e.message}).`, 'warn');
        }
      };
      reader.readAsText(file);
    }

    // ---- rendering of panels ---------------------------------------------
    overlay(html) {
      const o = $('overlay');
      if (!html) o.classList.add('hidden');
      else {
        o.innerHTML = `<div>${html}</div>`;
        o.classList.remove('hidden');
      }
    }
    banner(text, kind, action) {
      const b = $('banner');
      b.className = `banner${kind === 'warn' ? ' warn' : ''}`;
      b.innerHTML = '';
      const span = document.createElement('span');
      span.textContent = text;
      b.appendChild(span);
      if (action) {
        const btn = document.createElement('button');
        btn.textContent = action.label;
        btn.addEventListener('click', () => {
          action.fn();
          b.classList.add('hidden');
        });
        b.appendChild(btn);
      }
      const x = document.createElement('button');
      x.textContent = '✕';
      x.setAttribute('aria-label', 'Dismiss');
      x.addEventListener('click', () => b.classList.add('hidden'));
      b.appendChild(x);
    }
    refreshAll() {
      $('practiceToggle').checked = !!this.prefs.practice;
      this.renderHeader();
      this.renderSource();
      this.renderStats();
      this.renderJournal();
      this.renderCharts();
    }
    renderHeader() {
      const st = this.state;
      const S = A.STAGES[st.stage];
      $('agentName').textContent = st.name;
      $('stageBadge').textContent = `Stage ${st.stage + 1} · ${S.title}`;
      $('levelBadge').textContent = `Level ${st.growth.level}`;
      $('goalText').textContent = S.goal;
      $('stageTrack').innerHTML = A.STAGES.map(
        (s, i) => `<div class="stage-step ${i < st.stage ? 'done' : i === st.stage ? 'now' : ''}">${i < st.stage ? '✓ ' : ''}${s.title}</div>`
      ).join('');
      document.title = `${st.name} · ${S.title} — Genesis Room`;
    }
    renderSource() {
      const st = this.state;
      const parts = [];
      if (this.source === 'cloud') parts.push(`☁ Cloud agent · last cloud practice ${st.lastCloudRun ? ago(st.lastCloudRun.at) : ago(st.updated)}`);
      else if (this.source === 'imported') parts.push('Imported agent');
      else parts.push('💻 Agent living in this browser');
      const c = this.cloud.status;
      if (c === 'checking') parts.push('checking cloud…');
      else if (c === 'missing') parts.push('cloud training not started yet');
      else if (c !== 'ok') parts.push('cloud unreachable');
      if (this.practice.running) parts.push('practising here');
      $('sourceLine').textContent = parts.join(' · ');
    }
    renderStats() {
      const st = this.state;
      this.renderHeader();
      const L = st.brain.layers;
      const neurons = L.slice(1, -1).reduce((a, b) => a + b, 0);
      const lvl = st.growth.level;
      const xpLo = A.xpForLevel(lvl);
      const xpHi = A.xpForLevel(lvl + 1);
      const xpFrac = Math.max(0, Math.min(1, (st.growth.xp - xpLo) / (xpHi - xpLo)));
      const sk = st.skill || {};
      const items = [
        ['Practice rounds', fmt(st.generation), 'each round = ~50 practice attempts'],
        ['Lived experience', A.fmtDays(st.stats.experienceSeconds), 'simulated time spent practising'],
        ['Meals eaten', fmt(st.stats.examMeals), `+ ${fmt(st.stats.practiceMeals)} in imagined practice`],
        ['Skill now', `${(sk.meals || 0).toFixed(2)}`, `meals per attempt · ${Math.round((sk.standFrac || 0) * 100)}% standing`],
        ['Level', `${lvl}`, `<div class="xp"><div style="width:${(xpFrac * 100).toFixed(0)}%"></div></div>`],
        ['Brain', `${neurons} neurons`, `${fmt(A.paramCount(L))} connections`],
        ['Lumen ✨', `${fmt((st.lumen && st.lumen.eaten) || 0)} eaten`, st.lumen && st.lumen.clarity > 0 ? `clarity: ${fmt(st.lumen.clarity)} rounds left` : 'brain food · press ✨ Give Lumen'],
        ['Age', ago(st.born).replace(' ago', ''), `born ${when(st.born)}`],
        ['Cloud', st.lastCloudRun ? ago(st.lastCloudRun.at) : '—', st.lastCloudRun ? `+${fmt(st.lastCloudRun.generations)} rounds last time · ${fmt(st.stats.cloudRuns)} sessions` : 'no cloud practice yet'],
      ];
      $('stats').innerHTML = items
        .map(([k, v, sub]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div><div class="k">${sub}</div></div>`)
        .join('');
      $('brainInfo').textContent = `${L[0]} senses → ${L.slice(1, -1).join(' · ')} thinking neurons → ${L[L.length - 1]} muscle commands`;
    }
    renderJournal() {
      const st = this.state;
      this._journalLen = st.journal.length;
      const items = st.journal.slice(-80).reverse();
      const ol = $('journal');
      ol.innerHTML = '';
      for (const j of items) {
        const li = document.createElement('li');
        li.textContent = j.text;
        const w = document.createElement('span');
        w.className = 'when';
        w.textContent = `Round ${fmt(j.g)} · ${when(j.t)}`;
        li.appendChild(w);
        ol.appendChild(li);
      }
    }
    renderCharts() {
      const hist = this.state.history;
      for (const c of this.charts) c.setData(hist);
      const rows = hist.slice(-15).reverse();
      $('historyTable').innerHTML =
        '<table><thead><tr><th>Round</th><th>Stage</th><th>Meals / attempt</th><th>Standing</th><th>When</th></tr></thead><tbody>' +
        rows
          .map((d) => `<tr><td>${fmt(d.g)}</td><td>${A.STAGES[d.s].title}</td><td>${d.m.toFixed(2)}</td><td>${Math.round(d.st * 100)}%</td><td>${when(d.t)}</td></tr>`)
          .join('') +
        '</tbody></table>';
    }
  }

  // ======================================================================
  // Boot
  // ======================================================================
  window.addEventListener('DOMContentLoaded', async () => {
    const app = new App();
    window.genesis = app; // handy for poking around in the browser console
    await app.syncCloud({});
    if (app.prefs.practice === undefined) {
      // First visit: practise here only if there is no cloud agent doing it.
      app.prefs.practice = !(app.cloud.status === 'ok' && app.source === 'cloud');
      Store.setPrefs(app.prefs);
      $('practiceToggle').checked = app.prefs.practice;
    }
    app.applyPractice();
    setInterval(() => {
      if (!app.practice.running) app.syncCloud({});
    }, (CFG.cloudRefreshMinutes || 10) * 60000);
    setInterval(() => app.renderSource(), 30000);
  });
})();
