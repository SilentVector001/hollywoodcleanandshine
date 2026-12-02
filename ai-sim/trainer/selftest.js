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

check('standing pose holds with neutral-ish muscles', () => {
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

check('one learning round updates the brain', async () => {});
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
