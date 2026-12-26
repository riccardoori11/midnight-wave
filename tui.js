'use strict';
// Terminal rendering for the ssh version. Pure functions over a session object:
// step() advances time and fireworks; render() returns a Screen whose diff() is the ANSI to send.

const { YEAR, ZONES: RAW, practiceAt } = require('./public/zones.js');

const NEW_YEAR_UTC = Date.UTC(YEAR, 0, 1);
const ZONES = RAW.map(([offset, places]) => ({ offset, places }));
const midnightOf = o => NEW_YEAR_UTC - o * 60000;
const nextIndexAt = t => ZONES.findIndex(z => midnightOf(z.offset) > t);

// 256-colour SGR codes (truecolor is not universal: macOS Terminal.app lacks it)
const C = {
  gold: '1;38;5;221', amber: '38;5;214', blue: '38;5;75', blueB: '1;38;5;75', dim: '38;5;245',
  ink: '38;5;255', bold: '1;38;5;255', green: '38;5;78', bar: '38;5;60', hold: '7;1;38;5;221',
};
const HUES = [196, 202, 208, 214, 220, 226, 190, 154, 118, 82, 46, 48, 50, 51, 45, 39, 33, 63, 99, 135, 171, 207, 201, 198];
const hueColor = h => `1;38;5;${HUES[Math.floor((((h % 360) + 360) % 360) / 360 * HUES.length)]}`;
const PART = ['', '▁', '▂', '▃', '▄', '▅', '▆', '▇'];

// ---------- text width (wide East Asian / emoji = 2 cells, combining marks = 0) ----------
function isZeroWidth(cp) { return (cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x1f3fb && cp <= 0x1f3ff); }
function isWide(cp) {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f1e6 && cp <= 0x1f1ff) || (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd);
}
function width(text) {
  let w = 0;
  for (const ch of text) { const cp = ch.codePointAt(0); if (!isZeroWidth(cp)) w += isWide(cp) ? 2 : 1; }
  return w;
}
function fit(text, n) {
  if (width(text) <= n) return text;
  let out = '';
  for (const ch of text) { if (width(out + ch) > n - 1) break; out += ch; }
  return out + '…';
}

class Screen {
  constructor(w, h) {
    this.w = w; this.h = h;
    this.ch = Array.from({ length: h }, () => new Array(w).fill(' '));
    this.co = Array.from({ length: h }, () => new Array(w).fill(''));
  }
  put(x, y, text, color = '') {
    if (y < 0 || y >= this.h) return;
    let cx = x;
    for (const chr of text) {
      const cp = chr.codePointAt(0);
      if (isZeroWidth(cp)) continue;
      const cw = isWide(cp) ? 2 : 1;
      if (cx + cw > this.w) break;
      if (cx >= 0) {
        this.ch[y][cx] = chr; this.co[y][cx] = color;
        if (cw === 2) { this.ch[y][cx + 1] = ''; this.co[y][cx + 1] = color; }
      }
      cx += cw;
    }
  }
  center(y, text, color) { this.put(Math.max(0, Math.floor((this.w - width(text)) / 2)), y, fit(text, this.w), color); }
  empty(x, y) { return y >= 0 && y < this.h && x >= 0 && x < this.w && this.ch[y][x] === ' '; }
  // ANSI that turns `prev` (same size) into this screen, touching only the changed span of each row.
  // With prev = null it draws everything (after the caller clears the screen).
  diff(prev) {
    let out = '';
    for (let y = 0; y < this.h; y++) {
      // Never write the bottom-right cell: some terminals scroll the whole screen when it is filled.
      const end = y === this.h - 1 ? this.w - 1 : this.w;
      const ch = this.ch[y], co = this.co[y];
      let a = -1, b = -1;
      if (prev) {
        const pch = prev.ch[y], pco = prev.co[y];
        for (let x = 0; x < end; x++) if (ch[x] !== pch[x] || co[x] !== pco[x]) { if (a < 0) a = x; b = x; }
      } else {
        for (let x = 0; x < end; x++) if (ch[x] !== ' ') { if (a < 0) a = x; b = x; }
      }
      if (a < 0) continue;
      while (a > 0 && ch[a] === '') a--; // never start on the right half of a wide character
      let s = `\x1b[${y + 1};${a + 1}H\x1b[0m`, cur = '';
      for (let x = a; x <= b; x++) {
        const c = ch[x];
        if (c === '') continue;
        if (co[x] !== cur) { s += '\x1b[0m' + (co[x] ? `\x1b[${co[x]}m` : ''); cur = co[x]; }
        s += c;
      }
      out += s + '\x1b[0m';
    }
    return out;
  }
}

