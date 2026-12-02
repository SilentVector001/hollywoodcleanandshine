// One CPU thread of the cloud trainer: receives a batch of practice tasks,
// runs them through the physics simulation, and sends back the scores.
const { parentPort } = require('worker_threads');
const AISim = require('../core/load-node.js');

parentPort.on('message', (msg) => {
  try {
    const results = AISim.evaluateTasks(msg.job);
    parentPort.postMessage({ id: msg.id, results });
  } catch (err) {
    parentPort.postMessage({ id: msg.id, error: String((err && err.stack) || err) });
  }
});
