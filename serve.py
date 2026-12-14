#!/usr/bin/env python3
"""SPARKGAP local server.

Serves the app in web/ and relays CHATROOM mode to the public morse chat
servers: the Vail repeaters (vailmorse.com, vail.woozle.org) and morsechat
(morse.halb.it). They only let web pages from their own sites in (Vail checks
the page's origin, morsechat needs its session cookie), so the SPARKGAP page
talks to this relay and the relay talks to them like a desktop app would. It
only ever connects to those three servers, and only for pages served by this
server. Standard library only.

usage: python serve.py [port] [--host 127.0.0.1]
"""
import base64
import hashlib
import http.client
import json
import os
import re
import socket
import ssl
import struct
import sys
import threading
import urllib.parse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# the only places the relay will connect to: name -> (host, subprotocol)
VAIL = {
    'vailmorse': ('vailmorse.com', 'json.vailmorse.com'),
    'woozle': ('vail.woozle.org', 'json.vail.woozle.org'),
}
VAIL_PATH = '/chat'
MC_HOST = 'morse.halb.it'
# your morsechat session: anonymous, or your account once you log in. The
# password is never stored; only the login cookie is, in your home folder.
MC_FILE = os.path.join(os.path.expanduser('~'), '.sparkgap', 'morsechat.json')
_mc = {'cookie': '', 'callsign': '', 'username': ''}
_mc_lock = threading.Lock()


def mc_load():
    try:
        with open(MC_FILE, encoding='utf-8') as f:
            d = json.load(f)
        if d.get('cookie') and d.get('username'):
            _mc.update(cookie=d['cookie'], callsign=d.get('callsign', ''), username=d['username'])
    except (OSError, ValueError):
        pass


def mc_save():
    try:
        if _mc['username']:
            os.makedirs(os.path.dirname(MC_FILE), exist_ok=True)
            with open(MC_FILE, 'w', encoding='utf-8') as f:
                json.dump(_mc, f)
        elif os.path.exists(MC_FILE):
            os.remove(MC_FILE)
    except OSError as e:
        sys.stderr.write(f'morsechat: could not save login: {e}\n')


def mc_post(path, data, cookie=''):
    """POST to morsechat's API. Returns (status, json, new cookie or '')."""
    c = http.client.HTTPSConnection(MC_HOST, timeout=15)
    headers = {'Content-Type': 'application/json', 'User-Agent': 'SPARKGAP'}
    if cookie:
        headers['Cookie'] = cookie
    c.request('POST', '/api/v1/' + path, body=json.dumps(data), headers=headers)
    r = c.getresponse()
    body = r.read()
    c.close()
    new = '; '.join(v.split(';', 1)[0] for k, v in r.getheaders() if k.lower() == 'set-cookie')
    try:
        out = json.loads(body or b'{}')
    except ValueError:
        out = {'error': body[:200].decode('utf-8', 'replace')}
    return r.status, out if isinstance(out, dict) else {}, new
WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'web')
MAX_FRAME = 1 << 16


class Conn:
    """One side of the relay: buffered reads, locked writes, WebSocket frames."""

    def __init__(self, read, sendall, close, mask_out, pre=b''):
        self._read, self._sendall, self._close = read, sendall, close
        self.mask_out = mask_out  # clients must mask what they send; servers must not
        self.buf = pre
        self.lock = threading.Lock()

    def read_exact(self, n):
        while len(self.buf) < n:
            chunk = self._read(n - len(self.buf))
            if not chunk:
                raise ConnectionError('closed')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def read_frame(self):
        h = self.read_exact(2)
        fin, op = h[0] & 0x80, h[0] & 0x0F
        masked, n = h[1] & 0x80, h[1] & 0x7F
        if n == 126:
            n = struct.unpack('>H', self.read_exact(2))[0]
        elif n == 127:
            n = struct.unpack('>Q', self.read_exact(8))[0]
        if n > MAX_FRAME:
            raise ConnectionError('frame too big')
        key = self.read_exact(4) if masked else None
        data = self.read_exact(n)
        if key:
            data = bytes(b ^ key[i % 4] for i, b in enumerate(data))
        return bool(fin), op, data

    def write_frame(self, op, data):
        n = len(data)
        m = 0x80 if self.mask_out else 0
        hdr = bytearray([0x80 | op])
        if n < 126:
            hdr.append(m | n)
        elif n < 65536:
            hdr.append(m | 126)
            hdr += struct.pack('>H', n)
        else:
            hdr.append(m | 127)
            hdr += struct.pack('>Q', n)
        if self.mask_out:
            key = os.urandom(4)
            hdr += key
            data = bytes(b ^ key[i % 4] for i, b in enumerate(data))
        with self.lock:
            self._sendall(bytes(hdr) + data)

    def close(self):
        try:
            self._close()
        except OSError:
            pass


