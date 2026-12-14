// SPARKGAP — band scope: watches a whole CW band at once through the KiwiSDR
// waterfall stream and finds stations that are keying morse right now.
// Receive only: nothing is ever transmitted.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  // CW part of each band (kHz). Each fits in one ~58 kHz waterfall view.
  const SEGMENTS = {
    '160M': [1805, 1850], '80M': [3500, 3565], '40M': [7000, 7055], '30M': [10100, 10135], '20M': [14000, 14065],
    '17M': [18068, 18095], '15M': [21000, 21065], '12M': [24890, 24915], '10M': [28000, 28065],
  };
  const WINDOW_MS = 4000; // how much history the detector looks at
  const BINS = 1024;

  const median = (a) => { const s = Float32Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };

  // frames: rows of waterfall bytes (1 unit = 1 dB), oldest first.
  // Returns the per-bin loud level (for drawing) and the keyed, narrow stations.
  function detect(frames, start, bin, lo, hi) {
    const n = frames.length;
    const i0 = Math.max(4, Math.ceil((lo - start) / bin)), i1 = Math.min(BINS - 5, Math.floor((hi - start) / bin));
    if (n < 16 || i1 - i0 < 20) return null;
    // each frame minus its own median: static crashes and AGC pumping lift
    // every bin at once, so they cancel out here
    const med = new Float32Array(n), hist = new Uint16Array(256);
    for (let t = 0; t < n; t++) {
      hist.fill(0);
      const f = frames[t];
      for (let i = i0; i <= i1; i++) hist[f[i]]++;
      let c = 0, half = (i1 - i0 + 1) >> 1, v = 0;
      while (v < 255 && (c += hist[v]) <= half) v++;
      med[t] = v;
    }
    const a = i0 - 4, m = i1 - i0 + 9; // a little margin for the neighbour checks
    const H = new Float32Array(m), L = new Float32Array(m), X = new Uint16Array(m);
    const col = new Float32Array(n), srt = new Float32Array(n);
    for (let k = 0; k < m; k++) {
      const i = a + k;
      for (let t = 0; t < n; t++) col[t] = frames[t][i] - med[t];
      srt.set(col); srt.sort();
      const top = srt[Math.floor(n * 0.85)], bot = srt[Math.floor(n * 0.25)];
      H[k] = top; L[k] = bot;
      // on/off flips, with a little hysteresis: keying flips a lot, a fading carrier hardly
      const mid = (top + bot) / 2, hy = Math.max(1.5, (top - bot) * 0.2);
      let on = col[0] > mid, flips = 0;
      for (let t = 1; t < n; t++) {
        if (on && col[t] < mid - hy) { on = false; flips++; }
        else if (!on && col[t] > mid + hy) { on = true; flips++; }
      }
      X[k] = flips;
    }
    const inner = H.subarray(4, m - 4);
    const noiseTop = median(inner);
    const sw = new Float32Array(m - 8);
    for (let k = 4; k < m - 4; k++) sw[k - 4] = H[k] - L[k];
    const noiseSwing = median(sw);
    const noiseBot = median(L.subarray(4, m - 4));
    const near = Math.max(2, Math.round(0.15 / bin)); // ~150 Hz either side
    const out = [];
    for (let k = 4; k < m - 4; k++) {
      const snr = H[k] - noiseTop, swing = H[k] - L[k];
      if (snr < 8 || swing < Math.max(8, noiseSwing + 5) || X[k] < 6) continue;
      // a keyed station drops back to the noise between beeps; a carrier that only fades does not
      if (L[k] - noiseBot > 0.55 * snr) continue;
      if (H[k] <= H[k - 1] || H[k] < H[k + 1] || H[k] <= H[k - 2] || H[k] < H[k + 2]) continue; // one peak per station
      const side = Math.max(H[Math.max(0, k - near)], H[Math.min(m - 1, k + near)]);
      if (side > H[k] - 6) continue; // wide: voice, data or a noise hump, not morse
      const p0 = H[k - 1], p1 = H[k], p2 = H[k + 1], den = p0 - 2 * p1 + p2;
      const off = den ? Math.max(-0.5, Math.min(0.5, (0.5 * (p0 - p2)) / den)) : 0;
      out.push({ f: start + (a + k + 0.5 + off) * bin, snr, swing, flips: X[k] });
    }
    out.sort((p, q) => q.snr - p.snr);
    return { signals: out, level: H, levelStart: start + (a + 0.5) * bin, noiseTop, i0, i1 };
  }

  class BandScope {
    constructor() {
      this.ws = null;
      this.status = 'OFF';
      this.frames = []; this.times = [];
      this.lastOn = new Float64Array(BINS);
      this.signals = [];
      this.view = null;
      this.lo = 7000; this.hi = 7055;
      this.maxFreq = 30000; this.version = 0;
      this.onLevel = 12;
    }

    open(station, ts, band) {
      this.close();
      this.setBand(band, true);
      this.status = 'CONNECTING';
      this.ts = ts;
      const ws = new WebSocket(station.url.replace(/^http/, 'ws') + '/' + ts + '/W/F');
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => { this._send('SET auth t=kiwi p='); };
      ws.onmessage = (e) => { if (this.ws === ws) this._message(e.data); };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        clearInterval(this.keep);
        this.status = this.status === 'LIVE' ? 'LOST' : 'NO WATERFALL';
        this.failedAt = performance.now();
      };
      ws.onerror = () => {};
      this.keep = setInterval(() => this._send('SET keepalive'), 5000);
      clearTimeout(this.openTimer);
      this.openTimer = setTimeout(() => { if (this.ws === ws && this.status !== 'LIVE') ws.close(); }, 9000);
    }

    close() {
      clearInterval(this.keep);
      clearTimeout(this.openTimer);
      if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch (e) {} }
      this.status = 'OFF';
      this.signals = [];
      this.view = null;
    }

    get live() { return this.status === 'LIVE'; }
    get segment() { return [this.lo, this.hi]; }

    setBand(band, quiet) {
      const seg = SEGMENTS[band] || SEGMENTS['40M'];
      this.band = band;
      this.lo = seg[0]; this.hi = seg[1];
      this.frames = []; this.times = [];
      this.lastOn.fill(0);
      this.signals = []; this.view = null;
      this.since = performance.now();
      if (!quiet && this.ready) this._zoom();
    }

    // enough history after a retune to trust what it shows
    warm(now) { return this.live && now - this.since > 3000 && this.frames.length >= 16; }

    _send(s) { if (this.ws && this.ws.readyState === 1) this.ws.send(s); }

    _zoom() {
      const need = this.hi - this.lo + 2;
      let z = 0;
      while (z < 14 && this.maxFreq / 2 ** (z + 1) >= need) z++;
      const cf = (this.lo + this.hi) / 2;
      this.zoom = z;
      if (this.version >= 1.329 || !this.version) this._send('SET zoom=' + z + ' cf=' + cf.toFixed(3));
      else {
        const startK = cf - this.maxFreq / 2 ** z / 2;
        this._send('SET zoom=' + z + ' start=' + Math.round((startK / this.maxFreq) * 2 ** 14 * BINS));
      }
    }

    _message(data) {
      const u8 = new Uint8Array(data);
      const tag = String.fromCharCode(u8[0], u8[1], u8[2]);
      if (tag === 'W/F') { this._frame(u8); return; }
      if (tag !== 'MSG') return;
      const text = new TextDecoder().decode(u8.subarray(4));
      for (const pair of text.split(' ')) {
        const i = pair.indexOf('=');
        const k = i < 0 ? pair : pair.slice(0, i), v = i < 0 ? '' : pair.slice(i + 1);
        if (k === 'bandwidth' && Number(v) > 1e6) this.maxFreq = Number(v) / 1000;
        else if (k === 'version_maj') this.vMaj = Number(v);
        else if (k === 'version_min') { this.version = (this.vMaj || 1) + Number(v) / 1000; }
        else if (k === 'too_busy' || k === 'down' || (k === 'badp' && v !== '0')) { this.status = 'NO WATERFALL'; try { this.ws.close(); } catch (e) {} }
        else if (k === 'wf_setup') {
          this.ready = true;
          this._zoom();
          this._send('SET maxdb=-10 mindb=-110');
          this._send('SET wf_speed=4');
          this._send('SET wf_comp=0');
          this._send('SET interp=13');
          this._send('SET keepalive');
        }
      }
    }

    _frame(u8) {
      if (u8.length < 16 + BINS) return;
      const dv = new DataView(u8.buffer, u8.byteOffset + 4, 12);
      const xbin = dv.getUint32(0, true), z = dv.getUint32(4, true) & 0xffff;
      const bin = this.maxFreq / BINS / 2 ** z;
      const start = (xbin * this.maxFreq) / BINS / 2 ** 14;
      // frames from before a band change still in flight: drop them
      if (start > this.lo || start + BINS * bin < this.hi) return;
      if (this.status !== 'LIVE') { this.status = 'LIVE'; clearTimeout(this.openTimer); this.since = performance.now(); }
      if (this.start !== start || this.bin !== bin) { this.frames = []; this.times = []; this.lastOn.fill(0); this.start = start; this.bin = bin; }
      const row = u8.slice(16, 16 + BINS);
      const now = performance.now();
      this.frames.push(row); this.times.push(now);
      while (this.times.length && now - this.times[0] > WINDOW_MS) { this.frames.shift(); this.times.shift(); }
      // remember when each bin last stood well above the noise (to tell if a station is still sending)
      const i0 = Math.max(0, Math.floor((this.lo - start) / bin)), i1 = Math.min(BINS - 1, Math.ceil((this.hi - start) / bin));
      const hist = new Uint16Array(256);
      for (let i = i0; i <= i1; i++) hist[row[i]]++;
      let c = 0, v = 0;
      const half = (i1 - i0 + 1) >> 1;
      while (v < 255 && (c += hist[v]) <= half) v++;
      const lim = v + this.onLevel;
      for (let i = i0; i <= i1; i++) if (row[i] >= lim) this.lastOn[i] = now;
    }

    analyze() {
      if (!this.live || !this.frames.length) return;
      const r = detect(this.frames, this.start, this.bin, this.lo, this.hi);
      if (!r) return;
      this.signals = r.signals;
      this.view = r;
      this.onLevel = Math.max(10, r.noiseTop + 6);
    }

    // ms since there was signal within ~80 Hz of f (kHz)
    quietFor(f, now) {
      if (!this.live || !this.bin) return 0;
      const c = Math.round((f - this.start) / this.bin - 0.5), w = Math.max(1, Math.round(0.08 / this.bin));
      let last = 0;
      for (let i = Math.max(0, c - w); i <= Math.min(BINS - 1, c + w); i++) if (this.lastOn[i] > last) last = this.lastOn[i];
      return last ? now - last : now - this.since;
    }

    // loudness across the band for drawing: n columns, each 0..1
    strip(n) {
      const out = new Float32Array(n);
      const v = this.view;
      if (!v) return out;
      const span = this.hi - this.lo;
      for (let c = 0; c < n; c++) {
        const f0 = this.lo + (span * c) / n, f1 = this.lo + (span * (c + 1)) / n;
        let m = -99;
        const k0 = Math.max(0, Math.floor((f0 - v.levelStart) / this.bin)), k1 = Math.min(v.level.length - 1, Math.ceil((f1 - v.levelStart) / this.bin));
        for (let k = k0; k <= k1; k++) if (v.level[k] > m) m = v.level[k];
        out[c] = Math.max(0, Math.min(1, (m - v.noiseTop) / 24));
      }
      return out;
    }
  }

  SG.BandScope = BandScope;
  SG.SCAN_SEGMENTS = SEGMENTS;
  SG.detectKeyed = detect; // for the test harness
})();
