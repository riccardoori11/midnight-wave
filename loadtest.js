'use strict';
// Opens N websocket clients against the server and reports what they receive.
// Usage: node loadtest.js [ws://localhost:8080/ws] [connections=5000] [seconds=60]
// Run the server with MAX_PER_IP raised (all clients share 127.0.0.1) and ALLOW_CC_PARAM=1.

const url = process.argv[2] || 'ws://localhost:8080/ws';
const N = Number(process.argv[3] || 5000);
const SECONDS = Number(process.argv[4] || 60);
const OFFSETS = [840, 780, 660, 540, 480, 420, 330, 240, 180, 120, 60, 60, 60, 0, 0, -180, -300, -300, -360, -480];
const CCS = ['FR', 'IT', 'DE', 'GB', 'US', 'US', 'BR', 'IN', 'JP', 'AU', 'ES', 'NL', 'CA', 'MX', 'KR', 'PL'];

let open = 0, failed = 0, closed = 0, ticks = 0, events = 0, lagSum = 0, lagMax = 0, lastN = 0, gapMax = 0, late = 0;
const sockets = [];

function client(i) {
  const ws = new WebSocket(`${url}?cc=${CCS[i % CCS.length]}`);
  let wasOpen = false, lastTick = 0;
  ws.onopen = () => {
    wasOpen = true; open++;
    ws.send(JSON.stringify({ t: 'hello', offset: OFFSETS[i % OFFSETS.length] }));
    if (i % 10 === 0) ws.send(JSON.stringify({ t: 'hold', on: true }));
    if (i % 20 === 0) {
      const timer = setInterval(() => {
        if (ws.readyState !== 1) return clearInterval(timer);
        ws.send(JSON.stringify({ t: 'fw', x: Math.random(), y: Math.random() * 0.5, hue: Math.floor(Math.random() * 360), id: 1 + Math.floor(Math.random() * 1e8) }));
      }, 2000);
    }
  };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.t === 'tick') {
      ticks++;
      const at = Date.now(), gap = lastTick ? at - lastTick : 0;
      lastTick = at;
      if (gap > gapMax) gapMax = gap;
      if (gap > 1500) late++; // a countdown second visibly skipped
      const lag = Date.now() - m.now;
      lagSum += lag; if (lag > lagMax) lagMax = lag;
      lastN = m.n;
    } else if (m.t === 'ev') events++;
  };
  ws.onerror = () => {};
  ws.onclose = () => { if (wasOpen) { open--; closed++; } else failed++; };
  sockets.push(ws);
}

// Ramp up over ~10 seconds, like a crowd arriving before midnight.
const perBatch = Math.ceil(N / 100);
let started = 0;
const ramp = setInterval(() => {
  for (let k = 0; k < perBatch && started < N; k++) client(started++);
  if (started >= N) clearInterval(ramp);
}, 100);

const t0 = Date.now();
const report = setInterval(() => {
  const avg = ticks ? (lagSum / ticks).toFixed(1) : '-';
  console.log(`t=${Math.round((Date.now() - t0) / 1000)}s open=${open} failed=${failed} dropped=${closed} server_n=${lastN} ticks/5s=${ticks} ev/5s=${events} tick_lag_avg=${avg}ms max=${lagMax}ms longest_gap=${gapMax}ms late=${late}`);
  ticks = 0; events = 0; lagSum = 0; lagMax = 0; gapMax = 0; late = 0;
}, 5000);

setTimeout(() => {
  clearInterval(report);
  for (const ws of sockets) ws.close();
  setTimeout(() => process.exit(0), 1000);
}, SECONDS * 1000);