def pump(src, dst):
    """Copy whole messages from src to dst until either side closes."""
    op_now, parts = None, []
    try:
        while True:
            fin, op, data = src.read_frame()
            if op == 8:  # close: pass the code and reason on (e.g. "inactivity")
                try:
                    dst.write_frame(8, data[:125])
                except OSError:
                    pass
                break
            if op == 9:  # ping: answer it ourselves
                src.write_frame(10, data)
                continue
            if op == 10:
                continue
            if op in (1, 2):
                op_now, parts = op, [data]
            elif op == 0 and op_now is not None:
                parts.append(data)
            else:
                continue
            if fin:
                dst.write_frame(op_now, b''.join(parts))
                op_now, parts = None, []
    except (OSError, ConnectionError, ValueError):
        pass
    for c in (dst, src):
        try:
            c.write_frame(8, b'')
        except OSError:
            pass
        c.close()


def ws_connect(host, path, extra=''):
    raw = socket.create_connection((host, 443), timeout=15)
    s = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall((
        f'GET {path} HTTP/1.1\r\nHost: {host}\r\n'
        'Upgrade: websocket\r\nConnection: Upgrade\r\n'
        f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n'
        f'{extra}User-Agent: SPARKGAP\r\n\r\n'
    ).encode())
    resp = b''
    while b'\r\n\r\n' not in resp:
        chunk = s.recv(4096)
        if not chunk or len(resp) > 16384:
            raise ConnectionError('no answer from ' + host)
        resp += chunk
    head, rest = resp.split(b'\r\n\r\n', 1)
    status = head.split(b'\r\n', 1)[0].decode('latin-1')
    if ' 101 ' not in status + ' ':
        raise ConnectionError(status)
    s.settimeout(None)
    up = Conn(s.recv, s.sendall, lambda: (s.shutdown(socket.SHUT_RDWR), s.close()), mask_out=True, pre=rest)
    return up


def vail_connect(server, room):
    host, proto = VAIL[server]
    query = urllib.parse.urlencode({'repeater': room}, quote_via=urllib.parse.quote)
    return ws_connect(host, f'{VAIL_PATH}?{query}', f'Sec-WebSocket-Protocol: {proto}\r\n')


def mc_session(fresh=False):
    """The current morsechat session; a new anonymous one if there is none."""
    with _mc_lock:
        if _mc['cookie'] and not fresh:
            return _mc['cookie'], _mc['callsign']
        status, info, cookie = mc_post('sess_init', {})
        if status != 200 or not cookie:
            raise ConnectionError(f'morsechat session: HTTP {status}')
        _mc.update(cookie=cookie, callsign=str(info.get('callsign', '')), username='')
        mc_save()
        return _mc['cookie'], _mc['callsign']


def mc_connect():
    for fresh in (False, True):  # an expired session gets one fresh try (logged out)
        cookie, callsign = mc_session(fresh)
        try:
            return ws_connect(MC_HOST, '/ws/init', f'Cookie: {cookie}\r\n'), callsign
        except ConnectionError as e:
            if fresh or ' 40' not in str(e):
                raise


def mc_account(action, data):
    """Log in, create an account, log out, or just say who we are."""
    with _mc_lock:
        if action in ('login', 'register'):
            body = {'username': str(data.get('username', ''))[:20], 'password': str(data.get('password', ''))[:255]}
            if action == 'register':
                body['callsign'] = str(data.get('callsign', '')).upper()[:10]
            status, info, cookie = mc_post(action, body)  # without the anonymous cookie: a fresh login
            sys.stderr.write(f'morsechat {action} as {body["username"]!r}: HTTP {status} {info.get("error") or "ok"}\n')
            if status != 200 or not cookie:
                err = info.get('error') or f'HTTP {status}'
                det = info.get('details') or ''
                return {'ok': False, 'error': str(err) + (': ' + str(det) if det else '')}
            _mc.update(cookie=cookie, callsign=str(info.get('callsign', '')), username=str(info.get('username', '')))
            mc_save()
        elif action == 'logout':
            _mc.update(cookie='', callsign='', username='')
            mc_save()
        return {'ok': True, 'username': _mc['username'], 'callsign': _mc['callsign']}


# where SHUTDOWN TERMINAL leaves its note for the Pi launcher (only on Linux, where that launcher runs)
QUIT_FLAG = os.path.join(os.environ.get('XDG_RUNTIME_DIR') or os.path.expanduser('~/.cache'), 'sparkgap-quit') \
    if sys.platform.startswith('linux') else None


