// SPARKGAP — DeepCW receive decoder, running in a Web Worker so the screen stays smooth on a Pi.
//
// 1. The receive audio arrives here resampled to 3200 Hz (deepcw.js taps it).
// 2. A running spectrogram (256-point FFT every 48 samples, 12.5 Hz bins) covers 300..1400 Hz.
// 3. Pitch detection: every half second it looks for tones that are being KEYED (loud some of
//    the time, quiet the rest), not steady carriers or noise. Each pitch is treated as one
//    station / speaker and gets a letter: A, B, C...
// 4. Each station gets its own copy of DeepCW's narrow-band neural decoder, fed with just the
//    three 12.5 Hz bins around its pitch, so stations on different pitches decode separately.
//
// The model (vendor/deepcw/model_narrow.onnx) and the windowing / CTC stitching below come from
// e04/deepcw-engine (examples/nodejs/decode_morse.mjs), Copyright (c) 2026 e04, MIT licence.
// ONNX Runtime Web (vendor/ort) is Copyright (c) Microsoft Corporation, MIT licence.
import * as ort from './vendor/ort/ort.wasm.bundle.min.mjs';

const RATE = 3200, FFT = 256, HOP = 48;
const BIN_HZ = RATE / FFT;                 // 12.5 Hz
const B0 = Math.round(300 / BIN_HZ);       // lowest bin we watch
const B1 = Math.round(1400 / BIN_HZ);      // highest
const NB = B1 - B0 + 1;
const RING = 1400;                         // frames of spectrogram kept (~21 s)
const MAX_STATIONS = 5;

// ---------- from deepcw-engine (MIT) ----------
const NOISE_LEVEL_MIN_RELATIVE_TO_PEAK = 1e-3;
const NOISE_LEVEL_MIN = 1e-5;
const MAX_SEGMENT_SECONDS = 12;
const STITCH_LEFT_CONTEXT_SECONDS = 4;
const STITCH_FREEZE_GUARD_SECONDS = 2;
const STITCH_LEFT_RAMP_SECONDS = 2;
const STITCH_RIGHT_RAMP_SECONDS = 1;
const STITCH_DILATION_FRAMES = 1;
const WORD_BOUNDARY_BLANK_HOPS = 134;
const MIN_VIEW_WEIGHT = 1e-3;
const UNCOVERED_LOG_PROB = -30;

