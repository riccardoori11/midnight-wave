'use strict';
// node --test test.js : moderation, the practice schedule, and attacks that used to work.
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const core = require('./core');
const { practiceAt } = require('./public/zones.js');

test('friendly resolutions pass', () => {
  for (const t of ['Start a novel and finish it', 'I wish it brings peace', 'Push it at the gym', 'Make cocktails', 'Eat more grapes',
    'Lucky seven this year', 'Ne plus être en retard', 'Run 5k', 'Visit Nazaré', 'Read Dickens', '新年快乐']) assert.ok(core.cleanText(t), t);
});
test('rude posts and links are refused', () => {
  for (const t of ['fuck this', 'f.u.c.k this', 'f u c k this', 'FUUUUCK', 'sh1t year', 'bullshit', 'nazi', 'see evil.com', 'join discord.gg/x']) assert.equal(core.cleanText(t), null, t);
});
test('control characters never reach a terminal', () => {
  assert.equal(core.cleanText('hi\x1b[31m\x9b2Jthere'), 'hi[31m2Jthere');
});
test('reconnecting does not reset the wall limit', () => {
  const post = () => core.handle(core.addClient('web', { ip: '9.9.9.9' }), { t: 'wall', text: 'Be kinder' }).t;
  assert.deepEqual([post(), post(), post(), post()], ['posted', 'posted', 'posted', 'err']);
});
test('practice runs every 10 minutes and stops before the first midnight', () => {
  const first = Date.UTC(2026, 11, 31, 10);
  assert.equal(practiceAt(Date.UTC(2026, 11, 29, 14, 3)), Date.UTC(2026, 11, 29, 14, 10));
  assert.equal(practiceAt(first - 11 * 60000), first - 10 * 60000);
  assert.equal(practiceAt(first - 5 * 60000), null);
  assert.equal(practiceAt(first + 3600000), null);
});

test('the server survives hostile connections', async t => {
  const port = 18099;
  const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: port, SSH_PORT: 12299, HOST: '127.0.0.1', SSH_HOST_KEY: path.join(os.tmpdir(), `mw-test-key-${process.pid}`) } });
  t.after(() => { child.kill(); require('node:fs').rmSync(path.join(os.tmpdir(), `mw-test-key-${process.pid}`), { force: true }); });
  await new Promise(r => child.stdout.on('data', d => String(d).includes('ssh on port') && r()));
  const raw = target => new Promise(r => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
    let got = ''; s.on('data', d => { got += d; }); s.on('error', () => {}); s.on('close', () => r(got)); setTimeout(() => s.destroy(), 500);
  });
  assert.match(await raw('//'), /^HTTP\/1.1 400/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const closed = new Promise(r => { ws.onclose = r; });
  await new Promise(r => { ws.onopen = r; });
  for (let i = 0; i < 500; i++) ws.send('{"t":"hold","on":true}');
  await closed; // flooding gets disconnected
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});
test.after(() => setTimeout(() => process.exit(), 100));
