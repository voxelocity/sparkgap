// SPARKGAP — THEME = GLASS BLUE / GREEN / PINK: a bold, slightly hackery Aero device UI for a cyberdeck.
// A separate HTML interface instead of the terminal. It drives the same app underneath
// (app.ui in app.js), so everything else works the same.
//
// Made for a small screen and a rotary encoder (which the browser sees as a scroll wheel plus a click):
//   turn  = move the highlight
//   press = choose it. On a value (speed, a setting...), press starts editing, turning changes it,
//           press again finishes. MESSAGE opens a turn-to-pick letter wheel. KEY: hold the knob down.
//   right click / Esc = back
// A keyboard types messages straight in, and a mouse or touch screen works too.
(function () {
  'use strict';
  const SG = window.SG, app = SG && SG.app;
  const root = document.getElementById('glass');
  if (!app || !app.ui || !root) return;
  const U = app.ui, S = U.S, link = app.link;

  // ---------- helpers ----------
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const $ = (sel) => root.querySelector(sel);
  const setText = (sel, v) => { const e = $(sel); if (e && e.textContent !== v) e.textContent = v; };
  const KEEP = /\b(tx|rx|sdr|cw|cq|wpm|hz|khz|db|ptt|vox|usb|rts|dtr|gpio|qrm|qsb|ms|vail|zz9bot|ok|crt|tv)\b/g;
  const sentence = (s) => String(s || '').toLowerCase().replace(/(^|[.!?]\s+)(\w)/g, (m, a, c) => a + c.toUpperCase())
    .replace(KEEP, (w) => (w === 'vail' ? 'Vail' : w === 'khz' ? 'kHz' : w === 'hz' ? 'Hz' : w === 'db' ? 'dB' : w === 'wpm' || w === 'ms' ? w : w.toUpperCase()));
  const lower = (s) => String(s || '').toLowerCase();
  const item = (label) => U.MENU.find((it) => it.label === label);
  const setOpt = (it, v) => { S[it.key] = v; U.save(); U.applyItem(it); };
  const colorOf = () => (String(S.theme).split(' ')[1] || 'BLUE');

  // ---------- layout ----------
  root.innerHTML = `
    <div class="y-status">
      <span class="y-logo">SPARKGAP</span>
      <span class="y-where" id="y-where"></span>
      <span class="y-read" id="y-hz"></span>
      <span class="y-read" id="y-wpm"></span>
      <span class="y-bars" id="y-bars"></span>
      <span class="y-lamp" id="y-rx">RX</span><span class="y-lamp tx" id="y-tx">TX</span>
      <span class="y-clock" id="y-clock"></span>
    </div>
    <main class="y-page y-console" data-page="console">
      <div class="y-wf"><canvas id="y-wf"></canvas></div>
      <div class="y-logbox"><canvas class="y-mosaic" id="y-mosaic"></canvas><div class="y-log" id="y-log"></div></div>
      <div class="y-draft" id="y-draft"></div>
      <div class="y-keys gloss" id="y-keys"></div>
    </main>
    <main class="y-page y-menu" data-page="menu">
      <div class="y-head"><h1>MENU</h1><span>sparkgap:~/menu$</span></div>
      <div class="y-list" id="y-list"></div>
    </main>
    <main class="y-page y-codes" data-page="codes">
      <div class="y-head"><h1>MORSE CODE</h1><span>sparkgap:~/codes$</span></div>
      <div id="y-codes-back"></div>
      <div class="y-grid" id="y-grid"></div>
    </main>
    <div class="y-foot" id="y-foot"></div>
    <div class="y-picker gloss" id="y-picker"><div class="y-pk-title" id="y-pk-title"></div><div class="y-pk-text"><span id="y-pk-text"></span></div></div>
    <div class="y-toast gloss" id="y-toast"></div>
    <div class="y-crt"><i class="s"></i><i class="m"></i><i class="r"></i><i class="f"></i><i class="v"></i></div>
    <div class="y-welcome" id="y-welcome">
      <div class="y-logo">SPARKGAP</div>
      <p id="y-hello-sub"></p>
      <div class="y-go" id="y-start">PRESS TO START</div>
      <p class="y-err" id="y-err"></p>
    </div>`;
  { const b = $('#y-bars'); for (let i = 0; i < 8; i++) { const c = el('i'); c.style.height = 25 + i * 75 / 7 + '%'; b.appendChild(c); } }

  // ================= the knob =================
  // Every control the knob can reach is a "stop": an element with data-f (a stable id) and
  // ._f = { kind, ... }. kinds: btn (press acts), hold (morse key), adj (press to edit, turn
  // to change), scroll (press to edit, turn to scroll), text (press opens the letter wheel).
  let page = 'console', armed = 0; // armed: shutdown waits for a second press
  const focus = { console: 'sk:msg', menu: 'm:back', codes: 'c:back' };
  let editing = false, picker = null, held = null, lastEl = null;
  let pend = null; // a choice turned through that only applies on press (theme, chat room)
  const welcome = $('#y-welcome');
  function stop(e, id, kind, o) { e.dataset.f = id; e._f = Object.assign({ kind }, o || {}); return e; }
  const welcomeOn = () => welcome.classList.contains('on');
  function stops() { return Array.from(root.querySelectorAll('.y-page.on [data-f]')); }
  function cur() { return root.querySelector('.y-page.on [data-f="' + CSS.escape(focus[page]) + '"]'); }
  function setFocus(id) { if (id === focus[page]) return; endEdit(false); armed = 0; focus[page] = id; }
  function endEdit(apply) {
    if (!editing) return;
    editing = false;
    const e = cur(), f = e && e._f;
    if (f && apply && f.finish) f.finish();
    else if (f && !apply && f.cancel) f.cancel();
  }
  function turn(d) { // d = +1 for a turn "down" (next), -1 for "up"
    if (welcomeOn()) return;
    if (picker) return;
    const e = cur();
    if (editing && e) { if (e._f.kind === 'scroll') e._f.scroll(d); else e._f.adjust(-d); return; }
    const L = stops();
    if (!L.length) return;
    let i = L.indexOf(e);
    i = i < 0 ? 0 : Math.max(0, Math.min(L.length - 1, i + d));
    setFocus(L[i].dataset.f);
  }
  function press(down) {
    if (welcomeOn()) { if (down) startOrReload(); return; }
    if (picker) { if (down) pickPress(); return; }
    if (!down) { if (held) { held.up(); held = null; } return; }
    const e = cur();
    if (!e) return;
    const f = e._f;
    if (f.kind === 'hold') { f.down(); held = f; }
    else if (f.kind === 'btn') f.press();
    else if (f.kind === 'text') openPicker(f.picker());
    else if (f.kind === 'adj' || f.kind === 'scroll') {
      if (editing) endEdit(true);
      else { editing = true; if (f.begin) f.begin(); }
    }
  }
  function back() {
    if (picker) { closePicker(); return; }
    if (editing) { endEdit(false); return; }
    show(page === 'codes' ? 'menu' : page === 'menu' ? 'console' : 'menu');
  }
  function pendingOpts(it, redraw) {
    return {
      begin() { pend = { key: it.key, val: S[it.key] }; redraw(); },
      adjust(v) {
        const o = it.opts, now = pend && pend.key === it.key ? pend.val : S[it.key];
        pend = { key: it.key, val: o[(o.indexOf(now) + v + o.length) % o.length] };
        redraw();
      },
      finish() { const p = pend; pend = null; if (p && p.key === it.key && p.val !== S[it.key]) setOpt(it, p.val); redraw(); },
      cancel() { pend = null; redraw(); },
    };
  }
  function unmark() { if (lastEl) lastEl.classList.remove('y-focus', 'y-edit'); lastEl = null; }
  function paintFocus() {
    let e = welcomeOn() ? null : cur();
    if (!e && !welcomeOn()) { const L = stops(); if (L.length) { e = L[0]; focus[page] = e.dataset.f; editing = false; } }
    if (e !== lastEl) {
      if (lastEl) lastEl.classList.remove('y-focus', 'y-edit');
      lastEl = e;
      if (e) { e.classList.add('y-focus'); e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    }
    if (e) { if (e.classList.contains('y-edit') !== editing) e.classList.toggle('y-edit', editing); }
    const f = e && e._f;
    const parts = welcomeOn() ? [['press', 'start']]
      : picker ? [['keyboard', 'type'], ['enter / press', lower(picker.done)], ['esc / back', 'cancel']]
      : editing ? [['turn', f && f.kind === 'scroll' ? 'scroll' : 'change'], ['press', 'done'], ['back', 'cancel']]
      : f && f.kind === 'hold' ? [['hold press', 'key morse'], ['turn', 'move']]
      : [['turn', 'move'], ['press', f && f.kind === 'text' ? 'write' : f && (f.kind === 'adj' || f.kind === 'scroll') ? 'edit' : 'select'], ['back', page === 'console' ? 'menu' : 'return']];
    const sig = JSON.stringify(parts);
    const foot = $('#y-foot');
    if (foot.dataset.sig !== sig) {
      foot.dataset.sig = sig;
      foot.textContent = '';
      for (const [k, v] of parts) { const s = el('span'); s.append(el('b', null, k), v); foot.appendChild(s); }
    }
  }
  function show(id) {
    if (picker) closePicker();
    endEdit(false);
    page = id;
    for (const m of root.querySelectorAll('.y-page')) m.classList.toggle('on', m.dataset.page === id);
    if (id === 'menu') buildMenu();
    if (id === 'codes') buildCodes();
    unmark();
  }

  // ---------- typing with the real keyboard ----------
  // WRITE (or a text setting) opens a typing line: type on the keyboard plugged into the Pi,
  // Enter or a knob press sends / saves, Esc or right click cancels.
  function openPicker(cfg) {
    picker = Object.assign({ text: '', max: 200 }, cfg);
    $('#y-picker').classList.add('on');
    root.classList.add('y-typing');
    renderPicker();
  }
  function closePicker() { picker = null; $('#y-picker').classList.remove('on'); root.classList.remove('y-typing'); }
  function pickPress() { const p = picker; closePicker(); p.finish(p.text); }
  function renderPicker() {
    setText('#y-pk-title', picker.title + '  //  type on the keyboard · enter ' + lower(picker.done) + 's · esc cancels');
    setText('#y-pk-text', picker.mask ? '•'.repeat(Array.from(picker.text).length) : picker.text);
  }
  function typeInto(k) {
    if (k === 'Backspace') picker.text = Array.from(picker.text).slice(0, -1).join('');
    else {
      const c = picker.upper ? k.toUpperCase() : k;
      if (!picker.allow(c) || Array.from(picker.text).length >= picker.max) return;
      picker.text += c;
    }
    if (picker.live) picker.live(picker.text);
    renderPicker();
  }

  // ---------- waterfall ----------
  const wfc = $('#y-wf'), wctx = wfc.getContext('2d');
  let LUT = null, ink = { a: '#3ab8ff', muted: '#8fb3da' };
  function hex(v) { v = String(v).trim().replace('#', ''); if (v.length === 3) v = v.replace(/./g, '$&$&'); const n = parseInt(v, 16) || 0; return [n >> 16, (n >> 8) & 255, n & 255]; }
  function makeLut() {
    const cs = getComputedStyle(root);
    const c = (n) => hex(cs.getPropertyValue(n));
    ink = { a: cs.getPropertyValue('--a').trim(), muted: cs.getPropertyValue('--muted').trim() };
    // light screen: strong signals go dark. dark screen (GLASS MODE): they glow brighter
    const st = [[0, ...c('--wf1'), 0], [0.3, ...c('--wf1'), 0.6], [0.6, ...c('--wf2'), 1], [0.85, ...c('--wf3'), 1], [1, ...c('--wf4'), 1]];
    const out = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = i / 255;
      let k = 0;
      while (k < st.length - 2 && v > st[k + 1][0]) k++;
      const a = st[k], b = st[k + 1], f = (v - a[0]) / (b[0] - a[0]);
      for (let ch = 0; ch < 4; ch++) out[i * 4 + ch] = (a[ch + 1] + (b[ch + 1] - a[ch + 1]) * f) * (ch === 3 ? 255 : 1);
    }
    LUT = out;
  }
  // Sideways: time runs left to right (newest on the right, so morse reads like the text below it),
  // frequency runs up the side. app.js keeps ~3 s of rows; this keeps a longer strip of its own.
  const HIST = 180;
  const hist = [];
  let lastRow = null;
  const small = document.createElement('canvas');
  small.width = HIST; small.height = U.WF_N;
  const sctx = small.getContext('2d');
  const img = sctx.createImageData(HIST, U.WF_N);
  function drawWf() {
    if (!LUT) makeLut();
    if (U.wf[0] && U.wf[0] !== lastRow) { lastRow = U.wf[0]; hist.unshift(lastRow); if (hist.length > HIST) hist.pop(); }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(wfc.clientWidth * dpr), H = Math.round(wfc.clientHeight * dpr);
    if (!W || !H) return;
    if (wfc.width !== W || wfc.height !== H) { wfc.width = W; wfc.height = H; }
    const d = img.data, N = U.WF_N;
    d.fill(0);
    hist.forEach((row, i) => {
      const x = HIST - 1 - i;
      for (let k = 0; k < N; k++) {
        const j = Math.round(row[k] * 255) * 4, o = ((N - 1 - k) * HIST + x) * 4;
        d[o] = LUT[j]; d[o + 1] = LUT[j + 1]; d[o + 2] = LUT[j + 2]; d[o + 3] = LUT[j + 3];
      }
    });
    sctx.putImageData(img, 0, 0);
    wctx.clearRect(0, 0, W, H);
    wctx.imageSmoothingEnabled = true;
    const left = 46 * dpr, right = W - 30 * dpr;
    wctx.drawImage(small, 0, 0, HIST, N, left, 0, right - left, H);
    const y = (f) => H - ((f - U.WF_LO) / (U.WF_HI - U.WF_LO)) * H;
    wctx.font = `700 ${9 * dpr}px Orbitron, "Segoe UI", sans-serif`;
    wctx.textBaseline = 'middle';
    wctx.textAlign = 'left';
    wctx.fillStyle = ink.muted;
    for (let f = 400; f <= 1200; f += 400) wctx.fillText(f + ' HZ', 4 * dpr, y(f));
    const pin = (f, col, label) => {
      const py = y(f);
      wctx.fillStyle = col;
      wctx.globalAlpha = 0.3; wctx.fillRect(left, py - 1 * dpr, right - left, 2 * dpr); wctx.globalAlpha = 1;
      wctx.fillRect(right + 2 * dpr, py - 6 * dpr, 26 * dpr, 12 * dpr);
      wctx.textAlign = 'center';
      wctx.fillStyle = label === 'TX' ? '#1a0d00' : '#fff'; wctx.fillText(label, right + 15 * dpr, py + 0.5 * dpr);
    };
    pin(S.tone, '#ffb020', 'TX');
    const deep = U.deep;
    if (deep) for (const st of deep.stations) pin(st.hz, st.active ? ink.a : ink.muted, st.id); // DeepCW: one letter per station
    else if (U.rx) pin(U.rxFreq, ink.a, 'RX');
  }

  // ---------- traffic log ----------
  const logEl = $('#y-log');
  let logSig = '';
  // MORSE UNDER TEXT: every letter sits over its own dots and dashes. Words stay together when
  // a line wraps. Built once per message and reused until that message grows.
  const morseCache = new WeakMap();
  // dots and dashes drawn as small marks, so a code is about as wide as its letter
  function marks(code) {
    const m = el('i', 'mk');
    for (const c of code) m.appendChild(el('s', c === '.' ? 'd' : 'h'));
    return m;
  }
  function morseText(e) {
    const hit = morseCache.get(e);
    if (hit && hit.text === e.text) return hit.node;
    const box = el('span', 'mt');
    let word = null;
    for (let i = 0; i < e.text.length;) {
      const t = U.Morse.tokenAt(e.text, i);
      i += t.len;
      if (t.tok === ' ') { word = null; continue; }
      if (!word) { word = el('span', 'mw'); box.appendChild(word); }
      const cell = el('span', 'mc');
      cell.appendChild(el('b', null, t.tok));
      cell.appendChild(t.code ? marks(t.code) : el('i', 'mk'));
      word.appendChild(cell);
    }
    morseCache.set(e, { text: e.text, node: box });
    return box;
  }

  function drawLog() {
    const L = U.log, last = L[L.length - 1];
    const live = last && last.kind === 'rx' ? U.rxSym : '';
    const sig = S.mshow + '|' + L.length + '|' + (last ? last.time + ':' + last.text.length + ':' + (last.who || '') : '') + '|' + live + '|' + (L[0] ? L[0].time : '');
    if (sig === logSig) return;
    logSig = sig;
    const reading = editing && focus.console === 'sk:log';
    const stick = !reading && logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 60;
    logEl.textContent = '';
    if (!L.length) logEl.appendChild(el('div', 'y-empty', '// no traffic yet'));
    for (const e of L.slice(-150)) {
      if (!e.text) continue;
      const line = el('div', 'y-line ' + e.kind);
      line.appendChild(el('span', 't', new Date(e.time).toTimeString().slice(0, 5)));
      if (e.kind === 'sys') line.appendChild(el('span', null, '// ' + lower(e.text)));
      else {
        line.appendChild(el('span', 'n', e.who || (e.kind === 'tx' ? 'YOU' : 'RX')));
        if (S.mshow === 'OFF') line.appendChild(el('span', null, e.text));
        else { line.classList.add('m'); line.appendChild(morseText(e)); }
        if (e === last && e.kind === 'rx') line.appendChild(el('span', 'y-live', live || ''));
      }
      logEl.appendChild(line);
    }
    if (stick) logEl.scrollTop = logEl.scrollHeight;
  }

  // ---------- draft line: what you are writing, or what is going out ----------
  let draft = '';
  function sendText(t) {
    t = String(t).toUpperCase().split('').filter((c) => c === ' ' || c === '<' || c === '>' || U.Morse.code(c)).join('').trim();
    if (!t) return;
    for (const c of t + ' ') U.typeChar(c);
  }
  function drawDraft() {
    const box = $('#y-draft');
    box.style.display = link.websdr ? 'none' : '';
    if (link.websdr) return;
    const sd = U.sender;
    let sig, build;
    if (sd && (sd.queued || sd.current().air)) {
      const { sentTo, air: on } = sd.current();
      const text = sd.text;
      const from = Math.max(0, Math.min(sentTo, text.length) - 16);
      sig = 'tx' + text.slice(from) + sentTo + (on ? on.i0 : '');
      build = () => { box.appendChild(el('span', 'p', 'TX> ')); for (let i = from; i < text.length; i++) box.appendChild(el('span', on && i >= on.i0 && i < on.i1 ? 'now' : i < sentTo ? 'done' : '', text[i])); };
    } else if (S.input === 'MANUAL') {
      const t = U.manualText || U.manualSym ? U.manualText.slice(-40) + (U.manualSym || '') : '';
      sig = 'k' + t + U.manualWpm;
      build = () => {
        box.appendChild(el('span', 'p', 'KEY> '));
        if (t) { box.append(t); if (U.manualWpm) box.appendChild(el('span', 'hint', '  ~' + Math.round(U.manualWpm) + ' wpm')); }
        else box.appendChild(el('span', 'hint', 'hold the knob on KEY (or Space) to send morse'));
      };
    } else {
      sig = 'd' + draft;
      build = () => {
        box.appendChild(el('span', 'p', '> '));
        box.append(draft);
        box.appendChild(el('i', 'cur'));
        if (!draft) box.appendChild(el('span', 'hint', '  type on the keyboard, or press MESSAGE'));
      };
    }
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.textContent = '';
    build();
  }

  // ---------- soft keys ----------
  const keysEl = $('#y-keys');
  let keysSig = '';
  function sk(id, label, value, kind, o, cls) {
    const k = el('div', 'y-sk' + (cls ? ' ' + cls : ''));
    k.append(el('small', null, label), el('b', null, value));
    k._val = k.lastChild;
    return stop(k, 'sk:' + id, kind, o);
  }
  function buildKeys() {
    keysSig = keysKey();
    keysEl.textContent = '';
    const add = (k) => keysEl.appendChild(k);
    if (!link.websdr) {
      if (S.input === 'AUTO') {
        add(sk('msg', 'MESSAGE', '✎ WRITE', 'text', { picker: () => ({
          title: 'MESSAGE', done: 'SEND', upper: true, allow: (c) => c === ' ' || c === '<' || c === '>' || !!U.Morse.code(c), text: draft,
          live: (t) => { draft = t; }, finish: (t) => { draft = ''; sendText(t); },
        }) }, 'big'));
      } else {
        const key = sk('msg', 'KEY', '● HOLD', 'hold', {
          down: () => { U.manualKey(true); key.classList.add('down'); },
          up: () => { U.manualKey(false); key.classList.remove('down'); },
        }, 'big');
        add(key);
      }
      add(sk('stop', 'TX', '■ STOP', 'btn', { press: () => U.abort() }, 'warn'));
      add(sk('mode', 'SEND BY', S.input === 'AUTO' ? 'TYPE' : 'KEY', 'btn', { press: () => { U.toggleInput(); buildKeys(); } }));
    }
    const num = (id, label, key, step, min, max, apply) => sk(id, label, '', 'adj', {
      adjust: (d) => { S[key] = Math.max(min, Math.min(max, S[key] + d * step)); U.save(); if (apply) U.applyItem(item(apply)); },
    });
    add(num('wpm', 'SPEED WPM', 'wpm', 1, 5, 40));
    if (!link.websdr) add(num('tone', 'TONE HZ', 'tone', 10, 300, 1200, 'TONE'));
    add(num('vol', 'VOLUME', 'vol', 5, 0, 100, 'VOLUME'));
    if (link.chat) {
      const it = item('CHAT ROOM');
      add(sk('room', 'ROOM', '', 'adj', pendingOpts(it, () => {})));
    }
    if (link.websdr) {
      add(sk('tune', 'TUNE KHZ', '', 'adj', { adjust: (d) => U.tuneSdr(d * 0.5) }));
      add(sk('next', 'STATION', 'NEXT ▸▸', 'btn', { press: () => U.scanNext() }));
      add(sk('scan', 'SCANNER', '', 'btn', { press: () => U.scanToggle() }));
    }
    add(sk('log', 'LOG', '▲▼', 'scroll', { scroll: (d) => { logEl.scrollTop += d * logEl.clientHeight * 0.35; } }));
    add(sk('menu', 'MENU', '☰', 'btn', { press: () => show('menu') }));
    unmark();
  }
  const keysKey = () => [S.input, link.websdr, link.chat].join('|');
  function drawKeys() {
    if (keysKey() !== keysSig) buildKeys();
    const val = (id, v) => { const k = keysEl.querySelector('[data-f="sk:' + id + '"]'); if (k && k._val.textContent !== v) k._val.textContent = v; };
    val('wpm', String(S.wpm));
    val('tone', String(S.tone));
    val('vol', S.vol + '%');
    if (link.chat) val('room', lower(pend && pend.key === 'chatRoom' ? pend.val : S.chatRoom));
    if (link.websdr) { val('tune', S.sdrFreq.toFixed(1)); val('scan', lower(U.scanText ? String(U.scanText()).slice(0, 10) : 'scan') || 'scan'); }
    const st = keysEl.querySelector('[data-f="sk:stop"]');
    if (st) { const sd = U.sender, on = !!(sd && (sd.queued || sd.current().air)); st.style.opacity = on ? '' : '.45'; }
  }

  // ---------- header ----------
  function drawStatus() {
    setText('#y-clock', new Date().toTimeString().slice(0, 5));
    const rx = U.rx;
    const snr = rx ? Math.max(0, Math.round(rx.snrDb)) : 0;
    const hz = $('#y-hz'), wpm = $('#y-wpm');
    const hv = rx ? String(Math.round(U.rxFreq)) : '---', wv = rx ? String(Math.round(rx.wpm)) : '--';
    if (hz.dataset.v !== hv) { hz.dataset.v = hv; hz.textContent = hv; hz.appendChild(el('small', null, 'HZ')); }
    if (wpm.dataset.v !== wv) { wpm.dataset.v = wv; wpm.textContent = wv; wpm.appendChild(el('small', null, 'WPM')); }
    $('#y-rx').classList.toggle('on', !!(rx && rx.state));
    const sd = U.sender;
    $('#y-tx').classList.toggle('on', !!(sd && sd.current().air) || !!U.manualSym);
    const lit = Math.round(Math.min(1, snr / 36) * 8), bars = $('#y-bars').children;
    for (let i = 0; i < bars.length; i++) { const v = i < lit; if (bars[i].classList.contains('on') !== v) bars[i].classList.toggle('on', v); }
    let w = lower(U.linkName());
    if (link.chat) w += ' / ' + lower(S.chatServer) + (link.vail && link.vail.live ? '' : ' / ' + lower(link.vail ? link.vail.status : 'connecting')); // the link name already says how many are here
    else if (link.websdr) w += ' / ' + lower(U.sdrLabel());
    else w += link.txLocked ? ' / tx locked' : ' / tx ready';
    setText('#y-where', w);
  }

  // ---------- the menu: one big list built from the settings ----------
  const GROUPS = [
    ['CONNECTION', ['LINK MODE', 'CHAT SERVER', 'CHAT ROOM', 'MY CALLSIGN', 'RADIO SOURCE', 'VIRTUAL STATIONS', 'SDR RECEIVER', 'SDR SCAN', 'SDR BAND', 'SDR FREQ']],
    ['MORSECHAT ACCOUNT', ['MORSECHAT ACCOUNT', 'MC USERNAME', 'MC PASSWORD', 'LOG IN', 'CREATE ACCOUNT', 'LOG OUT']],
    ['SENDING', ['TX INPUT', 'SPEED', 'TONE', 'VOLUME']],
    ['RECEIVING', ['RX DECODER', 'RX TUNING', 'RX FILTER', 'RX SQUELCH', 'VOICE READOUT']],
    ['RADIO', ['SERIAL PTT/KEY', 'RADIO TX', 'RADIO KEYING', 'PTT LEAD', 'RX MONITOR']],
    ['SOUND', ['AUDIO IN', 'AUDIO OUT']],
    ['LOOK', ['THEME', 'GLASS MODE', 'MORSE UNDER TEXT', 'GRID BACKGROUND', 'GLASS CRT']],
    ['SYSTEM', ['CLEAR TRAFFIC LOG', 'SHUTDOWN TERMINAL']],
  ];
  const THEME_NAME = { GREEN: 'green crt', AMBER: 'amber crt', CYAN: 'cyan crt', RED: 'red crt', AERO: 'aero light', 'GLASS BLUE': 'glass blue', 'GLASS GREEN': 'glass green', 'GLASS PINK': 'glass pink' };
  const PENDING = { theme: 1, chatRoom: 1 };
  const list = $('#y-list');
  const CONFIRM = { 'SHUTDOWN TERMINAL': 1 };
  let menuSig = '';
  function valueOf(it) {
    if (it.key === 'theme') return THEME_NAME[pend && pend.key === 'theme' ? pend.val : S.theme] || lower(S.theme);
    if (pend && pend.key === it.key) return lower(it.fmt ? it.fmt(pend.val) : pend.val);
    if (it.key === 'vol') return S.vol + '%';
    if (CONFIRM[it.label] && performance.now() - armed < 3000) return 'press again to confirm';
    if (it.act && !it.val) return '▸';
    return lower(U.itemValue(it));
  }
  function textPicker(it) {
    const allow = (c) => it.text.allow.test(it.text.upper ? c.toUpperCase() : c);
    return () => ({
      title: it.label, done: 'SAVE', allow, upper: !!it.text.upper, max: it.text.max, mask: !!it.secret,
      text: it.secret ? U.secret[it.key] || '' : S[it.key] || '',
      finish: (v) => { if (it.secret) U.secret[it.key] = v; else { S[it.key] = v; U.save(); } U.applyItem(it); },
    });
  }
  function row(id, label, value, desc, kind, o) {
    const r = el('div', 'y-item');
    r.append(el('span', 'l', label), el('span', 'v', value), el('span', 'd', desc || ''));
    return stop(r, id, kind, o);
  }
  function buildMenu() {
    menuSig = menuKey();
    const keep = list.scrollTop;
    list.textContent = '';
    list.appendChild(row('m:back', '◀ back to chat', '', 'return to the traffic screen', 'btn', { press: () => show('console') }));
    list.appendChild(row('m:codes', 'morse code chart', '▸', 'every letter, number and prosign', 'btn', { press: () => show('codes') }));
    for (const [name, labels] of GROUPS) {
      const its = labels.map(item).filter((it) => it && !U.off(it));
      if (!its.length) continue;
      list.appendChild(el('div', 'y-group', name));
      for (const it of its) {
        const id = 'm:' + it.label;
        const r = it.act ? row(id, lower(it.label), '', it.desc, 'btn', { press: () => {
            if (CONFIRM[it.label] && performance.now() - armed > 3000) { armed = performance.now(); return; }
            armed = 0; U.activate(it); setTimeout(() => { menuSig = ''; }, 300);
          } })
          : it.text ? row(id, lower(it.label), '', it.desc, 'text', { picker: textPicker(it) })
          : it.opts && PENDING[it.key] ? row(id, lower(it.label), '', it.desc, 'adj', pendingOpts(it, () => {}))
          : row(id, lower(it.label), '', it.desc, 'adj', { adjust: (d) => U.adjust(it, d) });
        r._it = it;
        r.querySelector('.d').textContent = sentence(it.desc || '');
        list.appendChild(r);
      }
    }
    list.scrollTop = keep;
    unmark();
    drawMenu();
  }
  const menuKey = () => JSON.stringify([S.mode, S.chatServer, S.radioSrc, U.mcAcct ? 1 : 0, link.serialOk]);
  function drawMenu() {
    if (menuKey() !== menuSig && !editing) { buildMenu(); return; }
    for (const r of list.children) {
      if (!r._it) continue;
      const v = r.children[1], t = valueOf(r._it);
      if (v.textContent !== t) v.textContent = t;
    }
  }

  // ---------- morse chart ----------
  const grid = $('#y-grid');
  $('#y-codes-back').appendChild(row('c:back', '◀ back to menu', '', '', 'btn', { press: () => show('menu') }));
  stop(grid, 'c:grid', 'scroll', { scroll: (d) => { grid.scrollTop += d * grid.clientHeight * 0.35; } });
  function buildCodes() {
    if (grid.childElementCount) return;
    const add = (ch, code) => {
      const t = el('div', 'y-tile' + (ch.length > 3 ? ' wide' : ''));
      t.appendChild(el('b', null, ch));
      const c = el('div', 'y-code');
      for (const s of code) c.appendChild(el('i', s === '.' ? 'dot' : 'dash'));
      t.appendChild(c);
      grid.appendChild(t);
    };
    const rank = (c) => (/[A-Z]/.test(c) ? 0 : /[0-9]/.test(c) ? 1 : 2);
    Object.entries(SG.Morse.TABLE).sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).forEach(([ch, code]) => add(ch, code));
    for (const [ch, code] of Object.entries(SG.Morse.PROSIGNS)) add(ch, code);
  }

  // ---------- toast: system messages while you are in the menu ----------
  const toast = $('#y-toast');
  let lastSys = null, toastT = 0;
  function drawToast(now) {
    const L = U.log;
    for (let i = L.length - 1; i >= 0 && i >= L.length - 3; i--) {
      if (L[i].kind !== 'sys') continue;
      if (L[i] !== lastSys) {
        lastSys = L[i];
        if (page !== 'console') { toast.textContent = lower(L[i].text); toast.classList.add('on'); toastT = now; }
      }
      break;
    }
    if (toastT && now - toastT > 5000) { toast.classList.remove('on'); toastT = 0; }
  }

  // ---------- start screen ----------
  function startOrReload() { if (app.view === 'halt') location.reload(); else U.engage(); }
  function drawWelcome() {
    const off = app.view === 'halt';
    const need = !U.engaged || off;
    welcome.classList.toggle('on', need);
    if (!need) return;
    setText('#y-start', off ? 'PRESS TO RESTART' : U.engaging ? 'STARTING…' : 'PRESS TO START');
    setText('#y-hello-sub', off ? '// terminal is switched off' : '// cw terminal. turn the knob to move, press to choose');
    setText('#y-err', U.bootErr ? lower(U.bootErr) : '');
  }

  // ================= input =================
  // A click from a mouse that has not moved is the knob being pressed: it acts on the highlight,
  // wherever the hidden pointer is. A moving mouse (or a finger) clicks what it points at.
  let lastMove = 0, knobDown = false, wheelAcc = 0;
  window.addEventListener('pointermove', (e) => {
    if (!(e.movementX || e.movementY)) return;
    lastMove = performance.now();
    root.classList.add('y-mouse');
  }, true);
  root.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 1) { e.preventDefault(); if (page === 'console') { if (link.websdr) U.scanToggle(); else U.toggleInput(); } return; }
    if (e.button !== 0) return;
    e.preventDefault();
    const pointing = e.pointerType !== 'mouse' || performance.now() - lastMove < 1500;
    const s = e.target.closest('.y-page.on [data-f]');
    if (pointing && picker) return;
    if (pointing && !welcomeOn()) {
      if (!s) return;
      const same = s.dataset.f === focus[page];
      setFocus(s.dataset.f);
      if (!same && (s._f.kind === 'adj' || s._f.kind === 'scroll')) return; // first click selects, the wheel then needs a press to edit
    }
    knobDown = true;
    press(true);
  }, true);
  window.addEventListener('pointerup', (e) => { if (knobDown && e.button === 0) { knobDown = false; press(false); } }, true);
  root.addEventListener('contextmenu', (e) => { e.preventDefault(); back(); });
  window.addEventListener('wheel', (e) => {
    if (!U.isGlass() || e === bornIn) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    if (Math.abs(dy) >= 50) {
      wheelAcc = 0;
      const n = Math.min(5, Math.max(1, Math.round(Math.abs(dy) / 100)));
      for (let i = 0; i < n; i++) turn(Math.sign(dy));
      return;
    }
    wheelAcc += dy;
    if (Math.abs(wheelAcc) >= 50) { turn(Math.sign(wheelAcc)); wheelAcc = 0; }
  }, { passive: false, capture: true });

  window.addEventListener('keydown', (e) => {
    if (!U.isGlass() || e === bornIn) return;
    const k = e.key;
    root.classList.remove('y-mouse');
    if (welcomeOn()) { if (k === 'Enter' || k === ' ') { e.preventDefault(); if (!e.repeat) startOrReload(); } return; }
    if (k === 'Escape') { e.preventDefault(); back(); return; }
    if (picker) {
      e.preventDefault();
      if (k === 'Enter') { if (!e.repeat) pickPress(); }
      else if (k === 'Backspace' || (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) typeInto(k);
      return;
    }
    if (k.startsWith('Arrow')) {
      e.preventDefault();
      const c = cur();
      if (editing && c) { const more = k === 'ArrowUp' || k === 'ArrowRight'; if (c._f.kind === 'scroll') c._f.scroll(more ? -1 : 1); else c._f.adjust(more ? 1 : -1); }
      else turn(k === 'ArrowDown' || k === 'ArrowRight' ? 1 : -1);
      return;
    }
    // the keyboard types straight into the message line on the traffic screen
    if (page === 'console' && !link.websdr) {
      if (k === 'Tab') { e.preventDefault(); U.toggleInput(); return; }
      if (k === 'Delete') { U.abort(); return; }
      if (S.input === 'MANUAL' && (k === ' ' || k === 'Control')) { e.preventDefault(); if (!e.repeat) U.manualKey(true); return; }
      if (S.input === 'AUTO') {
        if (k === 'Enter' && draft) { e.preventDefault(); const t = draft; draft = ''; sendText(t); return; }
        if (k === 'Backspace') { e.preventDefault(); draft = Array.from(draft).slice(0, -1).join(''); return; }
        if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const c = k.toUpperCase();
          if ((c === ' ' && draft) || c === '<' || c === '>' || (c !== ' ' && U.Morse.code(c))) { e.preventDefault(); draft += c; }
          return;
        }
      }
    }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); if (!e.repeat) press(true); }
  });
  window.addEventListener('keyup', (e) => {
    if (!U.isGlass()) return;
    if (page === 'console' && S.input === 'MANUAL' && (e.key === ' ' || e.key === 'Control')) { U.manualKey(false); return; }
    if (e.key === 'Enter' || e.key === ' ') press(false);
  });
  window.addEventListener('blur', () => { if (held) { held.up(); held = null; } });

  // ---------- grid behind the chat log (GRID BACKGROUND) ----------
  // Pale tiles in the theme colour with thin white gaps. Light and darker patches drift slowly.
  // REACTIVE also lights the tiles from the sound: each column of tiles is a slice of the
  // 200-1400 Hz band, so a keyed signal throws up a bar of tiles that falls back when it stops,
  // and the whole grid swells a little with loud signals.
  const mos = $('#y-mosaic'), mctx = mos.getContext('2d');
  let mTint = null, lastMos = 0, eq = null, level = 0;
  const hash = (i, j) => { let h = (i * 374761393 + j * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  function drawMosaic(now) {
    if (!mTint) {
      const cs = getComputedStyle(root);
      mTint = { p: hex(cs.getPropertyValue('--paper')), a: hex(cs.getPropertyValue('--tile1')), b: hex(cs.getPropertyValue('--tile2')) };
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(mos.clientWidth * dpr), H = Math.round(mos.clientHeight * dpr);
    if (!W || !H) return;
    if (mos.width !== W || mos.height !== H) { mos.width = W; mos.height = H; }
    const T = Math.round(24 * dpr), gap = Math.max(1, Math.round(T * 0.07));
    const cols = Math.ceil(W / T), rows = Math.ceil(H / T);
    // sound: loudest bin per tile column, fast attack, slow fall
    if (!eq || eq.length !== cols) eq = new Float32Array(cols);
    const row = S.gbg === 'REACTIVE' ? U.wf[0] : null;
    let peak = 0;
    for (let i = 0; i < cols; i++) {
      let m = 0;
      if (row) {
        const k0 = Math.floor((i / cols) * row.length), k1 = Math.max(k0 + 1, Math.floor(((i + 1) / cols) * row.length));
        for (let k = k0; k < k1; k++) if (row[k] > m) m = row[k];
      }
      eq[i] = m > eq[i] ? m : eq[i] * 0.86;
      if (m > peak) peak = m;
    }
    level = peak > level ? peak : level * 0.9;
    const t = now / 1000;
    mctx.fillStyle = `rgb(${mTint.p.join(',')})`; // grout between the tiles
    mctx.fillRect(0, 0, W, H);
    for (let j = 0; j < rows; j++) {
      const up = 1 - (j + 0.5) / rows; // 0 at the bottom, 1 at the top
      for (let i = 0; i < cols; i++) {
        // soft drifting field, 0 = white, 1 = full tint
        let v = 0.42 + 0.26 * Math.sin(i * 0.31 + t * 0.21) * Math.cos(j * 0.23 - t * 0.17)
          + 0.2 * Math.sin((i + j * 0.6) * 0.17 - t * 0.13) + 0.1 * Math.cos((i * 0.7 - j) * 0.29 + t * 0.09);
        const h = hash(i, j);
        v += 0.16 * (h - 0.5) + 0.1 * Math.sin(t * (0.6 + h) + h * 40); // per-tile speckle + shimmer
        v += level * 0.18; // the grid swells with the signal
        // a bar of tiles rises from the bottom in the signal's column, spilling a little sideways
        const e = Math.max(eq[i], 0.55 * ((eq[i - 1] || 0) + (eq[i + 1] || 0)) / 2);
        const bar = e * 1.15 - up;
        if (bar > 0) v += 0.55 + Math.min(0.5, bar * 2);
        v = Math.max(0, Math.min(1.6, v));
        v = Math.round(v * 6) / 6; // a few flat shades, like real mosaic tiles
        const k = Math.min(v, 1) * 0.62, d = Math.min(v, 1) ** 2 * 0.12 + Math.max(0, v - 1) * 0.55;
        const c = (n) => Math.round(mTint.p[n] + (mTint.a[n] - mTint.p[n]) * k + (mTint.b[n] - mTint.a[n]) * d);
        mctx.fillStyle = `rgb(${c(0)},${c(1)},${c(2)})`;
        mctx.fillRect(i * T + gap, j * T + gap, T - gap, T - gap);
      }
    }
  }

  // ---------- loop ----------
  let running = false, lastSlow = 0, bornIn = null;
  function loop(now) {
    if (!running) return;
    requestAnimationFrame(loop);
    drawWelcome();
    drawToast(now);
    if (performance.now() - lastMove > 3000) root.classList.remove('y-mouse');
    if (now - lastSlow > 100) { lastSlow = now; drawStatus(); if (page === 'menu') drawMenu(); }
    if (page === 'console') {
      drawWf(); drawLog(); drawDraft(); drawKeys();
      if (S.gbg !== 'OFF' && now - lastMos > 50) { lastMos = now; drawMosaic(now); }
    }
    paintFocus();
  }
  app.onLook = (on) => {
    root.hidden = !on;
    if (on) {
      root.className = 'c-' + colorOf().toLowerCase() + (picker ? ' y-typing' : '') + (S.gcrt && S.gcrt !== 'OFF' ? ' crt-' + S.gcrt.toLowerCase() : '')
        + (S.gbg === 'OFF' ? '' : ' bg-mosaic') + (S.gmode === 'DARK' ? ' dark' : '');
      LUT = null; mTint = null; lastMos = 0;
      if (!running) {
        running = true;
        bornIn = window.event; // the key/wheel turn that switched themes belongs to the terminal
        // switched here from the terminal settings: stay in settings, on THEME
        if (app.view === 'menu') { focus.menu = 'm:THEME'; show('menu'); } else show(page === 'menu' ? 'console' : page);
        requestAnimationFrame(loop);
      }
    } else {
      const wasMenu = running && page === 'menu';
      running = false; if (picker) closePicker(); editing = false; pend = null;
      if (wasMenu) U.menuTo('theme'); // and the other way round
    }
  };
  app.onLook(U.isGlass());
})();
