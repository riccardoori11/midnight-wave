'use strict';
// The ssh version: `ssh <host>` opens a live terminal countdown in the same room as the web page.
// Anonymous by design: any username, no password. Only an interactive shell is offered;
// exec, sftp, port forwarding, X11 and agent forwarding are all refused.

const fs = require('fs');
const path = require('path');
const { Server, utils } = require('ssh2');
const core = require('./core');
const tui = require('./tui');

const KEY_PATH = process.env.SSH_HOST_KEY || path.join(__dirname, 'ssh_host_key');
const MAX_SSH = Number(process.env.MAX_SSH || 1500); // ssh costs more than a websocket: keep the web page smooth
const MAX_SSH_PER_IP = Number(process.env.MAX_SSH_PER_IP || 5);
const SSH_HINT = process.env.SSH_HINT || ''; // the host people type, e.g. "midnightwave.example"
const FPS = 10;

const sessions = new Set();
const perIp = new Map();
let connections = 0;

function hostKey() {
  if (fs.existsSync(KEY_PATH)) return fs.readFileSync(KEY_PATH);
  // Keep this file across deploys: a new key makes every returning visitor see a scary warning.
  const k = utils.generateKeyPairSync('ed25519');
  fs.writeFileSync(KEY_PATH, k.private, { mode: 0o600 });
  console.log(`Generated ssh host key at ${KEY_PATH}`);
  return k.private;
}

// `ssh utc+5:30@host` or `ssh gmt-3@host` puts you on the wave; TZ is used if the client sends it.
function parseUser(username, tz) {
  const u = String(username || '').toLowerCase();
  if (u === 'demo') return { offset: null, demo: true };
  const m = /^(?:utc|gmt)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(u);
  if (m) {
    const o = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
    if (o >= -720 && o <= 840 && o % 15 === 0) return { offset: o, demo: false };
  }
  if (tz) {
    try {
      const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
        .formatToParts(new Date()).find(p => p.type === 'timeZoneName').value; // "GMT+05:30" or "GMT"
      const g = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
      return { offset: g ? (g[1] === '-' ? -1 : 1) * (Number(g[2]) * 60 + Number(g[3])) : 0, demo: false };
    } catch { /* unknown zone name */ }
  }
  return { offset: null, demo: false };
}

function start({ port, host }) {
  const server = new Server({ hostKeys: [hostKey()], ident: 'MidnightWave' }, (client, info) => {
    const ip = info.ip;
    if (connections >= MAX_SSH || (perIp.get(ip) || 0) >= MAX_SSH_PER_IP) { client.end(); return; }
    connections++;
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    client.on('close', () => {
      connections--;
      const left = (perIp.get(ip) || 1) - 1;
      if (left <= 0) perIp.delete(ip); else perIp.set(ip, left);
    });
    // Includes the library's keepalive timeout (about 60 s without a reply). It only asks for a
    // disconnect, which a frozen client never answers, so cut the socket or it stays in the counter.
    client.on('error', () => client._sock?.destroy());
    // Connections that never open a screen (port scanners, ssh -N) must not hold a slot.
    const idle = setTimeout(() => client.end(), 20000);
    client.on('close', () => clearTimeout(idle));

    let username = '';
    client.on('authentication', ctx => { username = ctx.username; ctx.accept(); });
    client.on('tcpip', (accept, reject) => reject());
    client.on('openssh.streamlocal', (accept, reject) => reject());
    client.on('request', (accept, reject) => reject && reject());

    client.on('ready', () => {
      let opened = false;
      client.on('session', (accept, reject) => {
        if (opened) return reject(); // one screen per connection
        opened = true;
        const session = accept();
        const term = { cols: 80, rows: 24, tz: '' };
        let s = null;
        session.on('pty', (ok, no, i) => { term.cols = i.cols || 80; term.rows = i.rows || 24; ok && ok(); });
        session.on('window-change', (ok, no, i) => {
          term.cols = i.cols; term.rows = i.rows;
          if (s) tui.resize(s, i.cols, i.rows);
          ok && ok();
        });
        session.on('env', (ok, no, i) => { if (i.key === 'TZ') term.tz = String(i.val).slice(0, 64); ok && ok(); });
        session.on('shell', ok => { clearTimeout(idle); s = open(ok(), client, ip, username, term); });
        for (const ev of ['exec', 'subsystem', 'sftp', 'x11', 'auth-agent', 'signal']) session.on(ev, (ok, no) => no && no());
      });
    });
  });
  server.on('error', e => console.error('ssh server error:', e.message));
  server.listen(port, host, () => console.log(`Midnight Wave ssh on port ${port} (try: ssh -p ${port} localhost)`));
}

function open(stream, client, ip, username, term) {
  const { offset, demo } = parseUser(username, term.tz);
  const rec = core.addClient('ssh', { ip });
  if (offset !== null) core.handle(rec, { t: 'hello', offset });
  const s = tui.createSession({ cols: term.cols, rows: term.rows, offset, demo, hint: SSH_HINT });
  Object.assign(s, { rec, stream, client, prevScr: null, closed: false, dirty: true, nextRemote: 0, lastSec: 0, lastSnap: null });
  sessions.add(s);
  stream.write('\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H'); // alternate screen, hide cursor
  stream.on('data', buf => onKeys(s, buf));
  stream.on('close', () => close(s));
  stream.on('error', () => {});
  return s;
}

function close(s) {
  if (s.closed) return;
  s.closed = true;
  sessions.delete(s);
  core.removeClient(s.rec);
}

