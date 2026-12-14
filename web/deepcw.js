// SPARKGAP — DeepCW: the neural decoder for open radio (virtual band, web SDR, a real rig).
// This side taps the receive audio, low-passes it, resamples it to 3200 Hz and hands it to
// deepcw-worker.js, which finds the keyed pitches (one per station) and decodes each one.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  // audio thread: resample the (already low-passed) input to 3200 Hz, post 100 ms chunks
  const TAP_SRC = `
  class DeepCwTap extends AudioWorkletProcessor {
    constructor() {
      super();
      this.step = sampleRate / 3200; this.pos = 0; this.prev = 0;
      this.buf = new Float32Array(320); this.n = 0;
    }
    process(inputs) {
      const x = inputs[0] && inputs[0][0];
      if (!x) return true;
      for (let i = 0; i < x.length; i++) {
        const cur = x[i];
        while (this.pos <= 1) { // output sample lies between prev and cur
          this.buf[this.n++] = this.prev + (cur - this.prev) * this.pos;
          if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(320); this.n = 0; }
          this.pos += this.step;
        }
        this.pos -= 1; this.prev = cur;
      }
      return true;
    }
  }
  registerProcessor('deepcw-tap', DeepCwTap);`;

  class DeepCW {
    // onEvent({t:'ready'|'error'|'text'|'stations'|'slow', ...}) comes from the worker
    constructor(audio, onEvent, isMuted) {
      this.audio = audio;
      this.onEvent = onEvent;
      this.isMuted = isMuted;
      this.status = 'OFF';      // OFF, LOADING, READY, FAILED
      this.err = '';
      this.active = false;
      this.stations = [];
      this.worker = null;
    }

    async start() {
      if (this.worker || this.status === 'FAILED') return;
      this.status = 'LOADING';
      const ctx = this.audio.ctx;
      try {
        const url = URL.createObjectURL(new Blob([TAP_SRC], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        // anti-alias before dropping to 3200 Hz: three 1.4 kHz low-pass stages
        let node = this.audio.rxIn;
        for (let i = 0; i < 3; i++) {
          const lp = ctx.createBiquadFilter();
          lp.type = 'lowpass'; lp.frequency.value = 1400; lp.Q.value = 0.707;
          node.connect(lp); node = lp;
        }
        this.tap = new AudioWorkletNode(ctx, 'deepcw-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        const sink = ctx.createGain(); sink.gain.value = 0;
        node.connect(this.tap).connect(sink).connect(ctx.destination);
        this.worker = new Worker('deepcw-worker.js', { type: 'module' });
        this.worker.onmessage = (e) => this._msg(e.data);
        this.worker.onerror = (e) => this._msg({ t: 'error', msg: e.message || 'worker failed to start', fatal: true });
        this.tap.port.onmessage = (e) => {
          if (!this.active || this.status !== 'READY') return;
          this.worker.postMessage({ t: 'pcm', data: e.data, muted: !!(this.isMuted && this.isMuted()) }, [e.data.buffer]);
        };
        this.worker.postMessage({ t: 'init' });
      } catch (e) {
        this._msg({ t: 'error', msg: (e && e.message) || String(e), fatal: true });
      }
    }

    _msg(m) {
      if (m.t === 'ready') this.status = 'READY';
      if (m.t === 'error' && m.fatal) { this.status = 'FAILED'; this.err = m.msg; this.active = false; }
      if (m.t === 'stations') this.stations = m.list;
      this.onEvent(m);
    }

    // on: decode now (radio modes). Turning it off forgets the stations.
    setActive(on) {
      on = !!on;
      if (on === this.active) return;
      this.active = on;
      if (this.worker) this.worker.postMessage({ t: 'reset' });
      if (!on) this.stations = [];
    }
    get running() { return this.active && this.status === 'READY'; }
  }

  SG.DeepCW = DeepCW;
})();
