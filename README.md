# SPARKGAP — CW Terminal

A retro, full-screen morse code terminal. It sends and receives morse in two ways:

- **RADIO**: through a transceiver. Audio goes through a USB sound card; PTT and the CW key line go through a USB serial cable.
- **SPEAKERS**: beeps out loud and listens with the microphone.

Type text and it is sent as morse (**AUTO TRANSLATE**), or hold the left mouse button to key by hand (**MANUAL KEY**). Incoming morse is decoded to text automatically, and it can be read aloud.

Version: 1.0.0

## Install on a Raspberry Pi

Open a terminal on the Pi (Raspberry Pi OS with the desktop) and type:

```
curl -fsSL https://raw.githubusercontent.com/voxelocity/sparkgap/main/install.sh | bash
```

It does all of this:
- installs what's missing (Python 3, git and Chromium);
- puts SPARKGAP in `~/sparkgap`;
- adds a SPARKGAP icon to the menu and the desktop;
- asks whether to start SPARKGAP full screen every time the Pi boots.

Start it from the icon, or with `~/sparkgap/pi/sparkgap.sh` (add `--window` for a normal window). To get back to the desktop, pick **SHUTDOWN TERMINAL** in the menu (press it twice in the glass themes), or press `Alt+F4` on a keyboard. To update, type the same command again. To remove it, run `~/sparkgap/pi/uninstall.sh`. It also works on other Debian or Ubuntu desktops.

## Run it

The app is plain web files in `web/`, served by `serve.py` (Python, no extra packages). On the Pi or on a PC:

```
python3 serve.py 8073
```

The only thing you need is **Python 3** (no extra packages) and **Chrome or Edge**. On Windows, double-click `start-windows.cmd`. It finds Python, starts the server and opens the terminal in an app window. If Python is missing, it offers to install it with winget. Any other web server also works, except for CHATROOM mode and morsechat log-in, which need `serve.py` (see below).

If it won't connect on Windows: install Python from python.org with "Add python.exe to PATH" ticked, then run `start-windows.cmd` again. If Windows Firewall asks, allow it; the server only listens on this PC.

Then open:

- `http://127.0.0.1:8073/`: the terminal (click once to start; it goes full screen)
- `http://127.0.0.1:8073/emulator.html`: the **emulator**, which shows the terminal on a virtual Pi screen next to a virtual radio panel

Use `127.0.0.1` or `localhost`, not the Pi's network address: browsers only allow the microphone and serial port on those addresses (or on https).

### Full screen on the Pi (kiosk)

```
chromium --kiosk --autoplay-policy=no-user-gesture-required http://127.0.0.1:8073/
```

On older Pi OS releases the command is `chromium-browser`. Press `Alt+F4` to leave kiosk mode.

## Controls

| Where | Input | Does |
|---|---|---|
| Menu | Scroll wheel | Move through the menu |
| Menu | Left click | Choose an item; on a setting, start editing it (scroll to change, click again to finish) |
| Menu | Right click | Go to the console |
| Console (AUTO) | Typing | Sends what you type |
| Console | Scroll wheel, `PageUp` / `PageDown` | Scroll back through the traffic log |
| Console (AUTO) | `Backspace` / `Delete` | Remove an unsent letter / stop sending |
| Console (MANUAL) | Hold left mouse or `Space` | Morse key: short press = dit, long press = dah |
| Console | `Tab` or middle click | Switch between AUTO and MANUAL |
| Console (WEB SDR) | Left click, `N`, `Space` or `Enter` | Skip to the next station sending morse |
| Console (WEB SDR) | Middle click, `S` or `Tab` | Band scanner on / off |
| Console (WEB SDR) | Wheel / arrow keys | Tune 0.5 kHz / 0.1 kHz |
| Anywhere | Right click or `Esc` | Back to the menu |

Prosigns: type `<SK>`, `<AR>`, `<KN>`, `<BT>`.

**TEXT SIZE** in the menu sets how big the letters are. LARGE (the default) is an 80-column terminal; pick HUGE for a 7" screen.

**THEME** picks the look:

