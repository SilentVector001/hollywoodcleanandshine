/*
 * body.js — the agent's physical body: a humanoid "skeleton" built from
 * rigid parts connected by motorised joints, simulated by the planck.js
 * (Box2D) physics engine.
 *
 * The world is seen from the side, like a stage play. "Facing" says which way
 * the agent's toes point (+1 = right, -1 = left). Turning around is done by
 * mirroring the whole body in place — the side-view version of pivoting on
 * your heels.
 *
 * Joint angles are always read and commanded in the agent's OWN frame
 * ("canonical" = as if facing right), so the brain never has to know which
 * way it is facing: "forward" always means "where my toes point".
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  const CAT_WORLD = 0x0001;
  const CAT_BODY = 0x0002;
  const CAT_FOOD = 0x0004;
  const DENSITY = 150; // kg per m² (2D) → about 70 kg in total

  // Standing pose, facing +x, feet on the floor (y = 0), pelvis at x = 0.
  // Sizes are half-widths/half-heights in metres. Total height ≈ 1.80 m.
  const PARTS = [
    { name: 'pelvis', box: [0.11, 0.08], at: [0, 0.98] },
    { name: 'abdomen', box: [0.1, 0.08], at: [0, 1.14] },
    { name: 'chest', box: [0.12, 0.14], at: [0, 1.36] },
    { name: 'neck', box: [0.04, 0.045], at: [0, 1.545] },
    { name: 'head', circle: 0.11, at: [0.01, 1.69] },
    { name: 'upperArmL', box: [0.04, 0.15], at: [0, 1.31], side: 'L' },
    { name: 'forearmL', box: [0.035, 0.15], at: [0, 1.01], side: 'L' },
    { name: 'thighL', box: [0.06, 0.21], at: [0, 0.71], side: 'L' },
    { name: 'shinL', box: [0.045, 0.21], at: [0, 0.29], side: 'L' },
    { name: 'footL', box: [0.12, 0.035], at: [0.05, 0.035], side: 'L', friction: 1.2 },
    { name: 'upperArmR', box: [0.04, 0.15], at: [0, 1.31], side: 'R' },
    { name: 'forearmR', box: [0.035, 0.15], at: [0, 1.01], side: 'R' },
    { name: 'thighR', box: [0.06, 0.21], at: [0, 0.71], side: 'R' },
    { name: 'shinR', box: [0.045, 0.21], at: [0, 0.29], side: 'R' },
    { name: 'footR', box: [0.12, 0.035], at: [0.05, 0.035], side: 'R', friction: 1.2 },
  ];

  // Angle convention (facing right): positive = the lower end of a hanging limb
  // swings FORWARD; for the spine, positive = leaning BACK.
  // lim = [min, max] radians, torque = motor strength in N·m.
  const JOINTS = [
    { name: 'neck', a: 'chest', b: 'neck', at: [0, 1.5], lim: [-0.6, 0.5], torque: 40 },
    { name: 'head', a: 'neck', b: 'head', at: [0, 1.59], lim: [-0.5, 0.5], torque: 20 },
    { name: 'spineUpper', a: 'abdomen', b: 'chest', at: [0, 1.22], lim: [-0.6, 0.3], torque: 180 },
    { name: 'spineLower', a: 'pelvis', b: 'abdomen', at: [0, 1.06], lim: [-0.7, 0.35], torque: 220 },
    { name: 'shoulderR', a: 'chest', b: 'upperArmR', at: [0, 1.46], lim: [-1.0, 3.0], torque: 110 },
    { name: 'elbowR', a: 'upperArmR', b: 'forearmR', at: [0, 1.16], lim: [0, 2.5], torque: 70 },
    { name: 'shoulderL', a: 'chest', b: 'upperArmL', at: [0, 1.46], lim: [-1.0, 3.0], torque: 110 },
    { name: 'elbowL', a: 'upperArmL', b: 'forearmL', at: [0, 1.16], lim: [0, 2.5], torque: 70 },
    { name: 'hipR', a: 'pelvis', b: 'thighR', at: [0, 0.92], lim: [-0.5, 2.0], torque: 260 },
    { name: 'kneeR', a: 'thighR', b: 'shinR', at: [0, 0.5], lim: [-2.4, 0.0], torque: 220 },
    { name: 'ankleR', a: 'shinR', b: 'footR', at: [0, 0.08], lim: [-0.7, 0.6], torque: 110 },
    { name: 'hipL', a: 'pelvis', b: 'thighL', at: [0, 0.92], lim: [-0.5, 2.0], torque: 260 },
    { name: 'kneeL', a: 'thighL', b: 'shinL', at: [0, 0.5], lim: [-2.4, 0.0], torque: 220 },
    { name: 'ankleL', a: 'shinL', b: 'footL', at: [0, 0.08], lim: [-0.7, 0.6], torque: 110 },
  ];

  const MOTOR_GAIN = 12; // how hard a joint chases its target angle (1/s)
  const MOTOR_MAX_SPEED = 10; // rad/s

  function buildHumanoid(world, x, facing) {
    const planck = root.planck;
    const f = facing >= 0 ? 1 : -1;
    const parts = {};
    for (const P of PARTS) {
      const body = world.createBody({
        type: 'dynamic',
        position: { x: x + f * P.at[0], y: P.at[1] },
        angle: 0,
        angularDamping: 0.05,
      });
      const shape = P.circle ? new planck.Circle(P.circle) : new planck.Box(P.box[0], P.box[1]);
      body.createFixture({
        shape,
        density: DENSITY,
        friction: P.friction || 0.9,
        restitution: 0,
        filterGroupIndex: -1, // body parts never collide with each other
        filterCategoryBits: CAT_BODY,
        filterMaskBits: CAT_WORLD | CAT_FOOD,
      });
      body.setUserData({ kind: 'body', part: P.name });
      parts[P.name] = body;
    }
    const joints = JOINTS.map((J) => {
      const lo = f > 0 ? J.lim[0] : -J.lim[1];
      const hi = f > 0 ? J.lim[1] : -J.lim[0];
      return world.createJoint(
        new planck.RevoluteJoint(
          {
            enableLimit: true,
            lowerAngle: lo,
            upperAngle: hi,
            enableMotor: true,
            maxMotorTorque: J.torque,
            motorSpeed: 0,
          },
          parts[J.a],
          parts[J.b],
          { x: x + f * J.at[0], y: J.at[1] }
        )
      );
    });
    return { parts, joints, facing: f };
  }

  function destroyHumanoid(world, h) {
    for (const name in h.parts) world.destroyBody(h.parts[name]);
  }

  // Lowest point of the body (for resting it on the floor).
  function lowestPoint(h) {
    let minY = Infinity;
    for (const P of PARTS) {
      const b = h.parts[P.name];
      const pos = b.getPosition();
      if (P.circle) {
        minY = Math.min(minY, pos.y - P.circle);
        continue;
      }
      const a = b.getAngle();
      const c = Math.cos(a);
      const s = Math.sin(a);
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const lx = sx * P.box[0];
          const ly = sy * P.box[1];
          minY = Math.min(minY, pos.y + s * lx + c * ly);
        }
      }
    }
    return minY;
  }

  function shiftHumanoid(h, dx, dy) {
    for (const name in h.parts) {
      const b = h.parts[name];
      const p = b.getPosition();
      b.setTransform({ x: p.x + dx, y: p.y + dy }, b.getAngle());
    }
  }

  // Poses: 'stand', 'lyingBack' (face up) or 'lyingFront' (face down).
  function poseHumanoid(h, pose, rng) {
    const f = h.facing;
    let rot = 0;
    if (pose === 'lyingBack') rot = (f * Math.PI) / 2;
    else if (pose === 'lyingFront') rot = (-f * Math.PI) / 2;
    if (rot !== 0) {
      const pv = h.parts.pelvis.getPosition();
      const px = pv.x;
      const py = pv.y;
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      for (const name in h.parts) {
        const b = h.parts[name];
        const p = b.getPosition();
        const dx = p.x - px;
        const dy = p.y - py;
        b.setTransform({ x: px + c * dx - s * dy, y: py + s * dx + c * dy }, b.getAngle() + rot);
      }
    }
    shiftHumanoid(h, 0, 0.003 - lowestPoint(h));
    // A little randomness so no two starts are identical. Standing starts get
    // only a whisper of it — a real shove would knock anyone over.
    if (rng) {
      const k = pose === 'stand' ? 0.03 : 0.4;
      for (const name in h.parts) h.parts[name].setAngularVelocity(rng.range(-k, k));
    }
  }

  // Turn around: mirror every part about the pelvis, then rebuild the joints
  // with mirrored limits. Momentum is mirrored too, so it is a smooth pivot.
  function turnAround(world, h) {
    const pivot = h.parts.pelvis.getPosition().x;
    const snap = {};
    for (const name in h.parts) {
      const b = h.parts[name];
      const p = b.getPosition();
      const v = b.getLinearVelocity();
      snap[name] = { x: p.x, y: p.y, a: b.getAngle(), vx: v.x, vy: v.y, w: b.getAngularVelocity() };
    }
    destroyHumanoid(world, h);
    const nh = buildHumanoid(world, pivot, -h.facing);
    for (const name in nh.parts) {
      const s = snap[name];
      const b = nh.parts[name];
      b.setTransform({ x: 2 * pivot - s.x, y: s.y }, -s.a);
      b.setLinearVelocity({ x: -s.vx, y: s.vy });
      b.setAngularVelocity(-s.w);
    }
    return nh;
  }

  // Reads a joint in the agent's own frame, normalised to [-1, 1] over its range.
  function jointState(h, j) {
    const J = JOINTS[j];
    const q = h.facing * h.joints[j].getJointAngle();
    const pos = (2 * (q - J.lim[0])) / (J.lim[1] - J.lim[0]) - 1;
    const vel = (h.facing * h.joints[j].getJointSpeed()) / 8;
    return [pos, vel];
  }

  // Each brain output in [-1, 1] is a TARGET angle across the joint's range;
  // the motor pulls toward it (like a muscle with a set point).
  function driveJoints(h, out) {
    const f = h.facing;
    for (let j = 0; j < JOINTS.length; j++) {
      const J = JOINTS[j];
      const a = out[j] < -1 ? -1 : out[j] > 1 ? 1 : out[j];
      const target = J.lim[0] + ((a + 1) / 2) * (J.lim[1] - J.lim[0]);
      const q = f * h.joints[j].getJointAngle();
      let sp = MOTOR_GAIN * (target - q);
      if (sp > MOTOR_MAX_SPEED) sp = MOTOR_MAX_SPEED;
      else if (sp < -MOTOR_MAX_SPEED) sp = -MOTOR_MAX_SPEED;
      h.joints[j].setMotorSpeed(f * sp);
    }
  }

  // Effort of each joint (0..1): how far it is from where the brain wants it.
  function jointEffort(h, out, j) {
    const J = JOINTS[j];
    const a = Math.max(-1, Math.min(1, out[j]));
    const target = J.lim[0] + ((a + 1) / 2) * (J.lim[1] - J.lim[0]);
    const q = h.facing * h.joints[j].getJointAngle();
    return Math.min(1, Math.abs(target - q) / 0.8);
  }

  AISim.CAT_WORLD = CAT_WORLD;
  AISim.CAT_BODY = CAT_BODY;
  AISim.CAT_FOOD = CAT_FOOD;
  AISim.PARTS = PARTS;
  AISim.JOINTS = JOINTS;
  AISim.buildHumanoid = buildHumanoid;
  AISim.destroyHumanoid = destroyHumanoid;
  AISim.poseHumanoid = poseHumanoid;
  AISim.turnAround = turnAround;
  AISim.jointState = jointState;
  AISim.driveJoints = driveJoints;
  AISim.jointEffort = jointEffort;
})(typeof self !== 'undefined' ? self : globalThis);