// ---------- block font, 5 rows ----------
const GLYPHS = {
  0: [' ### ', '#   #', '#   #', '#   #', ' ### '], 1: ['  #  ', ' ##  ', '  #  ', '  #  ', ' ### '],
  2: [' ### ', '#   #', '  ## ', ' #   ', '#####'], 3: ['#### ', '    #', ' ### ', '    #', '#### '],
  4: ['#   #', '#   #', '#####', '    #', '    #'], 5: ['#####', '#    ', '#### ', '    #', '#### '],
  6: [' ### ', '#    ', '#### ', '#   #', ' ### '], 7: ['#####', '    #', '   # ', '  #  ', '  #  '],
  8: [' ### ', '#   #', ' ### ', '#   #', ' ### '], 9: [' ### ', '#   #', ' ####', '    #', ' ### '],
  ':': ['   ', ' # ', '   ', ' # ', '   '], d: ['    #', '    #', ' ####', '#   #', ' ####'], ' ': ['  ', '  ', '  ', '  ', '  '],
  H: ['#   #', '#   #', '#####', '#   #', '#   #'], A: [' ### ', '#   #', '#####', '#   #', '#   #'],
  P: ['#### ', '#   #', '#### ', '#    ', '#    '], Y: ['#   #', ' # # ', '  #  ', '  #  ', '  #  '],
};
for (const k in GLYPHS) GLYPHS[k] = GLYPHS[k].map(row => row.replace(/#/g, '█'));
const bigCache = new Map();
function bigText(str) {
  let rows = bigCache.get(str);
  if (rows) return rows;
  rows = ['', '', '', '', ''];
  [...str].forEach((ch, i) => {
    const g = GLYPHS[ch];
    if (!g) return;
    for (let r = 0; r < 5; r++) rows[r] += (i ? ' ' : '') + g[r];
  });
  if (bigCache.size > 2000) bigCache.clear();
  bigCache.set(str, rows);
  return rows;
}

// ---------- formatting ----------
const pad = n => String(n).padStart(2, '0');
const fmtN = n => String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const offLabel = o => `${o < 0 ? '−' : '+'}${Math.floor(Math.abs(o) / 60)}${Math.abs(o) % 60 ? ':' + pad(Math.abs(o) % 60) : ''}`;
function fmtDur(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  if (d > 0) return `${d}d ${pad(h)}:${pad(m)}:${pad(sec)}`;
  if (h > 0) return `${pad(h)}:${pad(m)}:${pad(sec)}`;
  return `${pad(m)}:${pad(sec)}`;
}

// ---------- session ----------
function createSession({ cols = 80, rows = 24, offset = null, demo = false, hint = '' }) {
  const s = {
    cols, rows, offset, hint, shift: 0, mode: 'view', input: '', status: '', statusUntil: 0,
    holding: false, buttonOpen: false, buttonUntil: 0, celebrateUntil: 0, celebratePlace: '', celebrateBig: '',
    lastNextIdx: null, lastPractice: null, rockets: [], sparks: [], queue: [], myShots: new Set(), fullRedraw: true, esc: 0,
  };
  if (demo) {
    const i = nextIndexAt(Date.now());
    s.shift = midnightOf(ZONES[i === -1 ? 0 : i].offset) - 20000 - Date.now();
  }
  return s;
}

function resize(s, cols, rows) { s.cols = cols; s.rows = rows; s.fullRedraw = true; }
function setStatus(s, msg) { s.status = msg; s.statusUntil = Date.now() + 4000; }

function launch(s, x, y, hue) {
  if (s.rockets.length >= 8) return;
  s.rockets.push({ x: x * (s.cols - 1), y: s.rows - 1, ty: Math.max(1, y * s.rows), v: 1.1 + Math.random() * 0.6, hue });
}

function salute(s, realNow, shots) {
  for (let i = 0; i < shots; i++) s.queue.push({ at: realNow + i * 300, x: 0.08 + Math.random() * 0.84, y: 0.05 + Math.random() * 0.3, hue: Math.floor(Math.random() * 360) });
}

function step(s, realNow) {
  const t = realNow + s.shift;
  const idx = nextIndexAt(t);

  // a time zone just crossed midnight while this session watched
  if (s.lastNextIdx !== null && s.lastNextIdx !== -1 && idx !== s.lastNextIdx) {
    const passed = ZONES[s.lastNextIdx];
    if (t - midnightOf(passed.offset) < 15000) {
      s.celebrateUntil = t + 8000;
      s.celebratePlace = passed.offset === s.offset ? `That is you. Welcome to ${YEAR}.` : passed.places;
      s.celebrateBig = `HAPPY ${YEAR}`;
      salute(s, realNow, 12);
    }
  }
  s.lastNextIdx = idx;

  const practice = practiceAt(t);
  if (s.lastPractice !== null && practice !== s.lastPractice && t >= s.lastPractice && t - s.lastPractice < 15000) {
    s.celebrateUntil = t + 6000;
    s.celebrateBig = 'YAY';
    s.celebratePlace = 'Good practice. The real ones start on Dec 31.';
    salute(s, realNow, 6);
  }
  s.lastPractice = practice;

  // The Button: last 60 seconds before each midnight (or practice), plus 8 seconds after.
  const target = practice !== null && practice - t <= 60000 ? practice : idx !== -1 ? midnightOf(ZONES[idx].offset) : null;
  if (target !== null && target - t <= 60000) s.buttonUntil = target + 8000;
  s.buttonOpen = t < s.buttonUntil;

  while (s.queue.length && s.queue[0].at <= realNow) { const q = s.queue.shift(); launch(s, q.x, q.y, q.hue); }

  for (let i = s.rockets.length - 1; i >= 0; i--) {
    const r = s.rockets[i];
    r.y -= r.v;
    if (r.y <= r.ty) {
      s.rockets.splice(i, 1);
      if (s.sparks.length > 150) continue; // the sky is full enough
      const n = s.sparks.length > 80 ? 6 : 12;
      for (let k = 0; k < n; k++) {
        const a = Math.random() * Math.PI * 2, sp = 0.4 + Math.random() * 0.8;
        // cells are about twice as tall as wide, so stretch the burst sideways
        s.sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * sp * 2, vy: Math.sin(a) * sp, life: 1, decay: 0.06 + Math.random() * 0.05, hue: r.hue + Math.random() * 40 - 20 });
      }
    }
  }
  for (let i = s.sparks.length - 1; i >= 0; i--) {
    const p = s.sparks[i];
    p.vy += 0.07; p.vx *= 0.93; p.vy *= 0.93;
    p.x += p.vx; p.y += p.vy; p.life -= p.decay;
    if (p.life <= 0) s.sparks.splice(i, 1);
  }
}

