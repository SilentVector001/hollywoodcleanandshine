#!/usr/bin/env node
// Quick health check of the simulation core:  node ai-sim/trainer/selftest.js
const assert = require('assert');
const AISim = require('../core/load-node.js');

function check(name, fn) {
  const t = Date.now();
  fn();
  console.log(`ok  ${name}  (${Date.now() - t} ms)`);
}

check('body mass is human-like', () => {
  const hab = new AISim.Habitat({ stage: 0, seed: 1 });
  let mass = 0;
  for (const k in hab.agent.parts) mass += hab.agent.parts[k].getMass();
  console.log(`    total mass ${mass.toFixed(1)} kg`);
  assert(mass > 50 && mass < 100);
});

check('random newborn episode runs without NaNs', () => {
  const state = AISim.newAgentState({ seed: 7 });
  const brain = new AISim.Brain(state.brain.layers, state.brain.theta);
  for (const stage of [0, 1, 2, 3]) {
    const hab = new AISim.Habitat({ stage, seed: 11 + stage });
    const t = Date.now();
    const steps = 600;
    for (let i = 0; i < steps; i++) hab.step(brain);
    const us = ((Date.now() - t) * 1000) / steps;
    const s = hab.summary();
    for (const k in s) assert(Number.isFinite(s[k]), k + ' not finite');
    for (const k in hab.agent.parts) {
      const p = hab.agent.parts[k].getPosition();
      assert(Number.isFinite(p.x) && Number.isFinite(p.y));
      assert(p.x > -0.3 && p.x < AISim.ROOM.w + 0.3 && p.y > -0.3, 'escaped the room: ' + k);
    }
    console.log(`    stage ${stage}: ${us.toFixed(0)} µs/tick, start ${hab.startPose}, head ${s.meanHead.toFixed(2)} m, turns ${s.turns}, meals ${s.meals}`);
  }
});

check('standing pose starts at full height', () => {
  const hab = new AISim.Habitat({ stage: 2, seed: 3, pose: 'stand' });
  const y0 = hab.agent.parts.head.getPosition().y;
  console.log(`    head starts at ${y0.toFixed(2)} m`);
  assert(y0 > 1.6 && y0 < 1.85);
});

check('turning around keeps the skeleton connected', () => {
  const hab = new AISim.Habitat({ stage: 0, seed: 5 });
  const brain = new AISim.Brain([AISim.N_IN, 4, AISim.N_OUT]);
  for (let i = 0; i < 30; i++) hab.step(brain);
  const before = hab.agent.facing;
  hab.agent = AISim.turnAround(hab.world, hab.agent);
  assert.strictEqual(hab.agent.facing, -before);
  for (let i = 0; i < 5; i++) hab.step(brain);
  for (const j of hab.agent.joints) {
    const a = j.getAnchorA();
    const b = j.getAnchorB();
    assert(Math.hypot(a.x - b.x, a.y - b.y) < 0.05, 'joint pulled apart');
  }
});

check('brain growth does not change behaviour', () => {
  const rng = AISim.makeRng(9);
  const L = [AISim.N_IN, 24, 24, AISim.N_OUT];
  const p = AISim.initParams(L, rng, 0.8);
  const L2 = AISim.grownLayers(L, 8, 64);
  const p2 = AISim.remapParams(L, L2, p, () => rng.normal() * 0.1);
  const x = new Float32Array(AISim.N_IN).map(() => rng.normal());
  const y1 = Array.from(new AISim.Brain(L, p).forward(x));
  const y2 = Array.from(new AISim.Brain(L2, p2).forward(x));
  y1.forEach((v, i) => assert(Math.abs(v - y2[i]) < 1e-5));
});

check('agent file round-trips', () => {
  const s = AISim.newAgentState({ seed: 42, name: 'Test' });
  const back = AISim.deserializeState(JSON.parse(JSON.stringify(AISim.serializeState(s))));
  assert.deepStrictEqual(Array.from(back.brain.theta), Array.from(s.brain.theta));
  assert.strictEqual(back.name, 'Test');
});

