#!/usr/bin/env node
/*
 * Cloud trainer — lets the agent keep practising while the app is closed.
 *
 *   node ai-sim/trainer/train.js --state agent.json --minutes 40
 *
 * Options
 *   --state <file>    agent file to continue (created if missing)
 *   --minutes <n>     how long to practise (default 10)
 *   --generations <n> stop after n rounds instead (optional)
 *   --reset           start over with a brand-new newborn agent
 *   --name <name>     name for a new agent (default "Ari")
 *   --workers <n>     CPU threads (default: all cores)
 *   --source <label>  who trained it, shown in the app (default "local")
 *
 * GitHub Actions runs this on a schedule (see .github/workflows/ai-sim-train.yml).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const AISim = require('../core/load-node.js');

function parseArgs(argv) {
  const a = { minutes: 10, state: 'agent.json', source: 'local' };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    if (k === '--state') a.state = next();
    else if (k === '--minutes') a.minutes = parseFloat(next());
    else if (k === '--generations') a.generations = parseInt(next(), 10);
    else if (k === '--reset') a.reset = true;
    else if (k === '--name') a.name = next();
    else if (k === '--workers') a.workers = parseInt(next(), 10);
    else if (k === '--source') a.source = next();
    else if (k === '--quiet') a.quiet = true;
    else throw new Error('Unknown option ' + k);
  }
  if (!Number.isFinite(a.minutes) || a.minutes <= 0) a.minutes = 10;
  a.minutes = Math.min(a.minutes, 340); // GitHub jobs stop at 6 h
  return a;
}

class Pool {
  constructor(n) {
    this.workers = [];
    this.pending = new Map();
    this.nextId = 1;
    for (let i = 0; i < n; i++) {
      const w = new Worker(path.join(__dirname, 'eval-worker.js'));
      w.on('message', (msg) => {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg.results);
      });
      w.on('error', (err) => {
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      });
      this.workers.push(w);
    }
  }
  run(worker, job) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, job });
    });
  }
  async evaluate(job) {
    const parts = AISim.splitJob(job, this.workers.length);
    const out = await Promise.all(parts.map((p, i) => this.run(this.workers[i], p)));
    return out.flat();
  }
  close() {
    return Promise.all(this.workers.map((w) => w.terminate()));
  }
}

function loadState(file, args) {
  if (!args.reset && fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (raw) return AISim.deserializeState(JSON.parse(raw));
  }
  return AISim.newAgentState({ name: args.name });
}

function saveState(file, state) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(AISim.serializeState(state)));
  fs.renameSync(tmp, file);
}

async function main() {
  const args = parseArgs(process.argv);
  const file = path.resolve(args.state);
  const state = loadState(file, args);
  const nWorkers = Math.max(1, args.workers || os.cpus().length);
  const pool = new Pool(nWorkers);
  const t0 = Date.now();
  const deadline = t0 + args.minutes * 60000;
  const startGen = state.generation;
  const startMeals = state.stats.examMeals;
  let stop = false;
  const onSignal = () => {
    stop = true;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const log = (...x) => !args.quiet && console.log(...x);
  log(`Training ${state.name} (lineage ${state.lineageId}) from generation ${state.generation}, stage ${AISim.STAGES[state.stage].title}, ${nWorkers} threads, ${args.minutes} min`);

  let lastSave = Date.now();
  let genStart = Date.now();
  while (!stop && Date.now() < deadline) {
    if (args.generations && state.generation - startGen >= args.generations) break;
    const { exam } = await AISim.runGeneration(state, (job) => pool.evaluate(job));
    const now = Date.now();
    state.stats.computeSeconds += (now - genStart) / 1000;
    genStart = now;
    if (state.generation % 10 === 0) {
      const sk = state.skill;
      log(
        `gen ${state.generation}  stage ${AISim.STAGES[state.stage].title}  ` +
          `skill: meals ${sk.meals.toFixed(2)}/attempt, standing ${(sk.standFrac * 100).toFixed(0)}%, ` +
          `progress ${sk.progress.toFixed(2)} m  (exam meals ${exam.mealsTotal})  ` +
          `${((now - t0) / 1000).toFixed(0)}s`
      );
    }
    if (now - lastSave > 60000) {
      saveState(file, state);
      lastSave = now;
    }
  }
  state.trainedBy[args.source] = (state.trainedBy[args.source] || 0) + (state.generation - startGen);
  if (args.source === 'cloud') {
    state.stats.cloudRuns += 1;
    state.lastCloudRun = {
      at: Date.now(),
      generations: state.generation - startGen,
      minutes: Math.round((Date.now() - t0) / 600) / 100,
      meals: state.stats.examMeals - startMeals,
    };
  }
  saveState(file, state);
  await pool.close();
  log(`Saved ${file}: generation ${state.generation}, stage ${AISim.STAGES[state.stage].title}, level ${state.growth.level}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
