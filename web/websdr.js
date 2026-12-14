// SPARKGAP — WEB SDR: listen to real radio through public KiwiSDR receivers.
// Receive only: nothing is ever transmitted.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  // CW segments of the ham bands (kHz). Signals show up as tones 200-1500 Hz above the dial.
  const BANDS = {
    '160M': 1820, '80M': 3530, '40M': 7025, '30M': 10115, '20M': 14040,
    '17M': 18080, '15M': 21040, '12M': 24900, '10M': 28040,
  };
  const LIST_URL = 'http://rx.linkfanel.net/kiwisdr_com.js';

  // The public list is a JavaScript file with no CORS headers. Run it inside a
  // sandboxed frame (no access to this page, the radio or the serial port) and
  // take back only plain strings.
  function loadList() {
    return new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts');
      f.style.display = 'none';
      f.srcdoc = '<script src="' + LIST_URL + '"><\/script><script>' +
        'var out=null;try{out=kiwisdr_com.map(function(k){return [k.url,k.name,k.loc,k.bands,k.users,k.users_max,k.status,k.offline,k.freq_offset,k.snr].map(function(v){return String(v==null?"":v)})})}catch(e){}' +
        'parent.postMessage({sparkgapList:out},"*")<\/script>';
      const timer = setTimeout(() => { done(); reject(new Error('timed out')); }, 25000);
      const onMsg = (e) => {
        if (e.source !== f.contentWindow || !e.data || !('sparkgapList' in e.data)) return;
        done();
        if (!Array.isArray(e.data.sparkgapList)) { reject(new Error('bad list')); return; }
        resolve(clean(e.data.sparkgapList));
      };
      function done() { clearTimeout(timer); window.removeEventListener('message', onMsg); f.remove(); }
      window.addEventListener('message', onMsg);
      document.body.appendChild(f);
    });
  }

  function clean(rows) {
    const out = [];
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 10) continue;
      const [url, name, loc, bands, users, usersMax, status, offline, foff, snr] = r.map((v) => String(v).slice(0, 200));
      if (!/^https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?\/?$/.test(url)) continue;
      if (status !== 'active' || offline !== 'no') continue;
      if (Number(foff) !== 0) continue; // skip down-converted (VHF) receivers
      const top = Number((bands.split('-')[1] || '0'));
      if (!(top >= 29.7e6)) continue;
      const u = Number(users), m = Number(usersMax);
      if (!(m > 0)) continue;
      const hfSnr = Number((snr.split(',')[1] || snr.split(',')[0] || '0')) || 0;
      // plain text only: the terminal font has no emoji, and some owners put links in
      const tidy = (t) => t.replace(/<[^>]*>/g, ' ').replace(/(url:\s*)?https?:\/\/\S+/gi, ' ').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,.\-|/]+|[\s,.\-|/]+$/g, '');
      const place = (tidy(loc) || tidy(name) || url.replace(/^https?:\/\//, '')).slice(0, 44);
      out.push({ url: url.replace(/\/$/, ''), name, loc: place, free: Math.max(0, m - u), max: m, snr: hfSnr });
    }
    out.sort((a, b) => (b.free > 0) - (a.free > 0) || b.snr - a.snr);
    return out.filter((k) => k.free > 0).slice(0, 80);
  }

  class WebSdr {
    constructor(audio, onEvent) {
      const ctx = audio.ctx;
      this.audio = audio;
      this.onEvent = onEvent || (() => {});
      this.node = new AudioWorkletNode(ctx, 'pcm-feed', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      this.out = ctx.createGain();
      this.node.connect(this.out);
      this.buffered = 0; this.under = 0;
      this.node.port.onmessage = (e) => { if ('under' in e.data) { this.buffered = e.data.buffered; this.under = e.data.under; } };
      this.hear = ctx.createGain();
      this.hear.gain.value = 0;
      this.out.connect(this.hear).connect(audio.master);
      this.ws = null;
      this.status = 'IDLE';
      this.rssi = -127;
      this.freq = 7025;
      this.station = null;
      this.list = null;
      this.listErr = '';
      this.tries = 0;
    }

    async ensureList() {
      if (this.list || this.loading) return this.loading;
      this.status = 'LOADING LIST';
      this.loading = loadList().then((l) => { this.list = l; this.loading = null; return l; })
        .catch((e) => { this.listErr = e.message || String(e); this.loading = null; this.status = 'LIST FAILED'; return null; });
      return this.loading;
    }

    setListening(on) { this.hear.gain.setTargetAtTime(on ? 0.9 : 0, this.audio.ctx.currentTime, 0.05); }

    connect(station, freq) {
      this.close();
      if (!station) return;
      this.station = station;
      if (freq) this.freq = freq;
      this.err = '';
      this.live = false;
      this.status = 'CONNECTING';
      this.node.port.postMessage({ reset: true });
      this.ts = Math.floor(Date.now() / 1000); // the waterfall socket reuses it to share our slot
      const url = station.url.replace(/^http/, 'ws') + '/' + this.ts + '/SND';
      let ws;
      try { ws = new WebSocket(url); } catch (e) { this._fail('BAD ADDRESS'); return; }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        this._send('SET auth t=kiwi p=');
        this._send('SET ident_user=SPARKGAP');
        this.status = 'HANDSHAKE';
      };
      ws.onmessage = (e) => { if (this.ws === ws) this._message(e.data); };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        clearInterval(this.keep);
        this._fail(this.err || (this.live ? 'DISCONNECTED' : 'NO ANSWER'));
      };
      ws.onerror = () => {};
      clearInterval(this.keep);
      this.keep = setInterval(() => this._send('SET keepalive'), 5000);
      clearTimeout(this.openTimer);
      this.openTimer = setTimeout(() => { if (this.ws === ws && !this.live) { this.err = 'NO ANSWER'; ws.close(); } }, 9000);
    }

    close() {
      clearInterval(this.keep);
      clearTimeout(this.openTimer);
      if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch (e) {} }
      this.live = false;
      this.status = 'IDLE';
    }

    setFreq(f) {
      this.freq = f;
      if (this.live) this._tune();
    }

    _send(s) { if (this.ws && this.ws.readyState === 1) this.ws.send(s); }
    _tune() { this._send('SET mod=usb low_cut=200 high_cut=1500 freq=' + this.freq.toFixed(3)); }

    _fail(why) {
      this.status = why;
      this.live = false;
      this.onEvent('fail', why);
    }

    _message(data) {
      let tag, u8 = null, text = null;
      if (typeof data === 'string') { tag = data.slice(0, 3); text = data.slice(4); }
      else {
        u8 = new Uint8Array(data);
        tag = String.fromCharCode(u8[0], u8[1], u8[2]);
        if (tag === 'MSG') text = new TextDecoder().decode(u8.subarray(4));
      }
      if (tag === 'SND' && u8) this._audio(u8.subarray(3));
      else if (tag === 'MSG' && text != null) {
        for (const pair of text.split(' ')) {
          const i = pair.indexOf('=');
          this._param(i < 0 ? pair : pair.slice(0, i), i < 0 ? null : pair.slice(i + 1));
        }
      }
    }

    _param(name, value) {
      switch (name) {
        case 'audio_rate':
          this.node.port.postMessage({ rate: Number(value) });
          this._send('SET AR OK in=' + Number(value) + ' out=44100');
          break;
        case 'sample_rate':
          this.node.port.postMessage({ rate: Number(value) });
          this._send('SET squelch=0 max=0');
          this._send('SET genattn=0');
          this._send('SET gen=0 mix=-1');
          this._send('SET compression=0');
          this._tune();
          this._send('SET agc=1 hang=0 thresh=-100 slope=6 decay=1000 manGain=50');
          this._send('SET keepalive');
          this.live = true;
          this.tries = 0;
          this.status = 'LIVE';
          clearTimeout(this.openTimer);
          this.onEvent('live');
          break;
        case 'too_busy': this.err = 'RECEIVER FULL'; break;
        case 'badp': if (value !== '0') this.err = value === '5' ? 'ONE CONNECTION PER IP' : 'REFUSED'; break; // 0 = let in
        case 'down': this.err = 'RECEIVER DOWN'; break;
        case 'redirect': this.err = 'REDIRECTED'; break;
      }
    }

    _audio(b) {
      if (b.length < 8) return;
      const flags = b[0];
      this.rssi = 0.1 * ((b[5] << 8) | b[6]) - 127;
      if (flags & 0x10) return; // compressed packet (we asked for raw; skip leftovers)
      const n = (b.length - 7) >> 1;
      const dv = new DataView(b.buffer, b.byteOffset + 7, n * 2);
      const pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(i * 2, false) / 32768;
      this.node.port.postMessage({ pcm }, [pcm.buffer]);
    }
  }

  SG.WebSdr = WebSdr;
  SG.SDR_BANDS = BANDS;
})();
