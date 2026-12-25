'use strict';
// Midnight Wave: one process serves the page and holds every websocket.
// Clients report their UTC offset; the server broadcasts aggregate counts once
// a second (never one message per user), so thousands of connections stay cheap.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';       // behind Cloudflare: read CF-* headers
const ALLOW_CC_PARAM = process.env.ALLOW_CC_PARAM === '1'; // dev / load test: ?cc=FR sets the country
const MAX_CONN = Number(process.env.MAX_CONN || 20000);
const MAX_PER_IP = Number(process.env.MAX_PER_IP || 50);   // shared campus/CGNAT IPs need headroom
const WALL_ENABLED = process.env.WALL !== '0';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- static files (loaded into memory once; nothing outside public/ is reachable) ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const files = new Map();
function loadStatic(dir, prefix = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const url = prefix + '/' + entry.name;
    if (entry.isDirectory()) loadStatic(full, url);
    else {
      const body = fs.readFileSync(full);
      const etag = '"' + require('crypto').createHash('sha1').update(body).digest('base64url').slice(0, 16) + '"';
      files.set(url, { body, etag, type: TYPES[path.extname(entry.name)] || 'application/octet-stream' });
    }
  }
}
loadStatic(PUBLIC_DIR);
if (files.has('/index.html')) files.set('/', files.get('/index.html'));

// ---------- live state ----------
const clients = new Map(); // ws -> client record
const perIp = new Map();
const wall = [];           // last 50 posts
let pendingFw = [];
let pendingWall = [];
let peak = { n: 0, at: null, countries: 0 };
let wallThisSecond = 0;

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/stats') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ online: clients.size, countries: countryCount(), peak }));
  }
  if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  const f = files.get(url);
  if (!f || req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(404); return res.end('not found'); }
  // HTML always revalidates; CSS/JS are referenced as ?v=N in index.html, so bump N on each deploy.
  const headers = {
    'content-type': f.type,
    'cache-control': url === '/' || url.endsWith('.html') ? 'no-cache' : 'public, max-age=300',
    'etag': f.etag,
    'x-content-type-options': 'nosniff',
  };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : f.body);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });

server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url || '/', 'http://x');
  if (u.pathname !== '/ws') return socket.destroy();
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(req.headers.origin)) return reject(socket, 403);
  const ip = clientIp(req);
  if (clients.size >= MAX_CONN || (perIp.get(ip) || 0) >= MAX_PER_IP) return reject(socket, 503);
  wss.handleUpgrade(req, socket, head, ws => onConnection(ws, req, ip, u));
});

