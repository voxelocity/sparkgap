//! SPARKGAP — the native Raspberry Pi side.
//!
//! * serves the terminal UI (embedded in the binary) on 127.0.0.1
//! * drives two GPIO lines: KEY (keys a CW rig) and PTT (push-to-talk)
//! * launches Chromium full screen in kiosk mode and quits when it closes
//!
//! The UI does all the audio work (tone out, decoding in) through the
//! browser's audio stack; this program only does what a browser cannot:
//! precise GPIO timing.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Longest a key-down or PTT may stay on before the safety cut-off drops it.
const KEY_STUCK_LIMIT: Duration = Duration::from_secs(10);
const PTT_STUCK_LIMIT: Duration = Duration::from_secs(180);

static STOP: AtomicBool = AtomicBool::new(false);

// ---------------------------------------------------------------- web files
const FILES: &[(&str, &str, &str)] = &[
    ("/index.html", include_str!("../web/index.html"), "text/html; charset=utf-8"),
    ("/style.css", include_str!("../web/style.css"), "text/css; charset=utf-8"),
    ("/morse.js", include_str!("../web/morse.js"), "text/javascript; charset=utf-8"),
    ("/tui.js", include_str!("../web/tui.js"), "text/javascript; charset=utf-8"),
    ("/audio.js", include_str!("../web/audio.js"), "text/javascript; charset=utf-8"),
    ("/link.js", include_str!("../web/link.js"), "text/javascript; charset=utf-8"),
    ("/app.js", include_str!("../web/app.js"), "text/javascript; charset=utf-8"),
    ("/emulator.html", include_str!("../web/emulator.html"), "text/html; charset=utf-8"),
    ("/emulator.js", include_str!("../web/emulator.js"), "text/javascript; charset=utf-8"),
];

// ---------------------------------------------------------------- config
struct Config {
    port: u16,
    key_pin: u8,
    ptt_pin: u8,
    kiosk: bool,
    browser: Option<String>,
}

fn parse_args() -> Config {
    let mut c = Config { port: 8073, key_pin: 17, ptt_pin: 27, kiosk: true, browser: None };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        let next = args.get(i + 1).cloned().unwrap_or_default();
        match args[i].as_str() {
            "--port" => { c.port = next.parse().unwrap_or(c.port); i += 1; }
            "--key-pin" => { c.key_pin = next.parse().unwrap_or(c.key_pin); i += 1; }
            "--ptt-pin" => { c.ptt_pin = next.parse().unwrap_or(c.ptt_pin); i += 1; }
            "--browser" => { c.browser = Some(next); i += 1; }
            "--no-kiosk" => c.kiosk = false,
            "--version" => { println!("sparkgap {VERSION}"); std::process::exit(0); }
            "-h" | "--help" => {
                println!(
                    "sparkgap {VERSION}\n\n\
                     USAGE: sparkgap [--port 8073] [--key-pin 17] [--ptt-pin 27] [--browser chromium] [--no-kiosk]\n\n\
                     Pins are BCM GPIO numbers. --no-kiosk only runs the server; open http://127.0.0.1:PORT/ yourself."
                );
                std::process::exit(0);
            }
            other => eprintln!("ignoring unknown argument: {other}"),
        }
        i += 1;
    }
    c
}

// ---------------------------------------------------------------- GPIO
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Line {
    Key,
    Ptt,
}

#[cfg(feature = "gpio")]
mod hw {
    use super::Line;
    use rppal::gpio::{Gpio, OutputPin};

    pub struct Pins {
        key: Option<OutputPin>,
        ptt: Option<OutputPin>,
        pub err: Option<String>,
    }

    impl Pins {
        pub fn open(key: u8, ptt: u8) -> Pins {
            match Gpio::new() {
                Ok(g) => {
                    let mut err = None;
                    let key = match g.get(key) {
                        Ok(p) => Some(p.into_output_low()),
                        Err(e) => { err = Some(format!("GPIO{key}: {e}")); None }
                    };
                    let ptt = match g.get(ptt) {
                        Ok(p) => Some(p.into_output_low()),
                        Err(e) => { err = Some(format!("GPIO{ptt}: {e}")); None }
                    };
                    Pins { key, ptt, err }
                }
                Err(e) => Pins { key: None, ptt: None, err: Some(e.to_string()) },
            }
        }
        pub fn ok(&self) -> bool {
            self.key.is_some() && self.ptt.is_some()
        }
        pub fn set(&mut self, line: Line, on: bool) {
            let pin = match line {
                Line::Key => self.key.as_mut(),
                Line::Ptt => self.ptt.as_mut(),
            };
            if let Some(p) = pin {
                if on { p.set_high() } else { p.set_low() }
            }
        }
    }
}

#[cfg(not(feature = "gpio"))]
mod hw {
    use super::Line;
    pub struct Pins {
        pub err: Option<String>,
    }
    impl Pins {
        pub fn open(_key: u8, _ptt: u8) -> Pins {
            Pins { err: Some("built without the gpio feature".into()) }
        }
        pub fn ok(&self) -> bool {
            false
        }
        pub fn set(&mut self, _line: Line, _on: bool) {}
    }
}