- **GREEN / AMBER / CYAN / RED**: the terminal as a dark CRT phosphor screen.
- **AERO**: the same terminal recoloured in light mode, dark blue ink on a pale sky-blue screen with green highlights.
- **GLASS BLUE / GLASS GREEN / GLASS PINK**: a separate cyberdeck interface instead of the terminal. It is bold and glossy: a white-to-colour gradient with dark text and glowing accent buttons in blue, green or pink, big type, and is built to be run with just a rotary encoder.
  - **Top bar**: the logo, where you are (link, room, people online), the RX tone and speed, a signal meter, RX/TX lights and the clock.
  - **Home screen**: the waterfall (sideways: time runs left to right, newest on the right, so morse reads like text; frequency runs up the side), the traffic log (names in tags, your lines in amber), the line you are writing or sending, and a row of big soft keys along the bottom: MESSAGE (or KEY in key mode), STOP, SEND BY, SPEED, TONE, VOLUME, the chat ROOM (or TUNE / NEXT / SCAN on the Web SDR), LOG and MENU.
  - **MENU**: every setting from the terminal menu as one big list, with each value on the right. The highlighted row shows what it does. The morse code chart is at the top.
  - **GLASS MODE** (in MENU > LOOK): LIGHT (the default) is pale glass tinted with the theme colour; DARK is deep night glass where the colour glows, easier on the eyes in a dark room.
  - **GRID BACKGROUND** (in MENU > LOOK): a grid of pale tiles in the theme colour behind the chat log. REACTIVE (the default) lights the tiles up with the sound: each column of tiles is a slice of the 200-1400 Hz band, so a keyed signal throws up a bar of tiles. CALM only drifts slowly. OFF is plain white.
  - **GLASS CRT** (in MENU > LOOK): an optional old-TV layer over the glass screen. LIGHT adds scanlines, a slow rolling bar and curved dark corners; HEAVY adds an RGB pixel mask, flicker and colour fringes on the text. It is off by default.

  **With the knob** (the browser sees it as a scroll wheel and a click):
  - **Turn** moves the highlight.
  - **Press** chooses it.
  - **Values** (speed, tone, a setting): press to start editing (the value shows ◀ ▶ and pulses), turn to change it, then press again to finish. The theme and chat room only switch when you press, so you can turn through them freely.
  - **MESSAGE** (WRITE), or a text setting like your callsign, opens a typing line: type on the keyboard plugged into the Pi, then press Enter or the knob to send (or save). Esc or right click cancels.
  - **KEY**: hold the knob down to key morse.
  - **Shutdown** asks for a second press.
  - **Right click** (or Esc) goes back: it closes the typing line, cancels an edit, or leaves the menu.
  - The bar at the bottom always says what turning and pressing will do.

  A keyboard works too: just type and press Enter to send. The arrow keys move, Tab switches type/key, Space keys in key mode, and Delete stops sending. A mouse or touch screen can tap things directly. To get the terminal back, pick a terminal theme in MENU > LOOK. Font credits are in `web/fonts/CREDITS.md`.

The console has three parts: the **waterfall** at the top (its title shows the frequency you are hearing, their speed and the signal strength), the **decoded traffic** log, and the **transmit** box at the bottom.

## The virtual band (practice, no radio needed)

With **LINK MODE = RADIO** and **RADIO SOURCE = VIRTUAL**, the app makes up its own radio band: background noise plus a robot station called **ZZ9BOT**. The bot calls CQ now and then and answers what you send. Try sending `ZZ9BOT DE MYCALL K`.

**VIRTUAL STATIONS** controls this fake traffic:

- `BOT ONLY`: just ZZ9BOT (the default)
- `BOT + QRM`: also random made-up stations calling, for realistic practice
- `OFF`: a silent band

Nothing on the virtual band goes out to a real radio.

If you open the emulator in two browser tabs, both tabs share the same virtual band, so they can send morse to each other.

## Web SDR (real radio over the internet, receive only)

No radio needed. SPARKGAP can listen through public KiwiSDR receivers that people run around the world.

1. MENU > LINK MODE > RADIO, then RADIO SOURCE > WEB SDR.
2. It loads the public receiver list (rx.linkfanel.net) and connects to one with a free slot.
3. SDR BAND jumps to the morse end of a ham band. SDR FREQ, or the wheel on the console, tunes in 0.5 kHz steps; the arrow keys tune in 0.1 kHz steps.
4. SDR RECEIVER picks a different station. If one is full or drops, it moves on to the next automatically.

The decoder, waterfall and auto-track work the same as with a real rig.

### Band scanner

**SDR SCAN** (on by default) hunts for stations that are sending morse right now, so you don't have to tune around:

- `ALL BANDS`: scans the CW part of the current band; if nobody is sending there for about 12 seconds it moves to the next band (160 m to 10 m and round again).
- `THIS BAND`: stays on the band you picked in SDR BAND.
- `OFF`: the dial stays where you put it.

It watches the receiver's waterfall, which shows the whole morse part of the band at once, and picks out signals that key on and off and are narrow like morse. Steady carriers, static crashes and wide signals are ignored. It tunes so the station lands on your TONE, stays while the station keeps sending, and once it has been quiet for 10 seconds moves on to another one. Stations it just left are skipped for 90 seconds, so it works through the band instead of bouncing between two.

The panel shows the band as one line of text: brighter characters are louder, `■` marks stations it can hear sending (`▪` = visited recently), and `▲` is where you are listening. **Left click** skips to the next station. Tuning by hand (wheel or arrows) holds that spot until it goes quiet, then scanning carries on.