check('the helping hand lifts and steadies the chest', () => {
  const brain = new AISim.Brain([AISim.N_IN, 2, AISim.N_OUT]);
  const chestAfter = (assist) => {
    const hab = new AISim.Habitat({ stage: 1, seed: 21, pose: 'lyingBack', assist });
    for (let i = 0; i < 120; i++) hab.step(brain);
    return hab.agent.parts.chest.getPosition().y;
  };
  const without = chestAfter(0);
  const withHelp = chestAfter(1);
  console.log(`    chest height after 2 s: ${without.toFixed(2)} m alone, ${withHelp.toFixed(2)} m with help`);
  assert(withHelp > without + 0.2);
});

check('levels get rarer as experience grows', () => {
  assert.strictEqual(AISim.levelForXp(0), 1);
  for (let L = 1; L < 30; L++) {
    assert.strictEqual(AISim.levelForXp(AISim.xpForLevel(L)), L);
    assert(AISim.xpForLevel(L + 1) > AISim.xpForLevel(L));
  }
});

check('graduation moves on a stage, grows the brain and offers help', () => {
  const s = AISim.newAgentState({ seed: 3 });
  const exam = { episodes: 4, mealsTotal: 8, seconds: 48, meals: 2, mealsStanding: 0, standFrac: 0, progress: 3, meanHead: 0.3, meanPelvis: 0.2, gotUp: 0, falls: 0, progressUpright: 0 };
  const practice = { episodes: 96, meals: 50, seconds: 1152, meanFitness: 10 };
  for (let g = 0; g < 45; g++) {
    AISim.afterGeneration(s, exam, practice);
    s.generation++;
  }
  assert.strictEqual(s.stage, 1);
  assert.strictEqual(s.assist, 1);
  assert.deepStrictEqual(s.brain.layers, [AISim.N_IN, 32, 32, AISim.N_OUT]);
  assert.strictEqual(s.brain.theta.length, AISim.paramCount(s.brain.layers));
  assert.strictEqual(s.es.m.length, s.brain.theta.length);
});

check('Lumen grows the brain, doubles practice variations, and senses it', () => {
  const s = AISim.newAgentState({ seed: 4 });
  const before = AISim.buildJob(s).tasks.filter((t) => t.kind === 'cand').length;
  assert(AISim.applyLumen(s, 'dose-1'));
  assert(!AISim.applyLumen(s, 'dose-1'), 'same dose applied twice');
  assert.deepStrictEqual(s.brain.layers, [AISim.N_IN, 26, 26, AISim.N_OUT]);
  assert.strictEqual(AISim.buildJob(s).tasks.filter((t) => t.kind === 'cand').length, before * 2);
  const hab = new AISim.Habitat({ stage: 0, seed: 1 });
  hab.makeLumen();
  assert.strictEqual(hab.observe()[AISim.N_IN - 1], 1);
});

check('older brains gain the Lumen sense without changing behaviour', () => {
  const rng = AISim.makeRng(5);
  const s = AISim.newAgentState({ seed: 6 });
  const old = [AISim.N_IN - 1, 24, 24, AISim.N_OUT];
  const p = AISim.initParams(old, rng, 0.8);
  const ser = AISim.serializeState(s);
  ser.brain.layers = old;
  ser.brain.theta = Buffer.from(p.buffer).toString('base64');
  ser.es.m = ser.es.v = Buffer.from(new Float32Array(p.length).buffer).toString('base64');
  const back = AISim.deserializeState(ser);
  assert.strictEqual(back.brain.layers[0], AISim.N_IN);
  const x = new Float32Array(AISim.N_IN).map(() => rng.normal());
  const y1 = Array.from(new AISim.Brain(old, p).forward(x.subarray(0, AISim.N_IN - 1)));
  const y2 = Array.from(new AISim.Brain(back.brain.layers, back.brain.theta).forward(x));
  y1.forEach((v, i) => assert(Math.abs(v - y2[i]) < 1e-5));
});

(async () => {
  const s = AISim.newAgentState({ seed: 1 });
  const before = s.brain.theta.slice();
  const t = Date.now();
  await AISim.runGeneration(s, (job) => AISim.evaluateTasks(job));
  let diff = 0;
  for (let i = 0; i < before.length; i++) diff += Math.abs(before[i] - s.brain.theta[i]);
  assert(diff > 0 && s.generation === 1);
  console.log(`ok  one learning round (single thread): ${Date.now() - t} ms`);
})();