function normalizeSpectrogram(spec, meta) {
  if (!spec.length) return spec;
  const q = meta.noise_level_quantile ?? 0.9;
  const sorted = Float32Array.from(spec).sort();
  const rayleigh = Math.sqrt(-2 * Math.log(1 - q));
  const noise = Math.max(sorted[Math.floor(q * (sorted.length - 1))] / rayleigh, sorted[sorted.length - 1] * NOISE_LEVEL_MIN_RELATIVE_TO_PEAK, NOISE_LEVEL_MIN);
  for (let i = 0; i < spec.length; i++) spec[i] = Math.log1p(spec[i] / noise);
  return spec;
}
function smoothstep(v) { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t); }
function getViewWeight(l, r) { return Math.max(MIN_VIEW_WEIGHT, smoothstep(l / STITCH_LEFT_RAMP_SECONDS) * smoothstep(r / STITCH_RIGHT_RAMP_SECONDS)); }
function logSoftmaxInPlace(v, o, n) {
  let max = -Infinity;
  for (let i = 0; i < n; i++) max = Math.max(max, v[o + i]);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.exp(v[o + i] - max);
  const ls = max + Math.log(sum);
  for (let i = 0; i < n; i++) v[o + i] -= ls;
}
function toDilatedLogProbs(logits, frames, C, blank) {
  const lp = Float32Array.from(logits.subarray(0, frames * C));
  for (let f = 0; f < frames; f++) logSoftmaxInPlace(lp, f * C, C);
  const out = new Float32Array(lp.length);
  for (let f = 0; f < frames; f++) {
    const o = f * C, a = Math.max(0, f - STITCH_DILATION_FRAMES), b = Math.min(frames - 1, f + STITCH_DILATION_FRAMES);
    for (let i = 0; i < C; i++) {
      let v = lp[o + i];
      if (i !== blank) for (let g = a; g <= b; g++) v = Math.max(v, lp[g * C + i]);
      out[o + i] = v;
    }
    logSoftmaxInPlace(out, o, C);
  }
  return out;
}
function decodeCtcGreedy(scores, frames, C, voc, ctx) {
  const { blankIndex, spaceIndex, chars, wordBoundaryFrames } = voc;
  const argmax = new Int32Array(frames);
  for (let f = 0; f < frames; f++) {
    const o = f * C;
    let best = 0;
    for (let i = 1; i < C; i++) if (scores[o + i] > scores[o + best]) best = i;
    argmax[f] = best;
  }
  const idx = argmax.slice();
  if (spaceIndex >= 0) {
    let prev = ctx.previousSymbol === 'char' ? -2 : ctx.previousSymbol === 'space' ? spaceIndex : -1;
    let f = 0;
    while (f < frames) {
      if (idx[f] !== blankIndex) { prev = idx[f]; f++; continue; }
      const start = f;
      while (f < frames && idx[f] === blankIndex) f++;
      const next = f < frames ? idx[f] : -1;
      const run = f - start + (start === 0 ? ctx.blankFrames : 0);
      if (run >= wordBoundaryFrames && prev !== -1 && prev !== spaceIndex && next >= 0 && next !== spaceIndex) idx.fill(spaceIndex, start, f);
    }
  }
  const spans = [];
  let prevI = -1, active = null;
  for (let f = 0; f < frames; f++) {
    const i = idx[f];
    if (i === blankIndex) { prevI = -1; active = null; continue; }
    if (i === prevI) { if (active) active.endFrame = f; continue; }
    prevI = i;
    const ch = chars[i];
    if (!ch) { active = null; continue; }
    active = { char: ch, startFrame: f, endFrame: f };
    spans.push(active);
  }
  return { spans, argmax };
}
function toLaneText(spans, prependSpace) {
  let text = '', lead = prependSpace, pend = false;
  for (const s of spans) {
    if (/\s/.test(s.char)) { if (!text.length) lead = true; else pend = true; continue; }
    if (pend) { text += ' '; pend = false; }
    text += s.char;
  }
  return { text, prependSpace: lead };
}
class PosteriorStitcher {
  constructor(meta, startFrame) {
    const stride = meta.output_time_stride ?? 1;
    this.hopLength = meta.hop_length * stride;
    this.framesPerSecond = meta.sample_rate / this.hopLength;
    this.maxSegmentSamples = Math.round(MAX_SEGMENT_SECONDS * meta.sample_rate);
    this.leftContextFrames = Math.round((STITCH_LEFT_CONTEXT_SECONDS * meta.sample_rate) / this.hopLength);
    this.freezeGuardFrames = Math.round((STITCH_FREEZE_GUARD_SECONDS * meta.sample_rate) / this.hopLength);
    this.vocabulary = { chars: meta.chars, blankIndex: meta.blank_index, spaceIndex: meta.chars.indexOf(' '), wordBoundaryFrames: Math.ceil(WORD_BOUNDARY_BLANK_HOPS / stride) };
    this.classCount = meta.num_classes;
    // SPARKGAP: a station can start mid-stream, so the stitcher starts at that frame, not 0
    this.rowBase = this.coveredEnd = this.frozenEnd = this.committedEnd = startFrame;
    this.sums = new Float32Array(0);
    this.weights = new Float32Array(0);
    this.context = { previousSymbol: 'none', blankFrames: 0 };
    this.hasCommittedText = false;
    this.firstFrame = startFrame;
  }
  get contextStartFrame() { return Math.max(this.firstFrame, this.frozenEnd - this.leftContextFrames); }
  getWindowStartFrame(endSample) { return Math.max(this.contextStartFrame, Math.ceil((endSample - this.maxSegmentSamples) / this.hopLength)); }
  addWindow(startFrame, logits, frameCount, isFinal) {
    if (frameCount <= 0) { if (isFinal) this.frozenEnd = this.coveredEnd; return; }
    const C = this.classCount, endFrame = startFrame + frameCount;
    this.ensureRows(endFrame);
    const lp = toDilatedLogProbs(logits, frameCount, C, this.vocabulary.blankIndex);
    for (let f = Math.max(0, this.frozenEnd - startFrame); f < frameCount; f++) {
      const w = getViewWeight(startFrame === this.firstFrame ? Infinity : f / this.framesPerSecond, isFinal ? Infinity : (frameCount - 1 - f) / this.framesPerSecond);
      const row = startFrame + f - this.rowBase;
      for (let i = 0; i < C; i++) this.sums[row * C + i] += w * lp[f * C + i];
      this.weights[row] += w;
    }
    this.coveredEnd = Math.max(this.coveredEnd, endFrame);
    this.frozenEnd = isFinal ? this.coveredEnd : Math.max(this.frozenEnd, endFrame - this.freezeGuardFrames);
  }
  take(final = false) {
    const startFrame = this.committedEnd, frameCount = this.coveredEnd - startFrame;
    if (frameCount <= 0) return { committed: null, pending: toLaneText([], false) };
    const startsWord = !this.hasCommittedText || this.context.previousSymbol === 'space';
    const { spans: rel, argmax } = decodeCtcGreedy(this.readScores(startFrame, this.coveredEnd), frameCount, this.classCount, this.vocabulary, this.context);
    const spans = rel.map((s) => ({ ...s, startFrame: s.startFrame + startFrame, endFrame: s.endFrame + startFrame }));
    const limit = final ? Infinity : this.frozenEnd;
    let n = 0;
    for (let i = 0; i < spans.length; i++) {
      if (spans[i].endFrame + 1 >= limit) break;
      if (!/\s/.test(spans[i].char)) n = i + 1;
    }
    let committed = null;
    if (n > 0) {
      const cs = spans.slice(0, n);
      committed = toLaneText(cs, startsWord);
      this.hasCommittedText = true;
      this.committedEnd = cs[n - 1].endFrame + 1;
      this.context = { previousSymbol: 'char', blankFrames: 0 };
    }
    const remaining = spans.slice(n);
    const nextChar = remaining.find((s) => !/\s/.test(s.char));
    const releaseEnd = Math.min(final ? this.coveredEnd : this.frozenEnd, nextChar?.startFrame ?? Infinity) - 1;
    let { previousSymbol, blankFrames } = this.context;
    for (let f = this.committedEnd; f < releaseEnd; f++) {
      if (argmax[f - startFrame] === this.vocabulary.spaceIndex) { previousSymbol = 'space'; blankFrames = 0; } else blankFrames++;
    }
    if (releaseEnd > this.committedEnd) { this.context = { previousSymbol, blankFrames }; this.committedEnd = releaseEnd; }
    this.dropRowsBefore(this.committedEnd);
    const pending = toLaneText(remaining.filter((s) => s.endFrame >= this.committedEnd), !this.hasCommittedText || this.context.previousSymbol === 'space');
    return { committed, pending };
  }
  ensureRows(endFrame) {
    const rows = endFrame - this.rowBase;
    if (rows <= this.weights.length) return;
    const cap = Math.max(rows, this.weights.length * 2, 256);
    const sums = new Float32Array(cap * this.classCount); sums.set(this.sums);
    const weights = new Float32Array(cap); weights.set(this.weights);
    this.sums = sums; this.weights = weights;
  }
  dropRowsBefore(frame) {
    const n = Math.min(frame - this.rowBase, this.weights.length);
    if (n <= 0) return;
    this.sums.copyWithin(0, n * this.classCount);
    this.sums.fill(0, this.sums.length - n * this.classCount);
    this.weights.copyWithin(0, n);
    this.weights.fill(0, this.weights.length - n);
    this.rowBase += n;
  }
  readScores(a, b) {
    const C = this.classCount, out = new Float32Array((b - a) * C);
    for (let f = a; f < b; f++) {
      const row = f - this.rowBase, o = (f - a) * C, w = this.weights[row];
      if (!(w > 0)) { out.fill(UNCOVERED_LOG_PROB, o, o + C); out[o + this.vocabulary.blankIndex] = 0; continue; }
      for (let i = 0; i < C; i++) out[o + i] = this.sums[row * C + i] / w;
    }
    return out;
  }
}
// ---------- end of deepcw-engine code ----------