function render(s, realNow, snap, wall) {
  const W = Math.max(20, Math.min(s.cols, 300)), H = Math.max(8, Math.min(s.rows, 120));
  const scr = new Screen(W, H);
  const t = realNow + s.shift;
  const idx = nextIndexAt(t);

  // header
  scr.put(1, 0, 'MIDNIGHT WAVE', C.gold);
  let online = `${fmtN(snap.n)} online` + (snap.cc ? ` · ${fmtN(snap.cc)} ${snap.cc === 1 ? 'country' : 'countries'}` : '') + (snap.s ? ` · ${fmtN(snap.s)} in terminals` : '');
  if (width(online) > W - 20) online = `${fmtN(snap.n)} online`;
  const ox = W - width(online) - 1;
  if (ox > 16) { scr.put(ox - 2, 0, '●', C.green); scr.put(ox, 0, online, C.ink); }

  // countdown
  const practice = practiceAt(t);
  const practicing = practice !== null && practice - t <= 60000;
  let label, places, clock, final = false;
  if (idx === -1) {
    label = 'THAT IS A WRAP'; places = `${YEAR} has reached every time zone`; clock = String(YEAR);
  } else {
    const z = ZONES[idx], left = (practicing ? practice : midnightOf(z.offset)) - t;
    label = practicing ? 'PRACTICE COUNTDOWN' : idx === 0 ? `FIRST MIDNIGHT OF ${YEAR}` : `NEXT MIDNIGHT · UTC${offLabel(z.offset)}`;
    places = practicing ? 'Everyone here, all together' : z.places;
    if (left <= 10500) { clock = String(Math.max(1, Math.ceil(left / 1000))); final = true; } else clock = fmtDur(left);
  }
  const celebrating = t < s.celebrateUntil;
  const shown = celebrating ? s.celebrateBig : clock;
  const hot = celebrating || final;
  let y;
  if (H >= 16) {
    scr.center(2, label, C.dim);
    scr.center(3, celebrating ? s.celebratePlace : places, C.bold);
    const big = bigText(shown);
    if (width(big[0]) <= W - 2) { for (let r = 0; r < 5; r++) scr.center(4 + r, big[r], hot ? C.gold : C.ink); y = 10; }
    else { scr.center(5, shown, hot ? C.gold : C.bold); y = 7; }
  } else {
    scr.center(1, label, C.dim);
    scr.center(2, celebrating ? s.celebratePlace : places, C.bold);
    scr.center(3, shown, hot ? C.gold : C.bold);
    y = 4;
  }

  // who is there, your own midnight, the button
  if (idx !== -1) {
    const there = snap.z[ZONES[idx].offset] || 0;
    if (practice !== null) { if (!practicing) scr.center(y, `Practice countdown with everyone here in ${fmtDur(practice - t)}`, C.dim); }
    else if (there >= 3) scr.center(y, `${fmtN(there)} people online there right now`, C.dim);
  }
  if (s.offset === null) {
    scr.center(y + 1, `Join the wave with your UTC offset: ssh utc+1@${s.hint || 'this-host'}`, C.dim);
  } else if (midnightOf(s.offset) > t) {
    scr.center(y + 1, `Your midnight (UTC${offLabel(s.offset)}) is in ${fmtDur(midnightOf(s.offset) - t)}`, C.ink);
  } else {
    scr.center(y + 1, `You are already in ${YEAR}. Help the next time zone count down.`, C.ink);
  }
  if (s.buttonOpen) {
    const hands = `${fmtN(snap.h)} ${snap.h === 1 ? 'hand' : 'hands'} on the button`;
    if (s.holding) scr.center(y + 2, ` YOUR HAND IS ON THE BUTTON · ${hands} `, C.hold);
    else scr.center(y + 2, `Press SPACE to put your hand on the button · ${hands}`, C.gold);
  }

  // the wave: one column per time zone, gold once it has reached the new year
  let next = y + 3;
  const footerRow = H - 1;
  if (footerRow - next >= 8) {
    const top = next + 1, bottom = top + 4, labels = bottom + 1;
    scr.center(next, `THE WAVE · each column is a time zone · gold = already ${YEAR}`, C.dim);
    const Z = ZONES.length;
    const mine = ZONES.findIndex(z => z.offset === s.offset);
    const count = Math.min(Z, Math.floor((W - 2) / 2));
    const focus = idx === -1 ? Z - 1 : idx === 0 && mine >= 0 ? mine : idx;
    const first = Math.max(0, Math.min(Z - count, focus - Math.floor(count / 2)));
    const x0 = Math.floor((W - count * 2) / 2);
    const max = Math.max(1, ...ZONES.map(z => snap.z[z.offset] || 0));
    let nextX = -99;
    for (let k = 0; k < count; k++) {
      const i = first + k, z = ZONES[i], x = x0 + k * 2, c = snap.z[z.offset] || 0;
      const color = midnightOf(z.offset) <= t ? C.gold : i === idx ? C.blueB : C.bar;
      const e = c ? Math.max(1, Math.round(Math.sqrt(c / max) * 40)) : 1;
      const full = Math.floor(e / 8), rem = e % 8;
      for (let r = 0; r < full; r++) scr.put(x, bottom - r, '█', color);
      if (rem) scr.put(x, bottom - full, PART[rem], color);
      if (i === idx) { scr.put(x, labels, `^${offLabel(z.offset)}`, C.blue); nextX = x; }
    }
    if (mine >= first && mine < first + count) {
      const mx = x0 + (mine - first) * 2;
      if (Math.abs(mx - nextX) > 6) scr.put(mx, labels, '^you', C.amber);
    }
    next = labels + 1;
  }

  // the wall, newest first
  const statusOn = s.status && realNow < s.statusUntil;
  const lastWallRow = footerRow - (statusOn ? 2 : 1);
  if (lastWallRow - next >= 1) {
    scr.put(2, next, `${YEAR} IN ONE LINE`, C.dim);
    let row = next + 1;
    for (let i = wall.length - 1; i >= 0 && row <= lastWallRow; i--, row++) {
      const p = wall[i];
      const tag = p.cc ? `  ${p.cc}` : '';
      scr.put(2, row, fit(`“${p.text}”`, W - 4 - tag.length), C.ink);
      if (tag) scr.put(2 + Math.min(width(`“${p.text}”`), W - 4 - tag.length), row, tag, C.dim);
    }
  }
  if (statusOn) scr.center(footerRow - 1, s.status, C.amber);

  // footer
  if (s.mode === 'input') {
    const prompt = 'Your 2027 in one line: ';
    const help = '   Enter post · Esc cancel';
    scr.put(1, footerRow, prompt, C.gold);
    scr.put(1 + prompt.length, footerRow, fit(s.input, W - prompt.length - 4) + '█', C.bold);
    const used = 2 + prompt.length + width(s.input);
    if (used + help.length < W) scr.put(W - help.length - 1, footerRow, help, C.dim);
  } else {
    const keys = [['SPACE', 'button'], ['F', 'firework'], ['ENTER', 'post a line'], ['Q', 'quit']];
    let x = 1;
    for (const [k, what] of keys) {
      if (x + k.length + what.length + 4 > W) break;
      scr.put(x, footerRow, k, C.bold); x += k.length + 1;
      scr.put(x, footerRow, what, C.dim); x += what.length + 3;
    }
  }

  return scr;
}

// Fireworks on a copy of the layout, only into empty cells so text stays readable.
// Cheap enough to run every animation frame; the layout itself is re-rendered only when it changes.
function withFireworks(s, base) {
  if (!s.rockets.length && !s.sparks.length) return base;
  const scr = Object.create(Screen.prototype);
  scr.w = base.w; scr.h = base.h;
  scr.ch = base.ch.map(r => r.slice());
  scr.co = base.co.map(r => r.slice());
  for (const r of s.rockets) {
    const cx = Math.round(r.x), cy = Math.round(r.y);
    if (scr.empty(cx, cy)) { scr.ch[cy][cx] = '|'; scr.co[cy][cx] = hueColor(r.hue); }
  }
  for (const p of s.sparks) {
    const cx = Math.round(p.x), cy = Math.round(p.y);
    if (scr.empty(cx, cy)) { scr.ch[cy][cx] = p.life > 0.66 ? '*' : p.life > 0.33 ? '+' : '.'; scr.co[cy][cx] = hueColor(p.hue); }
  }
  return scr;
}

module.exports = { createSession, resize, setStatus, launch, step, render, withFireworks, width, ZONES };