// A stalled terminal cannot receive a goodbye: cut the connection so the counter stays honest.
function drop(s) {
  close(s);
  s.client.end();
  setTimeout(() => s.client._sock?.destroy(), 1000).unref();
}

function quit(s) {
  try {
    s.stream.write('\x1b[0m\x1b[2J\x1b[H\x1b[?25h\x1b[?1049l' + 'See you at midnight.\r\n');
    s.stream.exit(0);
    s.stream.end();
  } catch { /* already gone */ }
  close(s);
  setTimeout(() => s.client.end(), 200);
}

// Keys can arrive batched (paste, fast typing over a slow link), so every character is handled
// in order against the current mode, and escape sequences (arrows, F-keys, colours) are swallowed.
function onKeys(s, buf) {
  s.dirty = true;
  const str = buf.toString('utf8');
  for (const ch of str) {
    if (s.closed) return;
    if (s.esc === 1) { s.esc = ch === '[' || ch === 'O' ? 2 : 0; continue; }
    if (s.esc === 2) { const cp = ch.codePointAt(0); if (cp >= 0x40 && cp <= 0x7e) s.esc = 0; continue; }
    if (ch === '\x1b') { s.esc = 1; continue; }
    if (s.mode === 'input') inputKey(s, ch); else viewKey(s, ch);
  }
  // A lone Esc (nothing after it in the same read) cancels typing.
  if (s.esc === 1 && str.endsWith('\x1b')) { s.esc = 0; s.mode = 'view'; }
}

function inputKey(s, ch) {
  const cp = ch.codePointAt(0);
  if (ch === '\r' || ch === '\n') {
    const reply = core.handle(s.rec, { t: 'wall', text: s.input });
    if (reply && reply.t === 'posted') { s.input = ''; tui.setStatus(s, 'Posted to the wall.'); }
    else if (reply) tui.setStatus(s, reply.msg);
    s.mode = 'view';
  } else if (ch === '\x03') quit(s);
  else if (ch === '\x7f' || ch === '\b') s.input = [...s.input].slice(0, -1).join('');
  else if (ch === '\x15') s.input = '';
  else if (cp >= 0x20 && !(cp >= 0x7f && cp <= 0x9f) && [...s.input].length < 80) s.input += ch;
}

function viewKey(s, ch) {
  switch (ch) {
    case 'q': case 'Q': case '\x03': case '\x04':
      return quit(s);
    case ' ':
      if (s.buttonOpen) { s.holding = !s.holding; core.handle(s.rec, { t: 'hold', on: s.holding }); }
      else tui.setStatus(s, 'The button opens in the last 60 seconds of a countdown.');
      break;
    case 'f': case 'F': {
      const x = 0.08 + Math.random() * 0.84, y = 0.06 + Math.random() * 0.35, hue = Math.floor(Math.random() * 360);
      const id = 1 + Math.floor(Math.random() * 999999998);
      s.myShots.add(id);
      if (s.myShots.size > 50) s.myShots.delete(s.myShots.values().next().value);
      tui.launch(s, x, y, hue);
      core.handle(s.rec, { t: 'fw', x, y, hue, id });
      break;
    }
    case '\r': case 'i': case 'I':
      s.mode = 'input';
      break;
  }
}

// Fireworks from everyone (web and ssh) appear in every terminal, at most one every 0.4 s
// per terminal: at peak there can be 160 a second, far more than a terminal can show.
core.bus.on('ev', ev => {
  const now = Date.now();
  for (const s of sessions) {
    for (const f of ev.fw) {
      if (f.id && s.myShots.has(f.id)) continue;
      if (now < s.nextRemote) break;
      s.nextRemote = now + 600;
      tui.launch(s, f.x, f.y, f.hue);
    }
  }
});

// One loop draws every terminal. A terminal is redrawn only when something changed
// (fireworks moving, the clock's second, a new tick, a key), and only changed cells are sent.
// Drawing takes at most about a third of the event loop: under heavy load terminals animate more
// slowly instead of delaying everyone's countdown.
let nextDraw = 0;
setInterval(() => {
  const now = Date.now(), snap = core.latest();
  if (now < nextDraw) return;
  for (const s of sessions) {
    if (s.closed) continue;
    if (s.stream.writableLength > 64 * 1024) { // slow link: let it catch up; no progress for 30 s: it is gone
      s.stalledAt ||= now;
      if (now - s.stalledAt > 30000) drop(s);
      continue;
    }
    s.stalledAt = 0;
    const sec = Math.floor((now + s.shift) / 1000);
    const animating = s.rockets.length || s.sparks.length || s.queue.length;
    const layoutChanged = s.dirty || s.fullRedraw || !s.base || sec !== s.lastSec || snap !== s.lastSnap;
    if (!animating && !layoutChanged) continue;

    tui.step(s, now);
    if (!s.buttonOpen && s.holding) { s.holding = false; core.handle(s.rec, { t: 'hold', on: false }); }
    if (layoutChanged) {
      s.dirty = false; s.lastSec = sec; s.lastSnap = snap;
      s.base = tui.render(s, now, snap, core.wall);
    }
    const scr = tui.withFireworks(s, s.base);
    let out;
    if (s.fullRedraw || !s.prevScr || s.prevScr.w !== scr.w || s.prevScr.h !== scr.h) {
      out = '\x1b[0m\x1b[2J' + scr.diff(null);
      s.fullRedraw = false;
    } else {
      out = scr.diff(s.prevScr);
    }
    s.prevScr = scr;
    if (out) s.stream.write(out);
  }
  nextDraw = now + (Date.now() - now) * 3;
}, 1000 / FPS);

module.exports = { start, parseUser };
