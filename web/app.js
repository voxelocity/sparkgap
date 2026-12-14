// SPARKGAP — screens, menu and input.
(function () {
  'use strict';
  const SG = window.SG;
  const C = SG.C;
  const Morse = SG.Morse;
  const VERSION = '1.0.0';
  const IN_FRAME = window.self !== window.top;
  const STORE = 'sparkgap.settings.v1';

  const DEFAULTS = {
    mode: 'RADIO', input: 'AUTO', wpm: 18, tone: 650, vol: 70,
    track: 'AUTO-TRACK', bw: 'MEDIUM', squelch: 'NORMAL', rxdec: 'DEEPCW',
    radioSrc: 'VIRTUAL', sdrBand: '40M', sdrFreq: 7025, sdrUrl: '', sdrScan: 'ALL BANDS', chatRoom: 'GENERAL', chatServer: 'VAILMORSE.COM', callsign: '', mcUser: '', vstations: 'BOT ONLY', radioTx: 'LOCKED', keying: 'AUDIO+PTT', pttLead: 150, monitor: 'OFF', voice: 'OFF',
    theme: 'GREEN', mshow: 'ON', fx: 'HIGH', gcrt: 'OFF', gbg: 'REACTIVE', gmode: 'LIGHT', size: 'LARGE',
    dev: { RADIO: { in: '', out: '' }, SPEAKERS: { in: '', out: '' } },
  };
  const BW_HZ = { NARROW: 20, MEDIUM: 25, WIDE: 40 };

  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || '{}');
      const out = Object.assign({}, DEFAULTS, s);
      out.dev = Object.assign({}, DEFAULTS.dev, s.dev || {});
      if (out.gbg === 'MOSAIC') out.gbg = 'REACTIVE'; // older names for the grid background
      if (out.gbg === 'PLAIN') out.gbg = 'OFF';
      return out;
    } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
  }

  const app = (SG.app = {
    get sdr() { return sdr; },
    get scope() { return scope; },
    settings: loadSettings(),
    audio: new SG.AudioEngine(),
    view: 'boot',
  });
  const S = app.settings;
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) {} };

  const canvas = document.getElementById('screen');
  const scr = new SG.Screen(canvas);
  const audio = app.audio;
  const link = (app.link = new SG.Link(app));
  let rx = null, sender = null, manualDec = null;

  // ---------------- traffic log ----------------
  const log = [];
  let logScroll = 0;
  let rxSym = '', manualSym = '', manualText = '';
  let voiceWord = '';
  // chatroom: who is sending, written in front of their line
  let rxWho = null;
  app.chatFrom = (who) => { rxWho = who || 'SOMEONE'; };
  const whoFor = (kind) => (!link.chat ? null : kind === 'rx' ? rxWho : kind === 'tx' ? (link.vail && link.vail.me) || S.callsign || 'YOU' : null);
  function logAppend(kind, ch, whoOverride) {
    const now = Date.now();
    let last = log[log.length - 1];
    const who = whoOverride || whoFor(kind);
    if (ch[0] === '\b') { // the decoder takes back a letter it was wrong about
      for (let i = log.length - 1; i >= 0 && i >= log.length - 4; i--) {
        const l = log[i];
        if (l.kind !== kind) continue;
        if (l.text.endsWith(ch.slice(1))) l.text = l.text.slice(0, -(ch.length - 1));
        break;
      }
      return;
    }
    if (whoOverride) { // DeepCW stations can talk over each other: keep adding to that station's own line
      for (let i = log.length - 1; i >= 0 && i >= log.length - 8; i--) {
        const l = log[i];
        if (l.kind === kind && l.who === who && now - l.lastT <= 6000 && l.text.length <= 600) { last = l; break; }
      }
    }
    if (!last || last.kind !== kind || last.who !== who || (now - last.lastT > 6000) || last.text.length > 600) {
      if (ch === ' ') return;
      last = { kind, text: '', time: now, lastT: now, who };
      log.push(last);
      if (log.length > 400) log.splice(0, 100);
    }
    if (ch === ' ' && last.text.endsWith(' ')) return;
    last.text += ch;
    last.lastT = now;
  }
  app.sys = (text) => { log.push({ kind: 'sys', text, time: Date.now(), lastT: Date.now() }); };

  // classic decoder: its letters only count when DeepCW is not decoding
  function onRxChar(ch) { if (!deepOn()) rxText(ch); }
  function rxText(ch, who) {
    logAppend('rx', ch, who);
    if (S.voice === 'ON' && window.speechSynthesis) {
      if (ch[0] === '\b') {
        if (voiceWord.endsWith(ch.slice(1))) voiceWord = voiceWord.slice(0, -(ch.length - 1));
      } else if (ch === ' ') {
        const w = voiceWord.trim();
        voiceWord = '';
        if (w) {
          const u = new SpeechSynthesisUtterance(w.replace(/<(\w+)>/g, '$1'));
          u.rate = 1.05; u.pitch = 0.55;
          speechSynthesis.speak(u);
        }
      } else voiceWord += ch;
    }
  }

  // ---------------- DeepCW: neural decoder for open radio, one decoder per pitch ----------------
  let deep = null, deepSlowSaid = false;
  const deepWanted = () => engaged && !link.chat && S.rxdec === 'DEEPCW';
  const deepOn = () => !!(deep && deep.running);
  const stationName = (id, hz) => id + ' ' + hz + 'HZ';
  function onDeep(m) {
    if (m.t === 'ready') { app.sys('DEEPCW NEURAL DECODER READY. EACH KEYED PITCH IS A SEPARATE STATION (A, B, C...)'); updateDeep(); }
    else if (m.t === 'error') app.sys(m.fatal ? 'DEEPCW FAILED (' + String(m.msg).toUpperCase().slice(0, 80) + '), USING THE CLASSIC DECODER' : 'DEEPCW: ' + String(m.msg).toUpperCase().slice(0, 80));
    else if (m.t === 'slow' && !deepSlowSaid) { deepSlowSaid = true; app.sys('DEEPCW IS RUNNING SLOW HERE (' + m.ms + ' MS A STEP). SET RX DECODER TO CLASSIC IF TEXT LAGS'); }
    else if (m.t === 'text') {
      const who = stationName(m.id, m.hz);
      if (m.space) rxText(' ', who);
      for (const ch of m.text) rxText(ch, who);
    }
  }
  function updateDeep() {
    if (!deep) return;
    const want = deepWanted();
    if (want && deep.status === 'OFF') deep.start();
    deep.setActive(want);
    if (want) rxSym = '';
  }

  // ---------------- audio routing ----------------
  let rxFreq = S.tone;
  function updateDetector() { audio.setDetector(rxFreq, BW_HZ[S.bw] || 60); }

  // ---- web SDR (public KiwiSDR receivers, receive only) ----
  let sdr = null, sdrTimer = 0;
  function sdrStation() {
    if (!sdr || !sdr.list || !sdr.list.length) return null;
    return sdr.list.find((k) => k.url === S.sdrUrl) || sdr.list[0];
  }
  async function startSdr() {
    if (!sdr) sdr = new SG.WebSdr(audio, onSdrEvent);
    audio.useNode(sdr.out, 'WEB SDR');
    sdr.setListening(true);
    await audio.setOutput('');
    if (!sdr.list) {
      app.sys('WEB SDR: LOADING THE PUBLIC RECEIVER LIST...');
      await sdr.ensureList();
      if (!sdr.list) { app.sys('WEB SDR: COULD NOT LOAD THE RECEIVER LIST (' + sdr.listErr + '). CHECK THE INTERNET'); return; }
      app.sys('WEB SDR: ' + sdr.list.length + ' PUBLIC RECEIVERS HAVE A FREE SLOT');
    }
    if (!link.websdr) return; // switched away while loading
    const st = sdrStation();
    if (!st) return;
    S.sdrUrl = st.url; save();
    sdr.tries = 0;
    sdr.connect(st, S.sdrFreq);
  }
  function stopSdr() { scope.close(); scan.state = 'IDLE'; if (sdr) { clearTimeout(sdrTimer); sdr.close(); sdr.setListening(false); } }
  // reconnect after the user stops scrolling, so we don't hammer public receivers
  function sdrReconnectSoon() {
    clearTimeout(sdrTimer);
    sdrTimer = setTimeout(() => { if (link.websdr && sdr && sdr.list) { sdr.tries = 0; sdr.connect(sdrStation(), S.sdrFreq); } }, 1200);
  }
  function onSdrEvent(type, why) {
    if (type === 'live') { sdrRetuned(); app.sys('WEB SDR: LISTENING ON ' + S.sdrFreq.toFixed(2) + ' KHZ VIA ' + sdr.station.loc.toUpperCase()); scanStart(); return; }
    const wfRefused = scope.status === 'NO WATERFALL' && performance.now() - (scope.failedAt || -1e9) < 4000;
    if (wfRefused && sdr.station) sdr.station.noWf = true;
    scope.close();
    if (!link.websdr || !sdr.list) return;
    const st = sdr.station;
    // a receiver with no spare waterfall may hang up when it refuses one: come straight back, without it
    if (st && wfRefused && !st.wfRetried) {
      st.wfRetried = true;
      app.sys('WEB SDR: NO SPARE WATERFALL HERE, RECONNECTING TO SCAN BY STEPPING');
      clearTimeout(sdrTimer);
      sdrTimer = setTimeout(() => { if (link.websdr) sdr.connect(st, S.sdrFreq); }, 1000);
      return;
    }
    app.sys('WEB SDR: ' + (st ? st.loc.toUpperCase() + ' - ' : '') + why);
    sdr.tries = (sdr.tries || 0) + 1;
    if (sdr.tries > 8) { app.sys('WEB SDR: GIVING UP. PICK ANOTHER RECEIVER: MENU > SDR RECEIVER'); return; }
    const next = sdr.list[(sdr.list.indexOf(st) + 1) % sdr.list.length];
    S.sdrUrl = next.url; save();
    clearTimeout(sdrTimer);
    sdrTimer = setTimeout(() => { if (link.websdr) sdr.connect(next, S.sdrFreq); }, 1000);
  }
  function tuneSdr(dkHz) {
    S.sdrFreq = Math.round(clamp(S.sdrFreq + dkHz, 1800, 29700) * 100) / 100;
    save();
    if (sdr) sdr.setFreq(S.sdrFreq);
    sdrRetuned();
    scanManual();
  }
  // the dial moved: every station on the waterfall moved with it
  function sdrRetuned() { tracker.reset(); if (rx) rx.retune(); }
  const HAM_BANDS = [['160M', 1800, 2000], ['80M', 3500, 4000], ['60M', 5250, 5450], ['40M', 7000, 7300], ['30M', 10100, 10150],
    ['20M', 14000, 14350], ['17M', 18068, 18168], ['15M', 21000, 21450], ['12M', 24890, 24990], ['10M', 28000, 29700]];
  const bandOf = (f) => { const b = HAM_BANDS.find((x) => f >= x[1] && f <= x[2]); return b ? b[0] : 'OUT OF BAND'; };
  function sdrLabel() {
    if (!sdr || !sdr.list) return sdr && sdr.status === 'LIST FAILED' ? 'LIST FAILED' : 'NOT LOADED';
    const st = sdrStation();
    return st ? st.loc.toUpperCase() + ' ' + st.free + '/' + st.max : 'NONE FREE';
  }

  // ---- band scanner: hunts the band for stations sending morse right now ----
  // It watches the receiver's waterfall (the whole CW part of the band at once),
  // jumps to a keyed station, stays while it keeps sending, and moves on when it
  // goes quiet. Receivers without a spare waterfall fall back to stepping the dial.
  const scope = new SG.BandScope();
  const SCAN_BANDS = Object.keys(SG.SCAN_SEGMENTS);
  const scan = { state: 'IDLE', f: 0, lastAct: 0, since: 0, visited: [], refineAt: 0, peak: null, stepAt: 0, swept: 0, retryAt: 0, nextAnalyze: 0 };
  let heard = { f: 0, t: -1e9 }; // what the audio tracker last found in the passband
  const scanOn = () => link.websdr && S.sdrScan !== 'OFF';
  const seg = () => SG.SCAN_SEGMENTS[S.sdrBand] || SG.SCAN_SEGMENTS['40M'];
  // Never close the waterfall socket on its own: the receiver hangs up the audio with it.
  function scanStart() {
    if (!scanOn() || !sdr || !sdr.live) { scan.state = 'IDLE'; return; }
    const fresh = scope.ts !== sdr.ts || !(scope.status === 'LIVE' || scope.status === 'CONNECTING');
    if (fresh && !sdr.station.noWf) scope.open(sdr.station, sdr.ts, S.sdrBand);
    else if (scope.band !== S.sdrBand) scope.setBand(S.sdrBand);
    scanSeek(performance.now());
  }
  function scanSeek(now) { scan.state = 'SEEK'; scan.since = now; scan.stepAt = now; scan.swept = 0; }
  const wasVisited = (f, now) => scan.visited.some((v) => Math.abs(v.f - f) < 0.15 && now - v.t < 90000);
  function markVisited(f, now) { scan.visited = scan.visited.filter((v) => now - v.t < 90000).concat([{ f, t: now }]); }
  function scanLock(f, now, how) {
    S.sdrFreq = Math.round((f - S.tone / 1000) * 100) / 100; // puts the station right on your tone
    save();
    if (sdr) sdr.setFreq(S.sdrFreq);
    sdrRetuned();
    if (S.track === 'AUTO-TRACK') { rxFreq = S.tone; updateDetector(); }
    scan.state = 'HOLD'; scan.f = f; scan.lastAct = now; scan.since = now;
    scan.refineAt = now + 1800; scan.peak = null;
    app.sys('SCAN: ' + how + ' ' + f.toFixed(2) + ' KHZ (' + bandOf(f) + ')');
  }
  // you moved the dial yourself: stay there while it is busy, scan on when it goes quiet
  function scanManual() {
    if (!scanOn()) return;
    const now = performance.now();
    const b = SCAN_BANDS.find((k) => S.sdrFreq >= SG.SCAN_SEGMENTS[k][0] - 3 && S.sdrFreq <= SG.SCAN_SEGMENTS[k][1] + 3);
    if (b && b !== S.sdrBand) { S.sdrBand = b; save(); scope.setBand(b); }
    scan.state = 'HOLD'; scan.f = S.sdrFreq + S.tone / 1000; scan.lastAct = now + 5000; scan.refineAt = 0;
  }
  function scanBand(b, now) {
    S.sdrBand = b; S.sdrFreq = SG.SDR_BANDS[b]; save();
    if (sdr) sdr.setFreq(S.sdrFreq);
    sdrRetuned();
    scope.setBand(b);
    scanSeek(now);
  }
  function scanNext() {
    if (!link.websdr) return;
    const now = performance.now();
    if (S.sdrScan === 'OFF') { S.sdrScan = 'ALL BANDS'; save(); app.sys('SCAN: ON'); scanStart(); return; }
    if (scan.state === 'HOLD') markVisited(scan.f, now);
    app.sys('SCAN: NEXT SIGNAL...');
    if (scope.live) scanSeek(now);
    else { scanSeek(now); scan.stepAt = 0; }
    audio.blip(1800, 0.01);
  }
  function scanToggle() {
    if (!link.websdr) return;
    S.sdrScan = S.sdrScan === 'OFF' ? 'ALL BANDS' : 'OFF'; save();
    app.sys('SCAN: ' + (S.sdrScan === 'OFF' ? 'OFF (STAYING ON ' + S.sdrFreq.toFixed(2) + ' KHZ)' : 'ON'));
    scanStart();
    audio.blip(1300, 0.02);
  }
  function scanTick(now) {
    if (!link.websdr || !sdr || !sdr.live) return;
    if (scope.live && now >= scan.nextAnalyze) { scope.analyze(); scan.nextAnalyze = now + 500; } // keeps the band strip fresh even with scan off
    if (!scanOn() || scan.state === 'IDLE') return;
    if (scope.status === 'NO WATERFALL' && sdr.station) sdr.station.noWf = true; // remember: step the dial on this one
    // waterfall dropped (network blip): ask again now and then
    if ((scope.status === 'LOST' || scope.status === 'OFF') && !sdr.station.noWf && now > scan.retryAt) { scan.retryAt = now + 30000; scope.open(sdr.station, sdr.ts, S.sdrBand); }
    const wfOk = scope.status === 'LIVE' || scope.status === 'CONNECTING';
    if (scan.state === 'SEEK') {
      if (wfOk) {
        if (!scope.warm(now)) return;
        const pick = scope.signals.find((x) => !wasVisited(x.f, now));
        if (pick) { scanLock(pick.f, now, 'LOCKED ON'); return; }
        if (S.sdrScan === 'ALL BANDS' && now - scan.since > 12000) {
          const nb = SCAN_BANDS[(SCAN_BANDS.indexOf(S.sdrBand) + 1) % SCAN_BANDS.length];
          app.sys('SCAN: ' + S.sdrBand + ' IS QUIET, TRYING ' + nb);
          scanBand(nb, now);
        }
        return;
      }
      // no waterfall on this receiver: step the dial 1 kHz at a time and listen
      if (now - heard.t < 600 && now - scan.stepAt > 1500) { scanLock(S.sdrFreq + heard.f / 1000, now, 'HEARD'); return; }
      if (now - scan.stepAt > 3500) {
        const [lo, hi] = seg();
        let f = Math.round((S.sdrFreq + 1.0) * 100) / 100;
        if (f > hi - 0.4 || f < lo - 1) {
          f = lo - 0.2; scan.swept++;
          if (S.sdrScan === 'ALL BANDS' && scan.swept >= 1) { scanBand(SCAN_BANDS[(SCAN_BANDS.indexOf(S.sdrBand) + 1) % SCAN_BANDS.length], now); return; }
        }
        S.sdrFreq = f;
        if (sdr) sdr.setFreq(f);
        sdrRetuned();
        scan.stepAt = now;
      }
      return;
    }
    if (scan.state === 'HOLD') {
      let active = !!(rx && rx.state);
      if (scope.live) {
        if (scope.quietFor(scan.f, now) < 1200) active = true;
        const near = scope.signals.find((x) => Math.abs(x.f - scan.f) < 0.12);
        if (near) scan.f = near.f; // follow slow drift
      } else if (now - heard.t < 1500) active = true;
      if (active && now > scan.lastAct) scan.lastAct = now;
      // fine-tune once: put the strongest beep near the tone exactly on the tone
      if (scan.refineAt && audio.ctx) {
        const spec = audio.spectrum(), bin = audio.binHz;
        const a = Math.floor((S.tone - 220) / bin), b = Math.ceil((S.tone + 220) / bin);
        if (!scan.peak) scan.peak = new Float32Array(b - a + 1).fill(-200);
        for (let i = a; i <= b; i++) if (spec[i] > scan.peak[i - a]) scan.peak[i - a] = spec[i];
        if (now > scan.refineAt) {
          scan.refineAt = 0;
          const P = scan.peak;
          let bi = 0;
          for (let i = 1; i < P.length; i++) if (P[i] > P[bi]) bi = i;
          const sorted = Float32Array.from(P).sort();
          if (P[bi] - sorted[P.length >> 1] > 12) {
            const off = (a + bi) * bin - S.tone;
            if (Math.abs(off) > 12) {
              S.sdrFreq = Math.round((S.sdrFreq + off / 1000) * 100) / 100; save();
              if (sdr) sdr.setFreq(S.sdrFreq);
              sdrRetuned();
              if (S.track === 'AUTO-TRACK') { rxFreq = S.tone; updateDetector(); }
            }
          }
        }
      }
      if (now - scan.lastAct > 10000) {
        markVisited(scan.f, now);
        app.sys('SCAN: ' + scan.f.toFixed(2) + ' KHZ WENT QUIET, SCANNING...');
        scanSeek(now);
      }
    }
  }

  async function applyRouting() {
    if (!audio.ctx) return;
    if (!link.chat) link.leaveChat();
    if (link.chat) {
      stopSdr();
      link.leaveVirtual();
      link.joinChat();
      await audio.setOutput((S.dev.CHATROOM || {}).out);
    } else if (link.websdr) {
      link.leaveVirtual();
      await startSdr();
    } else if (link.virtual) {
      stopSdr();
      link.setupVirtual();
      await audio.setOutput('');
    } else {
      stopSdr();
      link.leaveVirtual();
      const d = S.dev[S.mode] || {};
      await audio.setOutput(d.out);
      const ok = await audio.useMic(d.in);
      if (!ok) app.sys('AUDIO INPUT FAILED: ' + audio.err + ' — CHECK MIC PERMISSION / DEVICE');
    }
    audio.setMonitor(S.mode === 'RADIO' && !link.virtual && !link.websdr && S.keying === 'KEY LINE' && S.monitor === 'ON');
    if (rx) { rx.primed = false; rx.level = 0; rx.direct = link.chat; rx.queue = []; }
    if (deep) { deep.setActive(false); updateDeep(); } // new source: forget the old stations
    refreshDevices();
  }
  function applyLevels() {
    audio.setVolume(S.vol / 100);
    audio.setTone(S.tone);
    if (S.track === 'LOCK TO TONE') rxFreq = S.tone;
    if (rx) rx.setSquelch(S.squelch);
    updateDetector();
  }

  let devices = { in: [], out: [] };
  async function refreshDevices() { devices = await audio.devices(); }

  // frequency auto-tracking (see SG.Tracker)
  const tracker = new SG.Tracker();
  function trackFreq(now) {
    const auto = S.track === 'AUTO-TRACK';
    if (link.rxMuted() || !audio.ctx || !(auto || scanOn())) return;
    const f = tracker.update(audio.spectrum(), audio.binHz, now, auto ? rxFreq : 0);
    if (f) heard = { f, t: now };
    if (!auto || !f || Math.abs(f - rxFreq) < 4) return;
    if (rx && rx.state && Math.abs(f - rxFreq) < 40) return; // small drift: wait for a gap
    const jump = Math.abs(f - rxFreq) >= 40;
    rxFreq = f;
    updateDetector();
    if (jump && rx) rx.retune();
  }

  // waterfall rows: 240 buckets covering 200..1400 Hz
  const WF_N = 240, WF_LO = 200, WF_HI = 1400;
  const wf = [];
  function pushWaterfall() {
    const spec = audio.spectrum(), bin = audio.binHz;
    const row = new Float32Array(WF_N);
    const vals = [];
    for (let k = 0; k < WF_N; k++) {
      const f0 = WF_LO + ((WF_HI - WF_LO) * k) / WF_N, f1 = WF_LO + ((WF_HI - WF_LO) * (k + 1)) / WF_N;
      let m = -200;
      for (let i = Math.floor(f0 / bin); i <= Math.ceil(f1 / bin); i++) if (spec[i] > m) m = spec[i];
      row[k] = m; vals.push(m);
    }
    vals.sort((a, b) => a - b);
    const floor = vals[vals.length >> 1];
    for (let k = 0; k < WF_N; k++) row[k] = Math.max(0, Math.min(1, (row[k] - floor - 3) / 24));
    wf.unshift(row);
    if (wf.length > 40) wf.pop();
  }

  // ---------------- boot ----------------
  let bootT0 = performance.now(), bootLinesCache = null, engaging = false, engaged = false, bootErr = '';
  const LOGO = [
    '███████╗██████╗  █████╗ ██████╗ ██╗  ██╗ ██████╗  █████╗ ██████╗ ',
    '██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝██╔════╝ ██╔══██╗██╔══██╗',
    '███████╗██████╔╝███████║██████╔╝█████╔╝ ██║  ███╗███████║██████╔╝',
    '╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗ ██║   ██║██╔══██║██╔═══╝ ',
    '███████║██║     ██║  ██║██║  ██║██║  ██╗╚██████╔╝██║  ██║██║     ',
    '╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝     ',
  ];
  const logoReveal = LOGO.map((r) => Array.from(r, () => Math.random()));

  function bootLines() {
    if (bootLinesCache) return bootLinesCache;
    const hw = link.hw;
    bootLinesCache = [
      ['SPARKGAP SYSTEMS  CW-1 TERMINAL FIRMWARE v' + VERSION, null, C.HI],
      ['(C) 2026 SPARKGAP LABS  //  ALL CHANNELS MONITORED', null, C.DIM],
      ['', null],
      ['MEMORY TEST', '65536K OK'],
      ['HOST LINK', hw.available && !link.forceEmu ? 'PI BRIDGE ONLINE' : IN_FRAME ? 'EMULATOR' : 'BROWSER'],
      ['PTT / KEY LINE', hw.available && !link.forceEmu ? (hw.gpio ? `GPIO${hw.key_pin} / GPIO${hw.ptt_pin}` : 'NO GPIO - VOX ONLY')
        : link.forceEmu ? 'VIRTUAL' : link.serialSupported ? 'WEB SERIAL RTS / DTR' : 'VOX ONLY'],
      link.chat ? ['CHATROOM', S.chatServer + ' // ' + S.chatRoom] : ['RADIO TX', S.radioTx === 'ARMED' ? 'ARMED' : 'LOCKED (LISTEN ONLY)'],
      ['CODE TABLE ITU-R M.1677-1', Object.keys(Morse.TABLE).length + ' SYMBOLS + ' + Object.keys(Morse.PROSIGNS).length + ' PROSIGNS'],
      ['I/Q TONE DETECTOR', '2 MS FRAMES'],
      ['ADAPTIVE TIMING DECODER', 'ARMED'],
      isGlass() ? ['DISPLAY', S.theme + ' INTERFACE'] : S.theme === 'AERO' ? ['DISPLAY', 'AERO LIGHT LCD'] : ['PHOSPHOR', S.theme + ' P' + { GREEN: 1, AMBER: 3, CYAN: 24, RED: 22 }[S.theme]],
    ];
    return bootLinesCache;
  }

  async function engage() {
    if (engaging || engaged) return;
    engaging = true;
    if (!IN_FRAME && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
    try {
      await audio.init();
    } catch (e) {
      bootErr = 'AUDIO INIT FAILED: ' + (e.message || e);
      engaging = false;
      return;
    }
    if (!audio.running) {
      // kiosk without autoplay permission: wait for a click
      await audio.resume();
      if (!audio.running) { engaging = false; audio.ctx.close(); audio.ctx = null; return; }
    }
    rx = new SG.Receiver(onRxChar, (s) => { rxSym = deepOn() ? '' : s; });
    deep = app.deep = new SG.DeepCW(audio, onDeep, () => link.rxMuted());
    rx.setSquelch(S.squelch);
    audio.onBlocks = (d) => rx.process(d, () => link.rxMuted());
    rx.direct = link.chat;
    app.rxFeed = (on, tPerf) => { if (rx && rx.direct && audio.ctx) rx.feed(on, audio.perfToCtx(tPerf) * 1000); };
    sender = app.sender = new SG.Sender(link, (tok) => logAppend('tx', tok));
    manualDec = new Morse.TimingDecoder(S.wpm, (ch) => {
      logAppend('tx', ch);
      if (ch[0] !== '\b') manualText += ch;
      else if (manualText.endsWith(ch.slice(1))) manualText = manualText.slice(0, -(ch.length - 1));
    }, (s) => { manualSym = s; });
    applyLevels();
    await applyRouting();
    engaged = true;
    engaging = false;
    updateDeep();
    app.sys('TERMINAL ONLINE // LINK: ' + linkName());
    mcRefresh();
    if (link.virtual) app.sys('VIRTUAL BAND ACTIVE. ROBOT STATION ' + SG.BOT_CALL + ' WILL CALL CQ. SEND "' + SG.BOT_CALL + ' DE <YOURCALL> K" TO WORK IT.');
    go('menu');
  }

  // ---------------- navigation ----------------
  function go(view) {
    app.view = view;
    scr.glitch = 0.9;
    editing = false;
    if (engaged) audio.blip(900, 0.03);
  }

  function linkName() {
    if (S.mode === 'SPEAKERS') return 'ACOUSTIC (SPEAKERS/MIC)';
    if (link.chat) { const v = link.vail; return 'CHATROOM ' + S.chatRoom + (v && v.live ? ' (' + v.clients + ' HERE)' : v ? ' ' + v.status : ''); }
    if (link.websdr) return 'WEB SDR ' + S.sdrFreq.toFixed(1) + ' KHZ';
    if (link.virtual) return 'RADIO (VIRTUAL BAND)';
    return (link.hw.available ? 'RADIO (PI ' : 'RADIO (REAL ') + S.keying + ')';
  }

  // ---------------- menu ----------------
  let sel = 0, menuTop = 0, editing = false;
  const isRadioOnly = (it) => (it.radioOnly && S.mode !== 'RADIO') || (it.noChat && link.chat) || (it.glassOnly && !isGlass()) || (it.sdrOnly && !link.websdr) || (it.chatOnly && !link.chat)
    || (it.mcOnly && S.chatServer !== 'MORSECHAT');

  // ---- typing text into a menu item (callsign, morsechat login) ----
  let typing = null;           // { it, buf } while the keyboard edits an item
  const secret = { mcPass: '' }; // the password: kept in memory only, never saved
  const textValue = (it) => (it.secret ? secret[it.key] : S[it.key]) || '';
  function typeStart(it) { typing = { it, buf: it.secret ? '' : textValue(it) }; audio.blip(2000, 0.02); }
  function typeEnd(keep) {
    const t = typing;
    typing = null;
    if (!t) return;
    audio.blip(keep ? 1500 : 1000, 0.02);
    if (!keep) return;
    if (t.it.secret) secret[t.it.key] = t.buf; else { S[t.it.key] = t.buf; save(); }
    applyItem(t.it);
  }
  function typeKey(e) {
    const k = e.key, t = typing, spec = t.it.text;
    e.preventDefault();
    if (k === 'Enter') typeEnd(true);
    else if (k === 'Escape') typeEnd(false);
    else if (k === 'Backspace') t.buf = Array.from(t.buf).slice(0, -1).join('');
    else if ((e.ctrlKey || e.metaKey) && (k === 'v' || k === 'V') && navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then((txt) => {
        if (typing !== t) return;
        for (const ch of Array.from(spec.upper ? txt.toUpperCase() : txt)) if (spec.allow.test(ch) && Array.from(t.buf).length < spec.max) t.buf += ch;
      }).catch(() => {});
    }
    else if (Array.from(k).length === 1 && !e.ctrlKey && !e.metaKey) {
      const c = spec.upper ? k.toUpperCase() : k;
      if (spec.allow.test(c) && t.buf.length < spec.max) { t.buf += c; audio.blip(2400, 0.004); }
    }
  }

  // ---- morsechat account (serve.py talks to morse.halb.it) ----
  let mcAcct = null; // { username, callsign } or { err }
  async function mcApi(action, body) {
    try {
      const r = await fetch('/api/mc/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { return { ok: false, error: 'NEEDS serve.py (START SPARKGAP WITH start-windows.cmd)', offline: true }; }
  }
  async function mcRefresh() {
    const r = await mcApi('status');
    mcAcct = r.ok ? { username: r.username, callsign: r.callsign } : { err: true };
  }
  let mcNote = null, mcBusy = false; // the last account message, shown on the menu screen too
  function say(text, bad) {
    app.sys(text);
    mcNote = { text, bad: !!bad, t: performance.now() };
    if (bad != null) audio.blip(bad ? 400 : 1800, bad ? 0.12 : 0.05);
  }
  async function mcDo(action) {
    if (mcBusy) return;
    const user = S.mcUser || '', pass = secret.mcPass, call = (S.callsign || '').toUpperCase();
    if (action !== 'logout') {
      if (Array.from(user).length < 3) { say('MORSECHAT: SET MC USERNAME FIRST (3-20 CHARACTERS)', true); return; }
      if (pass.length < 8) { say('MORSECHAT: TYPE YOUR PASSWORD UNDER MC PASSWORD FIRST (8+ CHARACTERS)', true); return; }
      if (action === 'register' && !/^[A-Z]{2}[0-9]{2}[A-Z]{3}$/.test(call)) {
        say('MORSECHAT CALLSIGNS LOOK LIKE GB42ABC: COUNTRY CODE, 2 DIGITS, 3 LETTERS. SET MY CALLSIGN TO ONE', true);
        return;
      }
    }
    say('MORSECHAT: ' + (action === 'login' ? 'LOGGING IN AS "' + user + '"' : action === 'register' ? 'CREATING ACCOUNT "' + user + '" (' + call + ')' : 'LOGGING OUT') + '...');
    mcBusy = true;
    const r = await mcApi(action, action === 'logout' ? {} : { username: user, password: pass, callsign: call });
    mcBusy = false;
    if (!r.ok) {
      const why = String(r.error || 'FAILED').toUpperCase();
      say('MORSECHAT: ' + (/INVALID_CREDENTIALS/.test(why) ? 'WRONG USERNAME OR PASSWORD FOR "' + user + '" (CAPITALS MATTER). NO ACCOUNT YET? USE CREATE ACCOUNT'
        : /USERNAME_TAKEN/.test(why) ? 'THAT USERNAME IS TAKEN, PICK ANOTHER'
        : /CALLSIGN_TAKEN/.test(why) ? 'THAT CALLSIGN IS TAKEN, CHANGE MY CALLSIGN'
        : /INVALID CALLSIGN/.test(why) ? 'MORSECHAT REFUSED THE CALLSIGN ' + call + ' (COUNTRY CODE, 2 DIGITS, 3 LETTERS)'
        : /ALREADY LOGGED IN/.test(why) ? 'ALREADY LOGGED IN. LOG OUT FIRST' : why), true);
      return;
    }
    secret.mcPass = ''; // worked: forget it
    mcAcct = { username: r.username, callsign: r.callsign };
    say(r.username ? 'MORSECHAT: LOGGED IN AS ' + r.username.toUpperCase() + ' (' + r.callsign + ')' : 'MORSECHAT: LOGGED OUT, NOW ANONYMOUS', false);
    if (link.chat && S.chatServer === 'MORSECHAT' && link.vail) { link.vail.leave(); if (audio.ctx) link.joinChat(); } // rejoin as the new you
  }
  const devLabel = (list, id) => {
    if (!id) return 'SYSTEM DEFAULT';
    const d = list.find((x) => x.deviceId === id);
    return d ? (d.label || 'DEVICE').toUpperCase() : 'MISSING DEVICE';
  };
  const MENU = [
    { label: 'OPERATE CONSOLE', act: () => go('console'), desc: 'OPEN THE LIVE SEND / RECEIVE CONSOLE' },
    { label: 'LINK MODE', key: 'mode', opts: ['RADIO', 'SPEAKERS', 'CHATROOM'], apply: 'route',
      desc: 'RADIO: YOUR RIG.  SPEAKERS: BEEP + MIC.  CHATROOM: LIVE MORSE ONLINE' },
    { label: 'CHAT ROOM', key: 'chatRoom', opts: SG.CHAT_ROOMS, apply: 'chat', chatOnly: true,
      fmt: (v) => v + (link.vail && link.vail.live ? '  (' + link.vail.clients + ' HERE)' : ''),
      desc: 'SPARKGAP = QUIET ROOM FOR YOUR OWN DEVICES (VAIL).  PRO = MORSECHAT, LOGGED IN' },
    { label: 'CHAT SERVER', key: 'chatServer', opts: SG.CHAT_SERVERS, apply: 'chat',
      desc: 'VAILMORSE.COM: LIVE BEEPS.  MORSECHAT: MORSE.HALB.IT, SENT PER MESSAGE' },
    { label: 'MY CALLSIGN', key: 'callsign', text: { max: 12, upper: true, allow: /^[A-Z0-9/]$/ }, apply: 'chat',
      fmt: (v) => v || 'NOT SET',
      desc: 'SHOWN TO PEOPLE ON VAIL. MORSECHAT ACCOUNTS NEED ONE LIKE GB42ABC' },
    { label: 'MORSECHAT ACCOUNT', mcOnly: true, act: () => mcRefresh(),
      val: () => (mcBusy ? 'WORKING...' : !mcAcct ? '...' : mcAcct.err ? 'NEEDS serve.py' : mcAcct.username ? mcAcct.username.toUpperCase() + ' (' + mcAcct.callsign + ')' : 'ANONYMOUS' + (mcAcct.callsign ? ' (' + mcAcct.callsign + ')' : '')),
      desc: 'WHO YOU ARE ON MORSECHAT. LOGGED IN: YOUR CALLSIGN, PRO ROOMS, 5 S WAIT' },
    { label: 'MC USERNAME', key: 'mcUser', mcOnly: true, text: { max: 20, allow: /^[^\x00-\x1f\x7f]$/u }, fmt: (v) => v || 'NOT SET',
      desc: 'YOUR MORSECHAT USERNAME, EXACTLY (CAPITALS MATTER). [ENTER] TO TYPE' },
    { label: 'MC PASSWORD', key: 'mcPass', mcOnly: true, secret: true, text: { max: 255, allow: /^[^\x00-\x1f\x7f]$/u },
      desc: 'KEPT IN MEMORY UNTIL YOU LOG IN, THEN FORGOTTEN. NEVER SAVED. CTRL+V PASTES' },
    { label: 'LOG IN', mcOnly: true, act: () => mcDo('login'), desc: 'LOG IN TO MORSECHAT WITH THE USERNAME AND PASSWORD ABOVE' },
    { label: 'CREATE ACCOUNT', mcOnly: true, act: () => mcDo('register'), desc: 'NEW MORSECHAT ACCOUNT: USERNAME, PASSWORD AND MY CALLSIGN ABOVE' },
    { label: 'LOG OUT', mcOnly: true, act: () => mcDo('logout'), desc: 'BACK TO A RANDOM ANONYMOUS CALLSIGN' },
    { label: 'TX INPUT', key: 'input', opts: ['AUTO', 'MANUAL'], fmt: (v) => (v === 'AUTO' ? 'AUTO TRANSLATE' : 'MANUAL KEY (LMB)'),
      desc: 'AUTO: TYPED TEXT BECOMES MORSE.  MANUAL: HOLD LEFT MOUSE TO KEY' },
    { label: 'SPEED', key: 'wpm', min: 5, max: 40, step: 1, fmt: (v) => v + ' WPM', desc: 'SENDING SPEED. THE RECEIVER ADAPTS TO THE OTHER STATION' },
    { label: 'TONE', key: 'tone', min: 300, max: 1200, step: 10, fmt: (v) => v + ' HZ', apply: 'levels', desc: 'PITCH OF THE BEEP YOU SEND' },
    { label: 'VOLUME', key: 'vol', min: 0, max: 100, step: 5, fmt: (v) => bar(v / 100, 10) + ' ' + String(v).padStart(3) + '%', apply: 'levels', desc: 'OUTPUT LEVEL (SPEAKERS OR RADIO AUDIO INPUT)' },
    { label: 'RX TUNING', key: 'track', opts: ['AUTO-TRACK', 'LOCK TO TONE'], apply: 'levels', desc: 'AUTO-TRACK FOLLOWS THE STRONGEST TONE ON THE WATERFALL' },
    { label: 'RX FILTER', key: 'bw', opts: ['NARROW', 'MEDIUM', 'WIDE'], apply: 'levels', desc: 'NARROW REJECTS NOISE.  WIDE COPES WITH DRIFT AND FAST CODE' },
    { label: 'RX DECODER', key: 'rxdec', opts: ['DEEPCW', 'CLASSIC'], apply: 'deep', noChat: true,
      fmt: (v) => (v === 'DEEPCW' ? 'DEEPCW (NEURAL)' : 'CLASSIC'),
      desc: 'DEEPCW: NEURAL NET, SPLITS STATIONS BY PITCH (A, B, C...). CLASSIC: THE OLD TIMING DECODER, LIGHTER ON THE PI' },
    { label: 'RX SQUELCH', key: 'squelch', opts: ['NORMAL', 'SENSITIVE', 'STRICT'], apply: 'levels', desc: 'HOW FAR ABOVE THE NOISE A TONE MUST BE TO COUNT' },
    { label: 'RADIO SOURCE', key: 'radioSrc', opts: ['VIRTUAL', 'WEB SDR', 'REAL'], apply: 'route', radioOnly: true,
      fmt: (v) => (link.forceEmu ? 'EMULATOR' : v === 'WEB SDR' ? 'WEB SDR (LISTEN)' : link.hw.available ? 'PI HARDWARE' : v === 'REAL' ? 'REAL RADIO' : 'VIRTUAL BAND'),
      desc: 'VIRTUAL: PRACTICE BAND.  WEB SDR: REAL RADIO VIA INTERNET.  REAL: YOUR RIG' },
    { label: 'SDR RECEIVER', sdrPick: true, apply: 'sdr', radioOnly: true, sdrOnly: true, val: () => sdrLabel(),
      desc: 'WHICH PUBLIC KIWISDR RECEIVER TO LISTEN THROUGH (FREE/TOTAL SLOTS)' },
    { label: 'SDR SCAN', key: 'sdrScan', opts: ['ALL BANDS', 'THIS BAND', 'OFF'], apply: 'scan', radioOnly: true, sdrOnly: true,
      desc: 'HUNT FOR STATIONS SENDING MORSE AND LOCK ON. CONSOLE: [LMB] NEXT SIGNAL' },
    { label: 'SDR BAND', key: 'sdrBand', opts: Object.keys(SG.SDR_BANDS), apply: 'band', radioOnly: true, sdrOnly: true,
      desc: 'HAM BAND TO LISTEN TO. 40M (DAY+NIGHT) AND 20M (DAYTIME) ARE BUSIEST' },
    { label: 'SDR FREQ', key: 'sdrFreq', min: 1800, max: 29700, step: 0.5, fmt: (v) => v.toFixed(1) + ' KHZ', apply: 'tune', radioOnly: true, sdrOnly: true,
      desc: 'DIAL FREQUENCY. MORSE SHOWS UP 0.2-1.5 KHZ ABOVE IT' },
    { label: 'VIRTUAL STATIONS', key: 'vstations', opts: ['BOT ONLY', 'BOT + QRM', 'OFF'], apply: 'bot', radioOnly: true,
      desc: 'FAKE TRAFFIC ON THE VIRTUAL BAND: ROBOT ZZ9BOT, PLUS RANDOM CALLERS (QRM)' },
    { label: 'SERIAL PTT/KEY', radioOnly: true,
      act: () => (link.serialOk ? link.disconnectSerial() : link.connectSerial()),
      val: () => (link.hw.available ? 'PI GPIO' : !link.serialSupported ? 'UNSUPPORTED' : link.serialOk ? 'CONNECTED' : 'CLICK TO CONNECT'),
      desc: 'USB SERIAL CABLE: RTS KEYS PTT, DTR KEYS A CW RIG (DIGIRIG STYLE)' },
    { label: 'RADIO TX', key: 'radioTx', opts: ['LOCKED', 'ARMED'], radioOnly: true,
      fmt: (v) => (link.virtual ? 'VIRTUAL (SAFE)' : v),
      desc: 'LOCKED = LISTEN ONLY, NEVER KEYS THE REAL RADIO. ARM ONLY WHEN LICENSED' },
    { label: 'RADIO KEYING', key: 'keying', opts: ['AUDIO+PTT', 'AUDIO+VOX', 'KEY LINE'], apply: 'route', radioOnly: true,
      desc: 'PTT: TONE + GPIO PTT.  VOX: TONE ONLY.  KEY LINE: GPIO KEYS A CW RIG' },
    { label: 'PTT LEAD', key: 'pttLead', min: 0, max: 600, step: 25, fmt: (v) => v + ' MS', radioOnly: true, desc: 'WAIT AFTER PTT ON BEFORE THE FIRST BEEP' },
    { label: 'RX MONITOR', key: 'monitor', opts: ['OFF', 'ON'], apply: 'route', radioOnly: true,
      desc: 'HEAR THE RADIO ON THE OUTPUT (KEY LINE MODE ONLY)' },
    { label: 'VOICE READOUT', key: 'voice', opts: ['OFF', 'ON'], desc: 'SPEAK DECODED WORDS OUT LOUD' },
    { label: 'AUDIO IN', dev: 'in', apply: 'route', desc: 'RECEIVE FROM: USB SOUND CARD (RADIO) OR MIC (SPEAKERS)' },
    { label: 'AUDIO OUT', dev: 'out', apply: 'route', desc: 'SEND TO: USB SOUND CARD (RADIO) OR SPEAKERS' },
    { label: 'TEXT SIZE', key: 'size', opts: ['LARGE', 'HUGE', 'MEDIUM', 'SMALL'], apply: 'look', desc: 'HOW BIG THE LETTERS ARE. HUGE FOR SMALL PI SCREENS' },
    { label: 'THEME', key: 'theme', opts: ['GREEN', 'AMBER', 'CYAN', 'RED', 'AERO', 'GLASS BLUE', 'GLASS GREEN', 'GLASS PINK'], apply: 'look',
      fmt: (v) => (v === 'AERO' ? 'AERO (LIGHT BLUE/GREEN)' : v.startsWith('GLASS') ? v + ' (DECK UI)' : v + ' PHOSPHOR'),
      desc: 'TERMINAL COLOURS (CRT OR LIGHT AERO), OR GLASS: A BIG CYBERDECK INTERFACE FOR A KNOB, IN BLUE, GREEN OR PINK' },
    { label: 'MORSE UNDER TEXT', key: 'mshow', opts: ['ON', 'OFF'],
      desc: 'SHOW THE DOTS AND DASHES UNDER EVERY LETTER IN THE TRAFFIC LOG, SO YOU CAN SEE WHAT WAS REALLY KEYED' },
    { label: 'GLASS MODE', key: 'gmode', opts: ['LIGHT', 'DARK'], apply: 'look', glassOnly: true,
      desc: 'LIGHT: PALE TINTED GLASS. DARK: DEEP NIGHT GLASS WITH GLOWING COLOUR, EASIER ON THE EYES IN A DARK ROOM' },
    { label: 'GRID BACKGROUND', key: 'gbg', opts: ['REACTIVE', 'CALM', 'OFF'], apply: 'look', glassOnly: true,
      desc: 'TILE GRID BEHIND THE CHAT LOG. REACTIVE: TILES LIGHT UP WITH THE SOUND, EACH COLUMN IS A SLICE OF THE BAND. CALM: TILES ONLY DRIFT. OFF: PLAIN WHITE' },
    { label: 'GLASS CRT', key: 'gcrt', opts: ['OFF', 'LIGHT', 'HEAVY'], apply: 'look', glassOnly: true,
      desc: 'OLD TV LOOK FOR THE GLASS THEMES: SCANLINES, A ROLLING BAR AND CURVED DARK CORNERS. HEAVY ADDS A PIXEL MASK, FLICKER AND COLOUR FRINGES' },
    { label: 'CRT FX', key: 'fx', opts: ['HIGH', 'LOW', 'OFF'], apply: 'look', desc: 'GLOW + SCANLINES. USE LOW ON SLOW HARDWARE' },
    { label: 'MORSE REFERENCE', act: () => go('ref'), desc: 'THE FULL CODE TABLE AND TIMING RULES' },
    { label: 'CLEAR TRAFFIC LOG', act: () => { log.length = 0; manualText = ''; app.sys('LOG CLEARED'); }, desc: 'WIPE THE DECODED TRAFFIC HISTORY' },
    { label: 'SHUTDOWN TERMINAL', act: () => shutdown(), desc: 'CLOSE SPARKGAP' },
  ];

  function itemValue(it) {
    if (it.val) return isRadioOnly(it) ? 'N/A' : it.val();
    if (it.dev) {
      if (link.virtual) return 'VIRTUAL BAND';
      if (link.websdr) return 'WEB SDR';
      if (link.chat && it.dev === 'in') return 'CHATROOM';
      const list = it.dev === 'in' ? devices.in : devices.out;
      return devLabel(list, (S.dev[S.mode] || {})[it.dev]);
    }
    if (isRadioOnly(it)) return 'N/A';
    if (it.secret) return secret[it.key] ? '•'.repeat(secret[it.key].length) : 'NOT SET';
    const v = S[it.key];
    return it.fmt ? it.fmt(v) : String(v);
  }

  function adjust(it, d) {
    if (it.act || it.text || isRadioOnly(it)) return;
    if (it.sdrPick) {
      if (!sdr || !sdr.list || !sdr.list.length) return;
      const L = sdr.list;
      const i = Math.max(0, L.findIndex((k) => k.url === S.sdrUrl));
      S.sdrUrl = L[(i + d + L.length) % L.length].url;
    } else if (it.dev) {
      if (link.virtual || link.websdr || (link.chat && it.dev === 'in')) return;
      const list = [{ deviceId: '' }].concat(it.dev === 'in' ? devices.in : devices.out);
      const cur = (S.dev[S.mode] || {})[it.dev] || '';
      let i = list.findIndex((x) => x.deviceId === cur);
      i = (i + d + list.length) % list.length;
      S.dev[S.mode] = Object.assign({}, S.dev[S.mode], { [it.dev]: list[i].deviceId });
    } else if (it.opts) {
      const i = it.opts.indexOf(S[it.key]);
      S[it.key] = it.opts[(i + d + it.opts.length) % it.opts.length];
    } else {
      S[it.key] = Math.max(it.min, Math.min(it.max, S[it.key] + d * it.step));
    }
    save();
    audio.blip(d > 0 ? 1500 : 1200, 0.01);
    applyItem(it);
  }

  function applyItem(it) {
    if (it.apply === 'route') applyRouting();
    else if (it.apply === 'levels') applyLevels();
    else if (it.apply === 'look') applyLook();
    else if (it.apply === 'bot') link.applyStations();
    else if (it.apply === 'sdr') sdrReconnectSoon();
    else if (it.apply === 'band') { if (scanOn()) scanBand(S.sdrBand, performance.now()); else { S.sdrFreq = SG.SDR_BANDS[S.sdrBand]; save(); if (sdr) sdr.setFreq(S.sdrFreq); sdrRetuned(); if (scope.live) scope.setBand(S.sdrBand); } }
    else if (it.apply === 'tune') { if (sdr) sdr.setFreq(S.sdrFreq); sdrRetuned(); scanManual(); }
    else if (it.apply === 'chat') { if (link.chat && audio.ctx) link.joinChat(); }
    else if (it.apply === 'scan') { if (sdr && sdr.live) scanStart(); }
    else if (it.apply === 'deep') updateDeep();
  }

  function activate(it) {
    if (isRadioOnly(it)) {
      if (it.mcOnly) say('SET CHAT SERVER TO MORSECHAT FIRST (A FEW LINES UP)', true);
      return;
    }
    if (it.act) { it.act(); return; }
    if (it.text) { typeStart(it); return; }
    editing = !editing;
    audio.blip(editing ? 2000 : 1000, 0.02);
  }

  function isGlass() { return String(S.theme).startsWith('GLASS'); }
  function applyLook() {
    const aero = isGlass();
    document.body.className = 'fx-' + S.fx.toLowerCase() + (aero ? ' theme-glass' : '') + (S.theme === 'AERO' ? ' term-light' : '');
    scr.setTheme(S.theme);
    if (scr.size !== S.size) { scr.size = S.size; scr.resize(); rain = []; }
    scr.persist = S.fx === 'HIGH' ? 0.42 : 0;
    if (app.onLook) app.onLook(aero);
    scr.glitch = 0.5;
  }

  function shutdown() {
    if (sender) sender.abort();
    app.view = 'halt';
    scr.glitch = 1;
    link.api('quit');
    // on the Pi the launcher is listening for this and closes the browser, back to the desktop
    fetch('/app/quit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  // ---------------- input ----------------
  let mouse = { x: -1, y: -1, t: 0 };
  let keyDownT = 0, lastMarkMs = 0;

  function manualKey(on) {
    if (!manualDec) return;
    const now = performance.now();
    if (on === link.keyIsDown) return;
    if (on && link.txLocked) { link.warnLocked(); return; }
    link.keyIsDown = on;
    link.keyAt(now, on);
    manualDec.edge(on, now);
    if (on) keyDownT = now; else lastMarkMs = now - keyDownT;
  }

  function onWheel(d) {
    if (typing) return;
    if (app.view === 'menu') {
      if (editing) adjust(MENU[sel], -d);
      else { sel = Math.max(0, Math.min(MENU.length - 1, sel + d)); audio.blip(1700, 0.008); }
    } else if (app.view === 'console') {
      if (link.websdr) tuneSdr(-d * 0.5);
      else logScroll = Math.max(0, logScroll - d);
    } else if (app.view === 'ref') {
      refScroll = Math.max(0, refScroll + d);
    }
  }

  function typeChar(v) {
    if (!sender) return;
    if (v === '\b') sender.backspace();
    else sender.append(v);
  }

  function primary(down, cell) {
    if (app.view === 'boot') { if (down) engage(); return; }
    if (app.view === 'halt') { if (down) location.reload(); return; }
    if (app.view === 'console') {
      if (link.websdr) { if (down) scanNext(); return; } // listen only: the button picks stations
      if (S.input === 'MANUAL') manualKey(down);
      return;
    }
    if (!down) return;
    if (typing) {
      const was = typing.it;
      typeEnd(true);
      if (!(app.view === 'menu' && cell && menuRows[cell.y] != null && MENU[menuRows[cell.y]] !== was)) return;
    }
    if (app.view === 'menu') {
      if (cell && menuRows[cell.y] != null && !editing) sel = menuRows[cell.y];
      activate(MENU[sel]);
    } else if (app.view === 'ref') go('menu');
  }

  function back() {
    if (typing) { typeEnd(false); return; }
    if (app.view === 'menu') { if (editing) editing = false; else if (engaged) go('console'); }
    else if (app.view === 'console' || app.view === 'ref') { manualKey(false); go('menu'); }
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const cell = scr.cellAt(e.clientX, e.clientY);
    if (e.button === 0) primary(true, cell);
    else if (e.button === 2) back();
    else if (e.button === 1 && app.view === 'console') { if (link.websdr) scanToggle(); else toggleInput(); }
  });
  window.addEventListener('mouseup', (e) => { if (e.button === 0) primary(false); });
  window.addEventListener('blur', () => manualKey(false));
  canvas.addEventListener('mousemove', (e) => {
    const c = scr.cellAt(e.clientX, e.clientY);
    if (c.x !== mouse.x || c.y !== mouse.y) {
      mouse = { x: c.x, y: c.y, t: performance.now() };
      if (app.view === 'menu' && !editing && menuRows[c.y] != null && menuRows[c.y] !== sel) { sel = menuRows[c.y]; audio.blip(1700, 0.006); }
    }
  });
  let wheelAcc = 0;
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    if (Math.abs(dy) >= 50) {
      wheelAcc = 0;
      const n = Math.min(5, Math.max(1, Math.round(Math.abs(dy) / 100)));
      for (let i = 0; i < n; i++) onWheel(Math.sign(dy));
      return;
    }
    wheelAcc += dy;
    if (Math.abs(wheelAcc) >= 50) { onWheel(Math.sign(wheelAcc)); wheelAcc = 0; }
  }, { passive: false });
  // touch screens: tap = left click, drag = wheel
  let touchY = null;
  canvas.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const t = e.changedTouches[0];
    touchY = t.clientY;
    primary(true, scr.cellAt(t.clientX, t.clientY));
  }, { passive: false });
  canvas.addEventListener('touchmove', (e) => {
    e.preventDefault();
    const t = e.changedTouches[0];
    if (touchY != null && Math.abs(t.clientY - touchY) > 28) { onWheel(t.clientY < touchY ? 1 : -1); touchY = t.clientY; }
  }, { passive: false });
  canvas.addEventListener('touchend', (e) => { e.preventDefault(); primary(false); }, { passive: false });

  function toggleInput() {
    manualKey(false);
    S.input = S.input === 'AUTO' ? 'MANUAL' : 'AUTO';
    save();
    scr.glitch = 0.4;
    audio.blip(1300, 0.02);
  }

  window.addEventListener('keydown', (e) => {
    if (isGlass()) return; // the glass interface (aero.js) has its own keys
    if (app.view === 'boot') { engage(); return; }
    if (app.view === 'halt') return;
    if (typing) { typeKey(e); return; }
    const k = e.key;
    if (k === 'F11') return;
    if (k === 'Escape') { e.preventDefault(); back(); return; }
    if (app.view === 'menu') {
      if (k === 'ArrowUp') onWheel(-1);
      else if (k === 'ArrowDown') onWheel(1);
      else if (k === 'ArrowLeft') adjust(MENU[sel], -1);
      else if (k === 'ArrowRight') adjust(MENU[sel], 1);
      else if (k === 'Enter' || k === ' ') activate(MENU[sel]);
      e.preventDefault();
      return;
    }
    if (app.view === 'ref') { if (k === 'ArrowDown') onWheel(1); if (k === 'ArrowUp') onWheel(-1); return; }
    if (app.view !== 'console') return;
    if (link.websdr && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown')) {
      e.preventDefault();
      tuneSdr(k === 'ArrowLeft' || k === 'ArrowDown' ? -0.1 : 0.1);
      return;
    }
    if (link.websdr && (k === 'n' || k === 'N' || k === 'Enter' || k === ' ')) { e.preventDefault(); scanNext(); return; }
    if (link.websdr && (k === 's' || k === 'S' || k === 'Tab')) { e.preventDefault(); scanToggle(); return; }
    if (k === 'Tab') { e.preventDefault(); toggleInput(); return; }
    if (k === 'PageUp') { logScroll += 5; return; }
    if (k === 'PageDown') { logScroll = Math.max(0, logScroll - 5); return; }
    if (S.input === 'MANUAL') {
      if (k === ' ' || k === 'Control') { e.preventDefault(); if (!e.repeat) manualKey(true); }
      return;
    }
    if (k === 'Backspace') { e.preventDefault(); typeChar('\b'); return; }
    if (k === 'Delete') { sender.abort(); app.sys('TX ABORTED'); return; }
    if (k === 'Enter') { typeChar(' '); return; }
    if (k.length === 1 && !e.ctrlKey && !e.metaKey) {
      const c = k.toUpperCase();
      if (c === ' ' || c === '<' || c === '>' || Morse.code(c)) { e.preventDefault(); typeChar(c); }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (app.view === 'console' && S.input === 'MANUAL' && (e.key === ' ' || e.key === 'Control')) manualKey(false);
  });
  window.addEventListener('resize', () => scr.resize());

  // ---------------- emulator hooks ----------------
  app.emuConfig = (cfg) => link.applyEmuConfig(cfg);
  app.emuInject = (text, wpm, offset) => {
    if (!link.band || !link.bot) return false;
    link.bot.sendAs('inj', text.toUpperCase(), performance.now() + 100, wpm, S.tone + offset, 1);
    return true;
  };
  app.emuCq = () => { if (link.bot && link.band) { link.bot.send(`CQ CQ CQ DE ${SG.BOT_CALL} ${SG.BOT_CALL} K`, performance.now()); return true; } return false; };

  // ================= drawing =================
  const pad = (s, n) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function bar(f, n) { const k = Math.round(clamp(f, 0, 1) * n); return '█'.repeat(k) + '░'.repeat(n - k); }
  const blink = (ms = 530) => Math.floor(performance.now() / ms) % 2 === 0;
  const hhmmss = (d = new Date()) => d.toTimeString().slice(0, 8);

  function txOnNow() {
    const now = performance.now();
    let on = false;
    for (const e of link.txEdges) if (e.t <= now) on = e.on;
    return on;
  }

  function header() {
    const W = scr.cols;
    scr.fill(0, 0, W, 1, ' ', C.FG, C.FAINT);
    scr.put(0, 0, ' ▓▒░ SPARKGAP CW-1 ░▒▓ ', C.HI, C.FAINT);
    const segs = [linkName() + (link.websdr ? ' RX ONLY' : link.txLocked ? ' TX LOCKED' : ''), S.input === 'AUTO' ? 'TX AUTO' : 'TX MANUAL', S.wpm + ' WPM', 'TONE ' + S.tone + 'HZ'];
    let x = 24;
    for (const s of segs) {
      if (x + s.length + 3 > W - 12) break;
      scr.put(x, 0, '│ ', C.DIM, C.FAINT);
      scr.put(x + 2, 0, s, C.FG, C.FAINT);
      x += s.length + 4;
    }
    scr.put(W - 10, 0, hhmmss(), C.HI, C.FAINT);
  }

  function footer(hints) {
    const W = scr.cols, y = scr.rows - 1;
    scr.fill(0, y, W, 1, ' ', C.FG, C.FAINT);
    const err = audio.err;
    scr.put(1, y, err ? '! ' + err : hints, err ? C.WARN : C.FG, C.FAINT);
    const leds = [
      ['RX', rx && rx.state, C.FG],
      ['TX', txOnNow(), C.WARN],
      ['PTT', link.pttOn, C.ACC],
    ];
    if (link.virtual) leds.push(['EMU', true, C.DIM]);
    let x = W - 1;
    for (let i = leds.length - 1; i >= 0; i--) {
      const [n, on, col] = leds[i];
      x -= n.length + 3;
      scr.put(x, y, n + ' ', on ? C.HI : C.DIM, C.FAINT);
      scr.put(x + n.length + 1, y, on ? '●' : '○', on ? col : C.DIM, C.FAINT);
    }
  }

  // ---- morse rain (menu background) ----
  let rain = [];
  function drawRain() {
    const W = scr.cols, H = scr.rows;
    if (rain.length !== W) rain = Array.from({ length: W }, () => newDrop(H, true));
    for (let x = 0; x < W; x++) {
      const d = rain[x];
      d.y += d.v;
      if (d.y - d.s.length > H) rain[x] = newDrop(H, false);
      for (let i = 0; i < d.s.length; i++) {
        const yy = Math.floor(d.y) - i;
        if (yy >= 1 && yy < H - 1) scr.cell(x, yy, d.s[i], i === 0 ? C.DIM : C.FAINT);
      }
    }
  }
  function newDrop(H, anywhere) {
    const len = 3 + ((Math.random() * 10) | 0);
    let s = '';
    for (let i = 0; i < len; i++) s += Math.random() < 0.5 ? '.' : '-';
    return { y: anywhere ? Math.random() * H * 2 - H : -Math.random() * H, v: 0.08 + Math.random() * 0.25, s: Math.random() < 0.55 ? s : '' };
  }

  function drawLogo(y, t, reveal) {
    const x0 = Math.floor((scr.cols - LOGO[0].length) / 2);
    const sweep = ((t / 22) % (LOGO[0].length + 60)) - 30;
    for (let j = 0; j < LOGO.length; j++) {
      const row = LOGO[j];
      for (let i = 0; i < row.length; i++) {
        let c = row[i];
        if (c === ' ') continue;
        if (logoReveal[j][i] > reveal) { if (reveal > 0) scr.cell(x0 + i, y + j, '░▒▓█'[(Math.random() * 4) | 0], C.FAINT); continue; }
        const shadow = c !== '█';
        const near = Math.abs(i - sweep - j) < 3;
        scr.cell(x0 + i, y + j, c, shadow ? C.DIM : near ? C.HI : C.FG);
      }
    }
  }

  // ---- boot ----
  function drawBoot(now) {
    const H = scr.rows;
    const lines = bootLines();
    const el = now - bootT0;
    const per = 150;
    let y = 1;
    for (let i = 0; i < lines.length; i++) {
      const start = 200 + i * per;
      if (el < start) break;
      const [label, status, col] = lines[i];
      const full = status == null ? label : (label + ' ').padEnd(34, '.') + ' ';
      const n = Math.min(full.length, Math.floor((el - start) / 4));
      scr.put(2, y, full.slice(0, n), col || C.FG);
      if (status != null && n >= full.length && el > start + 110) scr.put(2 + full.length, y, '[ ' + status + ' ]', C.ACC);
      y++;
    }
    const logoStart = 200 + lines.length * per + 250;
    if (el > logoStart) {
      const reveal = clamp((el - logoStart) / 1100, 0, 1);
      const ly = Math.min(Math.max(y + 1, Math.floor(H / 2) - 1), H - 10);
      drawLogo(ly, now, reveal);
      if (reveal >= 1) {
        scr.center(ly + 6, scr.cols >= 72 ? 'C W   T E R M I N A L   //   R A D I O  +  A C O U S T I C' : 'CW TERMINAL  //  RADIO + ACOUSTIC LINK', C.DIM);
        if (bootErr) scr.center(ly + 8, bootErr, C.WARN);
        else if (engaging) scr.center(ly + 8, 'ENGAGING' + '.'.repeat(1 + (Math.floor(now / 250) % 3)), C.ACC);
        else if (blink()) scr.center(ly + 8, '[ CLICK OR PRESS ANY KEY TO ENGAGE ]', C.HI);
        // kiosk on the Pi: try to start without a click
        if (link.hw.available && !link.forceEmu && !engaging && !engaged && !app.autoTried) { app.autoTried = true; engage(); }
      }
    }
    const pct = clamp(el / (logoStart + 1100), 0, 1);
    scr.put(2, H - 1, 'BOOT ' + bar(pct, 30) + ' ' + Math.round(pct * 100) + '%', C.DIM);
  }

  // ---- menu ----
  let menuRows = {};
  function drawMenu(now) {
    const W = scr.cols, H = scr.rows;
    drawRain();
    header();
    const ly = H >= 30 ? 2 : 1;
    scr.fill(Math.floor((W - LOGO[0].length) / 2) - 1, ly, LOGO[0].length + 2, LOGO.length, ' ', C.FG, 0);
    drawLogo(ly, now, 1);
    const sub = ' CW TERMINAL v' + VERSION + '  //  ' + linkName() + ' ';
    scr.center(ly + 6, sub, C.DIM, C.BG);

    const mw = Math.min(76, W - 4);
    const mx = Math.floor((W - mw) / 2);
    const my = ly + 8;
    const mh = Math.max(6, H - my - 4);
    scr.box(mx, my, mw, mh, { double: true, fg: C.FG, title: 'MAIN MENU', right: typing ? 'TYPING' : editing ? 'ADJUSTING' : (sel + 1) + '/' + MENU.length, rightFg: editing || typing ? C.ACC : C.DIM });
    const vis = mh - 2;
    menuTop = clamp(sel - Math.floor(vis / 2), 0, Math.max(0, MENU.length - vis));
    menuRows = {};
    for (let r = 0; r < vis; r++) {
      const i = menuTop + r;
      if (i >= MENU.length) break;
      const it = MENU[i];
      const y = my + 1 + r;
      menuRows[y] = i;
      const isSel = i === sel;
      const ty = typing && typing.it === it;
      const ed = isSel && (editing || ty);
      const bgc = isSel ? (ed ? C.ACC : C.FG) : 0;
      const fgc = isSel ? C.BG : isRadioOnly(it) ? C.DIM : C.FG;
      if (isSel) scr.fill(mx + 1, y, mw - 2, 1, ' ', fgc, bgc);
      scr.put(mx + 2, y, isSel ? '▸' : ' ', fgc, bgc);
      scr.put(mx + 4, y, it.label, fgc, bgc);
      if (!it.act || it.val) {
        let v = ty ? (it.secret ? '•'.repeat(typing.buf.length) : typing.buf) + (blink(400) ? '█' : ' ') : itemValue(it);
        const maxV = mw - it.label.length - 14;
        if (v.length > maxV) v = ty ? '…' + v.slice(-(maxV - 1)) : v.slice(0, maxV - 1) + '…';
        const vs = ty ? '[ ' + v + ' ]' : ed ? (blink(260) ? '◀ ' : '  ') + v + (blink(260) ? ' ▶' : '  ') : '[ ' + v + ' ]';
        const vx = mx + mw - 3 - vs.length;
        for (let k = mx + 5 + it.label.length; k < vx - 1; k++) scr.cell(k, y, '.', isSel ? fgc : C.FAINT, bgc);
        scr.put(vx, y, vs, isSel ? fgc : C.ACC, bgc);
      } else {
        scr.put(mx + mw - 6, y, '>>', isSel ? fgc : C.DIM, bgc);
      }
    }
    // scrollbar
    if (MENU.length > vis) {
      const th = Math.max(1, Math.round((vis * vis) / MENU.length));
      const ty = Math.round(((vis - th) * menuTop) / (MENU.length - vis));
      for (let r = 0; r < vis; r++) scr.cell(mx + mw - 1, my + 1 + r, r >= ty && r < ty + th ? '█' : '░', C.DIM);
    }
    const note = mcNote && performance.now() - mcNote.t < 12000 && (MENU[sel].mcOnly || MENU[sel].key === 'chatServer') ? mcNote : null;
    if (note) { // the morsechat result, right where you are looking
      const words = note.text.split(' '), lines = [''];
      for (const w of words) { const L = lines.length - 1; if ((lines[L] + ' ' + w).length > W - 6 && lines[L]) lines.push(w); else lines[L] = (lines[L] + ' ' + w).trim(); }
      lines.slice(0, 3).forEach((l, i) => scr.center(my + mh + i, ' ' + l + ' ', note.bad ? C.BG : C.HI, note.bad ? C.ACC : C.BG));
    } else scr.center(my + mh, (' ' + MENU[sel].desc + ' ').slice(0, W - 2), C.FG, C.BG);
    footer(typing ? '[KEYBOARD] TYPE  [ENTER] SAVE  [ESC] CANCEL' : editing ? '[WHEEL] CHANGE  [CLICK] DONE' : '[WHEEL] SELECT  [LMB] EDIT  [RMB] CONSOLE');
  }

  // ---- console ----
  function drawConsole(now) {
    const W = scr.cols, H = scr.rows;
    header();
    // big text = few rows, so panels shrink (and the tape hides) on small grids
    // one visualizer (the waterfall) on top, the conversation in the middle, your sending at the bottom
    const hTop = H >= 26 ? clamp(Math.floor(H * 0.27), 7, 11) : H >= 22 ? 6 : 5;
    const txH = link.websdr ? (H >= 26 ? 7 : H >= 22 ? 6 : 5) : 5;
    drawWaterfall(0, 1, W, hTop);
    const yT = 1 + hTop;
    const yTx = H - 1 - txH;
    drawLog(0, yT, W, yTx - yT, now);
    drawTx(0, yTx, W, txH, now);
    footer(link.websdr ? (W >= 70 ? '[WHEEL] TUNE  [LMB] NEXT SIGNAL  [MMB] SCAN ON/OFF  [RMB] MENU' : '[WHEEL] TUNE  [LMB] NEXT  [MMB] SCAN') : S.input === 'AUTO'
      ? '[KEYBOARD] TYPE  [WHEEL] SCROLL  [TAB] MANUAL  [RMB] MENU'
      : '[HOLD LMB] KEY  [TAB] AUTO  [RMB] MENU');
  }

  const RAMP = ' .:-=+*#%@';
  function drawWaterfall(x, y, w, h) {
    // input level: lets you set the sound card / radio volume (aim for the middle, never CLIP)
    let right = WF_LO + '-' + WF_HI + ' HZ', rightFg = C.DIM;
    if (rx) {
      right = deepOn()
        ? (rx.state ? '● ' : '○ ') + 'DEEPCW ' + (deep.stations.length ? deep.stations.map((s) => s.id + ' ' + s.hz).join('  ') : 'LISTENING') + '  SNR ' + Math.round(rx.snrDb) + ' DB'
        : (rx.state ? '● ' : '○ ') + 'RX ' + rxFreq.toFixed(0) + ' HZ  ~' + Math.round(rx.wpm) + ' WPM  SNR ' + Math.round(rx.snrDb) + ' DB';
      rightFg = rx.state ? C.HI : C.FG;
      if (!link.virtual && !link.chat) { // real input: warn when the sound card level is wrong
        const db = 20 * Math.log10((rx.level || 0) + 1e-9);
        if (db > -3) { right += '  CLIP!'; rightFg = C.WARN; } else if (db < -50) right += '  LOW IN';
      }
    }
    scr.box(x, y, w, h, { title: 'WATERFALL', right, rightFg });
    const iw = w - 2, ih = h - 2;
    const col = (f) => Math.round(((f - WF_LO) / (WF_HI - WF_LO)) * (iw - 1));
    // markers row
    const rc = col(rxFreq), tc = col(S.tone);
    for (let i = 0; i < iw; i++) scr.cell(x + 1 + i, y + 1, i % 2 ? '·' : ' ', C.FAINT);
    // labels point away from each other so they never overlap
    const rxRight = rc >= tc;
    if (tc >= 0 && tc < iw) { scr.cell(x + 1 + tc, y + 1, '▼', C.WARN); scr.put(rxRight ? x - 2 + tc : x + 2 + tc, y + 1, 'TX', C.WARN); }
    if (deepOn()) { // DeepCW: a letter on each station's pitch instead of the RX marker
      for (const st of deep.stations) { const c = col(st.hz); if (c >= 0 && c < iw) scr.cell(x + 1 + c, y + 1, st.id, st.active ? C.HI : C.DIM); }
    } else if (rc >= 0 && rc < iw) { scr.cell(x + 1 + rc, y + 1, '▼', C.ACC); scr.put(rxRight ? x + 2 + rc : x - 2 + rc, y + 1, 'RX', C.ACC); }
    // rows
    const rowsN = ih - 1;
    for (let r = 0; r < rowsN; r++) {
      const row = wf[r];
      if (!row) break;
      for (let i = 0; i < iw; i++) {
        const k0 = Math.floor((i * WF_N) / iw), k1 = Math.max(k0 + 1, Math.floor(((i + 1) * WF_N) / iw));
        let v = 0;
        for (let k = k0; k < k1; k++) if (row[k] > v) v = row[k];
        if (v < 0.08) continue;
        const ch = RAMP[Math.min(RAMP.length - 1, Math.floor(v * RAMP.length))];
        const fg = v < 0.3 ? C.FAINT : v < 0.55 ? C.DIM : v < 0.85 ? C.FG : C.HI;
        scr.cell(x + 1 + i, y + 2 + r, ch, fg);
      }
    }
    // scale
    const sy = y + h - 1;
    const stepF = iw < 50 ? 400 : 200;
    for (let f = 200; f <= 1400; f += stepF) {
      const c = col(f);
      const lbl = String(f);
      scr.put(clamp(x + 1 + c - (lbl.length >> 1), x + 1, x + w - 1 - lbl.length), sy, lbl, C.DIM);
    }
  }

  // Lay text out in letter columns for MORSE UNDER TEXT. Returns rows of {t: letters, m: codes}.
  // Words are kept whole; a word wider than the whole line is split between letters.
  function morseRows(text, width, firstOff) {
    const words = [];
    let cur = [];
    for (let i = 0; i < text.length;) {
      const t = SG.Morse.tokenAt(text, i);
      i += t.len;
      if (t.tok === ' ') { if (cur.length) words.push(cur); cur = []; continue; }
      const m = t.code ? t.code.replace(/\./g, '•').replace(/-/g, '▬') : '';
      cur.push({ t: t.tok, m, w: Math.max(t.tok.length, m.length) + 1 });
    }
    if (cur.length) words.push(cur);
    const rows = [];
    let row = { t: '', m: '' }, room = width - firstOff;
    const put = (c) => { row.t += c.t.padEnd(c.w); row.m += c.m.padEnd(c.w); };
    const next = () => { rows.push(row); row = { t: '', m: '' }; room = width; };
    for (const wd of words) {
      const ww = wd.reduce((a, c) => a + c.w, 0);
      if (row.t && ww > room) next();
      for (const c of wd) {
        if (c.w > room && row.t) next();
        put(c); room -= c.w;
      }
      row.t += '   '; row.m += '   '; room -= 3; // word gap
    }
    rows.push(row);
    return rows.map((r) => ({ t: r.t.trimEnd(), m: r.m.trimEnd() }));
  }

  function drawLog(x, y, w, h, now) {
    const iw = w - 4, ih = h - 2;
    scr.box(x, y, w, h, { title: 'DECODED TRAFFIC', right: logScroll ? 'SCROLLED ▲' + logScroll : 'LIVE', rightFg: logScroll ? C.ACC : C.DIM });
    if (ih < 1) return;
    const lines = [];
    const tw = iw - 10;
    for (const e of log) {
      const tag = e.kind === 'rx' ? '◂' : e.kind === 'tx' ? '▸' : '■';
      const col = e.kind === 'rx' ? C.FG : e.kind === 'tx' ? C.ACC : C.DIM;
      const time = new Date(e.time).toTimeString().slice(0, 5);
      const text = e.text;
      if (!text.length) continue;
      const name = e.who ? e.who.toUpperCase().slice(0, 24) + ': ' : '';
      if (S.mshow !== 'OFF' && e.kind !== 'sys') {
        // MORSE UNDER TEXT: each letter gets a column as wide as its code, code on the row below
        const rows = morseRows(text, tw, name.length);
        rows.forEach((r, k) => {
          const first = k === 0, last = k === rows.length - 1;
          lines.push({ first, name: first ? name : '', time, tag, col, s: r.t, last, e });
          lines.push({ morse: true, off: first ? name.length : 0, s: r.m, last, e });
        });
        continue;
      }
      let i = 0, first = true;
      while (i < text.length || first) {
        const room = tw - (first ? name.length : 0);
        lines.push({ first, name: first ? name : '', time, tag, col, s: text.slice(i, i + room), last: i + room >= text.length, e });
        i += room; first = false;
      }
    }
    logScroll = Math.min(logScroll, Math.max(0, lines.length - ih));
    const start = Math.max(0, lines.length - ih - logScroll);
    const vis = lines.slice(start, start + ih);
    if (!vis.length) {
      scr.center(y + Math.floor(h / 2), rx ? 'LISTENING ON ' + rxFreq.toFixed(0) + ' HZ  //  NO TRAFFIC YET' : 'OFFLINE', C.DIM);
    }
    vis.forEach((l, j) => {
      const yy = y + 1 + j;
      if (l.morse) {
        scr.put(x + 10 + l.off, yy, l.s, C.DIM);
        if (l.last && l.e === log[log.length - 1] && l.e.kind === 'rx' && !logScroll && rxSym) scr.put(x + 10 + l.off + l.s.length + (l.s ? 1 : 0), yy, rxSym.replace(/\./g, '•').replace(/-/g, '▬'), C.FG);
        return;
      }
      if (l.first) {
        scr.put(x + 2, yy, l.time, C.FAINT);
        scr.put(x + 8, yy, l.tag, l.col);
      }
      if (l.name) scr.put(x + 10, yy, l.name, l.e.kind === 'tx' ? C.DIM : C.HI);
      scr.put(x + 10 + l.name.length, yy, l.s, l.col);
      if (l.last && l.e === log[log.length - 1] && l.e.kind === 'rx' && !logScroll) {
        const cx = x + 10 + l.name.length + l.s.length;
        if (rxSym && S.mshow === 'OFF') scr.put(cx, yy, rxSym, C.DIM);
        else if (blink(400)) scr.cell(cx, yy, '█', C.FG);
      }
    });
  }

  function scanText(now) {
    if (S.sdrScan === 'OFF') return ['SCAN OFF  [MMB] TURNS IT ON', C.DIM];
    if (!sdr || !sdr.live) return ['SCAN WAITING FOR RECEIVER', C.DIM];
    const step = !(scope.status === 'LIVE' || scope.status === 'CONNECTING');
    if (scan.state === 'HOLD') {
      const q = (now - scan.lastAct) / 1000;
      return ['SCAN HOLD ' + scan.f.toFixed(2) + (q > 3 ? '  QUIET ' + Math.floor(q) + 'S' : '  [LMB] NEXT'), C.HI];
    }
    if (step) return ['SCAN STEPPING ' + S.sdrBand + ' (NO WATERFALL)', C.ACC];
    if (!scope.warm(now)) return ['SCAN LOOKING AT ' + S.sdrBand + '...', C.ACC];
    return ['SCAN SEARCHING ' + S.sdrBand + (blink(300) ? ' ▒' : ' ░'), C.ACC];
  }

  // one row: the whole CW part of the band, loud spots brighter, keyed stations marked
  function drawBandStrip(x, y, w, now) {
    const [lo, hi] = scope.live ? scope.segment : seg();
    const L = String(Math.round(lo)), R = String(Math.round(hi));
    const n = w - L.length - R.length - 2;
    if (n < 10) return;
    scr.put(x, y, L, C.DIM);
    scr.put(x + w - R.length, y, R, C.DIM);
    const x0 = x + L.length + 1;
    const col = (f) => Math.round(((f - lo) / (hi - lo)) * (n - 1));
    if (!scope.live) {
      for (let c = 0; c < n; c++) scr.cell(x0 + c, y, c % 2 ? '·' : ' ', C.FAINT);
    } else {
      const lv = scope.strip(n);
      for (let c = 0; c < n; c++) {
        const v = lv[c];
        scr.cell(x0 + c, y, v < 0.08 ? '·' : RAMP[Math.min(RAMP.length - 1, 1 + Math.floor(v * (RAMP.length - 1)))], v < 0.08 ? C.FAINT : v > 0.5 ? C.FG : C.DIM);
      }
      for (const sg of scope.signals) {
        const c = col(sg.f);
        if (c >= 0 && c < n) scr.cell(x0 + c, y, wasVisited(sg.f, now) ? '▪' : '■', C.HI);
      }
    }
    // where we are listening
    const lc = col(S.sdrFreq + (rxFreq || S.tone) / 1000);
    if (lc >= 0 && lc < n) scr.cell(x0 + lc, y, '▲', C.WARN);
  }

  function drawSdr(x, y, w, h) {
    const now = performance.now();
    const st = sdr && sdr.station;
    const status = sdr ? sdr.status : 'IDLE';
    scr.box(x, y, w, h, { double: true, fg: C.FG, title: 'WEB SDR // RECEIVE ONLY', right: status, rightFg: status === 'LIVE' ? C.HI : C.ACC });
    const iw = w - 4;
    scr.put(x + 2, y + 1, 'VIA ', C.DIM);
    scr.put(x + 6, y + 1, (st ? st.loc.toUpperCase() : '-').slice(0, iw - 4), C.FG);
    const rssi = sdr ? sdr.rssi : -127;
    const su = clamp((rssi + 127) / 6, 0, 15); // S9 = -73 dBm, 6 dB per S unit
    const sl = su >= 9 ? 'S9+' + Math.round((su - 9) * 6) : 'S' + Math.floor(su);
    scr.put(x + 2, y + 2, 'DIAL ', C.DIM);
    scr.put(x + 7, y + 2, S.sdrFreq.toFixed(2) + ' KHZ', C.HI);
    scr.put(x + 21, y + 2, bandOf(S.sdrFreq).slice(0, 5), C.ACC);
    scr.put(x + 27, y + 2, 'SIG ' + bar(su / 12, 10) + ' ' + sl, C.FG);
    const [txt, fg] = scanText(now);
    if (h >= 7) {
      scr.put(x + 2, y + 3, 'SIGNAL AT ', C.DIM);
      scr.put(x + 12, y + 3, (S.sdrFreq + rxFreq / 1000).toFixed(2) + ' KHZ', C.FG);
      scr.put(x + 27, y + 3, txt.slice(0, Math.max(0, iw - 25)), fg);
      drawBandStrip(x + 2, y + 4, iw, now);
      const net = sdr && sdr.live ? 'NET BUFFER ' + sdr.buffered.toFixed(1) + 'S' + (sdr.under ? '  DROPOUTS ' + sdr.under : '') : '';
      scr.put(x + 2, y + 5, net, sdr && sdr.under ? C.WARN : C.DIM);
      const cnt = scope.live ? scope.signals.length + ' SENDING' : '';
      scr.put(x + w - 2 - cnt.length, y + 5, cnt, C.DIM);
    } else {
      scr.put(x + 2, y + 3, txt.slice(0, iw), fg);
      if (h >= 6) drawBandStrip(x + 2, y + 4, iw, now);
    }
  }

  function drawTx(x, y, w, h, now) {
    if (link.websdr) { drawSdr(x, y, w, h); return; }
    const auto = S.input === 'AUTO';
    const right = auto ? (sender && sender.queued ? 'QUEUE ' + sender.queued : 'IDLE') : 'YOU ~' + (manualDec ? Math.round(manualDec.wpm) : 0) + ' WPM';
    scr.box(x, y, w, h, { double: true, fg: C.FG, title: auto ? 'TRANSMIT // AUTO TRANSLATE' : 'TRANSMIT // MANUAL KEY', right, rightFg: C.ACC });
    const iw = w - 4;
    if (!sender) return;
    if (auto) {
      const { sentTo, air } = sender.current();
      const text = sender.text;
      const avail = iw - 3;
      const start = Math.max(0, text.length - avail);
      scr.put(x + 2, y + 1, '>', C.HI);
      for (let i = start; i < text.length; i++) {
        const cx = x + 4 + i - start;
        const onAir = air && i >= air.i0 && i < air.i1;
        if (onAir) scr.cell(cx, y + 1, text[i], C.BG, C.WARN);
        else scr.cell(cx, y + 1, text[i], i < sentTo ? C.DIM : C.HI);
      }
      if (blink()) scr.cell(x + 4 + text.length - start, y + 1, '█', C.ACC);
      // on-air element display
      if (air && air.code) {
        scr.put(x + 2, y + 2, 'ON AIR ', C.WARN);
        scr.put(x + 9, y + 2, pad(air.tok, 5), C.HI);
        const dit = Morse.ditMs(S.wpm);
        let t = air.t0, cx = x + 15;
        for (const el of air.code) {
          const len = el === '.' ? dit : dit * 3;
          const st = now < t ? C.DIM : now < t + len ? C.HI : C.FG;
          const s = el === '.' ? '█' : '███';
          scr.put(cx, y + 2, s, st === C.HI ? C.WARN : st);
          cx += s.length + 1;
          t += len + dit;
        }
        scr.put(cx + 2, y + 2, air.code, C.DIM);
      } else {
        scr.put(x + 2, y + 2, sender.queued ? 'KEYING UP...' : 'STANDBY // TYPE ON THE KEYBOARD', C.DIM);
      }
      scr.put(x + 2, y + 3, '[ENTER] SPACE  [BKSP] DELETE  [DEL] ABORT  <SK> <AR> <KN> = PROSIGNS', C.DIM);
    } else {
      const down = link.keyIsDown;
      const tail = manualText.slice(-(iw - 12));
      scr.put(x + 2, y + 1, '>', C.HI);
      scr.put(x + 4, y + 1, tail, C.HI);
      scr.put(x + 4 + tail.length, y + 1, manualSym, C.ACC);
      if (!manualSym && blink()) scr.cell(x + 4 + tail.length, y + 1, '█', C.ACC);
      const kw = Math.min(30, iw - 30);
      const kx = x + 2;
      if (down) {
        scr.put(kx, y + 2, '▐' + '█'.repeat(kw) + '▌', C.WARN);
        scr.put(kx + Math.floor(kw / 2) - 4, y + 2, ' KEY DOWN ', C.BG, C.WARN);
      } else {
        scr.put(kx, y + 2, '─'.repeat(kw + 2), C.FAINT);
        scr.put(kx + Math.floor(kw / 2) - 3, y + 2, ' KEY UP ', C.DIM);
      }
      // press-length meter: where the current/last mark lands vs. dit/dah
      const dit = manualDec.dit;
      const dur = down ? now - keyDownT : lastMarkMs;
      const mw = Math.min(40, iw - kw - 20);
      const mx = kx + kw + 6;
      const full = dit * 5;
      const k = Math.round(clamp(dur / full, 0, 1) * mw);
      const split = Math.round((2 / 5) * mw);
      scr.put(mx - 4, y + 2, 'LEN', C.DIM);
      for (let i = 0; i < mw; i++) scr.cell(mx + i, y + 2, i < k ? '█' : i === split ? '│' : '░', i < k ? (i < split ? C.FG : C.ACC) : i === split ? C.HI : C.FAINT);
      scr.put(x + 2, y + 3, 'LMB / SPACE = KEY', C.DIM);
      scr.put(mx + 1, y + 3, 'DIT', C.DIM);
      scr.put(mx + split + 2, y + 3, 'DAH', C.DIM);
    }
  }

  // ---- reference ----
  let refScroll = 0;
  function drawRef() {
    const W = scr.cols, H = scr.rows;
    header();
    scr.box(1, 1, W - 2, H - 3, { double: true, fg: C.FG, title: 'MORSE REFERENCE // ITU-R M.1677-1' });
    const entries = Object.keys(Morse.TABLE).map((k) => [k, Morse.TABLE[k]])
      .concat(Object.keys(Morse.PROSIGNS).map((k) => [k, Morse.PROSIGNS[k]]));
    const cw = 19;
    const ncol = Math.max(1, Math.floor((W - 6) / cw));
    const nrow = Math.ceil(entries.length / ncol);
    const visRows = H - 9;
    refScroll = Math.min(refScroll, Math.max(0, nrow - visRows));
    for (let r = 0; r < Math.min(nrow, visRows); r++) {
      for (let c = 0; c < ncol; c++) {
        const e = entries[c * nrow + r + refScroll];
        if (!e || c * nrow + r + refScroll >= (c + 1) * nrow) continue;
        const px = 4 + c * cw, py = 3 + r;
        scr.put(px, py, pad(e[0], 6), C.HI);
        let gx = px + 6;
        for (const el of e[1]) { scr.put(gx, py, el === '.' ? '▪' : '▬', C.FG); gx += 1; }
      }
    }
    const ry = H - 5;
    scr.put(4, ry, 'TIMING  DIT = 1   DAH = 3   GAP IN LETTER = 1   LETTER GAP = 3   WORD GAP = 7', C.ACC);
    scr.put(4, ry + 1, 'DIT LENGTH (MS) = 1200 / WPM   //   AT ' + S.wpm + ' WPM ONE DIT = ' + Math.round(1200 / S.wpm) + ' MS', C.DIM);
    footer('[WHEEL] SCROLL  [CLICK] BACK');
  }

  function drawHalt(now) {
    const H = scr.rows;
    scr.center(Math.floor(H / 2) - 2, 'SYSTEM HALTED', C.HI);
    scr.center(Math.floor(H / 2), link.hw.available ? 'SPARKGAP HAS CLOSED THE RADIO LINK.' : 'IT IS NOW SAFE TO TURN OFF YOUR TERMINAL.', C.DIM);
    if (blink(800)) scr.center(Math.floor(H / 2) + 3, '[ CLICK TO REBOOT ]', C.FAINT);
  }

  // ---------------- main loop ----------------
  let lastFrame = 0, lastWf = 0, lastTrack = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (now - lastFrame < 1000 / 40) return;
    lastFrame = now;
    if (engaged && audio.running) {
      if (now - lastWf > 70) { pushWaterfall(); lastWf = now; }
      if (now - lastTrack > 100) { trackFreq(now); scanTick(now); lastTrack = now; }
      if (manualDec) manualDec.tick(now);
    }
    if (isGlass()) return; // the glass interface draws itself
    scr.clear();
    switch (app.view) {
      case 'boot': drawBoot(now); break;
      case 'menu': drawMenu(now); break;
      case 'console': drawConsole(now); break;
      case 'ref': drawRef(now); break;
      case 'halt': drawHalt(now); break;
    }
    // block cursor
    if (app.view !== 'boot' && now - mouse.t < 2500 && mouse.x >= 0) scr.invert(mouse.x, mouse.y);
    scr.render();
  }

  // ---------------- for the glass interface (aero.js) ----------------
  app.ui = {
    S, save, MENU, isGlass, log, wf, WF_N, WF_LO, WF_HI, secret, Morse,
    itemValue, adjust, activate, applyItem, off: isRadioOnly,
    // theme switch from the glass settings page: open the terminal settings on the same item
    menuTo(key) { const i = MENU.findIndex((it) => it.key === key); if (i >= 0) sel = i; editing = false; go('menu'); },
    get rx() { return rx; }, get rxFreq() { return rxFreq; }, get sender() { return sender; },
    get engaged() { return engaged; }, get engaging() { return engaging; }, get bootErr() { return bootErr; },
    get manualText() { return manualText; }, get manualSym() { return manualSym; }, get manualWpm() { return manualDec ? manualDec.wpm : 0; },
    get rxSym() { return rxSym; }, get deep() { return deepOn() ? deep : null; }, get mcAcct() { return mcAcct; }, get mcBusy() { return mcBusy; },
    engage, toggleInput, manualKey, typeChar, linkName, txOnNow, scanNext, scanToggle, tuneSdr, sdrLabel, scanText,
    abort: () => { if (sender) { sender.abort(); app.sys('TX ABORTED'); } },
    clearLog: () => { log.length = 0; manualText = ''; app.sys('LOG CLEARED'); },
  };

  applyLook();
  scr.glitch = 0;
  link.detect().then(() => { bootT0 = performance.now(); bootLinesCache = null; });
  requestAnimationFrame(frame);
})();