// ---------- running spectrogram ----------
const HANN = new Float32Array(FFT).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
const COS = new Float32Array(FFT / 2).map((_, i) => Math.cos((2 * Math.PI * i) / FFT));
const SIN = new Float32Array(FFT / 2).map((_, i) => -Math.sin((2 * Math.PI * i) / FFT));
const REV = new Uint16Array(FFT).map((_, i) => { let r = 0; for (let b = 0, x = i; b < 8; b++, x >>= 1) r = (r << 1) | (x & 1); return r; });
const re = new Float32Array(FFT), im = new Float32Array(FFT);
function fftMag(frame, out, o) { // radix-2 FFT, magnitudes of bins B0..B1 into out[o..]
  for (let i = 0; i < FFT; i++) { re[REV[i]] = frame[i] * HANN[i]; im[REV[i]] = 0; }
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1, step = FFT / size;
    for (let s = 0; s < FFT; s += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], sn = SIN[k * step], a = s + k, b = a + half;
        const tr = re[b] * c - im[b] * sn, ti = re[b] * sn + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  for (let b = 0; b < NB; b++) out[o + b] = Math.hypot(re[B0 + b], im[B0 + b]);
}

const AUD = 1 << 15; // audio ring (~10 s)
const audioRing = new Float32Array(AUD);
let nSamples = 0;          // total samples received
const spec = new Float32Array(RING * NB);
let nFrames = 0;           // total spectrogram frames; frame g is centred on sample g*HOP
const frameBuf = new Float32Array(FFT);
function addAudio(data) {
  for (let i = 0; i < data.length; i++) audioRing[(nSamples + i) & (AUD - 1)] = data[i];
  nSamples += data.length;
  while (nFrames * HOP + FFT / 2 <= nSamples) {
    const c = nFrames * HOP;
    for (let i = 0; i < FFT; i++) { const s = c - FFT / 2 + i; frameBuf[i] = s >= 0 ? audioRing[s & (AUD - 1)] : 0; }
    fftMag(frameBuf, spec, (nFrames % RING) * NB);
    nFrames++;
  }
}
const mag = (g, b) => spec[(g % RING) * NB + b];

