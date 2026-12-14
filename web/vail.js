// SPARKGAP — CHATROOM: live morse with people online.
// VailChat: the public Vail repeaters (vailmorse.com is the busy one today,
// vail.woozle.org the original). Each key-down is sent as its start time +
// length, so everyone hears it live with the sender's own rhythm.
// MorseChat: morsechat (morse.halb.it). There a whole message is sent once the
// sender pauses, and everyone hears it as one recording.
(function () {
  'use strict';
  const SG = (window.SG = window.SG || {});

  // Vail only accepts browser sockets from its own site, so the page goes
  // through the relay in serve.py, which talks to the repeater for us.
  const SERVERS = { 'VAILMORSE.COM': 'vailmorse', 'VAIL.WOOZLE.ORG': 'woozle', MORSECHAT: 'morsechat' };
  const relayUrl = (server, room) => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host +
    '/vail?server=' + server + '&room=' + encodeURIComponent(room);
  // menu name -> room name on the server
  const ROOMS = { GENERAL: 'General', 'CHANNEL 1': 'Channel 1', 'CHANNEL 2': 'Channel 2', 'CHANNEL 3': 'Channel 3',
    'CHANNEL 4': 'Channel 4', 'CHANNEL 5': 'Channel 5', 'CHANNEL 6': 'Channel 6',
    'PRO 1': 'Pro 1', 'PRO 2': 'Pro 2', 'PRO 3': 'Pro 3', SPARKGAP: 'SPARKGAP' };
  const midi = (hz) => Math.max(1, Math.min(127, Math.round(69 + 12 * Math.log2(hz / 440))));
  const clean = (t, n) => String(t == null ? '' : t).replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

  class VailChat {
    constructor(onEvent, getTone, getCall) {
      this.onEvent = onEvent || (() => {});
      this.getTone = getTone || (() => 650);
      this.getCall = getCall || (() => '');
      this.ws = null;
      this.want = false;
      this.status = 'OFF';
      this.clients = 0;
      this.users = null;
      this.rooms = [];
      this.offset = null; // our clock minus the server's (ms)
      this.sent = [];
      this.lag = 0;
    }

    get live() { return this.status === 'LIVE'; }
    get asleep() { return this.status === 'ASLEEP'; }
    roomName(menuName) { return ROOMS[menuName] || String(menuName || 'General'); }

    connect(menuName, serverName) {
      const room = this.roomName(menuName);
      const server = SERVERS[serverName] || 'vailmorse';
      if (this.want && this.room === room && this.server === server && (this.ws || this.asleep)) return;
      this.leave();
      this.room = room; this.server = server;
      this.menuName = menuName;
      this.want = true;
      this._open();
    }

    leave() {
      this.want = false;
      clearTimeout(this.retry);
      clearInterval(this.keep);
      if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch (e) {} }
      this.status = 'OFF';
      this.clients = 0; this.users = null; this.offset = null;
    }

    _open() {
      this.status = 'CONNECTING';
      this.offset = null; this.users = null;
      let ws;
      try { ws = new WebSocket(relayUrl(this.server, this.room)); }
      catch (e) { this.status = 'FAILED'; this.onEvent('lost', 'BAD ADDRESS'); return; }
      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws || this.server !== 'vailmorse') return;
        // vailmorse.com: say hello (blank callsign = an anonymous name), and keep saying it
        this._hello();
        clearInterval(this.keep);
        this.keep = setInterval(() => this._hello(), 15000);
      };
      ws.onmessage = (e) => { if (this.ws === ws) this._message(e.data); };
      ws.onerror = () => {};
      ws.onclose = (e) => {
        if (this.ws !== ws) return;
        this.ws = null;
        clearInterval(this.keep);
        const was = this.status;
        if (!this.want) return;
        if (/inactiv/i.test(e.reason || '')) { // the server hangs up on quiet listeners; rejoin when you send
          this.status = 'ASLEEP';
          this.onEvent('asleep');
          return;
        }
        this.status = 'RECONNECTING';
        this.fails = was === 'LIVE' ? 0 : (this.fails || 0) + 1;
        this.onEvent('lost', was === 'LIVE' ? 'CONNECTION LOST' : this.fails >= 2 ? 'NO ANSWER (START SPARKGAP WITH serve.py OR start-windows.cmd)' : 'NO ANSWER');
        this.retry = setTimeout(() => { if (this.want) this._open(); }, was === 'LIVE' ? 2000 : 6000);
      };
    }

    wake() {
      if (!this.asleep || !this.want) return false;
      this.onEvent('waking');
      this._open();
      return true;
    }

    _hello() {
      const priv = /^SPARKGAP/i.test(this.room); // your own devices' room stays off the public room list
      // your callsign (blank = vailmorse.com gives you an anonymous name)
      this._raw({ Timestamp: Date.now(), Duration: [], Callsign: clean(this.getCall(), 12), TxTone: midi(this.getTone()), Private: priv, Decoder: false });
    }
    _raw(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }

    _message(data) {
      if (typeof data !== 'string' || data.length > 60000) return;
      let m;
      try { m = JSON.parse(data); } catch (e) { return; }
      if (!m || typeof m.Timestamp !== 'number' || !Array.isArray(m.Duration)) return;
      const dur = m.Duration.slice(0, 400).map(Number);
      if (dur.some((d) => !(d >= 0 && d <= 20000))) return;
      const now = Date.now();
      const before = this.clients, wasLive = this.live;
      if (typeof m.Clients === 'number') this.clients = m.Clients;
      if (!dur.length && !m.Text && m.Timestamp) { // what time the server thinks it is
        this.offset = now - m.Timestamp;
        if (Array.isArray(m.Rooms) && !this.live) this._rooms(m.Rooms);
        if (!this.live) { this.status = 'LIVE'; this.fails = 0; this.onEvent('live'); }
      }
      // named people (vailmorse.com leaves out anonymous ones, and the whole
      // list when nobody has a name); anyone else is just "someone"
      if (typeof m.Clients === 'number' && this.live) {
        const named = this.server === 'vailmorse' && !m.Text ? (Array.isArray(m.Users) ? m.Users : []).map((u) => clean(u, 24)).filter(Boolean) : null;
        if (!named || !this._users(named)) if (wasLive && this.clients !== before) this.onEvent('clients', before);
      }
      if (Array.isArray(m.Rooms)) this._rooms(m.Rooms);
      // typed text chat (vailmorse.com). On joining, the server replays old
      // ones too: only show the last few minutes. Never use them for the clock.
      if (typeof m.Text === 'string' && m.Text) {
        if (Math.abs(now - (this.offset || 0) - m.Timestamp) < 180000) this.onEvent('text', { from: clean(m.Callsign, 24) || 'SOMEONE', text: clean(m.Text, 200) });
        return;
      }
      if (!m.Timestamp || !dur.length) return;
      if (this.offset == null) return; // can't place it in time yet
      // our own beeps come back to us: drop them (and note the round trip)
      const i = this.sent.findIndex((s) => s.ts === m.Timestamp && s.d === dur[0] && dur.length === 1);
      if (i >= 0) {
        const s = this.sent.splice(i, 1)[0];
        this.lag = now - this.offset - s.ts - s.d;
        return;
      }
      const start = m.Timestamp + this.offset;
      if (start < now - 30000) return; // stale
      this.onEvent('rx', { start, dur, tone: Number(m.TxTone) || 0, from: clean(m.Callsign, 24) });
    }

    _rooms(list) {
      this.rooms = list.filter((r) => r && typeof r.name === 'string').map((r) => ({ name: clean(r.name, 32), users: Number(r.users) || 0, priv: !!r.private }));
    }
    // returns true if it reported the change by name
    _users(list) {
      const before = this.users;
      this.users = list;
      if (!before) { if (list.length) this.onEvent('users', { here: list }); return !!list.length; }
      const joined = list.filter((u) => !before.includes(u)), left = before.filter((u) => !list.includes(u));
      if (joined.length || left.length) this.onEvent('users', { joined, left });
      return !!(joined.length || left.length);
    }

    // one key-down: tPerf = when it started (performance.now() time), len in ms
    send(tPerf, len) {
      if (this.asleep) { this.wake(); return false; }
      if (!this.live || !this.ws || this.ws.readyState !== 1 || this.offset == null) return false;
      const d = Math.max(1, Math.min(20000, Math.round(len)));
      const ts = Math.round(performance.timeOrigin + tPerf - this.offset);
      this.sent.push({ ts, d });
      if (this.sent.length > 80) this.sent.splice(0, 40);
      const msg = { Timestamp: ts, Duration: [d] };
      if (this.server === 'vailmorse') msg.TxTone = midi(this.getTone());
      this._raw(msg);
      return true;
    }
  }

  // ---------------------------------------------------------------------
  // morsechat (morse.halb.it). serve.py gets an anonymous session (a random
  // callsign like US33CA7B) and relays the socket. Messages are whole
  // transmissions: [beep, gap, beep, gap, ..., beep] in ms.
  const MC_COOLDOWN = 10000; // anonymous: one message per 10 s; logged in: 5 s (doubled above 30 wpm)
  const MC_PAUSE = 2500;     // a pause this long ends your message and sends it
  const mcName = (u) => (u.username ? clean(u.username, 20).toUpperCase() + ' (' + clean(u.callsign, 12) + ')' : clean(u.callsign, 12));

  class MorseChat {
    constructor(onEvent, getTone) { // your callsign here comes from your morsechat account
      this.onEvent = onEvent || (() => {});
      this.getTone = getTone || (() => 650);
      this.ws = null;
      this.want = false;
      this.status = 'OFF';
      this.clients = 0;
      this.users = null;
      this.rooms = [];
      this.me = '';
      this.out = [];        // your keying, not sent yet
      this.lastSent = -1e9; // Date.now() of your last message
      this.lastWpm = 0;
    }
    get live() { return this.status === 'LIVE'; }
    get asleep() { return false; }
    wake() { return false; }
    roomName(menuName) {
      if (menuName === 'GENERAL') return 'presence-ch1';
      const m = /^CHANNEL ([1-6])$/.exec(menuName || ''), p = /^PRO ([1-3])$/.exec(menuName || '');
      return m ? 'presence-ch' + m[1] : p ? 'presence-pro-' + p[1] : null;
    }

    connect(menuName) {
      const room = this.roomName(menuName);
      if (this.want && this.room === room && this.ws) return;
      this.leave();
      this.menuName = menuName;
      if (!room) { this.status = 'NO SUCH ROOM'; this.onEvent('note', 'MORSECHAT HAS NO PRIVATE ROOMS. PICK GENERAL, CHANNEL 1-6 OR PRO 1-3'); return; }
      this.room = room;
      this.want = true;
      this._open();
    }

    leave() {
      this.want = false;
      clearTimeout(this.retry); clearTimeout(this.flushT); clearTimeout(this.holdT);
      this.out = [];
      if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch (e) {} }
      this.status = 'OFF';
      this.clients = 0; this.users = null;
    }

    _open() {
      this.status = 'CONNECTING';
      this.users = null;
      let ws;
      try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/morsechat'); }
      catch (e) { this.status = 'FAILED'; this.onEvent('lost', 'BAD ADDRESS'); return; }
      this.ws = ws;
      ws.onmessage = (e) => { if (this.ws === ws) this._message(e.data); };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        const was = this.status;
        if (!this.want || was === 'FAILED') return;
        this.status = 'RECONNECTING';
        this.fails = was === 'LIVE' ? 0 : (this.fails || 0) + 1;
        this.onEvent('lost', was === 'LIVE' ? 'CONNECTION LOST' : this.fails >= 2 ? 'NO ANSWER (START SPARKGAP WITH serve.py OR start-windows.cmd)' : 'NO ANSWER');
        this.retry = setTimeout(() => { if (this.want) this._open(); }, was === 'LIVE' ? 2000 : 6000);
      };
    }
    _raw(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }

    _message(data) {
      if (typeof data !== 'string' || data.length > 200000) return;
      let m;
      try { m = JSON.parse(data); } catch (e) { return; }
      if (!m || typeof m.type !== 'string') return;
      if (m.type === 'sparkgap-session') { // from serve.py: who we are
        this.me = clean(m.callsign, 16);
        this.username = clean(m.username, 20);
        if (!this.announced) {
          this.announced = true;
          this.onEvent('note', this.username ? 'MORSECHAT: YOU ARE ' + this.username.toUpperCase() + ' (' + this.me + ')' : 'MORSECHAT: YOU ARE ANONYMOUS, CALLSIGN ' + this.me + '. LOG IN UNDER MORSECHAT ACCOUNT IN THE MENU');
        }
        this._raw({ type: 'join', body: { name: this.room } });
        return;
      }
      if ((m.type === 'join' || m.type === 'leave') && m.channel === this.room && Array.isArray(m.users)) {
        const list = m.users.filter((u) => u && typeof u.callsign === 'string');
        const before = this.clients;
        this.clients = list.length;
        const others = list.filter((u) => u.callsign !== this.me).map(mcName);
        if (!this.live) {
          this.status = 'LIVE'; this.fails = 0;
          this.lastSent = Date.now(); // the 10 s wait also counts from joining
          this.users = others;
          this.onEvent('live');
          if (others.length) this.onEvent('users', { here: others });
          return;
        }
        const prev = this.users || [];
        this.users = others;
        const joined = others.filter((u) => !prev.includes(u)), left = prev.filter((u) => !others.includes(u));
        if (joined.length || left.length) this.onEvent('users', { joined, left });
        else if (this.clients !== before) this.onEvent('clients', before);
        return;
      }
      if (m.type === 'joinerror') {
        this.status = 'FAILED'; this.want = false;
        const why = clean(m.error, 60).toUpperCase();
        this.onEvent('note', /CREDENTIALS/.test(why) ? 'MORSECHAT: THE PRO ROOMS ARE FOR LOGGED-IN USERS. LOG IN UNDER MORSECHAT ACCOUNT' : 'MORSECHAT WOULD NOT LET US IN: ' + why);
        try { this.ws.close(); } catch (e) {}
        return;
      }
      if (m.type === 'messagestatus') {
        if (!m.ok) this.onEvent('note', 'MORSECHAT DID NOT SEND IT: ' + clean(m.error, 80).toUpperCase());
        return;
      }
      if (m.type === 'message' && Array.isArray(m.message)) {
        if (m.callsign === this.me) return; // our own, coming back
        const dur = m.message.slice(0, 2000).map(Number);
        if (!dur.length || dur.some((d) => !(d > 0 && d <= 6000))) return;
        const who = (this.users || []).find((u) => u === m.callsign || u.endsWith('(' + m.callsign + ')')) || clean(m.callsign, 12);
        this.onEvent('rx', { now: true, dur, from: who, start: Date.now() });
      }
    }

    // one key-down: tPerf = when it started (performance.now() time), len in ms
    send(tPerf, len) {
      if (!this.live) return false;
      if (!this.out.length) this._raw({ type: 'typing', body: { typing: true } });
      this.out.push({ t: tPerf, len: Math.max(1, Math.min(6000, Math.round(len))) });
      clearTimeout(this.flushT);
      const first = this.out[0].t;
      if (tPerf + len - first > 50000) this._flush(); // morsechat cuts messages at 60 s
      else this.flushT = setTimeout(() => this._flush(), MC_PAUSE);
      return true;
    }

    _flush() {
      clearTimeout(this.flushT);
      const els = this.out;
      this.out = [];
      if (!els.length) return;
      const msg = [];
      els.forEach((e, i) => {
        if (i) msg.push(Math.max(1, Math.min(6000, Math.round(e.t - (els[i - 1].t + els[i - 1].len)))));
        msg.push(e.len);
      });
      const presses = els.map((e) => e.len).sort((a, b) => a - b);
      const dots = presses.filter((d) => d < presses[0] * 2);
      const wpm = Math.max(5, Math.min(50, Math.round(1200 / (dots.reduce((a, b) => a + b, 0) / dots.length))));
      const tone = Math.max(200, Math.min(1000, Math.round(this.getTone())));
      const length = msg.reduce((a, b) => a + b, 0);
      const go = () => {
        if (!this.live) { this.onEvent('note', 'CHATROOM NOT CONNECTED - NOT SENT'); return; }
        this.lastSent = Date.now(); this.lastWpm = wpm;
        this._raw({ type: 'message', body: { message: msg, dialect: 'international', wpm, frequency: tone } });
        this._raw({ type: 'typing', body: { typing: false } });
      };
      const base = MC_COOLDOWN / (this.username ? 2 : 1);
      const cool = Math.max(base * (this.lastWpm > 30 ? 2 : 1), length) + 300;
      const wait = this.lastSent + cool - Date.now();
      if (wait <= 0) { go(); return; }
      this.onEvent('note', 'MORSECHAT ALLOWS ONE MESSAGE EVERY ' + base / 1000 + ' S' + (this.username ? '' : ' (5 S IF YOU LOG IN)') + ' - SENDING IN ' + Math.ceil(wait / 1000) + ' S');
      clearTimeout(this.holdT);
      this.holdT = setTimeout(go, wait);
    }
  }

  SG.VailChat = VailChat;
  SG.MorseChat = MorseChat;
  SG.CHAT_ROOMS = Object.keys(ROOMS);
  SG.CHAT_SERVERS = Object.keys(SERVERS);
})();