enum Cmd {
    At(Instant, Line, bool),
    Now(Line, bool),
    Abort,
    Quit,
}

/// Owns the pins. Applies timed edges, and drops anything left on too long.
fn keyer(rx: Receiver<Cmd>, mut pins: hw::Pins) {
    let mut queue: Vec<(Instant, Line, bool)> = Vec::new();
    let mut key_since: Option<Instant> = None;
    let mut ptt_since: Option<Instant> = None;

    let mut set = |pins: &mut hw::Pins, line: Line, on: bool, key_since: &mut Option<Instant>, ptt_since: &mut Option<Instant>| {
        pins.set(line, on);
        let slot = if line == Line::Key { key_since } else { ptt_since };
        *slot = if on { Some(slot.unwrap_or_else(Instant::now)) } else { None };
    };

    loop {
        let now = Instant::now();
        queue.sort_by_key(|e| e.0);
        while let Some(&(t, line, on)) = queue.first() {
            if t > now {
                break;
            }
            set(&mut pins, line, on, &mut key_since, &mut ptt_since);
            queue.remove(0);
        }
        // stuck-transmitter protection
        if key_since.map_or(false, |t| t.elapsed() > KEY_STUCK_LIMIT) {
            eprintln!("safety: key line held over {KEY_STUCK_LIMIT:?}, releasing");
            set(&mut pins, Line::Key, false, &mut key_since, &mut ptt_since);
        }
        if ptt_since.map_or(false, |t| t.elapsed() > PTT_STUCK_LIMIT) {
            eprintln!("safety: PTT held over {PTT_STUCK_LIMIT:?}, releasing");
            set(&mut pins, Line::Ptt, false, &mut key_since, &mut ptt_since);
        }
        if STOP.load(Ordering::SeqCst) {
            break;
        }

        let mut wait = Duration::from_millis(200);
        if let Some(&(t, _, _)) = queue.first() {
            wait = wait.min(t.saturating_duration_since(Instant::now()));
        }
        match rx.recv_timeout(wait) {
            Ok(Cmd::At(t, line, on)) => queue.push((t, line, on)),
            Ok(Cmd::Now(line, on)) => set(&mut pins, line, on, &mut key_since, &mut ptt_since),
            Ok(Cmd::Abort) => {
                queue.clear();
                set(&mut pins, Line::Key, false, &mut key_since, &mut ptt_since);
            }
            Ok(Cmd::Quit) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    pins.set(Line::Key, false);
    pins.set(Line::Ptt, false);
}

// ---------------------------------------------------------------- HTTP
struct Request {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: String,
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p;
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split_whitespace();
    let method = first.next()?.to_string();
    let path = first.next()?.split('?').next()?.to_string();
    let mut headers = HashMap::new();
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0).min(64 * 1024);
    let mut body = buf[head_end + 4..].to_vec();
    while body.len() < len {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(len);
    Some(Request { method, path, headers, body: String::from_utf8_lossy(&body).to_string() })
}

fn respond(stream: &mut TcpStream, status: &str, ctype: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
}

fn parse_line(s: &str) -> Option<Line> {
    match s {
        "key" => Some(Line::Key),
        "ptt" => Some(Line::Ptt),
        _ => None,
    }
}

fn handle(mut stream: TcpStream, tx: Sender<Cmd>, port: u16, status: &str) {
    let Some(req) = read_request(&mut stream) else { return };

    // Only answer requests meant for us (blocks DNS-rebinding tricks).
    let host = req.headers.get("host").map(String::as_str).unwrap_or("");
    if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
        respond(&mut stream, "403 Forbidden", "text/plain", b"forbidden");
        return;
    }

    if req.method == "GET" {
        if req.path == "/api/status" {
            respond(&mut stream, "200 OK", "application/json", status.as_bytes());
            return;
        }
        let path = if req.path == "/" { "/index.html" } else { req.path.as_str() };
        match FILES.iter().find(|f| f.0 == path) {
            Some((_, body, ctype)) => respond(&mut stream, "200 OK", ctype, body.as_bytes()),
            None => respond(&mut stream, "404 Not Found", "text/plain", b"not found"),
        }
        return;
    }

    // Anything that touches the radio must carry our header. A web page on
    // another site can't add it without a CORS preflight, which we never answer.
    if req.method != "POST" || req.headers.get("x-sparkgap").map(String::as_str) != Some("1") {
        respond(&mut stream, "403 Forbidden", "text/plain", b"forbidden");
        return;
    }

    let on = req.body.trim() == "1";
    match req.path.as_str() {
        "/api/key" => { let _ = tx.send(Cmd::Now(Line::Key, on)); }
        "/api/ptt" => { let _ = tx.send(Cmd::Now(Line::Ptt, on)); }
        "/api/seq" => {
            // one edge per line: "<key|ptt> <delay ms> <0|1>"
            let base = Instant::now();
            for l in req.body.lines() {
                let mut p = l.split_whitespace();
                let (Some(line), Some(ms), Some(lvl)) = (p.next().and_then(parse_line), p.next(), p.next()) else { continue };
                let Ok(ms) = ms.parse::<u64>() else { continue };
                let _ = tx.send(Cmd::At(base + Duration::from_millis(ms.min(60_000)), line, lvl == "1"));
            }
        }
        "/api/abort" => { let _ = tx.send(Cmd::Abort); }
        "/api/quit" => {
            respond(&mut stream, "200 OK", "text/plain", b"bye");
            STOP.store(true, Ordering::SeqCst);
            return;
        }
        _ => {
            respond(&mut stream, "404 Not Found", "text/plain", b"not found");
            return;
        }
    }
    respond(&mut stream, "200 OK", "text/plain", b"ok");
}

// ---------------------------------------------------------------- browser
fn launch_browser(cfg: &Config) -> Option<Child> {
    let url = format!("http://127.0.0.1:{}/", cfg.port);
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let profile = format!("{home}/.config/sparkgap/chromium");
    let candidates: Vec<String> = match &cfg.browser {
        Some(b) => vec![b.clone()],
        None => vec!["chromium-browser".into(), "chromium".into()],
    };
    for exe in candidates {
        let child = Command::new(&exe)
            .args([
                "--kiosk",
                "--noerrdialogs",
                "--disable-infobars",
                "--no-first-run",
                "--disable-session-crashed-bubble",
                "--disable-features=Translate",
                "--check-for-update-interval=31536000",
                "--autoplay-policy=no-user-gesture-required",
                "--use-fake-ui-for-media-stream",
                "--password-store=basic",
                &format!("--user-data-dir={profile}"),
                &url,
            ])
            .spawn();
        match child {
            Ok(c) => {
                println!("kiosk: started {exe}");
                return Some(c);
            }
            Err(e) => eprintln!("kiosk: could not start {exe}: {e}"),
        }
    }
    None
}

// ---------------------------------------------------------------- signals
#[cfg(unix)]
mod sig {
    use super::STOP;
    use std::sync::atomic::Ordering;
    extern "C" {
        fn signal(signum: i32, handler: extern "C" fn(i32)) -> usize;
    }
    extern "C" fn on_signal(_: i32) {
        STOP.store(true, Ordering::SeqCst);
    }
    /// Ctrl+C / SIGTERM: release the pins before exiting, never leave a radio keyed.
    pub fn install() {
        unsafe {
            signal(2, on_signal);
            signal(15, on_signal);
        }
    }
}
#[cfg(not(unix))]
mod sig {
    pub fn install() {}
}

// ---------------------------------------------------------------- main
fn main() {
    let cfg = parse_args();
    sig::install();

    let pins = hw::Pins::open(cfg.key_pin, cfg.ptt_pin);
    let gpio_ok = pins.ok();
    match &pins.err {
        Some(e) => eprintln!("gpio: unavailable ({e}). Radio keying will be audio/VOX only."),
        None => println!("gpio: KEY=GPIO{} PTT=GPIO{}", cfg.key_pin, cfg.ptt_pin),
    }

    let (tx, rx) = mpsc::channel::<Cmd>();
    let keyer_thread = thread::spawn(move || keyer(rx, pins));

    let listener = match TcpListener::bind(("127.0.0.1", cfg.port)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("cannot listen on 127.0.0.1:{}: {e}", cfg.port);
            std::process::exit(1);
        }
    };
    let status = format!(
        "{{\"version\":\"{VERSION}\",\"gpio\":{gpio_ok},\"key_pin\":{},\"ptt_pin\":{}}}",
        cfg.key_pin, cfg.ptt_pin
    );
    let port = cfg.port;
    let server_tx = tx.clone();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let tx = server_tx.clone();
            let status = status.clone();
            thread::spawn(move || handle(stream, tx, port, &status));
        }
    });
    println!("sparkgap {VERSION}: http://127.0.0.1:{port}/  (emulator: /emulator.html)");

    let mut browser = if cfg.kiosk { launch_browser(&cfg) } else { None };
    if cfg.kiosk && browser.is_none() {
        eprintln!("no browser started; open http://127.0.0.1:{port}/ yourself, Ctrl+C to quit");
    }

    // Run until the browser closes, the UI asks to quit, or we get a signal.
    loop {
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        if let Some(b) = browser.as_mut() {
            if let Ok(Some(_)) = b.try_wait() {
                println!("browser closed");
                break;
            }
        }
        thread::sleep(Duration::from_millis(200));
    }

    STOP.store(true, Ordering::SeqCst);
    let _ = tx.send(Cmd::Quit);
    let _ = keyer_thread.join();
    if let Some(mut b) = browser {
        let _ = b.kill();
        let _ = b.wait();
    }
    println!("pins released, bye");
}
