// Runs practice rounds on a separate CPU thread so the page stays smooth.
importScripts(
  'vendor/planck.min.js',
  'core/rng.js',
  'core/brain.js',
  'core/body.js',
  'core/curriculum.js',
  'core/habitat.js'
);

self.onmessage = (e) => {
  const { id, job } = e.data;
  try {
    self.postMessage({ id, results: self.AISim.evaluateTasks(job) });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.stack) || err) });
  }
};
