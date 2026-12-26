'use strict';
// Opens N ssh terminal sessions (with a pty) and reports how much screen data they receive.
// Usage: node loadtest-ssh.js [host=127.0.0.1] [port=2222] [sessions=500] [seconds=60]
// Run the server with MAX_SSH_PER_IP raised: every session comes from the same IP.

const { Client } = require('ssh2');

const host = process.argv[2] || '127.0.0.1';
const port = Number(process.argv[3] || 2222);
const N = Number(process.argv[4] || 500);
const SECONDS = Number(process.argv[5] || 60);
const USERS = ['utc+1', 'utc+0', 'utc-5', 'utc+9', 'utc+5:30', 'utc-3', 'someone'];

let open = 0, failed = 0, bytes = 0;
const conns = [];

function session(i) {
  const c = new Client();
  c.on('ready', () => c.shell({ term: 'xterm-256color', cols: 80 + (i % 3) * 20, rows: 24 + (i % 2) * 10 }, (err, st) => {
    if (err) { failed++; return; }
    open++;
    st.on('data', d => { bytes += d.length; });
    st.on('close', () => { open--; });
    // a few people press F now and then
    if (i % 10 === 0) {
      const t = setInterval(() => { if (!st.writable) return clearInterval(t); st.write('f'); }, 3000);
    }
  }));
  c.on('error', () => { failed++; });
  c.connect({ host, port, username: USERS[i % USERS.length], hostVerifier: () => true, readyTimeout: 30000 });
  conns.push(c);
}

// ssh handshakes cost real CPU on both sides, so ramp up over ~20 seconds.
let started = 0;
const ramp = setInterval(() => {
  for (let k = 0; k < Math.ceil(N / 200) && started < N; k++) session(started++);
  if (started >= N) clearInterval(ramp);
}, 100);

const t0 = Date.now();
const report = setInterval(() => {
  const perSession = open ? Math.round(bytes / 5 / open) : 0;
  console.log(`t=${Math.round((Date.now() - t0) / 1000)}s open=${open} failed=${failed} screen_data=${(bytes / 5 / 1024).toFixed(0)} KB/s (${perSession} B/s per session)`);
  bytes = 0;
}, 5000);

setTimeout(() => {
  clearInterval(report);
  for (const c of conns) c.end();
  setTimeout(() => process.exit(0), 1000);
}, SECONDS * 1000);