// ---------- pitch detection: which tones are being keyed ----------
const DETECT_FRAMES = Math.round(3 * RATE / HOP); // last 3 s
function detectPitches() {
  if (nFrames < DETECT_FRAMES) return [];
  const g0 = nFrames - DETECT_FRAMES;
  const hi = new Float32Array(NB), lo = new Float32Array(NB), mid = new Float32Array(NB);
  const v = new Float32Array(DETECT_FRAMES);
  for (let b = 0; b < NB; b++) {
    for (let k = 0; k < DETECT_FRAMES; k++) v[k] = 20 * Math.log10(mag(g0 + k, b) + 1e-7);
    v.sort();
    hi[b] = v[Math.floor(0.92 * (DETECT_FRAMES - 1))];
    lo[b] = v[Math.floor(0.3 * (DETECT_FRAMES - 1))];
    mid[b] = v[Math.floor(0.5 * (DETECT_FRAMES - 1))];
  }
  const floor = Float32Array.from(mid).sort()[NB >> 1]; // band noise floor
  const out = [];
  for (let b = 1; b < NB - 1; b++) {
    const contrast = hi[b] - lo[b], above = hi[b] - floor;
    if (contrast < 9 || above < 12) continue;
    let peak = true;
    for (let d = -3; d <= 3 && peak; d++) if (d && b + d >= 0 && b + d < NB && hi[b + d] > hi[b]) peak = false;
    if (!peak) continue;
    const y0 = hi[b - 1], y1 = hi[b], y2 = hi[b + 1], den = y0 - 2 * y1 + y2;
    const off = den ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den)) : 0;
    out.push({ bin: B0 + b, hz: (B0 + b + off) * BIN_HZ, strength: above });
  }
  return out.sort((a, b) => b.strength - a.strength).slice(0, MAX_STATIONS);
}

