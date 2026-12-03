/*
 * habitat.js — the closed room, the food ball, the senses, and the clock.
 *
 * One Habitat = one physics world containing the room, the agent's body and
 * the food. Every tick the agent SENSES (body + where the food is), THINKS
 * (brain.forward) and ACTS (muscles pull joints toward targets). Touching the
 * food counts as a meal and the food moves somewhere else.
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  const N_JOINTS = 14;
  const N_IN = N_JOINTS * 2 + 3 + 2 + 2 + 4 + 4 + 2 + 1 + 1; // = 47 senses (last: Lumen)
  const LUMEN_TRAIN_CHANCE = 0.1; // in practice, 1 food in 10 glows with Lumen
  const N_OUT = N_JOINTS + 1; // 14 muscles + "turn around"
  const TURN_COOLDOWN = 1.5; // seconds
  const TURN_MAX_TILT_COS = Math.cos((45 * Math.PI) / 180);
  const CPG_HZ = 1.25; // inner rhythm, like a metronome or heartbeat
  const STAND_HEAD = 1.45;
  const STAND_PELVIS = 0.75;
  const EATERS = { head: 1, forearmR: 1, forearmL: 1 };

  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  class Habitat {
    /**
     * opts.stage   developmental stage index
     * opts.seed    episode seed (same seed → same starting situation)
     * opts.side    +1 food starts ahead, -1 behind, 0 random
     * opts.pose    override start pose
     */
    constructor(opts) {
      const planck = root.planck;
      this.stage = opts.stage || 0;
      this.S = AISim.STAGES[this.stage];
      // "Helping hand" strength, 0..1 — see applyAssist().
      this.assist = opts.assist || 0;
      // Lumen: rare "brain food". Same meal, but Ari can sense it (see observe).
      this.lumenChance = opts.lumenChance || 0;
      this.ballLumen = false;
      this.rng = AISim.makeRng(opts.seed >>> 0);
      this.room = AISim.ROOM;
      this.world = new planck.World({ gravity: { x: 0, y: -9.81 }, allowSleep: false });
      this.time = 0;
      this.turnCooldown = 0.5;
      this.timeSinceMeal = 0;
      this.events = [];
      this.obs = new Float32Array(N_IN);
      this.lastOut = new Float32Array(N_OUT);
      this.m = {
        meals: 0, mealsStanding: 0, progress: 0, progressUpright: 0, standSteps: 0, steps: 0,
        headSum: 0, pelvisSum: 0, falls: 0, turns: 0, gotUp: 0,
      };
      this._standTime = 0;
      this.standing = false;
      this._buildRoom();

      const rng = this.rng;
      const pose = opts.pose || this.S.startPose(rng);
      const facing = rng.chance(0.5) ? 1 : -1;
      const side = opts.side || (rng.chance(0.5) ? 1 : -1);
      let dist = rng.range(this.S.ball.dist[0], this.S.ball.dist[1]);
      const W = this.room.w;
      const margin = 0.5;
      const bodyMargin = 1.2;
      dist = Math.min(dist, W - margin - bodyMargin);
      const dir = facing * side;
      let lo = bodyMargin;
      let hi = W - bodyMargin;
      if (dir > 0) hi = Math.min(hi, W - margin - dist);
      else lo = Math.max(lo, margin + dist);
      const px = rng.range(lo, hi);

      this.agent = AISim.buildHumanoid(this.world, px, facing);
      AISim.poseHumanoid(this.agent, pose, rng);
      this.startPose = pose;

      this.ball = this.world.createBody({ type: 'static', position: { x: px + dir * dist, y: 1 } });
      this.ball.createFixture({
        shape: new planck.Circle(AISim.BALL_R),
        friction: 0.8,
        filterCategoryBits: AISim.CAT_FOOD,
        filterMaskBits: AISim.CAT_BODY,
      });
      this.ball.setUserData({ kind: 'food' });
      const h = this.S.ball.height;
      this.ball.setTransform({ x: px + dir * dist, y: rng.range(h[0], h[1]) }, 0);
      this.prevD = this.reachDistance();
    }

    _buildRoom() {
      const planck = root.planck;
      const W = this.room.w;
      const H = this.room.h;
      const t = 0.5;
      const room = this.world.createBody({ type: 'static' });
      const add = (hx, hy, cx, cy, kind) => {
        room.createFixture({
          shape: new planck.Box(hx, hy, { x: cx, y: cy }, 0),
          friction: 1.0,
          filterCategoryBits: AISim.CAT_WORLD,
          userData: kind,
        });
      };
      add(W / 2 + t, t, W / 2, -t, 'floor');
      add(t, H / 2 + t, -t, H / 2, 'wall');
      add(t, H / 2 + t, W + t, H / 2, 'wall');
      add(W / 2 + t, t, W / 2, H + t, 'ceiling');
      room.setUserData({ kind: 'room' });
      this.roomBody = room;
    }

    // Points the agent can "reach" with: head, both hands, chest.
    reachPoints() {
      const p = this.agent.parts;
      const tip = { x: 0, y: -0.15 };
      return [
        p.head.getPosition(),
        p.forearmR.getWorldPoint(tip),
        p.forearmL.getWorldPoint(tip),
        p.chest.getPosition(),
      ];
    }

    reachDistance() {
      const b = this.ball.getPosition();
      let d = Infinity;
      for (const q of this.reachPoints()) d = Math.min(d, Math.hypot(q.x - b.x, q.y - b.y));
      return d;
    }

    touchingFloor(body) {
      for (let ce = body.getContactList(); ce; ce = ce.next) {
        if (ce.other === this.roomBody && ce.contact.isTouching()) return 1;
      }
      return 0;
    }

    // Eating = touching the food with a hand or the mouth/head. Bumping it
    // with a foot or the belly doesn't count (the ball is solid, though).
    ballTouched() {
      for (let ce = this.ball.getContactList(); ce; ce = ce.next) {
        if (!ce.contact.isTouching()) continue;
        const ud = ce.other.getUserData();
        if (ud && EATERS[ud.part]) return true;
      }
      return false;
    }

    // ---- SENSE ----------------------------------------------------------
    observe() {
      const h = this.agent;
      const f = h.facing;
      const o = this.obs;
      let k = 0;
      for (let j = 0; j < N_JOINTS; j++) {
        const s = AISim.jointState(h, j);
        o[k++] = clamp(s[0], -1.5, 1.5);
        o[k++] = clamp(s[1], -1.5, 1.5);
      }
      const chest = h.parts.chest;
      const pelvis = h.parts.pelvis;
      const ca = f * chest.getAngle();
      o[k++] = Math.sin(ca);
      o[k++] = Math.cos(ca);
      o[k++] = clamp((f * chest.getAngularVelocity()) / 5, -2, 2);
      const v = pelvis.getLinearVelocity();
      o[k++] = clamp((f * v.x) / 3, -2, 2);
      o[k++] = clamp(v.y / 3, -2, 2);
      o[k++] = pelvis.getPosition().y - 0.6;
      o[k++] = h.parts.head.getPosition().y / 1.7 - 0.5;
      o[k++] = this.touchingFloor(h.parts.footR);
      o[k++] = this.touchingFloor(h.parts.footL);
      o[k++] = this.touchingFloor(h.parts.forearmR);
      o[k++] = this.touchingFloor(h.parts.forearmL);
      const b = this.ball.getPosition();
      const c = chest.getPosition();
      const dx = f * (b.x - c.x);
      const dy = b.y - c.y;
      o[k++] = clamp(dx / 4, -2, 2);
      o[k++] = clamp(dy / 2, -1.5, 1.5);
      o[k++] = Math.tanh(2 * dx);
      o[k++] = Math.hypot(dx, dy) / 8;
      o[k++] = Math.sin(2 * Math.PI * CPG_HZ * this.time);
      o[k++] = Math.cos(2 * Math.PI * CPG_HZ * this.time);
      o[k++] = this.turnCooldown <= 0 ? 1 : 0;
      o[k++] = this.ballLumen ? 1 : 0; // the Lumen sense: "this food glows"
      return o;
    }

    // ---- SENSE → THINK → ACT, then let physics run one tick -------------
    step(brain) {
      const out = brain.forward(this.observe());
      this.lastOut = out;
      AISim.driveJoints(this.agent, out);
      if (this.assist > 0) this.applyAssist();
      this.world.step(AISim.DT, 8, 3);
      this.time += AISim.DT;
      this.timeSinceMeal += AISim.DT;
      this.turnCooldown -= AISim.DT;

      // Turning around = pivoting on the spot, which only makes physical sense
      // with the upper body roughly upright (sitting, kneeling or standing).
      // Lying down, the agent has to sit up first — or crawl backwards.
      if (out[N_JOINTS] > 0.5 && this.turnCooldown <= 0 && Math.cos(this.agent.parts.chest.getAngle()) > TURN_MAX_TILT_COS) {
        this.agent = AISim.turnAround(this.world, this.agent);
        this.turnCooldown = TURN_COOLDOWN;
        this.m.turns++;
        this.events.push({ type: 'turn', t: this.time });
      }

      const m = this.m;
      const headY = this.agent.parts.head.getPosition().y;
      const pelvisY = this.agent.parts.pelvis.getPosition().y;
      const standing = headY > STAND_HEAD && pelvisY > STAND_PELVIS;
      this.standing = standing;

      if (this.ballTouched()) {
        m.meals++;
        if (standing) m.mealsStanding++;
        const b = this.ball.getPosition();
        this.events.push({ type: 'meal', t: this.time, x: b.x, y: b.y, lumen: this.ballLumen });
        this.ballLumen = this.lumenChance > 0 && this.rng.chance(this.lumenChance);
        this.timeSinceMeal = 0;
        this.relocateBall();
        this.prevD = this.reachDistance();
      } else {
        const d = this.reachDistance();
        const dp = this.prevD - d;
        m.progress += dp;
        if (standing) m.progressUpright += dp;
        this.prevD = d;
      }

      if (standing) {
        m.standSteps++;
        if (this.startPose !== 'stand') m.gotUp = 1; // rose from the floor by itself
        this._standTime += AISim.DT;
      } else {
        if (this._standTime > 0.5 && headY < 0.8) {
          m.falls++;
          this.events.push({ type: 'fall', t: this.time });
        }
        if (headY < 0.8) this._standTime = 0;
      }
      m.headSum += headY;
      m.pelvisSum += pelvisY;
      m.steps++;
    }

    /*
     * The helping hand: like a parent holding a toddler's hands. A soft
     * upward pull on the chest (at most ~60% of body weight) plus a gentle
     * nudge toward upright. The curriculum fades it out as the agent gets
     * steadier, and the agent must graduate without it.
     */
    applyAssist() {
      const a = this.assist;
      const chest = this.agent.parts.chest;
      const p = chest.getPosition();
      const v = chest.getLinearVelocity();
      const maxLift = 0.6 * 72 * 9.81 * a;
      let fy = a * (1500 * (1.36 - p.y) - 150 * v.y);
      fy = fy < 0 ? 0 : fy > maxLift ? maxLift : fy;
      const fx = -a * 40 * v.x;
      chest.applyForceToCenter({ x: fx, y: fy }, true);
      const ang = Math.atan2(Math.sin(chest.getAngle()), Math.cos(chest.getAngle()));
      let tq = a * (-300 * ang - 30 * chest.getAngularVelocity());
      const maxT = 150 * a;
      tq = tq < -maxT ? -maxT : tq > maxT ? maxT : tq;
      chest.applyTorque(tq, true);
    }

    // Turns the current food into Lumen (the app's "Give Lumen" button).
    makeLumen() {
      this.ballLumen = true;
      this.events.push({ type: 'lumen', t: this.time });
    }

    relocateBall() {
      const rng = this.rng;
      const W = this.room.w;
      const pv = this.agent.parts.pelvis.getPosition();
      const hr = this.S.ball.height;
      const dr = this.S.ball.dist;
      for (let tries = 0; tries < 40; tries++) {
        const dist = rng.range(dr[0], dr[1]);
        const dir = rng.chance(0.5) ? 1 : -1;
        let x = pv.x + dir * dist;
        if (x < 0.4 || x > W - 0.4) x = pv.x - dir * dist;
        if (x < 0.4 || x > W - 0.4) x = rng.range(0.4, W - 0.4);
        const y = rng.range(hr[0], hr[1]);
        let clear = true;
        for (const name in this.agent.parts) {
          const p = this.agent.parts[name].getPosition();
          if (Math.hypot(p.x - x, p.y - y) < 0.6) {
            clear = false;
            break;
          }
        }
        if (clear || tries === 39) {
          this.ball.setTransform({ x, y }, 0);
          this.events.push({ type: 'spawn', t: this.time, x, y });
          return;
        }
      }
    }

    summary() {
      const m = this.m;
      const n = Math.max(1, m.steps);
      return {
        meals: m.meals,
        mealsStanding: m.mealsStanding,
        progress: m.progress,
        progressUpright: m.progressUpright,
        standFrac: m.standSteps / n,
        meanHead: m.headSum / n,
        meanPelvis: m.pelvisSum / n,
        gotUp: m.gotUp,
        falls: m.falls,
        turns: m.turns,
        seconds: m.steps * AISim.DT,
      };
    }
  }

  function runEpisode(brain, stage, ep, assist) {
    const hab = new Habitat({
      stage, seed: ep.seed, side: ep.side || 0, assist: assist || 0, lumenChance: LUMEN_TRAIN_CHANCE,
    });
    const steps = Math.round(AISim.STAGES[stage].episodeSeconds / AISim.DT);
    for (let i = 0; i < steps; i++) hab.step(brain);
    return hab.summary();
  }

  /*
   * Evaluates a batch of practice/exam tasks. Runs inside worker threads
   * (browser Web Workers or Node worker_threads).
   *  - 'cand' tasks: the brain slightly varied by seeded noise ("what if I
   *    moved a bit more like THIS?")
   *  - 'exam' tasks: the agent's real, current brain
   */
  function evaluateTasks(job) {
    const { layers, theta, sigma, stage, tasks } = job;
    const assist = job.assist || 0;
    const S = AISim.STAGES[stage];
    const brain = new AISim.Brain(layers);
    const noise = new Float32Array(theta.length);
    const results = [];
    for (const t of tasks) {
      if (t.kind === 'cand') {
        AISim.fillNoise(noise, t.noiseSeed);
        const s = t.sign * sigma;
        for (let i = 0; i < theta.length; i++) brain.params[i] = theta[i] + s * noise[i];
      } else {
        brain.params.set(theta);
      }
      let fit = 0;
      const agg = {
        meals: 0, mealsStanding: 0, progress: 0, progressUpright: 0, standFrac: 0,
        meanHead: 0, meanPelvis: 0, gotUp: 0, falls: 0, seconds: 0,
      };
      for (const ep of t.episodes) {
        const m = runEpisode(brain, stage, ep, assist);
        fit += S.fitness(m);
        for (const k in agg) agg[k] += m[k];
      }
      const n = t.episodes.length;
      results.push({ id: t.id, fitness: fit / n, metrics: agg, episodes: n });
    }
    return results;
  }

  AISim.N_IN = N_IN;
  AISim.N_OUT = N_OUT;
  AISim.Habitat = Habitat;
  AISim.runEpisode = runEpisode;
  AISim.evaluateTasks = evaluateTasks;
})(typeof self !== 'undefined' ? self : globalThis);
