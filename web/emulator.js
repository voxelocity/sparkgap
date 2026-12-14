// SPARKGAP emulator host: scales the "Pi display" and drives the virtual rig.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const frame = $('app');
  const monitor = $('monitor');
  const stage = $('stage');

  const config = {
    noise: 0.3, level: 0.35, qsb: true, qrm: false,
    botAuto: true, botWpm: 18, botOffset: 40,
  };

  const elog = $('elog');
  function log(s) {
    const t = new Date().toTimeString().slice(0, 8);
    elog.textContent += t + '  ' + s + '\n';
    if (elog.textContent.length > 8000) elog.textContent = elog.textContent.slice(-6000);
    elog.scrollTop = elog.scrollHeight;
  }

  // The app inside the iframe calls these.
  window.SGEmu = {
    config,
    led(name, on) { const el = $('led-' + name); if (el) el.classList.toggle('on', on); },
    log,
  };

  const appApi = () => frame.contentWindow && frame.contentWindow.SG && frame.contentWindow.SG.app;
  function push() { const a = appApi(); if (a) a.emuConfig(config); }

  // ---- display size ----
  function layout() {
    const [w, h] = $('res').value.split('x').map(Number);
    frame.style.width = w + 'px';
    frame.style.height = h + 'px';
    const bw = w + 52, bh = h + 72;
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const k = Math.min(1, sw / bw, sh / bh);
    monitor.style.transform = `translate(-50%, -50%) scale(${k})`;
  }
  $('res').addEventListener('change', layout);
  window.addEventListener('resize', layout);
  layout();

  // ---- controls ----
  const fmt = {
    noise: (v) => Math.round(v * 100) + '%',
    level: (v) => Math.round(v * 100) + '%',
    botWpm: (v) => v + ' wpm',
    injWpm: (v) => v + ' wpm',
    botOffset: (v) => (v > 0 ? '+' : '') + v + 'Hz',
  };
  for (const id of ['noise', 'level', 'botWpm', 'botOffset', 'injWpm']) {
    const el = $(id), out = $(id + '-o');
    const upd = () => {
      const v = Number(el.value);
      out.textContent = fmt[id](v);
      if (id in config) { config[id] = v; push(); }
    };
    el.addEventListener('input', upd);
    upd();
  }
  for (const id of ['qsb', 'qrm', 'botAuto']) {
    $(id).addEventListener('change', () => { config[id] = $(id).checked; push(); });
  }

  const needBoot = () => log('Boot the terminal first (click the screen), and set LINK MODE to RADIO.');
  $('cq').addEventListener('click', () => {
    const a = appApi();
    if (!a || !a.emuCq()) needBoot();
  });
  $('send').addEventListener('click', () => {
    const a = appApi();
    const text = $('inj').value.trim();
    if (!text) return;
    if (!a || !a.emuInject(text, Number($('injWpm').value), config.botOffset - 80)) needBoot();
  });
  $('inj').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('send').click(); });

  // keep keyboard focus on the terminal when the bench is clicked
  document.addEventListener('mousedown', (e) => { if (e.target === document.body || e.target.closest('#stage')) frame.focus(); });
  frame.addEventListener('load', () => { frame.focus(); log('Display attached. Click the screen to boot.'); });
})();