// ---------- stations ----------
let meta = null, session = null;
const stations = [];
const known = []; // stations that went quiet: same pitch again within 10 minutes = same letter
let nextLetter = 0;
function letterFor(bin, now) {
  for (let i = known.length - 1; i >= 0; i--) if (now - known[i].last > 600000) known.splice(i, 1);
  const k = known.find((s) => Math.abs(s.bin - bin) <= 2 && !stations.some((t) => t.id === s.id));
  if (k) { known.splice(known.indexOf(k), 1); return k.id; }
  for (let n = 0; n < 26; n++) {
    const id = LETTERS[nextLetter++ % 26];
    if (!stations.some((t) => t.id === id) && !known.some((t) => t.id === id)) return id;
  }
  return LETTERS[nextLetter++ % 26];
}
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function outFrameNow() { return Math.floor((nFrames - 1) / (meta.output_time_stride || 1)); }
function updateStations(found, nowMs) {
  for (const f of found) {
    let st = stations.find((s) => Math.abs(s.bin - f.bin) <= 2);
    if (!st) {
      if (stations.length >= MAX_STATIONS) continue;
      const startOut = Math.max(0, outFrameNow() - Math.round(4 * RATE / (HOP * (meta.output_time_stride || 1))));
      st = { id: letterFor(f.bin, nowMs), bin: f.bin, hz: Math.round(f.hz / 10) * 10, stitch: new PosteriorStitcher(meta, startOut), seen: nowMs, heard: 0, born: nowMs };
      stations.push(st);
    }
    st.bin = f.bin;
    st.seen = nowMs;
  }
  // two stations drifted onto the same pitch: keep the older one
  for (let i = stations.length - 1; i >= 0; i--) {
    if (stations.some((o, j) => j < i && Math.abs(o.bin - stations[i].bin) <= 1)) stations.splice(i, 1);
  }
  // gone quiet: drop it once its text has had time to come through
  for (let i = stations.length - 1; i >= 0; i--) {
    const s = stations[i];
    if (nowMs - s.seen > (s.heard ? 25000 : 8000)) { known.push({ id: s.id, bin: s.bin, last: nowMs }); stations.splice(i, 1); }
  }
  postMessage({ t: 'stations', list: stations.map((s) => ({ id: s.id, hz: s.hz, bin: s.bin, active: nowMs - s.seen < 2000 })) });
}

async function decodeStation(st) {
  const stride = meta.output_time_stride || 1;
  const lastIn = nFrames - 1;                    // newest complete spectrogram frame
  const endSample = lastIn * HOP;
  const startOut = st.stitch.getWindowStartFrame(endSample);
  const startIn = startOut * stride;
  if (startIn < nFrames - RING + 1) return;      // fell too far behind (shouldn't happen)
  const T = 1 + Math.floor((endSample - startIn * HOP) / HOP);
  if (T < 64) return;
  const c = st.bin - B0, data = new Float32Array(T * 3);
  for (let k = 0; k < T; k++) for (let j = 0; j < 3; j++) data[k * 3 + j] = mag(startIn + k, Math.max(0, Math.min(NB - 1, c - 1 + j)));
  normalizeSpectrogram(data, meta);
  const res = await session.run({ [meta.onnx_input_name]: new ort.Tensor('float32', data, [1, 1, T, 3]) });
  const lp = res[meta.onnx_output_name];
  st.stitch.addWindow(startOut, lp.data, lp.dims[1], false);
  const { committed } = st.stitch.take(false);
  if (committed && committed.text) {
    st.heard = Date.now();
    postMessage({ t: 'text', id: st.id, hz: st.hz, text: committed.text, space: committed.prependSpace });
  }
}

let busy = false, lastDetect = 0, lastDecode = 0;
async function tick() {
  if (busy || !session) return;
  busy = true;
  try {
    const now = Date.now();
    if (now - lastDetect >= 500) { lastDetect = now; updateStations(detectPitches(), now); }
    if (now - lastDecode >= 1000) {
      lastDecode = now;
      const t0 = performance.now();
      for (const st of stations.slice()) await decodeStation(st);
      const ms = performance.now() - t0;
      if (ms > 900) postMessage({ t: 'slow', ms: Math.round(ms) });
    }
  } catch (e) {
    postMessage({ t: 'error', msg: String((e && e.message) || e) });
  }
  busy = false;
}

function reset() {
  stations.length = 0;
  known.length = 0;
  nSamples = 0; nFrames = 0;
  audioRing.fill(0);
  postMessage({ t: 'stations', list: [] });
}

onmessage = async (e) => {
  const m = e.data;
  if (m.t === 'pcm') {
    if (m.muted) m.data.fill(0); // half duplex: don't decode our own sending
    addAudio(m.data);
    tick();
  } else if (m.t === 'reset') reset();
  else if (m.t === 'init') {
    try {
      ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
      ort.env.wasm.numThreads = 1;
      meta = await (await fetch(new URL('./vendor/deepcw/model_narrow.onnx.json', import.meta.url))).json();
      if (meta.sample_rate !== RATE || meta.fft_length !== FFT || meta.hop_length !== HOP || meta.spectrogram_frequency_bins !== 3) throw new Error('model settings changed');
      session = await ort.InferenceSession.create(new URL('./vendor/deepcw/model_narrow.onnx', import.meta.url).href, { executionProviders: ['wasm'] });
      postMessage({ t: 'ready' });
    } catch (err) {
      postMessage({ t: 'error', msg: String((err && err.message) || err), fatal: true });
    }
  }
};
