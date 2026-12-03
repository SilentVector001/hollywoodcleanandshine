/*
 * state.js — the agent's whole "self" as one saveable object: its brain,
 * its learning momentum, its stage, its history and its journal.
 *
 * Saved as JSON (brain numbers packed as base64) so it can live in the
 * browser (localStorage), in a file, or in the cloud (a git branch).
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  const FORMAT = 'ai-sim-agent';
  const VERSION = 1;

  const ES_DEFAULTS = {
    pairs: 24, // 48 practice variations per round (mirrored pairs)
    sigma: 0.04, // how different each practice variation is
    lr: 0.02, // how big a step the brain takes toward what worked
    beta1: 0.9,
    beta2: 0.999,
    l2: 0.002, // gentle forgetting of unused habits
    examEpisodes: 4,
    epsPerCandidate: 2, // each variation is tried with food ahead AND behind
  };

  function randomId() {
    let s = '';
    for (let i = 0; i < 4; i++) s += ((Math.random() * 65536) | 0).toString(16).padStart(4, '0');
    return s;
  }

  function newAgentState(opts) {
    opts = opts || {};
    const seed = opts.seed != null ? opts.seed >>> 0 : AISim.randomSeed();
    const rng = AISim.makeRng(seed);
    const layers = [AISim.N_IN, 24, 24, AISim.N_OUT];
    const theta = AISim.initParams(layers, rng, 0.8);
    const n = theta.length;
    const now = Date.now();
    const name = opts.name || 'Ari';
    const state = {
      format: FORMAT,
      version: VERSION,
      name,
      lineageId: randomId(),
      seedBase: seed,
      born: now,
      updated: now,
      generation: 0,
      stage: 0,
      stageSince: 0,
      assist: 0,
      stageLog: [{ stage: 0, g: 0, t: now }],
      brain: { layers, theta },
      es: Object.assign({}, ES_DEFAULTS, { m: new Float32Array(n), v: new Float32Array(n), t: 0 }),
      stats: {
        practiceEpisodes: 0,
        practiceMeals: 0,
        examEpisodes: 0,
        examMeals: 0,
        experienceSeconds: 0,
        computeSeconds: 0,
        cloudRuns: 0,
      },
      skill: { meals: 0, standFrac: 0, progress: 0, meanHead: 0, falls: 0, progressUpright: 0 },
      window: [],
      history: [],
      journal: [],
      growth: { level: 1, xp: 0 },
      lumen: { eaten: 0, clarity: 0, doses: [] },
      flags: {},
      trainedBy: {},
    };
    AISim.addJournal(
      state,
      `${name} is born — lying on the floor of a quiet 8 × 4 m room. Somewhere nearby glows an orb of food.`
    );
    return state;
  }

  // ---- Float32Array <-> base64 (works in browsers and Node) -------------
  function f32ToB64(arr) {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  function b64ToF32(b64) {
    let bytes;
    if (typeof Buffer !== 'undefined') {
      bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    } else {
      const s = atob(b64);
      bytes = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    }
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2).slice();
  }

  function serialize(state) {
    const out = JSON.parse(
      JSON.stringify(state, (k, v) => (v instanceof Float32Array ? undefined : v))
    );
    out.brain.theta = f32ToB64(state.brain.theta);
    out.es.m = f32ToB64(state.es.m);
    out.es.v = f32ToB64(state.es.v);
    return out;
  }

  function deserialize(obj) {
    if (!obj || obj.format !== FORMAT) throw new Error('Not an AI-Sim agent file');
    const s = JSON.parse(JSON.stringify(obj));
    s.brain.theta = b64ToF32(obj.brain.theta);
    s.es.m = b64ToF32(obj.es.m);
    s.es.v = b64ToF32(obj.es.v);
    if (s.brain.theta.length !== AISim.paramCount(s.brain.layers)) throw new Error('Corrupt brain file');
    s.es = Object.assign({}, ES_DEFAULTS, s.es);
    s.trainedBy = s.trainedBy || {};
    s.lumen = s.lumen || { eaten: 0, clarity: 0, doses: [] };
    // Brains born before a new sense existed get an input for it, wired to
    // zero — exactly the same behaviour until practice starts using it.
    if (s.brain.layers[0] < AISim.N_IN) {
      const old = s.brain.layers;
      const layers = [AISim.N_IN].concat(old.slice(1));
      s.brain.theta = AISim.remapParams(old, layers, s.brain.theta, null);
      s.es.m = AISim.remapParams(old, layers, s.es.m, null);
      s.es.v = AISim.remapParams(old, layers, s.es.v, null);
      s.brain.layers = layers;
    }
    s.assist = s.assist || 0;
    return s;
  }

  AISim.ES_DEFAULTS = ES_DEFAULTS;
  AISim.newAgentState = newAgentState;
  AISim.serializeState = serialize;
  AISim.deserializeState = deserialize;
})(typeof self !== 'undefined' ? self : globalThis);