function reject(socket, code) {
  socket.write(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function clientIp(req) {
  if (TRUST_PROXY && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']);
  return req.socket.remoteAddress || '?';
}

function countryOf(req, u) {
  let cc = '';
  if (TRUST_PROXY) cc = String(req.headers['cf-ipcountry'] || '');
  if (!cc && ALLOW_CC_PARAM) cc = u.searchParams.get('cc') || '';
  cc = cc.toUpperCase();
  return /^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1' ? cc : '';
}

function onConnection(ws, req, ip, u) {
  const c = { ip, country: countryOf(req, u), offset: null, holding: false, alive: true, nextFw: 0, nextWall: 0 };
  clients.set(ws, c);
  perIp.set(ip, (perIp.get(ip) || 0) + 1);

  send(ws, { t: 'welcome', now: Date.now(), cc: c.country, wall: wall.slice(-20), wallOn: WALL_ENABLED });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m && typeof m === 'object') handle(ws, c, m);
  });
  ws.on('pong', () => { c.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => {
    clients.delete(ws);
    const left = (perIp.get(ip) || 1) - 1;
    if (left <= 0) perIp.delete(ip); else perIp.set(ip, left);
  });
}

function handle(ws, c, m) {
  const now = Date.now();
  switch (m.t) {
    case 'hello': {
      const o = Math.round(Number(m.offset));
      if (Number.isFinite(o) && o >= -720 && o <= 840 && o % 15 === 0) c.offset = o;
      break;
    }
    case 'hold':
      c.holding = m.on === true;
      break;
    case 'fw': {
      if (now < c.nextFw) return;
      c.nextFw = now + 350;
      const x = clamp01(m.x), y = clamp01(m.y), hue = Math.round(Number(m.hue)) % 360;
      if (x === null || y === null || !Number.isFinite(hue)) return;
      // id lets the sender skip its own echo (it already drew the firework locally).
      const id = Number.isInteger(m.id) && m.id > 0 && m.id < 1e9 ? m.id : 0;
      if (pendingFw.length < 40) pendingFw.push({ x: round3(x), y: round3(y), hue: Math.abs(hue), cc: c.country, id });
      break;
    }
    case 'wall': {
      if (!WALL_ENABLED) return;
      if (now < c.nextWall) return send(ws, { t: 'err', msg: 'One post every 20 seconds.' });
      const text = cleanText(m.text);
      if (!text) return send(ws, { t: 'err', msg: 'Keep it short, friendly and link-free.' });
      if (wallThisSecond >= 5) return send(ws, { t: 'err', msg: 'The wall is busy, try again in a moment.' });
      c.nextWall = now + 20000;
      wallThisSecond++;
      const post = { text, cc: c.country, at: now };
      wall.push(post);
      if (wall.length > 50) wall.shift();
      pendingWall.push(post);
      send(ws, { t: 'posted' });
      break;
    }
  }
}

// ---------- moderation: deliberately strict; extend blocklist.txt (one word per line) ----------
const BLOCK = new Set(['fuck', 'shit', 'cunt', 'nigg', 'fag', 'retard', 'nazi', 'hitler', 'porn', 'rape', 'kys', 'whore', 'slut', 'bitch', 'dick', 'pussy', 'cock', 'onlyfans', 'putain', 'salope', 'connard', 'encule', 'cazzo', 'stronzo', 'puttana', 'vaffanculo']);
try {
  for (const w of fs.readFileSync(path.join(__dirname, 'blocklist.txt'), 'utf8').split('\n')) if (w.trim()) BLOCK.add(w.trim().toLowerCase());
} catch { /* optional */ }
const LINKISH = /(https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|gg|xyz|ru|ly|me|co|app|dev|tk|sh)\b|@\w|discord\.gg|t\.me)/i;

function cleanText(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
  if (text.length < 2 || text.length > 80 || LINKISH.test(text)) return null;
  const flat = text.toLowerCase()
    .replace(/[0@4]/g, m => ({ '0': 'o', '@': 'a', '4': 'a' })[m]).replace(/1/g, 'i').replace(/3/g, 'e').replace(/[5$]/g, 's')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  for (const w of BLOCK) if (flat.includes(w)) return null;
  return text;
}

// ---------- broadcast loops ----------
function countryCount() {
  const s = new Set();
  for (const c of clients.values()) if (c.country) s.add(c.country);
  return s.size;
}

setInterval(() => {
  const zones = {};
  const countries = new Map();
  let holding = 0;
  for (const c of clients.values()) {
    if (c.offset !== null) zones[c.offset] = (zones[c.offset] || 0) + 1;
    if (c.country) countries.set(c.country, (countries.get(c.country) || 0) + 1);
    if (c.holding) holding++;
  }
  const n = clients.size;
  if (n > peak.n) peak = { n, at: new Date().toISOString(), countries: countries.size };
  const top = [...countries].sort((a, b) => b[1] - a[1]).slice(0, 8);
  broadcast({ t: 'tick', now: Date.now(), n, h: holding, z: zones, cc: countries.size, top });
  wallThisSecond = 0;
}, 1000);

setInterval(() => {
  if (!pendingFw.length && !pendingWall.length) return;
  broadcast({ t: 'ev', fw: pendingFw, wall: pendingWall });
  pendingFw = [];
  pendingWall = [];
}, 250);

// Drop dead connections so the counter stays honest.
setInterval(() => {
  for (const [ws, c] of clients) {
    if (!c.alive) { ws.terminate(); continue; }
    c.alive = false;
    try { ws.ping(); } catch { /* closed */ }
  }
}, 30000);

function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const ws of clients.keys()) {
    // Skip clients that can't keep up instead of buffering without limit.
    if (ws.readyState === 1 && ws.bufferedAmount < 256 * 1024) ws.send(s);
  }
}

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function clamp01(v) { v = Number(v); return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null; }
function round3(v) { return Math.round(v * 1000) / 1000; }

server.listen(PORT, HOST, () => console.log(`Midnight Wave on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
