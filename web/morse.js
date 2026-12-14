// SPARKGAP — Morse code tables, text tokenizer and the decoder front end (beam.js decodes).
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  // ITU-R M.1677-1 table plus common extras.
  const TABLE = {
    A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....',
    I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.',
    Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-',
    Y: '-.--', Z: '--..',
    0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-',
    5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
    '.': '.-.-.-', ',': '--..--', '?': '..--..', "'": '.----.', '!': '-.-.--',
    '/': '-..-.', '(': '-.--.', ')': '-.--.-', '&': '.-...', ':': '---...',
    ';': '-.-.-.', '=': '-...-', '+': '.-.-.', '-': '-....-', '_': '..--.-',
    '"': '.-..-.', '$': '...-..-', '@': '.--.-.',
  };

  // Prosigns are sent as one run with no letter gap. Type them as <SK>, <AR> ...
  const PROSIGNS = {
    '<AR>': '.-.-.', '<SK>': '...-.-', '<BT>': '-...-', '<KN>': '-.--.',
    '<AS>': '.-...', '<SOS>': '...---...', '<HH>': '........', '<CT>': '-.-.-',
    '<SN>': '...-.',
  };

  const REVERSE = {};
  for (const k of Object.keys(TABLE)) REVERSE[TABLE[k]] = k;
  REVERSE['...-.-'] = '<SK>';
  REVERSE['........'] = '<HH>';
  REVERSE['...---...'] = '<SOS>';
  REVERSE['-.-.-'] = '<CT>';
  REVERSE['...-.'] = '<SN>';

  function code(ch) {
    if (ch.length > 1) return PROSIGNS[ch] || null;
    return TABLE[ch.toUpperCase()] || null;
  }

  // Read one token starting at text[i]. Returns {tok, len, code} (code null for gaps).
  function tokenAt(text, i) {
    const c = text[i];
    if (c === '<') {
      const end = text.indexOf('>', i);
      if (end > i && end - i <= 6) {
        const t = text.slice(i, end + 1).toUpperCase();
        if (PROSIGNS[t]) return { tok: t, len: end - i + 1, code: PROSIGNS[t] };
      }
    }
    if (c === ' ' || c === '\n') return { tok: ' ', len: 1, code: null };
    const k = code(c);
    return { tok: c.toUpperCase(), len: 1, code: k, skip: !k };
  }

  function ditMs(wpm) { return 1200 / wpm; }

  // TimingDecoder: key edges (on/off with millisecond times) -> letters, for
  // the receiver, the manual keyer echo and the virtual band's robot.
  // The decoding itself is the beam-search decoder in beam.js, ported from
  // morsechat (the decoder behind morse.halb.it). This part feeds it: it
  // undoes noise blips, passes letters on as soon as they are certain, and
  // starts afresh after a long pause, when the next sender may be someone
  // else at another speed.
  class TimingDecoder {
    constructor(wpm, onChar, onSym) {
      this.onChar = onChar || (() => {});
      this.onSym = onSym || (() => {});
      this.started = false;
      this.reset(wpm || 18);
    }
    reset(wpm) {
      if (wpm) this.guess = ditMs(wpm);
      this._newOver();
      this.sym = '';
      this.state = false;
      this.held = null;
      this.last = ' ';
      this.marks = 0;
      this.onSym('');
    }
    _newOver() {
      this.bd = new SG.BeamDecoder(REVERSE, this.guess, SG.Morse.longestDit);
      this.shown = [];  // what this over has passed on so far (letters and spaces)
      this.lastUp = null;
    }
    get means() { const b = this.bd.best; return b && b.means.length ? b.means : null; }
    get dot() { const m = this.means; return m ? m[0] : this.guess; }
    get dah() { const m = this.means; return m ? m[1] : this.guess * 3; }
    get dit() { const m = this.means; return m ? (m[0] + m[2]) / 2 : this.guess; }
    get wpm() { return 1200 / this.dit; }
    // a pause this long ends the over
    get overGap() { const m = this.means; return Math.max(3000, m ? m[3] * 7 : 0); }

    // A beep or gap is held back until the next edge, so that a noise blip in
    // a gap, or a fade inside a dash, can be undone instead of decoded.
    edge(on, t) {
      if (on === this.state) return;
      if (!this.started) {
        if (this.bd.timings.length) this._endOver();
        this.started = true; this.held = null; this.lastT = t; this.state = on;
        return;
      }
      const d = t - this.lastT;
      const unit = Math.min(this.dot, this.dit);
      const shortest = this.state ? Math.min(unit * 0.4, 30) : Math.min(unit * 0.3, 22);
      if (this.held && this.marks > 3 && d < shortest) {
        // glitch: carry on as if the edge that started it never happened
        this.lastT = this.held.start;
        this.state = this.held.on;
        this.held = null;
        return;
      }
      this._release();
      this.held = { on: this.state, start: this.lastT, d };
      this.lastT = t;
      this.state = on;
    }

    _release() {
      const h = this.held;
      if (!h) return;
      this.held = null;
      if (h.on) this._mark(h.start, h.d);
    }

    _mark(start, d) {
      if (d < 10) return; // contact bounce
      if (this.lastUp != null && start - this.lastUp > this.overGap) this._endOver();
      this.marks++;
      this.bd.down(start);
      this.bd.up(start + d);
      this.lastUp = start + d;
      this._drain();
    }

    tick(t) {
      if (this.state || !this.started) return;
      const gap = t - this.lastT;
      if (this.held && gap > Math.min(this.dit * 0.3, 22)) this._release();
      if (this.held) return;
      this.bd.tick(t);
      this._drain();
      if (this.lastUp != null && t - this.lastUp > this.overGap) this._endOver();
    }

    // print whatever the last over still holds, then start a new one at the
    // speed just heard
    _endOver() {
      if (this.lastUp != null) {
        this.bd.tick(this.lastUp + 1e6);
        this._drain();
        this._emit(' ');
      }
      if (this.means) this.guess = this.means[0];
      this._newOver();
      if (this.sym) { this.sym = ''; this.onSym(''); }
    }

    // Lengths known in advance (the chatroom gets exact beeps a moment before
    // they play): start the next over with the right speed guess.
    prime(marks) {
      const s = marks.filter((d) => d >= 10).sort((p, q) => p - q);
      if (s.length < 3) return false;
      let cut = -1, best = 1.7;
      for (let i = 1; i < s.length; i++) if (s[i] / s[i - 1] > best) { best = s[i] / s[i - 1]; cut = i; }
      if (cut < 0) return false;
      const lo = s.slice(0, cut), dot = Math.exp(lo.reduce((x, y) => x + Math.log(y), 0) / lo.length);
      this.guess = dot;
      if (!this.bd.timings.length) this._newOver();
      return true;
    }

    _emit(tok) {
      if (tok === ' ' && this.last === ' ') return;
      this.last = tok;
      this.onChar(tok);
    }

    // Pass on the letters the decoder is sure of, with the word spaces between
    // them. Now and then it changes its mind about an early letter or a space
    // (EEE first read as S): then it sends '\b' + the token to take back,
    // and the new text.
    _drain() {
      const now = [];
      for (const l of this.bd.letters) {
        if (l.code !== ' ') now.push(l.char || '*');
        else if (now.length && now[now.length - 1] !== ' ') now.push(' ');
      }
      const shown = this.shown;
      let k = 0;
      while (k < shown.length && k < now.length && shown[k] === now[k]) k++;
      while (shown.length > k) { const tok = shown.pop(); this.onChar('\b' + tok); this.last = shown.length ? shown[shown.length - 1] : ' '; }
      for (let i = k; i < now.length; i++) { shown.push(now[i]); this.last = now[i]; this.onChar(now[i]); }
      const sym = this.bd.pending.slice(-12);
      if (sym !== this.sym) { this.sym = sym; this.onSym(sym); }
    }
  }

  SG.Morse = { TABLE, PROSIGNS, REVERSE, code, tokenAt, ditMs, TimingDecoder, longestDit: 400 };
})();