class Handler(SimpleHTTPRequestHandler):
    # explicit types: Windows can map .js to text/plain, which browsers refuse for module workers
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
                      '.onnx': 'application/octet-stream', '.json': 'application/json'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        pass  # quiet: only errors are printed

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        if u.path in ('/vail', '/morsechat'):
            self.relay(u)
        else:
            super().do_GET()

    def quit_app(self):
        """SHUTDOWN TERMINAL: leave a note for the Pi launcher (pi/sparkgap.sh), which is watching
        for it and closes the full screen browser, so you land back on the desktop."""
        if not self.same_site() or not self.headers.get('Content-Type', '').startswith('application/json'):
            self.send_error(403)
            return
        ok = False
        if QUIT_FLAG:
            try:
                os.makedirs(os.path.dirname(QUIT_FLAG), exist_ok=True)
                with open(QUIT_FLAG, 'w') as f:
                    f.write('quit\n')
                ok = True
            except OSError:
                pass
        body = json.dumps({'ok': ok}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def same_site(self):
        """Only the SPARKGAP page itself, not other websites, may use the relay."""
        origin = self.headers.get('Origin', '')
        return not origin or urllib.parse.urlsplit(origin).netloc == self.headers.get('Host', '')

    def do_POST(self):
        u = urllib.parse.urlsplit(self.path)
        if u.path == '/app/quit':
            self.quit_app()
            return
        m = re.fullmatch(r'/api/mc/(status|login|register|logout)', u.path)
        # JSON only: a plain form on another site can't send that without the browser asking first
        if not m or not self.same_site() or not self.headers.get('Content-Type', '').startswith('application/json'):
            self.send_error(403 if m else 404)
            return
        try:
            n = min(int(self.headers.get('Content-Length', 0)), 4096)
            data = json.loads(self.rfile.read(n) or b'{}')
            out = mc_account(m.group(1), data if isinstance(data, dict) else {})
        except (OSError, ConnectionError, ValueError) as e:
            out = {'ok': False, 'error': 'could not reach morsechat (' + str(e)[:80] + ')'}
        body = json.dumps(out).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def relay(self, u):
        if self.headers.get('Upgrade', '').lower() != 'websocket' or not self.headers.get('Sec-WebSocket-Key'):
            self.send_error(400, 'websocket only')
            return
        if not self.same_site():
            self.send_error(403, 'other sites may not use this relay')
            return
        hello = None
        if u.path == '/morsechat':
            try:
                up, callsign = mc_connect()
            except (OSError, ConnectionError, ValueError) as e:
                sys.stderr.write(f'morsechat: {e}\n')
                self.send_error(502, 'could not reach morsechat')
                return
            # tell the page who it is, so it can spot its own messages
            hello = json.dumps({'type': 'sparkgap-session', 'callsign': callsign, 'username': _mc['username']}).encode()
        else:
            q = urllib.parse.parse_qs(u.query)
            room = q.get('room', ['General'])[0]
            server = q.get('server', ['vailmorse'])[0]
            if server not in VAIL:
                self.send_error(400, 'unknown server')
                return
            if not re.fullmatch(r'[A-Za-z0-9 _.\-]{1,48}', room):
                self.send_error(400, 'bad room name')
                return
            try:
                up = vail_connect(server, room)
            except (OSError, ConnectionError) as e:
                sys.stderr.write(f'vail: {e}\n')
                self.send_error(502, 'could not reach the Vail repeater')
                return
        accept = base64.b64encode(hashlib.sha1((self.headers['Sec-WebSocket-Key'] + WS_GUID).encode()).digest()).decode()
        self.send_response(101, 'Switching Protocols')
        self.send_header('Upgrade', 'websocket')
        self.send_header('Connection', 'Upgrade')
        self.send_header('Sec-WebSocket-Accept', accept)
        self.end_headers()
        self.wfile.flush()
        sock = self.connection

        def close_browser():
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        browser = Conn(self.rfile.read1, sock.sendall, close_browser, mask_out=False)
        if hello:
            browser.write_frame(1, hello)
        t = threading.Thread(target=pump, args=(browser, up), daemon=True)
        t.start()
        pump(up, browser)
        t.join(5)
        self.close_connection = True


def main():
    args = sys.argv[1:]
    host = '127.0.0.1'
    if '--host' in args:
        i = args.index('--host')
        host = args[i + 1]
        del args[i:i + 2]
    port = int(args[0]) if args else 8073
    mc_load()
    srv = ThreadingHTTPServer((host, port), partial(Handler, directory=WEB))
    srv.daemon_threads = True
    print(f'SPARKGAP on http://{host}:{port}/  (close this window to stop)')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
