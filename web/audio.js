// SPARKGAP — audio: sidetone/TX oscillator, CW detector worklet, receiver,
// and the virtual band used by the emulator.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  // Runs on the audio thread. Mixes the input down to baseband at the tone
  // frequency (I/Q), low-pass filters it, and reports the tone's envelope
  // every 2 ms.
  const WORKLET_SRC = `
class CwDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.f = 650; this.ph = 0;
    this.i1 = 0; this.q1 = 0; this.i2 = 0; this.q2 = 0; this.i3 = 0; this.q3 = 0; this.i4 = 0; this.q4 = 0;
    this.acc = 0; this.rms = 0; this.n = 0;
    this.blk = Math.max(16, Math.round(sampleRate * 0.002));
    this.out = []; this.rout = [];
    // reference detectors spread across the band, away from the tone: their
    // median is the band's background level right now (follows AGC and
    // static instantly, never fooled by the station itself)
    this.refs = [];
    this.setBw(60);
    this.placeRefs();
    this.port.onmessage = (e) => {
      if (e.data.f) { this.f = e.data.f; this.placeRefs(); }
      if (e.data.bw) this.setBw(e.data.bw);
    };
  }
  // 4 cascaded poles: same width as before but much better at shutting out
  // a station a few hundred Hz away
  setBw(bw) { this.a = 1 - Math.exp(-2 * Math.PI * bw * 1.47 / sampleRate); }
  placeRefs() {
    const old = this.refs;
    this.refs = [];
    for (let f = 340; f <= 1420; f += 135) {
      if (Math.abs(f - this.f) < 110) continue;
      const w = 2 * Math.PI * f / sampleRate;
      const o = old.find((r) => r.f === f);
      this.refs.push(o || { f, c: 1, s: 0, cw: Math.cos(w), sw: Math.sin(w), i1: 0, q1: 0, i2: 0, q2: 0, acc: 0 });
    }
    this.rv = new Float64Array(this.refs.length);
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    const w = 2 * Math.PI * this.f / sampleRate, a = this.a, refs = this.refs, R = refs.length;
    for (let k = 0; k < ch.length; k++) {
      const x = ch[k];
      const c = Math.cos(this.ph), s = Math.sin(this.ph);
      this.ph += w; if (this.ph > 6.283185307179586) this.ph -= 6.283185307179586;
      this.i1 += a * (x * c - this.i1); this.q1 += a * (x * s - this.q1);
      this.i2 += a * (this.i1 - this.i2); this.q2 += a * (this.q1 - this.q2);
      this.i3 += a * (this.i2 - this.i3); this.q3 += a * (this.q2 - this.q3);
      this.i4 += a * (this.i3 - this.i4); this.q4 += a * (this.q3 - this.q4);
      this.acc += this.i4 * this.i4 + this.q4 * this.q4;
      for (let j = 0; j < R; j++) {
        const r = refs[j];
        const nc = r.c * r.cw - r.s * r.sw; r.s = r.s * r.cw + r.c * r.sw; r.c = nc;
        r.i1 += a * (x * r.c - r.i1); r.q1 += a * (x * r.s - r.q1);
        r.i2 += a * (r.i1 - r.i2); r.q2 += a * (r.q1 - r.q2);
        r.acc += r.i2 * r.i2 + r.q2 * r.q2;
      }
      this.rms += x * x;
      if (++this.n >= this.blk) {
        this.out.push(Math.sqrt(this.acc / this.n) * 2);
        this.acc = 0;
        for (let j = 0; j < R; j++) {
          const r = refs[j];
          this.rv[j] = Math.sqrt(r.acc / this.n) * 2; r.acc = 0;
          const g = Math.hypot(r.c, r.s); r.c /= g; r.s /= g; // keep the phasor on the unit circle
        }
        const sorted = Array.from(this.rv).sort((p, q) => p - q);
        this.rout.push(R ? sorted[R >> 1] : 0);
        if (this.out.length >= 8) {
          this.port.postMessage({ m: this.out, r: this.rout, t: currentTime + (k + 1) / sampleRate, dt: this.blk / sampleRate, rms: Math.sqrt(this.rms / (this.n * 8)) });
          this.out = []; this.rout = []; this.rms = 0;
        }
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('cw-detector', CwDetector);

// Plays PCM chunks that arrive over the network (web SDR), resampled to the
// audio clock. It keeps about 0.7 s buffered, speeding up or slowing down a
// hair to stay there, so network hiccups do not punch holes in the morse.
// If it does run dry it waits for a full buffer again, and counts it.
class PcmFeed extends AudioWorkletProcessor {
  constructor() {
    super();
    this.L = sampleRate * 6; this.buf = new Float32Array(this.L);
    this.w = 0; this.r = 0; this.n = 0; this.pos = 0;
    this.rate = 12000; this.playing = false; this.under = 0; this.last = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.rate) this.rate = d.rate;
      if (d.reset) { this.n = 0; this.r = this.w; this.playing = false; this.under = 0; }
      if (d.pcm) {
        const a = d.pcm;
        for (let i = 0; i < a.length; i++) { this.buf[this.w] = a[i]; this.w = (this.w + 1) % this.L; }
        this.n += a.length;
        if (this.n > this.rate * 3) { const drop = Math.floor(this.n - this.rate * 0.7); this.r = (this.r + drop) % this.L; this.n -= drop; }
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    const target = this.rate * 0.7;
    if (currentTime - this.last > 1) { this.last = currentTime; this.port.postMessage({ buffered: this.n / this.rate, under: this.under }); }
    if (!this.playing) {
      out.fill(0);
      if (this.n >= target) this.playing = true;
      return true;
    }
    const step = (this.rate / sampleRate) * (1 + Math.max(-0.01, Math.min(0.01, (this.n - target) / target * 0.01)));
    for (let k = 0; k < out.length; k++) {
      if (this.n < 2) { out[k] = 0; if (this.playing) this.under++; this.playing = false; continue; }
      const a = this.buf[this.r], b = this.buf[(this.r + 1) % this.L];
      out[k] = a + (b - a) * this.pos;
      this.pos += step;
      while (this.pos >= 1) { this.pos -= 1; this.r = (this.r + 1) % this.L; this.n--; }
    }
    return true;
  }
}
registerProcessor('pcm-feed', PcmFeed);
`;

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.onBlocks = null;
      this.stream = null;
      this.src = null;
      this.inputLabel = '';
      this.err = '';
    }

    async init() {
      const ctx = (this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }));
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* needs a click */ } }
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);

      this.master = ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(ctx.destination);

      this.txOsc = ctx.createOscillator();
      this.txOsc.type = 'sine';
      this.txOsc.frequency.value = 650;
      this.txGain = ctx.createGain();
      this.txGain.gain.value = 0;
      this.txOsc.connect(this.txGain).connect(this.master);
      this.txOsc.start();

      this.uiGain = ctx.createGain();
      this.uiGain.gain.value = 0.12;
      this.uiGain.connect(this.master);

      this.rxIn = ctx.createGain();
      this.det = new AudioWorkletNode(ctx, 'cw-detector', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const sink = ctx.createGain();
      sink.gain.value = 0;
      this.rxIn.connect(this.det).connect(sink).connect(ctx.destination);
      this.det.port.onmessage = (e) => this.onBlocks && this.onBlocks(e.data);

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 4096;
      this.analyser.smoothingTimeConstant = 0.15;
      this.analyser.minDecibels = -110;
      this.analyser.maxDecibels = -20;
      this.rxIn.connect(this.analyser);
      this.spec = new Float32Array(this.analyser.frequencyBinCount);

      this.monGain = ctx.createGain();
      this.monGain.gain.value = 0;
      this.rxIn.connect(this.monGain).connect(this.master);
    }

    get running() { return this.ctx && this.ctx.state === 'running'; }
    resume() { if (this.ctx && this.ctx.state !== 'running') return this.ctx.resume().catch(() => {}); }
    nowMs() { return this.ctx ? this.ctx.currentTime * 1000 : 0; }
    perfToCtx(tPerf) { return this.ctx.currentTime + (tPerf - performance.now()) / 1000; }

    setVolume(v) { if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
    setTone(f) { if (this.ctx) this.txOsc.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.01); }
    setMonitor(on) { if (this.ctx) this.monGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.05); }
    setDetector(f, bw) { if (this.det) this.det.port.postMessage({ f, bw }); }

    key(on, tPerf) {
      if (!this.ctx) return;
      const t = Math.max(this.ctx.currentTime, this.perfToCtx(tPerf));
      this.txGain.gain.setTargetAtTime(on ? 1 : 0, t, 0.0016);
    }
    abortKey() {
      if (!this.ctx) return;
      const g = this.txGain.gain;
      g.cancelScheduledValues(this.ctx.currentTime);
      g.setTargetAtTime(0, this.ctx.currentTime, 0.002);
    }

    blip(freq = 1800, dur = 0.012) {
      if (!this.running) return;
      const t = this.ctx.currentTime;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'square';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(1, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g).connect(this.uiGain);
      o.start(t); o.stop(t + dur + 0.02);
    }

    _detachInput() {
      if (this.src) { try { this.src.disconnect(this.rxIn); } catch (e) {} this.src = null; }
      if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    }

    async useMic(deviceId) {
      this._detachInput();
      this.err = '';
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1,
          },
        });
        this.src = this.ctx.createMediaStreamSource(this.stream);
        this.src.connect(this.rxIn);
        const tr = this.stream.getAudioTracks()[0];
        this.inputLabel = tr ? tr.label : '';
        return true;
      } catch (e) {
        this.err = 'MIC: ' + (e.name || e.message || e);
        this.inputLabel = '';
        return false;
      }
    }

    useNode(node, label) {
      this._detachInput();
      this.err = '';
      this.src = node;
      node.connect(this.rxIn);
      this.inputLabel = label || 'VIRTUAL BAND';
    }

    async setOutput(deviceId) {
      if (!this.ctx || !this.ctx.setSinkId) return false;
      try { await this.ctx.setSinkId(deviceId || ''); return true; } catch (e) { this.err = 'OUT: ' + (e.name || e); return false; }
    }

    async devices() {
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        return {
          in: list.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications'),
          out: list.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications'),
        };
      } catch (e) { return { in: [], out: [] }; }
    }

    spectrum() {
      this.analyser.getFloatFrequencyData(this.spec);
      return this.spec;
    }
    get binHz() { return this.ctx.sampleRate / this.analyser.fftSize; }
  }

  // ------------------------------------------------------------------
  // Receiver: envelope -> marks/spaces -> characters.
  const SQUELCH = { NORMAL: 3.5, SENSITIVE: 2.7, STRICT: 5 };

  // Keeps the last few seconds of envelope levels (in 0.5 dB steps) so the
  // noise floor and the signal peak can be read off as percentiles. Morse
  // always has gaps between its beeps, so the quiet end of the window is
  // the true noise even while a station is fading in and out.
  class LevelWindow {
    constructor(len) {
      this.len = len; this.ring = new Uint16Array(len); this.hist = new Uint32Array(400);
      this.pos = 0; this.n = 0;
    }
    clear() { this.hist.fill(0); this.pos = 0; this.n = 0; }
    push(v) {
      const b = Math.max(0, Math.min(399, Math.round((20 * Math.log10(v + 1e-12) + 180) * 2)));
      if (this.n === this.len) this.hist[this.ring[this.pos]]--; else this.n++;
      this.ring[this.pos] = b; this.hist[b]++;
      this.pos = (this.pos + 1) % this.len;
    }
    pct(p) { // linear level at percentile p (0..1)
      let want = p * this.n, acc = 0;
      for (let b = 0; b < 400; b++) { acc += this.hist[b]; if (acc >= want) return Math.pow(10, (b / 2 - 180) / 20); }
      return 1e-9;
    }
  }

  class Receiver {
    constructor(onChar, onSym) {
      this.dec = new SG.Morse.TimingDecoder(18, onChar, onSym);
      this.noise = 1e-4;
      this.sig = 1e-4;
      this.state = false;
      this.pend = 0;
      this.sq = SQUELCH.NORMAL;
      this.env = new Float32Array(400); // scope history (normalised)
      this.envPos = 0;
      this.thrN = 0;
      this.edges = []; // {t, on} in audio-clock ms
      this.snrDb = 0;
      this.level = 0;
      this.win = new LevelWindow(1500); // 3 s of 2 ms blocks
      this.ref = 0;
      this.direct = false; // CHATROOM: exact beep timings come from the network, not the audio
      this.queue = [];
    }
    // direct mode: a beep edge at audio-clock time t (ms), applied when the audio gets there
    feed(on, t) { this.queue.push({ on, t }); }
    _direct(tEnd, muted) {
      this.queue.sort((a, b) => a.t - b.t);
      while (this.queue.length && this.queue[0].t <= tEnd) {
        const e = this.queue.shift();
        const on = e.on && !muted; // half duplex, like the radio: ignore others while you send
        if (on === this.state) continue;
        // a new over after a pause: measure its speed from the beeps already waiting
        if (on && (!this.dec.started || e.t - (this.lastFeedT || -1e9) > 2000)) {
          const marks = [];
          let t0 = e.t;
          for (const q of this.queue) { if (q.on) t0 = q.t; else if (t0 != null) { marks.push(q.t - t0); t0 = null; } }
          this.dec.prime(marks);
        }
        this.lastFeedT = e.t;
        this.state = on;
        this.dec.edge(on, e.t);
        this.edges.push({ t: e.t, on });
        if (this.edges.length > (SG.keepEdges || 400)) this.edges.splice(0, 100);
      }
    }
    setSquelch(name) { this.sq = SQUELCH[name] || SQUELCH.NORMAL; }

    process(data, mutedFn) {
      const m = data.m, dt = data.dt * 1000, tEnd = data.t * 1000;
      if (!this.primed) { this.win.clear(); this.ref = 0; this.primed = true; }
      const muted = mutedFn();
      if (this.direct) this._direct(tEnd, muted);
      // our own transmission is not band noise: leave it out of the window
      if (!muted) for (let i = 0; i < m.length; i++) this.win.push(m[i]);
      if (this.win.n < 25) {
        this.snrDb = 0; this.level = data.rms; this.dec.tick(tEnd);
        return;
      }
      // 20th percentile of a noise envelope sits ~5.5 dB under its mean
      const own = this.win.pct(0.2) * 1.9;
      const peak = this.win.pct(0.97);
      // ignore blips shorter than a fraction of a dot (noise, static crashes)
      const need = Math.max(2, Math.min(4, Math.round((this.dec.dit * 0.1) / dt)));
      for (let i = 0; i < m.length; i++) {
        const t = tEnd - (m.length - 1 - i) * dt;
        const v = m[i];
        // the band background next to the tone (median of the reference detectors)
        if (data.r) this.ref += ((data.r[i] || 0) - this.ref) * (data.r[i] > this.ref ? 0.08 : 0.03);
        this.noise = Math.max(1e-7, own, this.ref || 0);
        if (this.state) this.sig += (v - this.sig) * 0.06;
        else this.sig += (Math.max(this.noise, peak) - this.sig) * 0.004; // follows fading signals
        if (this.sig < this.noise) this.sig = this.noise;

        // a station is there only if the recent peaks clear the squelch;
        // then slice halfway (in dB) between the noise and the signal
        const open = Math.max(peak, this.sig) > this.noise * this.sq;
        const ratio = this.sig / this.noise;
        const on = this.noise * Math.max(1.8, Math.pow(ratio, 0.5));
        const off = this.noise * Math.max(1.5, Math.pow(ratio, 0.4));
        let raw = this.state ? v > off : v > on;
        if (muted || (!open && !this.state)) raw = false;
        if (this.direct) { /* edges come from feed() */ } else if (raw !== this.state) {
          if (++this.pend >= need) {
            this.state = raw;
            const te = t - dt * this.pend;
            this.pend = 0;
            if (raw && this.sig < v) this.sig = v;
            this.dec.edge(raw, te);
            this.edges.push({ t: te, on: raw });
            if (this.edges.length > (SG.keepEdges || 400)) this.edges.splice(0, 100);
          }
        } else this.pend = 0;

        const db = 20 * Math.log10(v / this.noise + 1e-9);
        this.env[this.envPos] = Math.max(0, Math.min(1, db / 36));
        this.envPos = (this.envPos + 1) % this.env.length;
        this.thrN = Math.max(0, Math.min(1, (20 * Math.log10(on / this.noise)) / 36));
      }
      this.snrDb = Math.max(0, 20 * Math.log10(this.sig / this.noise));
      this.level = data.rms;
      this.dec.tick(tEnd);
    }
    // moved to a different station: forget the old one's levels and letters
    retune() {
      this.primed = false;
      if (this.direct) return; // chatroom: the timings don't depend on the audio
      this.state = false; this.pend = 0;
      this.dec.sym = ''; this.dec.onSym(''); this.dec.started = false; this.dec.held = null;
    }
    get wpm() { return this.dec.wpm; }
    reset(wpm) { this.dec.reset(wpm); this.state = false; }
  }

  // ------------------------------------------------------------------
  // VirtualBand: a fake radio band for the emulator. Noise + keyed stations.
  class VirtualBand {
    constructor(audio) {
      const ctx = (this.ctx = audio.ctx);
      this.audio = audio;
      this.out = ctx.createGain();
      // band noise
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseSrc = ctx.createBufferSource();
      this.noiseSrc.buffer = buf;
      this.noiseSrc.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 750; bp.Q.value = 0.55;
      this.noiseGain = ctx.createGain();
      this.noiseGain.gain.value = 0.05;
      this.noiseSrc.connect(bp).connect(this.noiseGain).connect(this.out);
      this.noiseSrc.start();
      // you hear the band through the master volume
      this.hear = ctx.createGain();
      this.hear.gain.value = 0.9;
      this.out.connect(this.hear).connect(audio.master);
      this.stations = new Map();
      this.qsb = true;
      this.level = 0.35;
    }
    setNoise(v) { this.noiseGain.gain.setTargetAtTime(v * 0.16, this.ctx.currentTime, 0.05); }
    setLevel(v) {
      this.level = v;
      for (const st of this.stations.values()) st.amp.gain.setTargetAtTime(v * st.rel, this.ctx.currentTime, 0.05);
    }
    setQsb(on) {
      this.qsb = on;
      for (const st of this.stations.values()) st.depth.gain.setTargetAtTime(on ? 0.3 : 0, this.ctx.currentTime, 0.2);
    }
    station(id, freq, rel = 1) {
      let st = this.stations.get(id);
      if (st) {
        if (freq && Math.abs(st.osc.frequency.value - freq) > 0.5) st.osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
        return st;
      }
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.frequency.value = freq || 700;
      const key = ctx.createGain(); key.gain.value = 0;
      const fade = ctx.createGain(); fade.gain.value = 0.65;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07 + Math.random() * 0.15;
      const depth = ctx.createGain(); depth.gain.value = this.qsb ? 0.3 : 0;
      lfo.connect(depth).connect(fade.gain);
      const amp = ctx.createGain(); amp.gain.value = this.level * rel;
      osc.connect(key).connect(fade).connect(amp).connect(this.out);
      osc.start(); lfo.start();
      st = { osc, key, fade, depth, amp, rel, lastOn: 0 };
      this.stations.set(id, st);
      return st;
    }
    key(id, on, tPerf) {
      const st = this.stations.get(id);
      if (!st) return;
      const t = Math.max(this.ctx.currentTime, this.audio.perfToCtx(tPerf));
      st.key.gain.setTargetAtTime(on ? 1 : 0, t, 0.0025);
      if (on) st.lastOn = tPerf;
    }
    disconnect() { try { this.out.disconnect(); } catch (e) {} }
  }

  // ------------------------------------------------------------------
  // Tracker: finds the morse station to listen to on the waterfall and stays
  // with it. A station only counts if it is keyed on and off (not a steady
  // carrier) and narrow (not a wide digital-mode signal). Once locked, it
  // keeps listening there until that station has been quiet for a while.
  class Tracker {
    constructor() { this.reset(); }
    reset() { this.hist = []; this.lastActive = -1e9; this.lockF = 0; }
    update(spec, bin, now, curF) {
      const lo = Math.floor(300 / bin), hi = Math.ceil(1400 / bin), N = hi - lo + 1;
      const row = new Float32Array(N);
      const vals = [];
      for (let i = 0; i < N; i++) { const v = spec[lo + i]; row[i] = isFinite(v) ? v : -200; vals.push(row[i]); }
      vals.sort((p, q) => p - q);
      const med = vals[N >> 1];
      for (let i = 0; i < N; i++) row[i] -= med;
      this.hist.push(row);
      if (this.hist.length > 30) this.hist.shift(); // ~3 s at 10 frames/s
      const H = this.hist.length;
      if (H < 6) return 0;
      // per bin: typical loud (75th percentile) and quiet (25th) moments of
      // the last few seconds. A keyed station swings between the two by a lot;
      // plain noise, even a loud hump of it, only by a few dB.
      const top = new Float32Array(N), bot = new Float32Array(N), col = new Float32Array(H);
      for (let i = 0; i < N; i++) {
        for (let k = 0; k < H; k++) col[k] = this.hist[k][i];
        col.sort();
        top[i] = col[Math.floor(H * 0.75)];
        bot[i] = col[Math.floor(H * 0.25)];
      }
      const near = Math.max(1, Math.round(60 / bin));
      const good = (i) => {
        if (top[i] - bot[i] < 10) return false; // not keyed on and off (noise, or a steady carrier)
        const l = top[Math.max(0, i - near)], r = top[Math.min(N - 1, i + near)];
        return Math.max(l, r) < top[i] - 6; // narrow, like morse
      };
      const freqOf = (i) => {
        const a = top[i - 1] ?? top[i], b = top[i], c = top[i + 1] ?? top[i];
        const den = a - 2 * b + c, p = den ? (0.5 * (a - c)) / den : 0;
        return (lo + i + Math.max(-0.5, Math.min(0.5, p))) * bin;
      };
      // still hearing the station we are on? stay with it, following drift
      if (curF) {
        const ci = Math.round(curF / bin) - lo, w = Math.max(1, Math.round(25 / bin));
        let bi = -1;
        for (let i = Math.max(1, ci - w); i <= Math.min(N - 2, ci + w); i++) if (bi < 0 || top[i] > top[bi]) bi = i;
        if (bi >= 0 && row[bi] - bot[bi] > 10) this.lastActive = now;
        if (now - this.lastActive < 4000) return bi >= 0 && good(bi) ? freqOf(bi) : 0;
      }
      // otherwise pick the strongest keyed, narrow signal
      let best = -1;
      for (let i = 1; i < N - 1; i++) if (good(i) && top[i] >= top[i - 1] && top[i] >= top[i + 1] && (best < 0 || top[i] > top[best])) best = i;
      if (best < 0) return 0;
      this.lastActive = now;
      return freqOf(best);
    }
  }

  SG.AudioEngine = AudioEngine;
  SG.Tracker = Tracker;
  // receive filter width that suits the speed being copied (narrow = less noise)
  SG.autoBw = (wpm) => Math.max(20, Math.min(60, Math.round(wpm * 1.1)));
  SG.Receiver = Receiver;
  SG.VirtualBand = VirtualBand;
})();
