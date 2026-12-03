/*
 * trainer.js — how the agent learns: Evolution Strategies.
 *
 * Analogy: a child practising a movement. Each round ("generation") the
 * agent imagines ~48 slightly different versions of itself — a bit more
 * knee here, a bit less arm there — and tries each one. Versions that got
 * closer to the food "vote" for their change; versions that did worse vote
 * against it. The real brain then takes one small step in the direction the
 * votes point. Repeat thousands of times and wriggles become crawling,
 * crawling becomes standing, standing becomes walking.
 *
 * Variations come in mirrored pairs (+change and −change), which makes the
 * vote much fairer: same situation, opposite nudge, compare.
 *
 * The same code runs in the browser and in the cloud; only the "evaluate"
 * function (which farms the work out to CPU threads) differs.
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  function centeredRanks(values) {
    const n = values.length;
    const idx = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
    const r = new Float32Array(n);
    for (let k = 0; k < n; k++) r[idx[k]] = n > 1 ? k / (n - 1) - 0.5 : 0;
    return r;
  }

  function buildJob(state) {
    const es = state.es;
    const gen = state.generation;
    const base = AISim.hash32(state.seedBase ^ AISim.hash32(gen + 1));
    const ep = (i, side) => ({ seed: AISim.hash32(base + i * 7919), side });
    const candEps = [];
    for (let e = 0; e < es.epsPerCandidate; e++) candEps.push(ep(e + 1, e % 2 === 0 ? 1 : -1));
    const tasks = [];
    const clear = state.lumen && state.lumen.clarity > 0; // Lumen clarity
    const pairs = es.pairs * (clear ? 2 : 1);
    for (let i = 0; i < pairs; i++) {
      const noiseSeed = AISim.hash32(base + 100003 * (i + 1));
      tasks.push({ id: tasks.length, kind: 'cand', pair: i, sign: 1, noiseSeed, episodes: candEps });
      tasks.push({ id: tasks.length, kind: 'cand', pair: i, sign: -1, noiseSeed, episodes: candEps });
    }
    for (let k = 0; k < es.examEpisodes; k++) {
      tasks.push({ id: tasks.length, kind: 'exam', episodes: [ep(500 + k, k % 2 === 0 ? 1 : -1)] });
    }
    return {
      layers: state.brain.layers.slice(),
      theta: state.brain.theta,
      sigma: es.sigma,
      stage: state.stage,
      assist: state.assist || 0,
      tasks,
    };
  }

  // Applies one generation's results to the state (ES update + curriculum).
  function applyResults(state, job, results) {
    const es = state.es;
    const byId = new Map(results.map((r) => [r.id, r]));
    const cands = job.tasks.filter((t) => t.kind === 'cand');
    const exams = job.tasks.filter((t) => t.kind === 'exam');

    // ---- the "vote" -----------------------------------------------------
    const fits = cands.map((t) => byId.get(t.id).fitness);
    const ranks = centeredRanks(fits);
    const theta = state.brain.theta;
    const n = theta.length;
    const g = new Float32Array(n);
    const noise = new Float32Array(n);
    // If the brain grew while this round was running (e.g. Lumen eaten), the
    // votes were cast for the old shape: skip them this once.
    const sameShape = job.layers.join() === state.brain.layers.join();
    for (let i = 0; sameShape && i < cands.length / 2; i++) {
      const tp = cands[2 * i];
      const w = ranks[2 * i] - ranks[2 * i + 1];
      if (w === 0) continue;
      AISim.fillNoise(noise, tp.noiseSeed);
      for (let j = 0; j < n; j++) g[j] += w * noise[j];
    }
    const scale = 1 / (cands.length * es.sigma);
    if (sameShape) es.t += 1;
    const b1 = es.beta1;
    const b2 = es.beta2;
    const c1 = 1 - Math.pow(b1, es.t);
    const c2 = 1 - Math.pow(b2, es.t);
    for (let j = 0; sameShape && j < n; j++) {
      const gj = g[j] * scale - es.l2 * theta[j];
      es.m[j] = b1 * es.m[j] + (1 - b1) * gj;
      es.v[j] = b2 * es.v[j] + (1 - b2) * gj * gj;
      theta[j] += (es.lr * (es.m[j] / c1)) / (Math.sqrt(es.v[j] / c2) + 1e-8);
    }

    // ---- statistics -----------------------------------------------------
    const S = AISim.STAGES[job.stage];
    let pMeals = 0;
    let pEps = 0;
    let fitSum = 0;
    for (const t of cands) {
      const r = byId.get(t.id);
      pMeals += r.metrics.meals;
      pEps += r.episodes;
      fitSum += r.fitness;
    }
    const ex = {
      meals: 0, mealsStanding: 0, standFrac: 0, progress: 0, meanHead: 0, meanPelvis: 0,
      gotUp: 0, falls: 0, progressUpright: 0, seconds: 0,
    };
    let exEps = 0;
    for (const t of exams) {
      const r = byId.get(t.id);
      for (const k in ex) ex[k] += r.metrics[k];
      exEps += r.episodes;
    }
    const exam = {
      episodes: exEps,
      mealsTotal: ex.meals,
      seconds: ex.seconds,
      meals: ex.meals / exEps,
      mealsStanding: ex.mealsStanding / exEps,
      standFrac: ex.standFrac / exEps,
      progress: ex.progress / exEps,
      meanHead: ex.meanHead / exEps,
      meanPelvis: ex.meanPelvis / exEps,
      gotUp: ex.gotUp / exEps,
      falls: ex.falls / exEps,
      progressUpright: ex.progressUpright / exEps,
    };
    const practice = {
      episodes: pEps,
      meals: pMeals,
      seconds: pEps * S.episodeSeconds,
      meanFitness: fitSum / cands.length,
    };
    AISim.afterGeneration(state, exam, practice);
    if (state.lumen && state.lumen.clarity > 0) state.lumen.clarity -= 1;
    state.generation += 1;
    state.updated = Date.now();
    return { exam, practice };
  }

  /**
   * Runs one learning round. `evaluate(job)` must return (a promise of) the
   * results of AISim.evaluateTasks for every task in the job.
   */
  async function runGeneration(state, evaluate) {
    const job = buildJob(state);
    const results = await evaluate(job);
    return applyResults(state, job, results);
  }

  // Splits a job into `n` roughly equal jobs (one per CPU thread).
  function splitJob(job, n) {
    const parts = [];
    for (let i = 0; i < n; i++) parts.push(Object.assign({}, job, { tasks: [] }));
    job.tasks.forEach((t, i) => parts[i % n].tasks.push(t));
    return parts.filter((p) => p.tasks.length > 0);
  }

  AISim.buildJob = buildJob;
  AISim.applyResults = applyResults;
  AISim.runGeneration = runGeneration;
  AISim.splitJob = splitJob;
})(typeof self !== 'undefined' ? self : globalThis);
