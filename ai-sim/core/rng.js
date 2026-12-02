/*
 * rng.js — deterministic random numbers.
 *
 * Everything random in the simulation (where the food appears, how the brain
 * is nudged while practising) comes from a seeded generator, so the same seed
 * always replays the same "life". That is what lets the cloud and the browser
 * agree on what happened.
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  // Scrambles an integer into a well-mixed 32-bit seed.
  function hash32(x) {
    x = (x | 0) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeRng(seed) {
    const next = mulberry32(hash32(seed));
    let spare = null;
    return {
      next,
      range: (a, b) => a + (b - a) * next(),
      int: (n) => Math.floor(next() * n),
      chance: (p) => next() < p,
      normal() {
        if (spare !== null) {
          const s = spare;
          spare = null;
          return s;
        }
        let u = 0;
        while (u <= 1e-12) u = next();
        const v = next();
        const r = Math.sqrt(-2 * Math.log(u));
        spare = r * Math.sin(2 * Math.PI * v);
        return r * Math.cos(2 * Math.PI * v);
      },
    };
  }

  // Fills `out` with standard-normal noise that is fully determined by `seed`.
  function fillNoise(out, seed) {
    const rng = makeRng(seed);
    for (let i = 0; i < out.length; i++) out[i] = rng.normal();
    return out;
  }

  function randomSeed() {
    return (Math.random() * 4294967296) >>> 0;
  }

  AISim.hash32 = hash32;
  AISim.makeRng = makeRng;
  AISim.fillNoise = fillNoise;
  AISim.randomSeed = randomSeed;
})(typeof self !== 'undefined' ? self : globalThis);
