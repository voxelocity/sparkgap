// SPARKGAP — beam-search morse decoder.
//
// Ported to plain JavaScript from morsechat by robalb (the decoder behind
// https://morse.halb.it), file webapp/src/lib/morse/beam.ts:
//   https://github.com/robalb/morsechat
// How it works: docs/decoder-algorithm.md in that repository.
//
// Copyright (C) robalb and morsechat contributors.
// This file is free software: you can redistribute it and/or modify it under
// the terms of the GNU General Public License as published by the Free
// Software Foundation, version 3 of the License, or (at your option) any later
// version. It is distributed WITHOUT ANY WARRANTY; without even the implied
// warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See
// <https://www.gnu.org/licenses/gpl-3.0.html>.
//
// Changes from the original: plain JS instead of TypeScript; the starting
// dot-length guess is a constructor argument (SPARKGAP passes the speed it
// last heard) instead of the fixed 100 ms; the longest possible dot is an
// argument too (the original's 250 ms is about 5 WPM, too fast for some
// beginners on the air); unknown codes get char null for the caller to show.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  const BEAM = 35;
  const MARGIN = 3;
  const REWRITE = 6;
  const SAME = 0.1;
  const UNLIKELY = -8;
  const JUMP = -8;
  const WORD = 0.3;
  const ANY_LETTER = -Math.log(26);
  const FORCE_AFTER = 1000;
  const RATIOS = [1, 3, 1, 3];
  const DIT = 0, DAH = 1, GAP = 2, LETTER = 3;

  const fit = (ms, mean, sigma) => -Math.log(sigma) - (Math.log(ms / mean) / sigma) ** 2 / 2;
  const spread = (r, c) => (r.seen[c] ? 0.25 : r.seen[c ^ 1] ? 0.5 : 0.7);
  const plain = (r) => r.letters.filter((letter) => letter.code !== ' ');
  const codes = (r) => plain(r).map((letter) => letter.code).join(' ');
  const same = (a, b) => a.code === b.code && a.means.every((mean, i) => Math.abs(mean / b.means[i] - 1) < SAME);

  class BeamDecoder {
    // table: code -> character, e.g. {'.-': 'A'}. guessedDot: starting guess (ms)
    // longestDit: any press longer than this is a dah (ms)
    constructor(table, guessedDot, longestDit) {
      this.table = table;
      this.guessedDot = guessedDot || 100;
      this.longestDit = longestDit || 250;
      this.timings = [];
      this.letters = [];
      this.pending = '';
      this._beam = [{ letters: [], code: '', means: [], seen: [0, 0, 0, 0], score: 0 }];
      this._free = this._beam;
      this._prefixes = new Set();
      for (const code of Object.keys(table)) for (let i = 1; i <= code.length; i++) this._prefixes.add(code.slice(0, i));
      this._committed = 0;
      this._last = 0;
      this._pressed = false;
    }

    get best() { return this._beam[0]; }

    down(t) {
      this.tick(t);
      if (this.timings.length) this._push(t - this._last);
      this._last = t;
      this._pressed = true;
    }

    up(t) {
      if (!this._pressed) return;
      this._pressed = false;
      this._push(t - this._last);
      this._last = t;
    }

    tick(t) {
      const deadline = this.nextDeadline();
      if (deadline === null || t < deadline) return;
      this._beam = this._beam.map((reading) => this._close(reading)).sort((a, b) => b.score - a.score);
      if (t - this._last >= FORCE_AFTER) {
        this._free = this._free.map((reading) => this._close(reading)).sort((a, b) => b.score - a.score);
        const guess = codes(this._beam[0]);
        this._beam = this._beam.filter((r) => codes(r) === guess);
      }
      this._settle();
    }

    nextDeadline() {
      if (this._pressed || !this.pending) return null;
      const best = this._beam[0];
      const sure = this._plausible().every((r) => r.code === best.code && plain(r).length === this._committed);
      const midpoint = (best.means[GAP] + best.means[LETTER]) / 2;
      return this._last + (sure && best.code ? Math.min(midpoint, FORCE_AFTER) : FORCE_AFTER);
    }

    _plausible() {
      return this._beam.filter((r) => r.score >= this._beam[0].score - MARGIN);
    }

    _push(ms) {
      const gap = this.timings.length % 2 === 1;
      this.timings.push(ms);
      this._beam = this._extend(this._beam, ms, gap);
      this._free = this._extend(this._free, ms, gap);
      this._settle();
    }

    _extend(beam, ms, gap) {
      const next = beam.flatMap((r) => (gap ? this._gap(r, ms) : this._press(r, ms))).sort((a, b) => b.score - a.score);
      const kept = [];
      for (const r of next) {
        if (kept.length === BEAM) break;
        if (!kept.some((k) => same(k, r))) kept.push(r);
      }
      return kept;
    }

    _press(r, ms) {
      return (ms > this.longestDit ? [DAH] : [DIT, DAH]).flatMap((c) => {
        const code = r.code + (c === DIT ? '.' : '-');
        const invalid = this._prefixes.has(r.code) && !this._prefixes.has(code);
        return this._observe({ ...r, code, score: r.score + (invalid ? UNLIKELY : 0) }, ms, c);
      });
    }

    _gap(r, ms) {
      const closed = this._close(r);
      const word = (7 / 3) * r.means[LETTER];
      const space = { code: ' ', char: '  ' };
      return [
        ...(r.code ? this._observe(r, ms, GAP) : []),
        ...this._observe({ ...closed, score: closed.score + Math.log(1 - WORD) }, ms, LETTER),
        {
          ...closed,
          letters: [...closed.letters, space],
          score: closed.score + Math.log(WORD) + fit(Math.min(ms, word), word, spread(r, LETTER)),
        },
      ];
    }

    _observe(r, ms, c) {
      const fresh = !r.means.length;
      const means = fresh ? RATIOS.map((ratio) => (ratio * ms) / RATIOS[c]) : r.means;
      const score = r.score - (fresh ? (Math.log(means[DIT] / this.guessedDot) / 0.7) ** 2 / 2 : 0);
      const fits = fit(ms, means[c], spread(r, c));
      const factor = ms / means[c];
      const readings = [this._learn(r, means, score + fits, ms, c)];
      if (c === DAH && factor > 1.5) readings.push({ ...r, means, score: score + UNLIKELY });
      if (Math.abs(Math.log(factor)) > 0.4) {
        const scaled = means.map((mean) => mean * factor);
        readings.push(this._learn(r, scaled, score + JUMP + fit(ms, ms, spread(r, c)), ms, c));
      }
      return readings;
    }

    _learn(r, means, score, ms, c) {
      const updated = [...means];
      updated[c] += (ms - updated[c]) / Math.min(r.seen[c] + (r.seen[c ^ 1] ? 2 : 1), 4);
      if (!r.seen[c ^ 1]) updated[c ^ 1] = (updated[c] * RATIOS[c ^ 1]) / RATIOS[c];
      if (!r.seen[GAP] && c !== GAP) updated[GAP] = updated[DIT];
      updated[c | 1] = Math.max(updated[c | 1], 2 * updated[c & 2]);
      return { ...r, means: updated, seen: r.seen.map((n, i) => (i === c ? n + 1 : n)), score };
    }

    _close(r) {
      if (!r.code) return r;
      const known = Object.prototype.hasOwnProperty.call(this.table, r.code);
      const char = known ? this.table[r.code] : null;
      const invalid = !known && this._prefixes.has(r.code);
      return {
        ...r,
        code: '',
        letters: [...r.letters, { code: r.code, char }],
        score: r.score + ANY_LETTER + (invalid ? UNLIKELY : 0),
      };
    }

    _settle() {
      const fresh = this._free[0];
      if (fresh.seen.every((n) => n) && this._close(fresh).score > this._close(this._beam[0]).score + REWRITE) {
        this._beam = this._free;
        this._committed = 0;
      }
      const best = this._beam[0];
      const sure = plain(best);
      const plausible = this._plausible().map(plain);
      const from = this._committed;
      let n = from;
      while (n < sure.length && plausible.every((letters) => letters[n] && letters[n].code === sure[n].code)) n++;
      if (n > from) {
        this._beam = this._beam.filter((r) =>
          sure.slice(from, n).every((letter, i) => plain(r)[from + i] && plain(r)[from + i].code === letter.code)
        );
        this._committed = n;
      }
      const to = n ? best.letters.indexOf(sure[n - 1]) + 1 : 0;
      this.letters = best.letters.slice(0, to);
      this.pending = [...best.letters.slice(to).map((letter) => letter.code), best.code].join(' ').trim();
    }
  }

  SG.BeamDecoder = BeamDecoder;
})();
