/*
 * brain.js — the agent's neural network.
 *
 * A small feed-forward network: senses -> two layers of "thinking" neurons ->
 * muscle commands. All of its knowledge lives in one flat list of numbers
 * (`params`). Learning = slowly changing those numbers.
 *
 * The brain can also GROW: new neurons are added with their outgoing
 * connections set to zero, so on the day they appear they change nothing —
 * like fresh, unused brain cells. Practice then gradually wires them in.
 */
(function (root) {
  'use strict';
  const AISim = root.AISim || (root.AISim = {});

  function paramCount(layers) {
    let n = 0;
    for (let l = 0; l < layers.length - 1; l++) n += layers[l + 1] * layers[l] + layers[l + 1];
    return n;
  }

  class Brain {
    constructor(layers, params) {
      this.layers = layers.slice();
      this.params = params ? new Float32Array(params) : new Float32Array(paramCount(layers));
      // Last activation of every neuron — used to draw the "brain activity" view.
      this.acts = layers.map((n) => new Float32Array(n));
    }

    forward(input) {
      const L = this.layers;
      const p = this.params;
      const acts = this.acts;
      const a0 = acts[0];
      for (let i = 0; i < L[0]; i++) a0[i] = input[i];
      let off = 0;
      for (let l = 0; l < L.length - 1; l++) {
        const nIn = L[l];
        const nOut = L[l + 1];
        const x = acts[l];
        const y = acts[l + 1];
        const bOff = off + nIn * nOut;
        for (let o = 0; o < nOut; o++) {
          let s = p[bOff + o];
          const row = off + o * nIn;
          for (let i = 0; i < nIn; i++) s += p[row + i] * x[i];
          y[o] = Math.tanh(s);
        }
        off = bOff + nOut;
      }
      return acts[L.length - 1];
    }
  }

  // A newborn's brain: small random connections, so its first movements are
  // random twitches — like a baby's first kicks.
  function initParams(layers, rng, outScale) {
    const p = new Float32Array(paramCount(layers));
    let off = 0;
    for (let l = 0; l < layers.length - 1; l++) {
      const nIn = layers[l];
      const nOut = layers[l + 1];
      const scale = (l === layers.length - 2 ? outScale || 0.5 : 1) / Math.sqrt(nIn);
      for (let k = 0; k < nIn * nOut; k++) p[off + k] = rng.normal() * scale;
      off += nIn * nOut + nOut; // biases start at zero
    }
    return p;
  }

  // Copies `oldP` (shaped for `oldLayers`) into a vector shaped for `newLayers`
  // (same input/output size, hidden layers equal or larger). Connections that
  // feed INTO a new neuron get `newIn()`; connections OUT of a new neuron and
  // new biases get 0, so the network computes exactly the same thing as before.
  function remapParams(oldLayers, newLayers, oldP, newIn) {
    const out = new Float32Array(paramCount(newLayers));
    let offOld = 0;
    let offNew = 0;
    for (let l = 0; l < newLayers.length - 1; l++) {
      const inO = oldLayers[l];
      const outO = oldLayers[l + 1];
      const inN = newLayers[l];
      const outN = newLayers[l + 1];
      for (let o = 0; o < outN; o++) {
        for (let i = 0; i < inN; i++) {
          let v = 0;
          if (o < outO && i < inO) v = oldP[offOld + o * inO + i];
          else if (o >= outO && i < inO && newIn) v = newIn(inN);
          out[offNew + o * inN + i] = v;
        }
      }
      offOld += inO * outO;
      offNew += inN * outN;
      for (let o = 0; o < outN; o++) out[offNew + o] = o < outO ? oldP[offOld + o] : 0;
      offOld += outO;
      offNew += outN;
    }
    return out;
  }

  function grownLayers(layers, add, cap) {
    return layers.map((n, i) => (i === 0 || i === layers.length - 1 ? n : Math.min(cap || 1e9, n + add)));
  }

  AISim.Brain = Brain;
  AISim.paramCount = paramCount;
  AISim.initParams = initParams;
  AISim.remapParams = remapParams;
  AISim.grownLayers = grownLayers;
})(typeof self !== 'undefined' ? self : globalThis);
