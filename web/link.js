// SPARKGAP — the link layer: where key-down/key-up events go.
//   SPEAKERS mode : tone out of the speakers, mic listens.
//   CHATROOM mode : key-downs go to the public Vail repeater; other people's
//                   beeps come back and play as clean tones.
//   RADIO mode    : VIRTUAL -> the fake band used by the emulator.
//                   REAL    -> radio audio through a USB sound card, PTT / key
//                              through a USB serial cable (Web Serial: RTS=PTT,
//                              DTR=KEY) or the Pi backend's GPIO if it is running.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});
  const Morse = SG.Morse;

  const PTT_HANG = 800; // ms the PTT stays keyed after the last element

  class Link {
    constructor(app) {
      this.app = app;
      this.hw = { available: false };
      this.forceEmu = new URLSearchParams(location.search).has('emu');
      this.keyIsDown = false;
      this.pttOn = false;
      this.pttTimer = 0;
      this.lastTxEnd = -1e9; // perf ms of the last scheduled key-up
      this.txEdges = []; // {t, on} perf ms, for the TX tape
      this.gpioBatch = null;
      this.band = null;
      this.bot = null;
      this.id = Math.random().toString(36).slice(2, 8);
      this.peers = new Map();
      this.hwLeds = { KEY: false, PTT: false };
      this.serial = null; // Web Serial port for PTT (RTS) and KEY (DTR)
      this.serialSig = { requestToSend: false, dataTerminalReady: false };
      this.keyOnSince = 0;
      setInterval(() => this._safety(), 250);
      window.addEventListener('beforeunload', () => this._serialSet({ requestToSend: false, dataTerminalReady: false }));
    }

    get s() { return this.app.settings; }
    get radio() { return this.s.mode === 'RADIO'; }
    get virtual() {
      if (!this.radio) return false;
      if (this.forceEmu) return true;
      if (this.hw.available) return false;
      return this.s.radioSrc !== 'REAL' && this.s.radioSrc !== 'WEB SDR';
    }
    // listening to a public web receiver (KiwiSDR): receive only
    get websdr() { return this.radio && !this.forceEmu && this.s.radioSrc === 'WEB SDR'; }
    // live morse chatroom over the internet (Vail repeater)
    get chat() { return this.s.mode === 'CHATROOM'; }
    get serialOk() { return !!this.serial; }
    get serialSupported() { return 'serial' in navigator; }
    get usesPtt() { return this.radio && this.s.keying === 'AUDIO+PTT'; }
    get keyLine() { return this.radio && this.s.keying === 'KEY LINE'; }
    // Real radio + TX not armed: listen only, never key the transmitter.
    get txLocked() { return this.radio && !this.virtual && (this.websdr || this.s.radioTx !== 'ARMED'); }

    async detect() {
      if (this.forceEmu || location.protocol === 'file:') return;
      try {
        const ac = new AbortController();
        const to = setTimeout(() => ac.abort(), 900);
        const r = await fetch('/api/status', { cache: 'no-store', signal: ac.signal });
        clearTimeout(to);
        if (r.ok) this.hw = Object.assign({ available: true }, await r.json());
      } catch (e) { /* plain browser: no backend */ }
    }

    api(path, body) {
      if (!this.hw.available || this.forceEmu) return Promise.resolve(null);
      return fetch('/api/' + path, { method: 'POST', body: body || '', keepalive: true, headers: { 'X-Sparkgap': '1' } }).catch(() => null);
    }

    // Extra lead time before the first element, so the radio has switched to TX.
    startDelay() {
      if (this.usesPtt && !this.pttOn) return this.s.pttLead;
      return 0;
    }

    // ---- the one place every key edge goes through ----
    warnLocked() {
      if (performance.now() - (this.lockWarned || 0) > 5000) {
        this.lockWarned = performance.now();
        this.app.sys(this.websdr ? 'WEB SDR IS RECEIVE ONLY - NOTHING IS SENT'
          : 'RADIO TX IS LOCKED - NOTHING WAS SENT. TO TRANSMIT: MENU > RADIO TX > ARMED');
      }
    }

    keyAt(t, on) {
      const app = this.app;
      if (this.txLocked) { if (on) this.warnLocked(); return; }
      this.txEdges.push({ t, on });
      if (this.txEdges.length > 600) this.txEdges.splice(0, 200);
      if (!on) this.lastTxEnd = Math.max(this.lastTxEnd, t);

      if (on && this.radio && !this.virtual && !this.hw.available && (this.usesPtt || this.keyLine) && !this.serial
          && performance.now() - (this.serialWarned || 0) > 8000) {
        this.serialWarned = performance.now();
        this.app.sys('NO SERIAL PORT CONNECTED: PTT / KEY LINE NOT KEYED. MENU > SERIAL PTT/KEY');
      }

      // Audio tone: TX audio (speakers / radio audio in) or sidetone for key line.
      app.audio.key(on, t);

      if (this.chat) this._toChat(on, t);
      if (this.radio) {
        if (this.usesPtt) this._pttFor(on, t);
        if (this.keyLine) this._gpio('key', on, t);
        if (this.virtual) this._ether(on, t);
      }
    }

    abort() {
      this.app.audio.abortKey();
      const now = performance.now();
      this.txEdges.push({ t: now, on: false });
      this.lastTxEnd = now;
      if (this.radio) {
        this.api('abort');
        if (this.virtual) {
          this._ether(false, now);
          this._led('KEY', false, now);
        }
        clearTimeout(this.serialKeyTimer);
        this._serialSet({ dataTerminalReady: false });
        this._setPtt(false);
      }
    }

    // -- PTT with hang time --
    _pttFor(on, t) {
      clearTimeout(this.pttTimer);
      if (on) { if (!this.pttOn) this._setPtt(true); return; }
      const wait = Math.max(0, t - performance.now()) + PTT_HANG;
      this.pttTimer = setTimeout(() => { if (!this.keyIsDown) this._setPtt(false); }, wait);
    }
    _setPtt(on) {
      if (this.pttOn === on) return;
      this.pttOn = on;
      if (!this.virtual) {
        if (this.hw.available) this.api('ptt', on ? '1' : '0');
        else this._serialSet({ requestToSend: on });
      }
      this._led('PTT', on, performance.now());
    }

    // -- GPIO key line: batch the edges of one character into one request --
    _gpio(line, on, t) {
      if (this.virtual) { this._led('KEY', on, t); return; }
      if (!this.hw.available) { this._serialAt(on, t); return; }
      if (!this.gpioBatch) {
        this.gpioBatch = [];
        queueMicrotask(() => {
          const now = performance.now();
          const body = this.gpioBatch.map((e) => `${e.line} ${Math.max(0, Math.round(e.t - now))} ${e.on ? 1 : 0}`).join('\n');
          this.gpioBatch = null;
          this.api('seq', body);
        });
      }
      this.gpioBatch.push({ line, on, t });
    }

    // -- Web Serial (USB serial cable / Digirig-style interface) --
    async connectSerial() {
      if (!this.serialSupported) { this.app.sys('WEB SERIAL NOT AVAILABLE IN THIS BROWSER (USE CHROME / CHROMIUM)'); return; }
      try {
        const port = await navigator.serial.requestPort();
        await port.open({ baudRate: 9600 });
        this.serial = port;
        await this._serialSet({ requestToSend: false, dataTerminalReady: false }, true);
        this.app.sys('SERIAL PORT CONNECTED: RTS = PTT, DTR = CW KEY');
        port.addEventListener('disconnect', () => { this.serial = null; this.app.sys('SERIAL PORT UNPLUGGED'); });
      } catch (e) {
        if (e && e.name !== 'NotFoundError') this.app.sys('SERIAL PORT FAILED: ' + (e.message || e));
      }
    }
    async disconnectSerial() {
      if (!this.serial) return;
      await this._serialSet({ requestToSend: false, dataTerminalReady: false }, true);
      try { await this.serial.close(); } catch (e) {}
      this.serial = null;
      this.app.sys('SERIAL PORT RELEASED');
    }
    _serialSet(sig, force) {
      Object.assign(this.serialSig, sig);
      if (this.serialSig.dataTerminalReady && !this.keyOnSince) this.keyOnSince = performance.now();
      if (!this.serialSig.dataTerminalReady) this.keyOnSince = 0;
      if (!this.serial) return Promise.resolve();
      return this.serial.setSignals(force ? Object.assign({}, this.serialSig) : sig).catch(() => {});
    }
    _serialAt(on, t) {
      this._led('KEY', on, t);
      const d = t - performance.now();
      if (d <= 2) this._serialSet({ dataTerminalReady: on });
      else setTimeout(() => this._serialSet({ dataTerminalReady: on }), d);
    }
    // never leave a real transmitter keyed by accident
    _safety() {
      const now = performance.now();
      if (this.keyOnSince && now - this.keyOnSince > 10000) {
        this._serialSet({ dataTerminalReady: false });
        this.app.sys('SAFETY: KEY HELD OVER 10 S, RELEASED');
      }
      if (this.pttOn && !this.virtual && now - this.lastTxEnd > 20000 && !this.keyIsDown && !(this.app.sender && this.app.sender.busy)) {
        this._setPtt(false);
      }
    }

    _led(name, on, t) {
      const fire = () => {
        this.hwLeds[name] = on;
        const host = window.parent !== window && window.parent.SGEmu;
        if (host) host.led(name, on);
      };
      const d = t - performance.now();
      if (d > 2) setTimeout(fire, d); else fire();
    }

    // -- virtual band: other emulator tabs + the robot station hear us --
    setupVirtual() {
      const app = this.app;
      if (!this.band) {
        this.band = new SG.VirtualBand(app.audio);
        this.bot = new Bot(this);
        this.applyStations();
        // the emulator's side panel overrides the menu setting
        const cfg = (window.parent !== window && window.parent.SGEmu && window.parent.SGEmu.config) || {};
        this.applyEmuConfig(cfg);
        if ('BroadcastChannel' in window) {
          this.bc = new BroadcastChannel('sparkgap-ether');
          this.bc.onmessage = (e) => this._fromEther(e.data);
        }
      }
      this.band.hear.gain.setTargetAtTime(0.9, app.audio.ctx.currentTime, 0.05);
      app.audio.useNode(this.band.out);
    }
    leaveVirtual() {
      if (this.band) this.band.hear.gain.setTargetAtTime(0, this.app.audio.ctx.currentTime, 0.05);
    }
    applyStations() {
      if (!this.bot) return;
      const v = this.s.vstations || 'BOT ONLY';
      this.bot.enabled = v !== 'OFF';
      this.bot.auto = v !== 'OFF';
      this.bot.qrm = v === 'BOT + QRM';
    }
    applyEmuConfig(cfg) {
      if (!this.band) return;
      if (cfg.noise != null) this.band.setNoise(cfg.noise);
      if (cfg.level != null) this.band.setLevel(cfg.level);
      if (cfg.qsb != null) this.band.setQsb(cfg.qsb);
      if (this.bot) this.bot.configure(cfg);
    }

    _ether(on, t) {
      if (!this.keyLine) this._led('KEY', on, t);
      if (this.bc) this.bc.postMessage({ from: this.id, on, t: performance.timeOrigin + t, tone: this.s.tone });
      if (this.bot) this.bot.hear(on, t);
    }
    _fromEther(msg) {
      if (!this.band || msg.from === this.id) return;
      const id = 'peer-' + msg.from;
      let p = this.peers.get(id);
      if (!p) {
        p = { off: (Math.random() - 0.5) * 60 };
        this.peers.set(id, p);
        this.app.sys('NEW STATION ON FREQUENCY (EMULATOR TAB ' + msg.from.toUpperCase() + ')');
      }
      p.seen = performance.now();
      this.band.station(id, msg.tone + p.off, 1);
      const t = msg.t - performance.timeOrigin + 150; // fixed path delay keeps timing intact
      this.band.key(id, msg.on, t);
    }

    // -- chatroom (Vail) --
    joinChat() {
      const app = this.app;
      const Kind = this.s.chatServer === 'MORSECHAT' ? SG.MorseChat : SG.VailChat;
      if (!(this.vail instanceof Kind)) {
        if (this.vail) this.vail.leave();
        this.vail = new Kind((type, x) => this._chatEvent(type, x), () => this.s.tone, () => this.s.callsign);
      }
      if (!this.chatBand) {
        this.chatBand = new SG.VirtualBand(app.audio);
        this.chatBand.setQsb(false);
        this.chatBand.setNoise(0.04); // a whisper of hiss, so it doesn't sound dead between beeps
        this.chatDelay = 1500;
      }
      this.chatBand.hear.gain.setTargetAtTime(0.9, app.audio.ctx.currentTime, 0.05);
      app.audio.useNode(this.chatBand.out, 'CHATROOM');
      if (!this.vail.want || this.vail.menuName !== this.s.chatRoom) app.sys('CHATROOM: CONNECTING TO ' + this.s.chatServer + ' (' + this.s.chatRoom + ')...');
      this.vail.connect(this.s.chatRoom, this.s.chatServer);
    }
    leaveChat() {
      if (this.vail && this.vail.want) { this.vail.leave(); this.app.sys('CHATROOM: LEFT'); }
      if (this.chatBand) this.chatBand.hear.gain.setTargetAtTime(0, this.app.audio.ctx.currentTime, 0.05);
    }
    _chatEvent(type, x) {
      const v = this.vail;
      const sys = (t) => this.app.sys('CHATROOM: ' + t.toUpperCase());
      if (type === 'live') {
        sys('IN ' + this.s.chatRoom + ' - ' + v.clients + (v.clients === 1 ? ' PERSON HERE (YOU)' : ' PEOPLE HERE, INCLUDING YOU'));
        const busy = v.rooms.filter((r) => !r.priv && r.users > 0 && r.name !== v.room);
        if (busy.length) sys('OTHER BUSY ROOMS: ' + busy.slice(0, 5).map((r) => r.name + ' (' + r.users + ')').join(', '));
      } else if (type === 'clients') sys((v.clients > x ? 'someone joined' : 'someone left') + ' - ' + v.clients + ' here');
      else if (type === 'users') {
        if (x.here) { if (x.here.length) sys('ALSO HERE: ' + x.here.slice(0, 8).join(', ')); }
        else {
          if (x.joined.length) sys(x.joined.join(', ') + ' joined - ' + v.clients + ' here');
          if (x.left.length) sys(x.left.join(', ') + ' left - ' + v.clients + ' here');
        }
      } else if (type === 'text') this.app.sys('TEXT FROM ' + x.from.toUpperCase() + ': ' + x.text.toUpperCase());
      else if (type === 'note') sys(x);
      else if (type === 'asleep') sys('the server dropped us for being quiet. send something to rejoin');
      else if (type === 'waking') sys('rejoining...');
      else if (type === 'lost') sys(x + ', trying again...');
      else if (type === 'rx') this._fromChat(x);
    }
    _toChat(on, t) {
      if (on) { this.chatOn = t; return; }
      if (this.chatOn == null) return;
      const len = t - this.chatOn;
      this.chatOn = null;
      if (len < 4) return;
      if (!this.vail || !this.vail.send(t - len, len)) {
        if (this.vail && this.vail.status === 'CONNECTING') return; // rejoining: the log already says so
        if (performance.now() - (this.chatWarned || 0) > 5000) { this.chatWarned = performance.now(); this.app.sys('CHATROOM NOT CONNECTED - NOT SENT'); }
      }
    }
    // play someone's beeps. Their timestamps are kept exactly, shifted by a
    // fixed delay that grows if the internet is slower than it allows for.
    _fromChat(m) {
      const band = this.chatBand;
      if (!band) return;
      const now = performance.now();
      if (m.now) { // a whole recorded message (morsechat): play it after anything still playing
        let t = Math.max(now + 150, this.chatFree || 0);
        band.station('vail', this.s.tone, 1);
        const from = m.from, startIn = t - now;
        setTimeout(() => this.app.chatFrom && this.app.chatFrom(from), Math.max(0, startIn - 100));
        m.dur.forEach((d, i) => {
          if (i % 2 === 0) {
            band.key('vail', true, t); band.key('vail', false, t + d);
            if (this.app.rxFeed) { this.app.rxFeed(true, t); this.app.rxFeed(false, t + d); }
          }
          t += d;
        });
        this.chatFree = t + 1200;
        this.chatHeard = now;
        return;
      }
      const at = (d) => m.start - performance.timeOrigin + d;
      if (at(this.chatDelay) < now + 40) this.chatDelay = Math.min(5000, now + 140 - at(0));
      band.station('vail', this.s.tone, 1);
      // still late (a very slow link): play it now rather than not at all
      let t = Math.max(at(this.chatDelay), now + 40);
      const from = m.from || 'SOMEONE';
      setTimeout(() => this.app.chatFrom && this.app.chatFrom(from), Math.max(0, t - now - 30));
      m.dur.forEach((d, i) => {
        if (i % 2 === 0 && d > 0) {
          band.key('vail', true, t); band.key('vail', false, t + d);
          if (this.app.rxFeed) { this.app.rxFeed(true, t); this.app.rxFeed(false, t + d); } // exact timing for the decoder
        }
        t += d;
      });
      this.chatHeard = now;
    }

    // RX muting: half duplex, the decoder ignores the band while we transmit.
    rxMuted() {
      const now = performance.now();
      if (this.keyIsDown) return true;
      if (now < this.lastTxEnd + 250) return true;
      const sd = this.app.sender;
      if (sd && sd.busy) return true; // stay muted for the whole over, not just each beep
      if (this.s.mode === 'SPEAKERS' && window.speechSynthesis && speechSynthesis.speaking) return true;
      return false;
    }
  }

  // ------------------------------------------------------------------
  // Sender: turns typed text into precisely timed key edges.
  class Sender {
    constructor(link, onCharSent) {
      this.link = link;
      this.text = '';
      this.pos = 0;
      this.nextT = 0;
      this.sched = [];
      this.onCharSent = onCharSent || (() => {});
      setInterval(() => this.pump(), 15);
    }
    get wpm() { return this.link.app.settings.wpm; }
    get busy() { return this.pos < this.text.length || performance.now() < this.nextT; }
    get queued() { return this.text.length - this.pos; }
    append(s) {
      if (this.link.txLocked) { this.link.warnLocked(); return; }
      this.text += s;
      this.pump();
    }
    backspace() { if (this.text.length > this.pos) this.text = this.text.slice(0, -1); }
    clearUnsent() { this.text = this.text.slice(0, this.pos); }
    abort() {
      const now = performance.now();
      // keep chars already fully sent
      let keep = 0;
      for (const s of this.sched) if (s.t1 <= now) keep = s.i1;
      for (const s of this.sched) if (!s.done && s.t1 > now) s.done = true;
      this.sched = this.sched.filter((s) => s.t1 <= now);
      this.text = this.text.slice(0, keep);
      this.pos = keep;
      this.nextT = now;
      this.link.abort();
    }

    pump() {
      const now = performance.now();
      // report finished characters
      for (const s of this.sched) {
        if (!s.done && s.t1 <= now) { s.done = true; this.onCharSent(s.tok); }
      }
      if (this.sched.length > 300) this.sched.splice(0, 100);
      if (this.pos >= this.text.length) return;
      if (this.nextT < now) this.nextT = now + 25 + this.link.startDelay();
      const dit = Morse.ditMs(this.wpm);
      while (this.pos < this.text.length && this.nextT < now + 220) {
        const tk = Morse.tokenAt(this.text, this.pos);
        const t0 = this.nextT;
        if (tk.code) {
          let t = t0;
          for (const el of tk.code) {
            const len = el === '.' ? dit : dit * 3;
            this.link.keyAt(t, true);
            this.link.keyAt(t + len, false);
            t += len + dit;
          }
          this.nextT = t + dit * 2; // 3 dit letter gap in total
        } else if (tk.tok === ' ') {
          this.nextT = t0 + dit * 4; // 7 dit word gap in total
        }
        this.sched.push({ i0: this.pos, i1: this.pos + tk.len, t0, t1: this.nextT, tok: tk.tok, code: tk.code });
        this.pos += tk.len;
      }
    }

    // what is on air right now
    current() {
      const now = performance.now();
      let sentTo = 0, air = null;
      for (const s of this.sched) {
        if (s.t1 <= now) sentTo = s.i1;
        else if (s.t0 <= now) air = s;
      }
      return { sentTo, air };
    }
  }

  // ------------------------------------------------------------------
  // Bot: a robot station on the virtual band. It decodes what you send and answers.
  const BOT_CALL = 'ZZ9BOT';
  class Bot {
    constructor(link) {
      this.link = link;
      this.heard = '';
      this.dec = new Morse.TimingDecoder(18, (c) => {
        if (c[0] !== '\b') this.heard += c;
        else if (this.heard.endsWith(c.slice(1))) this.heard = this.heard.slice(0, -(c.length - 1));
        this.lastHeard = performance.now();
      });
      this.lastHeard = 0;
      this.busyUntil = 0;
      this.wpm = 18;
      this.offset = 40;
      this.enabled = true;
      this.auto = true;
      this.qrm = false;
      this.nextCq = performance.now() + 9000;
      this.nextQrm = performance.now() + 30000;
      setInterval(() => this.tick(), 100);
    }
    configure(c) {
      if (c.botWpm != null) this.wpm = c.botWpm;
      if (c.botOffset != null) this.offset = c.botOffset;
      if (c.botAuto != null) this.auto = c.botAuto;
      if (c.qrm != null) this.qrm = c.qrm;
    }
    hear(on, t) { this.dec.edge(on, t); }

    tick() {
      const now = performance.now();
      this.dec.tick(now);
      const band = this.link.band;
      if (!band || !this.link.virtual) return;
      if (!this.enabled) { this.heard = ''; return; }
      // reply after we finish an over
      if (this.heard.trim() && now - this.lastHeard > 1800 && now > this.link.lastTxEnd + 1500) {
        const msg = this.heard.replace(/\s+/g, ' ').trim();
        this.heard = '';
        const reply = this.replyTo(msg);
        if (reply) this.send(reply, now + 600);
      }
      if (this.auto && now > this.nextCq && now > this.busyUntil && now > this.link.lastTxEnd + 6000) {
        this.send(`CQ CQ CQ DE ${BOT_CALL} ${BOT_CALL} K`, now);
        this.nextCq = now + 35000 + Math.random() * 25000;
      }
      if (this.qrm && now > this.nextQrm) {
        this.nextQrm = now + 40000 + Math.random() * 40000;
        const call = 'ZZ' + ((Math.random() * 9) | 0) + 'Q' + String.fromCharCode(65 + ((Math.random() * 26) | 0)) + String.fromCharCode(65 + ((Math.random() * 26) | 0));
        const lines = [`CQ TEST ${call} ${call}`, `QRL? DE ${call}`, `TEST ${call} TEST`, `VVV VVV DE ${call}`];
        const tone = this.link.s.tone + (Math.random() < 0.5 ? -1 : 1) * (150 + Math.random() * 250);
        this.sendAs('qrm', lines[(Math.random() * lines.length) | 0], now + 200, 14 + Math.random() * 14, tone, 0.45);
      }
    }

    replyTo(msg) {
      const m = msg.toUpperCase();
      const de = m.match(/\bDE ([A-Z0-9/]{3,})/);
      const call = de ? de[1] : '';
      if (/\b73\b|<SK>/.test(m) && call) return `${call} TU 73 GL <SK> E E`;
      if (m.includes(BOT_CALL) && call) return `${call} DE ${BOT_CALL} GM OM TNX FER CALL = UR RST 599 599 = NAME BOT BOT QTH EMULATOR = HW? ${call} DE ${BOT_CALL} K`;
      if (/\bCQ\b/.test(m) && call) return `${call} DE ${BOT_CALL} ${BOT_CALL} K`;
      if (/\bQRZ\b|\?/.test(m)) return `QRZ? DE ${BOT_CALL} K`;
      const words = m.split(' ').slice(-8).join(' ');
      return `R R HRD ${words} = DE ${BOT_CALL} K`;
    }

    send(text, t0) { this.sendAs('bot', text, t0, this.wpm, this.link.s.tone + this.offset, 1); }

    sendAs(id, text, t0, wpm, tone, rel) {
      const band = this.link.band;
      band.station(id, tone, rel);
      const dit = Morse.ditMs(wpm);
      let t = Math.max(t0, id === 'bot' ? this.busyUntil : 0);
      for (let i = 0; i < text.length;) {
        const tk = Morse.tokenAt(text, i);
        i += tk.len;
        if (tk.code) {
          for (const el of tk.code) {
            const len = el === '.' ? dit : dit * 3;
            band.key(id, true, t);
            band.key(id, false, t + len);
            t += len + dit;
          }
          t += dit * 2;
        } else if (tk.tok === ' ') t += dit * 4;
      }
      if (id === 'bot') this.busyUntil = t + 500;
      const host = window.parent !== window && window.parent.SGEmu;
      if (host) host.log(id === 'bot' ? BOT_CALL + ' > ' + text : 'QRM > ' + text);
    }
  }

  SG.Link = Link;
  SG.Sender = Sender;
  SG.Bot = Bot;
  SG.BOT_CALL = BOT_CALL;
})();
