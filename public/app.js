'use strict';
(() => {
  // ---------- time zones, in the order midnight reaches them ----------
  const { YEAR, practiceAt } = window.MW; // public/zones.js, shared with the server
  const NEW_YEAR_UTC = Date.UTC(YEAR, 0, 1);
  const ZONES = window.MW.ZONES.map(([offset, places]) => ({ offset, places }));

  const myOffset = -new Date().getTimezoneOffset();
  if (!ZONES.some(z => z.offset === myOffset)) {
    ZONES.push({ offset: myOffset, places: 'Your time zone' });
    ZONES.sort((a, b) => b.offset - a.offset);
  }
  const midnightOf = o => NEW_YEAR_UTC - o * 60000;
  const myMidnight = midnightOf(myOffset);
  const END = midnightOf(-720);

  // ---------- clock: server-corrected, with ?demo=SECONDS or ?at=ISO for rehearsals ----------
  const params = new URLSearchParams(location.search);
  const skewSamples = [];
  let skew = 0;
  let shift = 0;
  const now = () => Date.now() + skew + shift;
  const nextIndexAt = t => ZONES.findIndex(z => midnightOf(z.offset) > t);
  if (params.has('demo')) {
    const secs = Math.max(3, Number(params.get('demo')) || 30);
    const i = nextIndexAt(Date.now());
    shift = midnightOf(ZONES[i === -1 ? 0 : i].offset) - secs * 1000 - Date.now();
  } else if (params.has('at') && Number.isFinite(Date.parse(params.get('at')))) {
    shift = Date.parse(params.get('at')) - Date.now();
  }
  function sampleSkew(serverNow) {
    // serverNow - clientNow underestimates by the one-way latency, so the max of recent samples is closest.
    skewSamples.push(serverNow - Date.now());
    if (skewSamples.length > 10) skewSamples.shift();
    skew = Math.max(...skewSamples);
  }

  // ---------- helpers ----------
  const $ = id => document.getElementById(id);
  const fmtN = n => n.toLocaleString('en-US');
  const pad = n => String(n).padStart(2, '0');
  const flag = cc => cc && /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : '';
  const offLabel = o => `${o < 0 ? '−' : '+'}${Math.floor(Math.abs(o) / 60)}${Math.abs(o) % 60 ? ':' + pad(Math.abs(o) % 60) : ''}`;
  function fmtDur(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    if (d > 0) return `${d}d ${pad(h)}:${pad(m)}:${pad(sec)}`;
    if (h > 0) return `${pad(h)}:${pad(m)}:${pad(sec)}`;
    return `${pad(m)}:${pad(sec)}`;
  }
  function utcTime(t) { const d = new Date(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`; }

  // ---------- live data ----------
  const live = { connected: false, n: 0, h: 0, z: {}, cc: 0, top: [], peakN: 0, peakCC: 0, myCC: '' };

  // ---------- the wave ----------
  const zonesEl = $('zones');
  const zoneEls = ZONES.map(z => {
    const el = document.createElement('div');
    el.className = 'zone' + (z.offset === myOffset ? ' mine' : '');
    el.title = `UTC${offLabel(z.offset)} · ${z.places}`;
    el.innerHTML = '<div class="count"></div><div class="bar"></div><div class="off"></div>';
    el.querySelector('.off').textContent = offLabel(z.offset);
    el.addEventListener('pointerenter', () => showTip(z));
    el.addEventListener('click', () => showTip(z));
    zonesEl.appendChild(el);
    return el;
  });
  const tip = document.createElement('div');
  tip.className = 'zone-tip';
  zonesEl.parentElement.after(tip);
  function showTip(z) {
    const t = midnightOf(z.offset), c = live.z[z.offset] || 0;
    tip.textContent = `UTC${offLabel(z.offset)} · ${z.places} · midnight at ${utcTime(t)}` +
      (t > now() ? `, in ${fmtDur(t - now())}` : ', already 2027') + (c ? ` · ${fmtN(c)} online` : '');
  }

  // On narrow screens the wave scrolls sideways: keep the next midnight in view when it changes.
  let scrolledFor = null;
  function scrollToZone(i) {
    if (i === scrolledFor || i < 0) return;
    scrolledFor = i;
    const sc = zonesEl.parentElement, a = zoneEls[i].getBoundingClientRect(), b = sc.getBoundingClientRect();
    sc.scrollLeft += a.left - b.left - sc.clientWidth / 2 + a.width / 2;
  }

  function renderZones(nextIdx) {
    // Before the first midnight, show the visitor's own zone instead of the far-left edge.
    scrollToZone(nextIdx === 0 ? ZONES.findIndex(z => z.offset === myOffset) : nextIdx);
    const max = Math.max(1, ...ZONES.map(z => live.z[z.offset] || 0));
    ZONES.forEach((z, i) => {
      const el = zoneEls[i], c = live.z[z.offset] || 0;
      el.classList.toggle('done', midnightOf(z.offset) <= now());
      el.classList.toggle('next', i === nextIdx);
      el.querySelector('.count').textContent = c ? fmtN(c) : '';
      el.querySelector('.bar').style.height = `${3 + 150 * Math.sqrt(c / max)}px`;
    });
  }

  // ---------- hero + button ----------
  const els = {
    status: $('status'), live: $('live'), label: $('nextLabel'), places: $('nextPlaces'), clock: $('clock'),
    sub: $('nextSub'), yours: $('yours'), bz: $('buttonZone'), btn: $('bigButton'), holding: $('holding'),
    top: $('topCountries'),
  };
  let lastNextIdx = null;
  let lastPractice = null;
  let lastSecond = -1;
  let holding = false;
  let buttonUntil = 0;

  function renderStatus() {
    if (!live.connected) { els.live.classList.remove('on'); els.status.textContent = 'reconnecting…'; return; }
    els.live.classList.add('on');
    els.status.innerHTML = `<b>${fmtN(live.n)}</b> online now` + (live.cc ? ` · <b>${fmtN(live.cc)}</b> ${live.cc === 1 ? 'country' : 'countries'}` : '') +
      (live.s ? ` · <b>${fmtN(live.s)}</b> in a terminal` : '');
    els.top.textContent = live.top.length ? 'Most here right now: ' + live.top.map(([cc, n]) => `${flag(cc)} ${cc} ${fmtN(n)}`).join(' · ') : '';
  }

  function renderHero() {
    const t = now();
    const idx = nextIndexAt(t);

    // a time zone just crossed midnight while we watched
    if (lastNextIdx !== null && idx !== lastNextIdx) {
      const passed = ZONES[lastNextIdx === -1 ? ZONES.length - 1 : lastNextIdx];
      if (passed && t - midnightOf(passed.offset) < 15000) celebrate(passed);
    }
    lastNextIdx = idx;

    const practice = practiceAt(t);
    if (lastPractice !== null && practice !== lastPractice && t >= lastPractice && t - lastPractice < 15000) celebrate(null);
    lastPractice = practice;

    const sec = Math.floor(t / 1000);
    if (sec === lastSecond) return;
    lastSecond = sec;

    if (idx === -1) {
      els.label.textContent = 'That is a wrap';
      els.places.textContent = `${YEAR} has reached every time zone`;
      els.clock.textContent = String(YEAR);
      els.clock.classList.remove('final');
      els.sub.textContent = live.peakN > 1 ? `You counted down with up to ${fmtN(live.peakN)} people.` : '';
      els.yours.textContent = '';
      setButton(false);
      renderZones(-1);
      return;
    }

    const z = ZONES[idx];
    const practicing = practice !== null && practice - t <= 60000;
    const target = practicing ? practice : midnightOf(z.offset);
    const left = target - t;
    els.label.textContent = practicing ? 'Practice countdown' : idx === 0 ? 'First midnight of ' + YEAR : `Next midnight · UTC${offLabel(z.offset)}`;
    els.places.textContent = practicing ? 'Everyone here, all together' : z.places;
    if (left <= 10500) {
      els.clock.textContent = String(Math.max(1, Math.ceil(left / 1000)));
      els.clock.classList.add('final');
    } else {
      els.clock.textContent = fmtDur(left);
      els.clock.classList.remove('final');
    }
    const there = live.z[z.offset] || 0;
    els.sub.textContent = practicing ? 'Hold the button until zero.'
      : practice !== null ? `Practice countdown with everyone here in ${fmtDur(practice - t)}`
      : there >= 3 ? `${fmtN(there)} people online there right now` : '';

    if (myMidnight > t) {
      els.yours.innerHTML = z.offset === myOffset
        ? '<b>This is your midnight.</b>'
        : `Your midnight (UTC${offLabel(myOffset)}) is in <b>${fmtDur(myMidnight - t)}</b>. Stay for the others on the way.`;
    } else {
      els.yours.innerHTML = `You are already in <b>${YEAR}</b>. Help the next time zone count down.`;
    }

    // The Button: last 60 seconds before each midnight (or practice), plus a few seconds after.
    if (left <= 60000) buttonUntil = target + 8000;
    setButton(t < buttonUntil);
    renderZones(idx);
  }

  function setButton(show) {
    els.bz.hidden = !show;
    if (!show && holding) setHold(false);
    if (show) els.holding.textContent = live.h ? `${fmtN(live.h)} ${live.h === 1 ? 'hand' : 'hands'} on the button` : 'Be the first hand on the button';
  }

  function setHold(on) {
    if (on === holding) return;
    holding = on;
    els.btn.classList.toggle('down', on);
    send({ t: 'hold', on });
  }
  els.btn.addEventListener('pointerdown', e => { e.preventDefault(); els.btn.setPointerCapture?.(e.pointerId); setHold(true); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) els.btn.addEventListener(ev, () => setHold(false));
  els.btn.addEventListener('contextmenu', e => e.preventDefault());
  els.btn.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); setHold(true); } });
  els.btn.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') setHold(false); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) setHold(false); });

  // ---------- celebration ----------
  const celebrateEl = $('celebrate');
  let celebrateTimer = 0;
  function celebrate(zone) { // null = a practice countdown
    const mine = zone && zone.offset === myOffset;
    $('celebrateTitle').textContent = zone ? `Happy ${YEAR}` : 'Yay!';
    $('celebratePlace').textContent = mine ? `That is you. Welcome to ${YEAR}.` : zone ? zone.places
      : `Good practice${live.h > 1 ? `, ${fmtN(live.h)} hands` : ''}. The real ones start on Dec 31.`;
    celebrateEl.hidden = true;
    void celebrateEl.offsetWidth; // restart the CSS animation
    celebrateEl.hidden = false;
    document.body.classList.add('celebrating'); // clears the clock from behind the message
    clearTimeout(celebrateTimer);
    celebrateTimer = setTimeout(() => { celebrateEl.hidden = true; document.body.classList.remove('celebrating'); }, zone ? 8000 : 5000);
    const shots = mine ? 60 : zone ? 28 : 14;
    for (let i = 0; i < shots; i++) {
      setTimeout(() => launch(0.1 + Math.random() * 0.8, 0.15 + Math.random() * 0.35, Math.floor(Math.random() * 360), ''), i * 140 + Math.random() * 200);
    }
  }

  // ---------- fireworks ----------
  const canvas = $('sky');
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0, H = 0;
  function resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  addEventListener('resize', resize);
  resize();

  const rockets = [], sparks = [], tags = [];
  function launch(x, y, hue, cc) {
    if (rockets.length > 60) return;
    rockets.push({ x: x * W, y: H + 10, ty: Math.max(40, y * H), v: 9 + Math.random() * 3, hue, cc });
  }
  function explode(r) {
    let n = reduced ? 24 : 70;
    if (sparks.length > 2500) n = Math.floor(n / 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.2 + Math.random() * 3.6;
      sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, decay: 0.011 + Math.random() * 0.012, hue: r.hue + Math.random() * 40 - 20 });
    }
    if (r.cc) tags.push({ x: r.x, y: r.y - 6, text: flag(r.cc) || r.cc, life: 1 });
  }

  let lastFrame = performance.now();
  function frame(tNow) {
    const k = Math.min(3, (tNow - lastFrame) / 16.67);
    lastFrame = tNow;

    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';

    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.y -= r.v * k;
      ctx.fillStyle = `hsl(${r.hue},100%,75%)`;
      ctx.fillRect(r.x - 1, r.y, 2, 6);
      if (r.y <= r.ty) { explode(r); rockets.splice(i, 1); }
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.vy += 0.045 * k; s.vx *= Math.pow(0.985, k); s.vy *= Math.pow(0.985, k);
      s.x += s.vx * k; s.y += s.vy * k; s.life -= s.decay * k;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      ctx.fillStyle = `hsla(${s.hue},100%,65%,${s.life})`;
      ctx.fillRect(s.x, s.y, 2.2, 2.2);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = '16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let i = tags.length - 1; i >= 0; i--) {
      const g = tags[i];
      g.life -= 0.012 * k;
      if (g.life <= 0) { tags.splice(i, 1); continue; }
      ctx.globalAlpha = g.life;
      ctx.fillStyle = '#fff';
      ctx.fillText(g.text, g.x, g.y);
      ctx.globalAlpha = 1;
    }

    renderHero();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Tap the sky (anything that is not a control or a panel) to launch a firework everyone sees.
  const myShots = new Set();
  document.addEventListener('pointerdown', e => {
    if (e.target.closest('button, input, a, form, .panel, .wave')) return;
    const x = e.clientX / W, y = e.clientY / H, hue = Math.floor(Math.random() * 360);
    const id = Math.floor(Math.random() * 1e9);
    myShots.add(id);
    if (myShots.size > 50) myShots.delete(myShots.values().next().value);
    launch(x, y, hue, live.myCC);
    send({ t: 'fw', x, y, hue, id });
  });

  // ---------- resolution wall ----------
  const wallList = $('wallList'), wallMsg = $('wallMsg'), wallInput = $('wallInput');
  function addPost(p, atTop = true) {
    const li = document.createElement('li');
    li.textContent = p.text;
    if (p.cc) { const s = document.createElement('span'); s.className = 'cc'; s.textContent = flag(p.cc) || p.cc; li.appendChild(s); }
    if (atTop) wallList.prepend(li); else wallList.appendChild(li);
    while (wallList.children.length > 40) wallList.lastChild.remove();
  }
  $('wallForm').addEventListener('submit', e => {
    e.preventDefault();
    const text = wallInput.value.trim();
    if (!text) return;
    if (!live.connected) { wallMsg.textContent = 'Reconnecting, try again in a second.'; return; }
    send({ t: 'wall', text });
  });

  // ---------- share, remind, souvenir ----------
  const shareText = `Count down to ${YEAR} with the whole world, one time zone at a time.`;
  $('shareBtn').addEventListener('click', async () => {
    const url = location.origin;
    if (navigator.share) { try { await navigator.share({ title: 'Midnight Wave', text: shareText, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(`${shareText} ${url}`); flash($('shareBtn'), 'Link copied'); } catch { prompt('Copy this link', url); }
  });

  $('remindBtn').addEventListener('click', () => {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Midnight Wave//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
      `UID:midnight-wave-${YEAR}@${location.host}`, `DTSTAMP:${stamp}`,
      `DTSTART:${YEAR - 1}1231T235000`, `DTEND:${YEAR}0101T001500`,
      'SUMMARY:Midnight Wave: count down with the world',
      `DESCRIPTION:Open ${location.origin} and hold the button with everyone at midnight.`,
      `URL:${location.origin}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Midnight Wave: the countdown is live', 'TRIGGER:-PT5M', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR', '',
    ].join('\r\n');
    download(new Blob([ics], { type: 'text/calendar' }), 'midnight-wave.ics');
    flash($('remindBtn'), 'Added: open the file');
  });

  $('cardBtn').addEventListener('click', async () => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 630;
    const g = c.getContext('2d');
    const bg = g.createRadialGradient(600, 760, 50, 600, 500, 900);
    bg.addColorStop(0, '#1b1f4a'); bg.addColorStop(0.5, '#0a0c22'); bg.addColorStop(1, '#05060f');
    g.fillStyle = bg; g.fillRect(0, 0, 1200, 630);
    for (let i = 0; i < 160; i++) {
      g.fillStyle = `rgba(255,255,255,${Math.random() * 0.6})`;
      g.fillRect(Math.random() * 1200, Math.random() * 630, 2, 2);
    }
    g.strokeStyle = '#ffd166'; g.lineWidth = 6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(80, 470);
    for (let x = 80; x <= 1120; x += 10) g.lineTo(x, 470 - Math.sin((x - 80) / 1040 * Math.PI * 4) * 26);
    g.stroke();
    const n = Math.max(live.peakN, live.n, 1), countries = Math.max(live.peakCC, live.cc);
    const done = myMidnight <= now();
    g.fillStyle = '#ffd166'; g.font = '700 34px system-ui, sans-serif'; g.fillText('MIDNIGHT WAVE', 80, 110);
    g.fillStyle = '#f4f1ea'; g.font = '800 74px system-ui, sans-serif';
    g.fillText(done ? `I counted down to ${YEAR}` : `I'm counting down to ${YEAR}`, 80, 250);
    g.font = '500 44px system-ui, sans-serif';
    g.fillText(countries > 1 ? `with ${fmtN(n)} people from ${fmtN(countries)} countries` : `with ${fmtN(n)} people around the world`, 80, 330);
    g.fillStyle = '#9a9cb5'; g.font = '500 30px system-ui, sans-serif'; g.fillText(location.host, 80, 560);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    const file = new File([blob], `midnight-wave-${YEAR}.png`, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], text: `${shareText} ${location.origin}` }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    download(blob, file.name);
  });

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function flash(btn, text) {
    const old = btn.textContent;
    btn.textContent = text;
    setTimeout(() => { btn.textContent = old; }, 2000);
  }

  // ---------- connection ----------
  let ws = null, retry = 0;
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function connect() {
    const cc = params.get('cc');
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${cc ? '?cc=' + encodeURIComponent(cc) : ''}`);
    ws.onopen = () => {
      retry = 0;
      live.connected = true;
      send({ t: 'hello', offset: myOffset });
      if (holding) send({ t: 'hold', on: true });
    };
    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      onMessage(m);
    };
    ws.onclose = () => {
      live.connected = false;
      renderStatus();
      // Spread reconnects out so a restart at peak does not turn into a stampede.
      const delay = Math.min(30000, 1000 * 2 ** retry) * (0.5 + Math.random());
      retry = Math.min(retry + 1, 5);
      setTimeout(connect, delay);
    };
  }

  function onMessage(m) {
    switch (m.t) {
      case 'welcome':
        sampleSkew(m.now);
        live.myCC = m.cc || '';
        wallList.textContent = '';
        for (const p of m.wall || []) addPost(p);
        $('wallPanel').hidden = m.wallOn === false;
        if (m.ssh) $('sshLine').textContent = `In a terminal? ${m.ssh} · `;
        break;
      case 'tick':
        sampleSkew(m.now);
        Object.assign(live, { n: m.n, h: m.h, z: m.z || {}, cc: m.cc, top: m.top || [], s: m.s || 0 });
        live.peakN = Math.max(live.peakN, m.n);
        live.peakCC = Math.max(live.peakCC, m.cc);
        renderStatus();
        lastSecond = -1; // redraw counts now
        break;
      case 'ev':
        for (const f of m.fw || []) {
          if (f.id && myShots.has(f.id)) continue;
          launch(f.x, f.y, f.hue, f.cc);
        }
        for (const p of m.wall || []) addPost(p);
        break;
      case 'posted':
        wallInput.value = '';
        wallMsg.textContent = 'Posted.';
        setTimeout(() => { wallMsg.textContent = ''; }, 2500);
        break;
      case 'err':
        wallMsg.textContent = m.msg;
        break;
    }
  }

  connect();
})();
