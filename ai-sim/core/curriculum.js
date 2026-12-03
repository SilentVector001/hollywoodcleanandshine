/*
 * curriculum.js — the agent's "childhood": developmental stages, what counts
 * as doing well in each, when it graduates, how it grows, and the journal of
 * milestones you see when you open the app.
 *
 * Stages follow a baby's path:   Crawl → Stand → Walk → Forage (lifelong)
 * The environment itself does the teaching: the food starts on the floor,
 * then floats higher (so standing pays off), then appears farther away (so
 * walking pays off), then keeps moving anywhere (so it must keep looking).
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  // The room: a 2 : 4 rectangle seen from the side — 8 m wide, 4 m tall.
  AISim.ROOM = { w: 8, h: 4 };
  AISim.BALL_R = 0.13;
  AISim.DT = 1 / 60;

  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const lying = (rng) => (rng.chance(0.5) ? 'lyingBack' : 'lyingFront');

  const STAGES = [
    {
      key: 'crawl',
      title: 'Crawl',
      goal: 'Reach the food on the floor by any means — wriggle, roll, crawl.',
      episodeSeconds: 12,
      startPose: lying,
      // Farther than arm's reach from where it lies, so it has to travel.
      ball: { dist: [1.7, 3.2], height: [AISim.BALL_R, AISim.BALL_R] },
      fitness: (m) => 10 * m.meals + 4 * m.progress,
      graduate: (avg) => avg.meals >= 0.8,
    },
    {
      key: 'stand',
      title: 'Stand',
      goal: 'The food now floats at head height. Get up off the floor, and stay up, to reach it.',
      episodeSeconds: 12,
      // Like a parent holding a toddler up: some attempts start on its feet so
      // it can learn balance; the rest start on the floor so it learns to rise.
      startPose: (rng) => (rng.chance(0.4) ? 'stand' : lying(rng)),
      ball: { dist: [0.5, 1.2], height: [1.35, 1.7] },
      // A lunge-grab from the floor is worth little; food eaten standing is
      // worth a lot. Being up (head high, hips off the floor) pays by itself.
      fitness: (m) =>
        1 * m.meals + 10 * m.mealsStanding + 2 * m.progressUpright + 10 * m.standFrac +
        6 * clamp01((m.meanHead - 0.25) / 1.45) + 3 * clamp01((m.meanPelvis - 0.15) / 0.8),
      assist: 1.0, // the helping hand starts strong here…
      graduate: (avg, st) => st.assist <= 0.02 && avg.standFrac >= 0.5 && avg.mealsStanding >= 0.6 && avg.gotUp >= 0.15,
    },
    {
      key: 'walk',
      title: 'Walk',
      goal: 'The food appears farther away. Walk to it upright, and get back up after a fall.',
      episodeSeconds: 15,
      startPose: (rng) => (rng.chance(0.6) ? 'stand' : lying(rng)),
      ball: { dist: [1.8, 4.5], height: [1.0, 1.5] },
      fitness: (m) =>
        4 * m.meals + 10 * m.mealsStanding + 4 * m.progressUpright + 1 * m.progress +
        4 * m.standFrac - 2 * m.falls,
      assist: 0.4, // …and briefly returns for the first wobbly steps
      graduate: (avg, st) => st.assist <= 0.02 && avg.mealsStanding >= 1.0 && avg.standFrac >= 0.6,
    },
    {
      key: 'forage',
      title: 'Forage',
      goal: 'Everyday life: the food keeps moving anywhere in the room. Find it, again and again.',
      episodeSeconds: 24,
      startPose: (rng) => (rng.chance(0.7) ? 'stand' : lying(rng)),
      ball: { dist: [1.2, 7], height: [0.15, 1.6] },
      fitness: (m) =>
        6 * m.meals + 8 * m.mealsStanding + 3 * m.progressUpright + 1 * m.progress +
        2 * m.standFrac - 1 * m.falls,
      graduate: null, // lifelong — no final exam
    },
  ];

  const GRADUATION_WINDOW = 30; // generations of exam results averaged
  const MIN_GENS_PER_STAGE = 40;
  const BRAIN_GROWTH_PER_STAGE = 8; // neurons added to each thinking layer
  const BRAIN_MAX_WIDTH = 64;
  const HISTORY_MAX = 1500;

  // Each level needs ~1.6× the experience of the one before, so levels come
  // quickly in infancy and become rarer, more meaningful steps later.
  function levelForXp(xp) {
    return 1 + Math.floor(Math.log(1 + xp / 10) / Math.log(1.6) + 1e-9);
  }
  function xpForLevel(level) {
    return 10 * (Math.pow(1.6, level - 1) - 1);
  }

  function journal(state, text) {
    state.journal.push({ g: state.generation, t: Date.now(), text });
    if (state.journal.length > 400) state.journal.splice(1, state.journal.length - 400);
  }

  function averageOf(list) {
    const keys = ['meals', 'mealsStanding', 'standFrac', 'progress', 'meanHead', 'meanPelvis', 'gotUp', 'falls', 'progressUpright'];
    const avg = {};
    for (const k of keys) avg[k] = list.reduce((s, e) => s + (e[k] || 0), 0) / Math.max(1, list.length);
    return avg;
  }

  function fmtDays(sec) {
    const d = sec / 86400;
    if (d < 1) return `${(sec / 3600).toFixed(1)} hours`;
    return `${d.toFixed(d < 10 ? 1 : 0)} days`;
  }

  // Called once per generation with the agent's own "exam" results (its real
  // brain, not a practice variation) and the practice statistics.
  function afterGeneration(state, exam, practice) {
    const S = STAGES[state.stage];
    const name = state.name;
    const st = state.stats;
    const f = state.flags;

    st.practiceEpisodes += practice.episodes;
    st.practiceMeals += practice.meals;
    st.experienceSeconds += practice.seconds + exam.seconds;
    st.examEpisodes += exam.episodes;
    st.examMeals += exam.mealsTotal;

    state.window.push({
      meals: exam.meals,
      mealsStanding: exam.mealsStanding,
      standFrac: exam.standFrac,
      progress: exam.progress,
      meanHead: exam.meanHead,
      meanPelvis: exam.meanPelvis,
      gotUp: exam.gotUp,
      falls: exam.falls,
      progressUpright: exam.progressUpright,
    });
    if (state.window.length > GRADUATION_WINDOW) state.window.shift();
    const avg = averageOf(state.window);
    state.skill = avg;

    // ---- milestones -----------------------------------------------------
    if (!f.firstMeal && exam.mealsTotal > 0) {
      f.firstMeal = state.generation;
      journal(state, `First meal! ${name} touched the food for the very first time.`);
    }
    if (!f.firstStand && exam.standFrac > 0.15) {
      f.firstStand = state.generation;
      journal(state, state.assist > 0.02
        ? `${name} stood on two feet for the first time (with a helping hand).`
        : `${name} balanced on two feet for the first time.`);
    }
    if (!f.firstGetUp && exam.gotUp > 0 && !(state.assist > 0.02)) {
      f.firstGetUp = state.generation;
      journal(state, `${name} got up off the floor all by itself for the first time!`);
    }
    if (!f.firstWalk && state.stage >= 2 && exam.mealsStanding > 0 && exam.standFrac > 0.6) {
      f.firstWalk = state.generation;
      journal(state, `${name} walked to the food on two feet — no crawling!`);
    }
    const mealMarks = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
    for (const mk of mealMarks) {
      if (st.examMeals >= mk && (f.mealMark || 0) < mk) {
        f.mealMark = mk;
        journal(state, `${mk.toLocaleString()} meals eaten by ${name} so far.`);
      }
    }
    const expMarks = [86400, 7 * 86400, 30 * 86400, 100 * 86400, 365 * 86400, 1000 * 86400];
    for (const mk of expMarks) {
      if (st.experienceSeconds >= mk && (f.expMark || 0) < mk) {
        f.expMark = mk;
        journal(state, `${fmtDays(mk)} of lived practice experience.`);
      }
    }

    // ---- growth: nourishment → experience points → levels ----------------
    state.growth.xp += exam.mealsTotal;
    const lvl = levelForXp(state.growth.xp);
    if (lvl > state.growth.level) {
      state.growth.level = lvl;
      journal(state, `Growth: ${name} reached level ${lvl}.`);
    }

    // ---- the helping hand fades as the agent gets steadier ----------------
    if (state.assist > 0) {
      const before = state.assist;
      if (avg.standFrac > 0.4) state.assist = Math.max(0, state.assist - 0.003);
      else if (avg.standFrac < 0.2 && state.window.length >= 10) state.assist = Math.min(S.assist || 1, state.assist + 0.001);
      if (before > 0.5 && state.assist <= 0.5) journal(state, `${name} now needs only half as much help to stay up.`);
      if (before > 0 && state.assist === 0) journal(state, `${name} is standing without any help at all!`);
    }

    // ---- graduation ------------------------------------------------------
    const gensInStage = state.generation - state.stageSince;
    if (
      S.graduate &&
      gensInStage >= MIN_GENS_PER_STAGE &&
      state.window.length >= GRADUATION_WINDOW &&
      S.graduate(avg, state)
    ) {
      const next = STAGES[state.stage + 1];
      journal(state, `Milestone: ${S.title} mastered after ${gensInStage.toLocaleString()} practice rounds. New challenge — ${next.title}: ${next.goal}`);
      state.stage += 1;
      state.stageSince = state.generation + 1;
      state.stageLog.push({ stage: state.stage, g: state.generation + 1, t: Date.now() });
      state.window = [];
      state.growth.xp += 25;
      growBrain(state, BRAIN_GROWTH_PER_STAGE);
      if (next.assist) {
        state.assist = next.assist;
        journal(state, `A helping hand: like a parent holding a toddler's hands, a gentle support steadies ${name} while learning to ${next.title.toLowerCase()}. It fades as ${name} gets steadier.`);
      }
    }

    // ---- history for the progress chart ---------------------------------
    const r3 = (x) => Math.round(x * 1000) / 1000;
    state.history.push({
      g: state.generation,
      t: Date.now(),
      s: state.stage,
      m: r3(avg.meals),
      st: r3(avg.standFrac),
      p: r3(avg.progress),
      hd: r3(avg.meanHead),
      f: r3(practice.meanFitness),
    });
    if (state.history.length > HISTORY_MAX) state.history = state.history.filter((_, i) => i % 2 === 0);
  }

  function growBrain(state, add, why) {
    const old = state.brain.layers;
    const layers = AISim.grownLayers(old, add, BRAIN_MAX_WIDTH);
    if (layers.every((n, i) => n === old[i])) return false;
    const rng = AISim.makeRng(AISim.hash32(state.seedBase + state.generation * 31));
    state.brain.theta = AISim.remapParams(old, layers, state.brain.theta, (nIn) => (rng.normal() * 0.5) / Math.sqrt(nIn));
    state.es.m = AISim.remapParams(old, layers, state.es.m, null);
    state.es.v = AISim.remapParams(old, layers, state.es.v, null);
    state.brain.layers = layers;
    const hidden = layers.slice(1, -1).join(' · ');
    journal(state, `${why || 'Brain growth'}: thinking layers expanded to ${hidden} neurons (${AISim.paramCount(layers).toLocaleString()} connections).`);
    return true;
  }

  /*
   * Lumen — brain food. Inspired by real brain nutrients: sugar (glucose) is
   * the brain's fuel, salt (sodium) makes neurons fire, omega-3 and protein
   * build new brain cells. Eating Lumen is an ordinary meal (no extra reward,
   * so the goal doesn't change), but it boosts intelligence:
   *   • growth  — 2 new neurons in each thinking layer (building blocks)
   *   • clarity — for the next 150 practice rounds Ari imagines twice as many
   *               variations per round (fuel), so each round's vote is wiser
   * `doseId` makes applying the same dose twice harmless.
   */
  const LUMEN_GROWTH = 2;
  const LUMEN_CLARITY_ROUNDS = 150;
  function applyLumen(state, doseId) {
    const L = state.lumen || (state.lumen = { eaten: 0, clarity: 0, doses: [] });
    if (doseId && L.doses.includes(doseId)) return false;
    L.eaten += 1;
    if (doseId) {
      L.doses.push(doseId);
      if (L.doses.length > 200) L.doses.shift();
    }
    L.clarity += LUMEN_CLARITY_ROUNDS;
    journal(state, `${state.name} ate Lumen ✨ — brain food. Clarity for the next ${L.clarity} practice rounds (twice as many imagined variations each round).`);
    growBrain(state, LUMEN_GROWTH, 'Lumen growth');
    return true;
  }

  AISim.STAGES = STAGES;
  AISim.applyLumen = applyLumen;
  AISim.afterGeneration = afterGeneration;
  AISim.levelForXp = levelForXp;
  AISim.xpForLevel = xpForLevel;
  AISim.addJournal = journal;
  AISim.fmtDays = fmtDays;
})(typeof self !== 'undefined' ? self : globalThis);
