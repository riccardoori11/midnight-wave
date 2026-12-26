'use strict';
// Shared live state for every kind of visitor (browser websocket or ssh terminal).
// Front ends register a client record, pass its messages to handle(), and listen
// on `bus` for the once-a-second 'tick' and the 4-per-second 'ev' batches.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const WALL_ENABLED = process.env.WALL !== '0';
const bus = new EventEmitter();
bus.setMaxListeners(0);

const clients = new Set();
const wall = []; // last 50 posts, oldest first
let pendingFw = [];
let pendingWall = [];
let wallThisSecond = 0;
const wallByIp = new Map(); // ip -> times of recent posts
let peak = { n: 0, at: null, countries: 0 };
let latest = { t: 'tick', now: Date.now(), n: 0, h: 0, z: {}, cc: 0, top: [], s: 0 };

function addClient(kind, { ip, country = '' }) {
  const rec = { kind, ip, country, offset: null, holding: false, nextFw: 0, nextWall: 0 };
  clients.add(rec);
  return rec;
}

function removeClient(rec) { clients.delete(rec); }

// Returns a reply for the sender (or nothing).
function handle(c, m) {
  const now = Date.now();
  switch (m.t) {
    case 'hello': {
      const o = Math.round(Number(m.offset));
      if (Number.isFinite(o) && o >= -720 && o <= 840 && o % 15 === 0) c.offset = o;
      return;
    }
    case 'hold':
      c.holding = m.on === true;
      return;
    case 'fw': {
      if (now < c.nextFw) return;
      c.nextFw = now + 350;
      const x = clamp01(m.x), y = clamp01(m.y), hue = Math.round(Number(m.hue)) % 360;
      if (x === null || y === null || !Number.isFinite(hue)) return;
      // id lets the sender skip its own echo (it already drew the firework locally).
      const id = Number.isInteger(m.id) && m.id > 0 && m.id < 1e9 ? m.id : 0;
      if (pendingFw.length < 40) pendingFw.push({ x: round3(x), y: round3(y), hue: Math.abs(hue), cc: c.country, id });
      return;
    }
    case 'wall': {
      if (!WALL_ENABLED) return { t: 'err', msg: 'The wall is closed right now.' };
      // Per connection, plus 3 per IP so reconnecting does not reset the limit (shared IPs keep some room).
      const fromIp = (wallByIp.get(c.ip) || []).filter(at => now - at < 20000);
      if (now < c.nextWall || fromIp.length >= 3) return { t: 'err', msg: 'One post every 20 seconds.' };
      const text = cleanText(m.text);
      if (!text) return { t: 'err', msg: 'Keep it short, friendly and link-free.' };
      if (wallThisSecond >= 5) return { t: 'err', msg: 'The wall is busy, try again in a moment.' };
      c.nextWall = now + 20000;
      wallByIp.set(c.ip, [...fromIp, now]);
      wallThisSecond++;
      const post = { text, cc: c.country, at: now };
      wall.push(post);
      if (wall.length > 50) wall.shift();
      pendingWall.push(post);
      return { t: 'posted' };
    }
  }
}

// ---------- moderation ----------
// STEMS are refused anywhere inside one word, WORDS only as a whole word. Words are never glued
// together: "finish it" and "push it" are fine, and so are "cocktail", "grape" and "en retard".
// Extend with blocklist.txt: one stem per line, or "=word" for a whole word.
const STEMS = ['fuck', 'shit', 'cunt', 'nigger', 'nigga', 'faggot', 'hitler', 'porn', 'whore', 'slut', 'bitch', 'onlyfans', 'salope', 'connard', 'encule', 'cazzo', 'stronz', 'puttan', 'vaffancul'];
const WORDS = new Set(['fag', 'fags', 'retarded', 'nazi', 'nazis', 'rape', 'raped', 'rapes', 'rapist', 'kys', 'dick', 'dicks', 'pussy', 'pussies', 'cock', 'cocks', 'putain']);
try {
  for (const line of fs.readFileSync(path.join(__dirname, 'blocklist.txt'), 'utf8').split('\n')) {
    const w = line.trim().toLowerCase();
    if (w.startsWith('=')) WORDS.add(w.slice(1)); else if (w) STEMS.push(w);
  }
} catch { /* optional */ }
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', '@': 'a', $: 's' };
function isRude(text) {
  const words = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[01345@$]/g, ch => LEET[ch]).split(/[^a-z]+/).filter(Boolean);
  // "f.u.c.k" and "f u c k": join runs of single letters back into a word.
  let run = '';
  for (const w of [...words, '']) {
    if (w.length === 1) { run += w; continue; }
    if (run.length > 2) words.push(run);
    run = '';
  }
  return words.some(w => [w, w.replace(/(.)\1{2,}/g, '$1')].some(v => WORDS.has(v) || STEMS.some(stem => v.includes(stem))));
}
const LINKISH = /(https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|gg|xyz|ru|ly|me|co|app|dev|tk|sh)\b|@\w|discord\.gg|t\.me)/i;

// Also the terminal-safety gate: every control character (ESC, C1 CSI, bidi overrides) is removed,
// so a post can never inject escape sequences into an ssh viewer's terminal.
function cleanText(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
  if (text.length < 2 || text.length > 80 || LINKISH.test(text)) return null;
  if (isRude(text)) return null;
  return text;
}

// ---------- loops ----------
setInterval(() => {
  const zones = {};
  const countries = new Map();
  let holding = 0, ssh = 0;
  for (const c of clients) {
    if (c.offset !== null) zones[c.offset] = (zones[c.offset] || 0) + 1;
    if (c.country) countries.set(c.country, (countries.get(c.country) || 0) + 1);
    if (c.holding) holding++;
    if (c.kind === 'ssh') ssh++;
  }
  const n = clients.size;
  if (n > peak.n) peak = { n, at: new Date().toISOString(), countries: countries.size };
  const top = [...countries].sort((a, b) => b[1] - a[1]).slice(0, 8);
  latest = { t: 'tick', now: Date.now(), n, h: holding, z: zones, cc: countries.size, top, s: ssh };
  wallThisSecond = 0;
  for (const [ip, at] of wallByIp) if (Date.now() - at.at(-1) > 20000) wallByIp.delete(ip);
  bus.emit('tick', latest);
}, 1000);

setInterval(() => {
  if (!pendingFw.length && !pendingWall.length) return;
  const ev = { t: 'ev', fw: pendingFw, wall: pendingWall };
  pendingFw = [];
  pendingWall = [];
  bus.emit('ev', ev);
}, 250);

function stats() {
  let ssh = 0;
  for (const c of clients) if (c.kind === 'ssh') ssh++;
  return { online: clients.size, web: clients.size - ssh, ssh, countries: latest.cc, peak };
}

function clamp01(v) { v = Number(v); return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null; }
function round3(v) { return Math.round(v * 1000) / 1000; }

module.exports = { bus, addClient, removeClient, handle, cleanText, stats, wall, WALL_ENABLED, latest: () => latest };
