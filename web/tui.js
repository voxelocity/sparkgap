// SPARKGAP — text-mode framebuffer drawn on a canvas.
// Box-drawing, block, braille and shape glyphs are drawn as pixels so they line
// up perfectly no matter which monospace font the system has.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  const THEMES = {
    GREEN: { bg: '#010a05', fg: '#33ff8c', hi: '#dcffe9', dim: '#1d8f4e', faint: '#0d4025', acc: '#ffc33d', warn: '#ff4f5e', glow: 'rgba(51,255,140,.42)' },
    AMBER: { bg: '#0c0700', fg: '#ffb22e', hi: '#fff2d2', dim: '#a06a12', faint: '#432c06', acc: '#7dffb3', warn: '#ff5a3d', glow: 'rgba(255,178,46,.42)' },
    CYAN:  { bg: '#00080c', fg: '#45e3ff', hi: '#e2fbff', dim: '#178aa6', faint: '#083846', acc: '#ff6ad5', warn: '#ff4f5e', glow: 'rgba(69,227,255,.42)' },
    RED:   { bg: '#0b0103', fg: '#ff4d5d', hi: '#ffe1e4', dim: '#9f2938', faint: '#430d15', acc: '#ffd23d', warn: '#ffffff', glow: 'rgba(255,77,93,.42)' },
    // light mode: ink on a pale sky-blue screen, green for highlights
    AERO:  { bg: '#e9f5ff', fg: '#1f62b0', hi: '#0b2f5e', dim: '#6c9bd0', faint: '#c3dcf3', acc: '#23a043', warn: '#d8344a', glow: 'rgba(60,150,255,.22)' },
  };
  // Colour roles. A cell stores a role, the theme turns it into a colour.
  const SIZES = { HUGE: 68, LARGE: 80, MEDIUM: 96, SMALL: 112 };
  const C = { NONE: 0, FG: 1, HI: 2, DIM: 3, FAINT: 4, ACC: 5, WARN: 6, BG: 7 };
  const ROLE_KEYS = [null, 'fg', 'hi', 'dim', 'faint', 'acc', 'warn', 'bg'];

  // [up, right, down, left, double]
  const BOX = {
    '─': [0, 1, 0, 1, 0], '│': [1, 0, 1, 0, 0], '┌': [0, 1, 1, 0, 0], '┐': [0, 0, 1, 1, 0],
    '└': [1, 1, 0, 0, 0], '┘': [1, 0, 0, 1, 0], '├': [1, 1, 1, 0, 0], '┤': [1, 0, 1, 1, 0],
    '┬': [0, 1, 1, 1, 0], '┴': [1, 1, 0, 1, 0], '┼': [1, 1, 1, 1, 0],
    '╭': [0, 1, 1, 0, 0], '╮': [0, 0, 1, 1, 0], '╰': [1, 1, 0, 0, 0], '╯': [1, 0, 0, 1, 0],
    '═': [0, 1, 0, 1, 1], '║': [1, 0, 1, 0, 1], '╔': [0, 1, 1, 0, 1], '╗': [0, 0, 1, 1, 1],
    '╚': [1, 1, 0, 0, 1], '╝': [1, 0, 0, 1, 1], '╠': [1, 1, 1, 0, 1], '╣': [1, 0, 1, 1, 1],
    '╦': [0, 1, 1, 1, 1], '╩': [1, 1, 0, 1, 1], '╬': [1, 1, 1, 1, 1],
  };
  const SHAPES = new Set(['█', '▀', '▄', '▌', '▐', '░', '▒', '▓', '▔', '▁', '▂', '▃', '▅', '▆', '▇',
    '■', '□', '●', '○', '▶', '◀', '▲', '▼', '▸', '◂', '·', '•', '▖', '▗', '▘', '▝', '◆', '▪', '▬']);

  class Screen {
    constructor(canvas) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.font = '"DejaVu Sans Mono","Cascadia Mono",Consolas,"Liberation Mono",Menlo,monospace';
      this.persist = 0;
      this.glitch = 0;
      this.size = 'LARGE';
      this.setTheme('GREEN');
      this.resize();
    }

    setTheme(name) {
      this.themeName = THEMES[name] ? name : 'GREEN';
      this.theme = THEMES[this.themeName];
      this.pal = ROLE_KEYS.map((k) => (k ? this.theme[k] : null));
      document.documentElement.style.setProperty('--glow', this.theme.glow);
      document.documentElement.style.setProperty('--bg', this.theme.bg);
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      // fills whatever holds it: the whole window, or the LCD of the Aero device
      const box = this.cv.parentElement;
      const W = Math.max(320, (box && box.clientWidth) || window.innerWidth), H = Math.max(200, (box && box.clientHeight) || window.innerHeight);
      const ctx = this.ctx;
      // Text size = how many columns fit across the screen. Fewer columns = bigger letters.
      const tCols = SIZES[this.size] || SIZES.LARGE;
      const tRows = Math.round(tCols * 0.28);
      let fs = Math.floor(Math.min(W / (tCols * 0.6), H / (tRows * 1.18)));
      fs = Math.max(8, Math.min(fs, 56));
      let cw, chh, cols, rows;
      for (;;) {
        ctx.font = fs * dpr + 'px ' + this.font;
        cw = ctx.measureText('MMMMMMMMMM').width / 10;
        chh = Math.ceil(fs * 1.18 * dpr);
        cols = Math.floor((W * dpr) / cw);
        rows = Math.floor((H * dpr) / chh);
        if ((cols >= tCols && rows >= tRows) || fs <= 8) break;
        fs--;
      }
      this.dpr = dpr; this.fs = fs * dpr; this.cw = cw; this.chh = chh;
      this.cols = cols; this.rows = rows;
      this.cv.width = Math.round(W * dpr);
      this.cv.height = Math.round(H * dpr);
      this.ox = Math.floor((this.cv.width - cols * cw) / 2);
      this.oy = Math.floor((this.cv.height - rows * chh) / 2);
      const n = cols * rows;
      this.ch = new Array(n).fill(' ');
      this.fg = new Uint8Array(n).fill(1);
      this.bg = new Uint8Array(n);
      this.rowJit = new Float32Array(rows);
      this.ctx.fillStyle = this.theme.bg;
      this.ctx.fillRect(0, 0, this.cv.width, this.cv.height);
    }

    // pixel (CSS px) -> cell
    cellAt(px, py) {
      const r = this.cv.getBoundingClientRect();
      const x = ((px - r.left) * (this.cv.width / r.width) - this.ox) / this.cw;
      const y = ((py - r.top) * (this.cv.height / r.height) - this.oy) / this.chh;
      return { x: Math.floor(x), y: Math.floor(y) };
    }

    clear() {
      this.ch.fill(' ');
      this.fg.fill(1);
      this.bg.fill(0);
    }

    put(x, y, s, fg = C.FG, bg = -1) {
      y |= 0; x |= 0;
      if (y < 0 || y >= this.rows) return;
      const base = y * this.cols;
      for (let i = 0; i < s.length; i++) {
        const xx = x + i;
        if (xx < 0) continue;
        if (xx >= this.cols) break;
        const k = base + xx;
        this.ch[k] = s[i];
        this.fg[k] = fg;
        if (bg >= 0) this.bg[k] = bg;
      }
    }
    center(y, s, fg, bg) { this.put(Math.floor((this.cols - s.length) / 2), y, s, fg, bg); }
    cell(x, y, c, fg = C.FG, bg = -1) {
      if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
      const k = y * this.cols + x;
      this.ch[k] = c; this.fg[k] = fg; if (bg >= 0) this.bg[k] = bg;
    }
    fill(x, y, w, h, c = ' ', fg = C.FG, bg = 0) {
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.cell(x + i, y + j, c, fg, bg);
    }
    invert(x, y) {
      if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
      const k = y * this.cols + x;
      if (this.ch[k] === ' ') this.ch[k] = '█';
      else { this.bg[k] = C.FG; this.fg[k] = C.BG; }
    }

    box(x, y, w, h, opt = {}) {
      const dbl = opt.double;
      const fg = opt.fg || C.DIM;
      const [tl, tr, bl, br, hz, vt] = dbl ? ['╔', '╗', '╚', '╝', '═', '║'] : ['┌', '┐', '└', '┘', '─', '│'];
      if (opt.clear !== false) this.fill(x + 1, y + 1, w - 2, h - 2, ' ', C.FG, 0);
      this.cell(x, y, tl, fg); this.cell(x + w - 1, y, tr, fg);
      this.cell(x, y + h - 1, bl, fg); this.cell(x + w - 1, y + h - 1, br, fg);
      for (let i = 1; i < w - 1; i++) { this.cell(x + i, y, hz, fg); this.cell(x + i, y + h - 1, hz, fg); }
      for (let j = 1; j < h - 1; j++) { this.cell(x, y + j, vt, fg); this.cell(x + w - 1, y + j, vt, fg); }
      if (opt.title) {
        const t = ' ' + opt.title + ' ';
        this.put(x + 2, y, t, opt.titleFg || C.HI);
      }
      if (opt.right) {
        const t = ' ' + opt.right + ' ';
        this.put(x + w - 2 - t.length, y, t, opt.rightFg || C.DIM);
      }
    }

    // ---------- drawing ----------
    render() {
      const { ctx, cols, rows, cw, chh, ox, oy, pal } = this;
      const W = this.cv.width, H = this.cv.height;
      ctx.globalAlpha = this.persist > 0 ? 1 - this.persist : 1;
      ctx.fillStyle = pal[C.BG];
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.font = this.fs + 'px ' + this.font;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      const g = this.glitch;
      for (let y = 0; y < rows; y++) {
        this.rowJit[y] = g > 0.02 && Math.random() < g * 0.5 ? (Math.random() - 0.5) * g * cw * 6 : 0;
      }

      for (let y = 0; y < rows; y++) {
        const jx = this.rowJit[y];
        const y0 = Math.round(oy + y * chh), y1 = Math.round(oy + (y + 1) * chh);
        const base = y * cols;
        // background runs
        let x = 0;
        while (x < cols) {
          const b = this.bg[base + x];
          if (!b) { x++; continue; }
          let e = x + 1;
          while (e < cols && this.bg[base + e] === b) e++;
          const x0 = Math.round(ox + x * cw + jx), x1 = Math.round(ox + e * cw + jx);
          ctx.fillStyle = pal[b];
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          x = e;
        }
        // glyphs
        x = 0;
        const ym = (y0 + y1) / 2 + this.fs * 0.04;
        while (x < cols) {
          const k = base + x;
          let c = this.ch[k];
          if (c === ' ') { x++; continue; }
          if (g > 0.05 && Math.random() < g * 0.04) c = String.fromCharCode(33 + ((Math.random() * 90) | 0));
          const code = c.charCodeAt(0);
          const f = this.fg[k];
          if (code < 128) {
            let e = x + 1;
            let s = c;
            while (e < cols) {
              const c2 = this.ch[base + e];
              if (this.fg[base + e] !== f || c2.charCodeAt(0) >= 128) break;
              s += c2; e++;
            }
            ctx.fillStyle = pal[f];
            ctx.fillText(s.trimEnd(), ox + x * cw + jx, ym);
            x = e;
            continue;
          }
          const x0 = Math.round(ox + x * cw + jx), x1 = Math.round(ox + (x + 1) * cw + jx);
          ctx.fillStyle = pal[f];
          if (!this._glyph(c, code, x0, y0, x1, y1)) {
            ctx.textAlign = 'center';
            ctx.fillText(c, (x0 + x1) / 2, ym);
            ctx.textAlign = 'left';
          }
          x++;
        }
      }
      const now = performance.now();
      if (this.glitch > 0) this.glitch = Math.max(0, this.glitch - (now - (this.lastRender || now)) / 450);
      this.lastRender = now;
    }

    _glyph(c, code, x0, y0, x1, y1) {
      const ctx = this.ctx;
      const w = x1 - x0, h = y1 - y0;
      const box = BOX[c];
      if (box) {
        const lw = Math.max(1, Math.round(this.fs / 14));
        const cx = Math.round((x0 + x1) / 2 - lw / 2), cy = Math.round((y0 + y1) / 2 - lw / 2);
        const [u, r, d, l, dbl] = box;
        if (!dbl) {
          if (u) ctx.fillRect(cx, y0, lw, cy - y0 + lw);
          if (d) ctx.fillRect(cx, cy, lw, y1 - cy);
          if (l) ctx.fillRect(x0, cy, cx - x0 + lw, lw);
          if (r) ctx.fillRect(cx, cy, x1 - cx, lw);
          return true;
        }
        const gp = Math.max(2, Math.round(lw * 1.6));
        const nV = u + d, nH = l + r;
        const hArm = (dx) => {
          for (const o of [-gp, gp]) {
            let xs;
            if (nV === 0) xs = dx > 0 ? x0 : x1;
            else if (nV === 2) xs = cx + dx * gp;
            else xs = cx + dx * o * (u ? -1 : 1);
            const yy = cy + o;
            if (dx > 0) ctx.fillRect(xs, yy, x1 - xs, lw);
            else ctx.fillRect(x0, yy, xs - x0 + lw, lw);
          }
        };
        const vArm = (dy) => {
          for (const o of [-gp, gp]) {
            let ys;
            if (nH === 0) ys = dy > 0 ? y0 : y1;
            else if (nH === 2) ys = cy + dy * gp;
            else ys = cy + dy * o * (l ? -1 : 1);
            const xx = cx + o;
            if (dy > 0) ctx.fillRect(xx, ys, lw, y1 - ys);
            else ctx.fillRect(xx, y0, lw, ys - y0 + lw);
          }
        };
        if (r) hArm(1);
        if (l) hArm(-1);
        if (d) vArm(1);
        if (u) vArm(-1);
        return true;
      }
      if (code >= 0x2800 && code <= 0x28ff) {
        const bits = code - 0x2800;
        const dw = w / 2, dh = h / 4;
        const s = Math.max(1, Math.round(Math.min(dw, dh) * 0.62));
        const map = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [0, 3], [1, 3]];
        for (let b = 0; b < 8; b++) {
          if (bits & (1 << b)) {
            const [dx, dy] = map[b];
            ctx.fillRect(Math.round(x0 + dx * dw + (dw - s) / 2), Math.round(y0 + dy * dh + (dh - s) / 2), s, s);
          }
        }
        return true;
      }
      if (!SHAPES.has(c)) return false;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      switch (c) {
        case '█': ctx.fillRect(x0, y0, w, h); break;
        case '▀': ctx.fillRect(x0, y0, w, Math.round(h / 2)); break;
        case '▄': ctx.fillRect(x0, y0 + Math.round(h / 2), w, h - Math.round(h / 2)); break;
        case '▌': ctx.fillRect(x0, y0, Math.round(w / 2), h); break;
        case '▐': ctx.fillRect(x0 + Math.round(w / 2), y0, w - Math.round(w / 2), h); break;
        case '▖': ctx.fillRect(x0, y0 + Math.round(h / 2), Math.round(w / 2), h - Math.round(h / 2)); break;
        case '▗': ctx.fillRect(x0 + Math.round(w / 2), y0 + Math.round(h / 2), w - Math.round(w / 2), h - Math.round(h / 2)); break;
        case '▘': ctx.fillRect(x0, y0, Math.round(w / 2), Math.round(h / 2)); break;
        case '▝': ctx.fillRect(x0 + Math.round(w / 2), y0, w - Math.round(w / 2), Math.round(h / 2)); break;
        case '▔': ctx.fillRect(x0, y0, w, Math.max(1, Math.round(h / 8))); break;
        case '▁': case '▂': case '▃': case '▅': case '▆': case '▇': {
          const n = { '▁': 1, '▂': 2, '▃': 3, '▅': 5, '▆': 6, '▇': 7 }[c];
          const hh = Math.round((h * n) / 8);
          ctx.fillRect(x0, y1 - hh, w, hh);
          break;
        }
        case '░': case '▒': case '▓':
          ctx.globalAlpha = c === '░' ? 0.22 : c === '▒' ? 0.45 : 0.7;
          ctx.fillRect(x0, y0, w, h);
          ctx.globalAlpha = 1;
          break;
        case '▪': { const s = Math.round(Math.min(w, h) * 0.34); ctx.fillRect(Math.round(mx - s / 2), Math.round(my - s / 2), s, s); break; }
        case '▬': { const hh = Math.max(2, Math.round(h * 0.2)); ctx.fillRect(x0 + 1, Math.round(my - hh / 2), w - 1, hh); break; }
        case '■': { const s = Math.round(Math.min(w, h) * 0.62); ctx.fillRect(Math.round(mx - s / 2), Math.round(my - s / 2), s, s); break; }
        case '□': {
          const s = Math.round(Math.min(w, h) * 0.62), lw = Math.max(1, Math.round(this.fs / 14));
          const ax = Math.round(mx - s / 2), ay = Math.round(my - s / 2);
          ctx.fillRect(ax, ay, s, lw); ctx.fillRect(ax, ay + s - lw, s, lw);
          ctx.fillRect(ax, ay, lw, s); ctx.fillRect(ax + s - lw, ay, lw, s);
          break;
        }
        case '●': case '○': case '•': case '·': {
          const rr = c === '·' ? Math.max(1, w * 0.12) : c === '•' ? w * 0.22 : Math.min(w, h) * 0.34;
          ctx.beginPath(); ctx.arc(mx, my, rr, 0, Math.PI * 2);
          if (c === '○') { ctx.lineWidth = Math.max(1, Math.round(this.fs / 14)); ctx.strokeStyle = ctx.fillStyle; ctx.stroke(); }
          else ctx.fill();
          break;
        }
        case '◆': {
          const s = Math.min(w, h) * 0.38;
          ctx.beginPath(); ctx.moveTo(mx, my - s); ctx.lineTo(mx + s, my); ctx.lineTo(mx, my + s); ctx.lineTo(mx - s, my); ctx.fill();
          break;
        }
        default: { // triangles
          const s = Math.min(w, h) * (c === '▸' || c === '◂' ? 0.28 : 0.4);
          ctx.beginPath();
          if (c === '▶' || c === '▸') { ctx.moveTo(mx - s, my - s); ctx.lineTo(mx + s, my); ctx.lineTo(mx - s, my + s); }
          else if (c === '◀' || c === '◂') { ctx.moveTo(mx + s, my - s); ctx.lineTo(mx - s, my); ctx.lineTo(mx + s, my + s); }
          else if (c === '▲') { ctx.moveTo(mx - s, my + s * 0.8); ctx.lineTo(mx, my - s * 0.8); ctx.lineTo(mx + s, my + s * 0.8); }
          else { ctx.moveTo(mx - s, my - s * 0.8); ctx.lineTo(mx, my + s * 0.8); ctx.lineTo(mx + s, my - s * 0.8); }
          ctx.fill();
        }
      }
      return true;
    }
  }

  // Braille helper: plot points into a w x h cell region (2x4 dots per cell).
  class BrailleCanvas {
    constructor(w, h) { this.w = w; this.h = h; this.bits = new Uint8Array(w * h); }
    set(px, py) {
      const cx = px >> 1, cy = py >> 2;
      if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return;
      const dx = px & 1, dy = py & 3;
      const b = dy < 3 ? dy + dx * 3 : 6 + dx;
      this.bits[cy * this.w + cx] |= 1 << b;
    }
    line(x0, y0, x1, y1) {
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      for (let i = 0; i <= n; i++) this.set(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n));
    }
    blit(scr, x, y, fg) {
      for (let j = 0; j < this.h; j++)
        for (let i = 0; i < this.w; i++) {
          const b = this.bits[j * this.w + i];
          if (b) scr.cell(x + i, y + j, String.fromCharCode(0x2800 + b), fg);
        }
    }
  }

  SG.C = C;
  SG.THEMES = THEMES;
  SG.Screen = Screen;
  SG.BrailleCanvas = BrailleCanvas;
})();
