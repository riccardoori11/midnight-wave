'use strict';
// Midnight Wave: one process serves the page, holds every websocket and (optionally)
// runs the ssh terminal version. All of them share the live state in core.js.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const core = require('./core');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const SSH_PORT = Number(process.env.SSH_PORT ?? 2222);     // 0 turns the ssh version off
const SSH_HOST = process.env.SSH_HOST || HOST;             // lets the web port stay on 127.0.0.1 while ssh is public
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, ''); // e.g. https://example.com, for link previews
const TRUST_PROXY = process.env.TRUST_PROXY === '1';       // behind Cloudflare: read CF-* headers
const ALLOW_CC_PARAM = process.env.ALLOW_CC_PARAM === '1'; // dev / load test: ?cc=FR sets the country
const MAX_CONN = Number(process.env.MAX_CONN || 20000);
const MAX_PER_IP = Number(process.env.MAX_PER_IP || 50);   // shared campus/CGNAT IPs need headroom
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const PUBLIC_DIR = path.join(__dirname, 'public');
// Shown on the web page so developers find the terminal version, e.g. "ssh midnightwave.example".
const SSH_COMMAND = SSH_PORT > 0 && process.env.SSH_HINT
  ? `ssh ${SSH_PORT === 22 ? '' : `-p ${SSH_PORT} `}${process.env.SSH_HINT}` : '';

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
      let body = fs.readFileSync(full);
      if (entry.name === 'index.html') {
        // Link previews need absolute URLs; without PUBLIC_URL, drop those tags instead of serving broken ones.
        const html = body.toString('utf8');
        body = Buffer.from(PUBLIC_URL ? html.replaceAll('%PUBLIC_URL%', PUBLIC_URL) : html.replace(/^.*%PUBLIC_URL%.*\n/gm, ''));
      }
      const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16) + '"';
      files.set(url, { body, etag, type: TYPES[path.extname(entry.name)] || 'application/octet-stream' });
    }
  }
}
loadStatic(PUBLIC_DIR);
if (files.has('/index.html')) files.set('/', files.get('/index.html'));

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/stats') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(core.stats()));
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

// ---------- websockets ----------
const sockets = new Map(); // ws -> { rec, alive }
const perIp = new Map();
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });

server.on('upgrade', (req, socket, head) => {
  // Without this listener, a client that resets mid-handshake would raise an uncaught error.
  socket.on('error', () => socket.destroy());
  let u;
  try { u = new URL(req.url || '/', 'http://x'); } catch { return reject(socket, 400); } // e.g. "GET //"
  if (u.pathname !== '/ws') return socket.destroy();
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(req.headers.origin)) return reject(socket, 403);
  const ip = clientIp(req);
  if (sockets.size >= MAX_CONN || (perIp.get(ip) || 0) >= MAX_PER_IP) return reject(socket, 503);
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
  const rec = core.addClient('web', { ip, country: countryOf(req, u) });
  const entry = { rec, alive: true, budget: 40, refilled: Date.now() };
  sockets.set(ws, entry);
  perIp.set(ip, (perIp.get(ip) || 0) + 1);

  send(ws, { t: 'welcome', now: Date.now(), cc: rec.country, wall: core.wall.slice(-20), wallOn: core.WALL_ENABLED, ssh: SSH_COMMAND });

  ws.on('message', (data, isBinary) => {
    // 20 messages a second (bursts of 40) is far more than the page ever sends.
    const now = Date.now();
    entry.budget = Math.min(40, entry.budget + (now - entry.refilled) * 0.02);
    entry.refilled = now;
    if (--entry.budget < 0) return ws.terminate();
    if (isBinary) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    const reply = core.handle(rec, m);
    if (reply) send(ws, reply);
  });
  ws.on('pong', () => { entry.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => {
    sockets.delete(ws);
    core.removeClient(rec);
    const left = (perIp.get(ip) || 1) - 1;
    if (left <= 0) perIp.delete(ip); else perIp.set(ip, left);
  });
}

core.bus.on('tick', broadcast);
core.bus.on('ev', broadcast);

// Drop dead connections so the counter stays honest.
setInterval(() => {
  for (const [ws, entry] of sockets) {
    if (!entry.alive) { ws.terminate(); continue; }
    entry.alive = false;
    try { ws.ping(); } catch { /* closed */ }
  }
}, 30000);

function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const ws of sockets.keys()) {
    // Skip clients that can't keep up instead of buffering without limit.
    if (ws.readyState === 1 && ws.bufferedAmount < 256 * 1024) ws.send(s);
  }
}

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }

// Exit cleanly on stop (systemd sends SIGTERM) so profilers and logs flush.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));

server.listen(PORT, HOST, () => console.log(`Midnight Wave web on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
if (SSH_PORT > 0) require('./ssh').start({ port: SSH_PORT, host: SSH_HOST });