Some receivers have no spare waterfall. Then the scanner steps the dial 1 kHz at a time and listens for about 3.5 seconds at each step, which is slower but works the same way.

What to expect from real signals: strong, steady stations copy almost perfectly. Weak or fading stations, and people with an uneven hand on the key, still drop or mangle some letters; human operators do too. AUTO-TRACK only locks onto signals that are keyed on and off and narrow like morse (not steady carriers or wide digital modes), then stays on that station until it has been quiet for about 4 seconds. If it is on the wrong one, tune the dial a little. RX FILTER MEDIUM suits most speeds; try NARROW for weak slow stations and WIDE for very fast code. You hear the band through your speakers. It is receive only: nothing can be transmitted in this mode.

Tips: 40 m is busy day and night, 80 m is busy at night and 20 m in daytime. Be polite to public receivers: switch RADIO SOURCE away from WEB SDR when you're done, which frees the slot. The page must be opened over http (start-windows.cmd or the Pi server), because KiwiSDRs use plain ws:// connections.

## Chatroom (live morse with people online)

**LINK MODE = CHATROOM** puts you in a public morse chatroom on the [Vail repeater](https://vailmorse.com/), which people around the world use with real morse keys. It is like being on the air, but over the internet, so no licence or radio is needed.

- What you send goes out live, beat by beat, with your own rhythm: typed text in AUTO, or your own keying in MANUAL (hold the left mouse button or `Space`).
- Everyone else's beeps play through your speakers as clean tones, and the decoder writes them in the traffic log with the sender's name in front, like `ALICE (W1AW): HELLO`. Your own lines start with your callsign (or `YOU`). The decoder uses the exact beep timings from the network rather than listening to the audio, so it copies cleanly.
- **CHAT ROOM** picks the room: `GENERAL` (the busy one), `CHANNEL 1` to `CHANNEL 6`, or `SPARKGAP`, a quiet room for your own devices (your PC and cyberdeck can talk to each other there). `SPARKGAP` is kept off the public room list.
  `PRO 1` to `PRO 3` are morsechat's rooms for logged-in users.
- **CHAT SERVER** picks where you chat. They are separate, so people on one cannot hear people on another: use the same one as the person you want to talk to.
  - `VAILMORSE.COM` (default): the current Vail site, where most people are. Beeps go out live as you key.
  - `VAIL.WOOZLE.ORG`: the original Vail repeater.
  - `MORSECHAT`: [morse.halb.it](https://morse.halb.it/). You join as an anonymous visitor with a random callsign. Here a whole message is sent once you pause for 2.5 s, and other people's messages play as a whole when they finish. Anonymous visitors may send one message every 10 s (also 10 s after joining), so SPARKGAP holds a message until it is allowed and says so in the log. `GENERAL` is channel 1; morsechat has no private rooms, so `SPARKGAP` does not work there.
- **MY CALLSIGN** is the name other people see on Vail (leave it blank to be anonymous). It also becomes your callsign when you create a morsechat account.
- **Morsechat account** (these menu items only show when CHAT SERVER is `MORSECHAT`):
  - **MORSECHAT ACCOUNT** shows who you are there: `ANONYMOUS (random callsign)` or your username and callsign.
  - To log in, set **MC USERNAME**, type your password under **MC PASSWORD**, then pick **LOG IN**. To type into an item, press Enter or click it, type, then press Enter to save or Esc to cancel.
  - **CREATE ACCOUNT** makes a new account with the username, password and MY CALLSIGN. Morsechat callsigns have to look like `GB42ABC`: your country code, 2 digits, 3 letters.
  - **LOG OUT** goes back to a random anonymous callsign.
  - Logged in, you wait only 5 s between messages, your callsign stays the same, and you can use the PRO rooms.
  - What happened shows in a bar under the menu. Ctrl+V pastes into the username and password.
  - The password stays in memory only until you log in, and is never saved. Only the login session is kept, in `.sparkgap/morsechat.json` in your user folder, so you stay logged in after a restart. This needs `serve.py` running (`start-windows.cmd` starts it on Windows).
- The log says who joins or leaves (by name if they set a callsign on Vail, otherwise "someone"), lists other busy rooms when you join, and shows typed text messages from the Vail website. The header shows how many people are in the room, including you.
- vailmorse.com drops people who stay quiet for a long time. The log says so; send anything to rejoin.

Strangers hear everything you send, so treat it like the air: send at a speed you can keep up, and a friendly `CQ CQ DE <yourname> K` is the usual way to start a chat.

How it connects: Vail only lets web pages from its own site connect to it, so `serve.py` relays the chatroom. The page talks to `serve.py` and `serve.py` talks to Vail, the way a desktop app would. The relay only ever connects to `vailmorse.com`, `vail.woozle.org` or `morse.halb.it`, and only for the SPARKGAP page. If you open SPARKGAP from a different web server, the log says to start it with `serve.py`. Other people's beeps play about 1.5 s late; this keeps their timing exact over the internet, and the delay grows a little if your connection is slow.

## Morse under the text

With **MORSE UNDER TEXT** on (MENU > LOOK, on by default, every theme) each letter in the traffic log sits over its own dots and dashes, so you can see exactly what was keyed, sent or received. Turn it OFF for plain text.

## Decoder

**Open radio (virtual band, Web SDR, a real rig): DeepCW.** With RX DECODER set to DEEPCW (the default), received audio goes to [DeepCW](https://github.com/e04/deepcw-engine), a neural-network CW decoder. It runs in the browser (ONNX Runtime Web, in a background worker), so it works offline on the Pi.

To tell stations apart, it uses pitch detection:
- It watches 300 to 1400 Hz for tones that are being **keyed** (on and off), not steady carriers or noise.
- Each keyed pitch is treated as a separate station and gets a letter.
- Every station has its own decoder that only listens to the 25 Hz around its pitch.
- The log shows who sent what, like `A 690HZ: CQ CQ DE ...` and `B 940HZ: TEST ...`, even when they send at the same time.
- A station that comes back on the same pitch within 10 minutes keeps its letter.
- The letters also mark each station's pitch on the waterfall.

Two stations on exactly the same pitch can't be split this way and show as one. If it runs slowly on an older Pi, the log says so; set RX DECODER to CLASSIC to use the lighter decoder below. The chatroom always uses the classic decoder with exact network timings.

**Classic decoder.** The classic decoder (`web/beam.js`) is the one from morsechat / morse.halb.it. It never assumes a speed: it keeps about 35 competing readings of what it has heard, each with its own guess of the dot, dash and gap lengths, and only prints a letter once the likely readings agree on it. This copes with slow, uneven straight-key sending and with changes of speed. Once in a while it changes its mind about the first letters of a message (`EEE` first read as `S`); the log then replaces them. A long pause (3 s or more) starts afresh, since the next sender may be someone else.

## Real radio

1. Set **LINK MODE = RADIO** and **RADIO SOURCE = REAL**.
2. Plug in the radio interface:
   - **Audio**: radio speaker/data out → USB sound card mic in; USB sound card out → radio mic/data in. Put an attenuator on the radio input, because mic inputs expect very small signals.
   - **PTT / CW key**: a USB serial cable or interface. **RTS** keys PTT and **DTR** keys the CW line, the same wiring a Digirig uses. Choose **SERIAL PTT/KEY** in the menu to connect it (this needs Chrome or Chromium).
3. Pick the USB sound card under **AUDIO IN** and **AUDIO OUT**.
4. Open the console and set the radio's volume until the **IN** meter above the waterfall sits in the middle. If it shows `CLIP`, turn the volume down; if it shows `LOW`, turn it up.
5. Choose **RADIO KEYING**:
   - `AUDIO+PTT`: tone into the radio, plus PTT on RTS
   - `AUDIO+VOX`: tone only, and the radio's VOX switches it to transmit
   - `KEY LINE`: DTR keys a CW rig's key jack directly, and the tone becomes a sidetone on your speakers

### Transmit lock (safety)

**RADIO TX starts LOCKED.** While it is locked, the real radio only listens: no tone is sent to it, and PTT and the key line are never keyed. Switch it to `ARMED` only when you are licensed to transmit on that frequency.

Other protections:

- The key line is released automatically if it is held for more than 10 seconds.
- PTT is dropped if it is left on while nothing is being sent.

## Files

- `web/`: the app (`app.js` screens and menu, `audio.js` tone and decoder, `link.js` radio, serial and virtual band, `websdr.js` KiwiSDR web receiver, `scan.js` band scanner, `vail.js` chatroom, `morse.js` code table and decoder front end, `beam.js` the decoder (see below), `tui.js` text-mode renderer, `aero.js` the glass cyberdeck interface, `fonts/` its font (Orbitron), `deepcw.js` and `deepcw-worker.js` the DeepCW decoder with pitch detection, `vendor/` the DeepCW model and ONNX Runtime Web (both MIT, see `web/vendor/README.md`), `emulator.*` the emulator page)
- `install.sh`: the Raspberry Pi installer; `pi/`: its launcher (`sparkgap.sh`), uninstaller and icon
- `serve.py`: the local web server, which also relays CHATROOM mode to the Vail repeaters
- `start-windows.cmd`: starts `serve.py` and opens the terminal on Windows
- `src/main.rs`, `Cargo.toml`: an **unfinished draft** of a native Pi helper for GPIO pins. It has never been built or tested and is not needed; the browser version above does everything without it.
