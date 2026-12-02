// Loads the shared simulation core into Node.js (cloud trainer & tests).
// The browser loads the same files with <script> tags / importScripts.
globalThis.planck = globalThis.planck || require('../vendor/planck.min.js');
for (const f of ['rng', 'brain', 'body', 'curriculum', 'habitat', 'state', 'trainer']) {
  require('./' + f + '.js');
}
module.exports = globalThis.AISim;
