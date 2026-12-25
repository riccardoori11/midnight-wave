# Midnight Wave

Count down to 2027 with everyone online, one time zone at a time. One Node process serves the page and holds every websocket. No database, no accounts.

## Run locally

```bash
npm install
npm run dev        # http://localhost:8080, ?cc=FR fakes your country
```

Rehearsal URLs:

- `/?demo=20`: the next midnight is 20 seconds away (Button, countdown, celebration)
- `/?at=2026-12-31T22:59:30Z`: pretend it is that moment (any state: mid-wave, after the end)

## Load test

```bash
MAX_PER_IP=100000 ALLOW_CC_PARAM=1 PORT=8099 node server.js
node loadtest.js ws://localhost:8099/ws 5000 40
```

Measured on Dec 26 on this laptop, with load generator and server sharing the machine: 5,000 connections, 0 failed, 0 dropped, every client received 1 tick/s, server at about 125 MB RAM and a third of one CPU core.

## Deploy (one cheap VPS + Cloudflare)

1. VPS with Node 22 (2 GB RAM is plenty). Copy this folder, run `npm install --omit=dev`.
2. Run it under systemd with these environment variables:
   - `PORT=8080`
   - `TRUST_PROXY=1` (read real IP and country from Cloudflare headers)
   - `ALLOWED_ORIGINS=https://yourdomain`
   - raise the file limit: `LimitNOFILE=65536` in the unit file
3. Domain on Cloudflare, proxied (orange cloud), SSL "Full". Cloudflare passes websockets through on all plans.
4. Firewall the VPS so only Cloudflare IPs reach port 8080 (or put Caddy/nginx in front on 443).
5. On each deploy, bump `?v=N` on `style.css` and `app.js` in `public/index.html`.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 8080 | HTTP + websocket port |
| `TRUST_PROXY` | off | `1` behind Cloudflare: use `CF-Connecting-IP` and `CF-IPCountry` |
| `ALLOW_CC_PARAM` | off | `1` lets `?cc=XX` set the country (dev and load tests only) |
| `MAX_CONN` | 20000 | Hard cap on connections |
| `MAX_PER_IP` | 50 | Per-IP cap; stops one script from inflating the counter |
| `ALLOWED_ORIGINS` | any | Comma-separated origins allowed to open a websocket |
| `WALL` | on | `0` turns the resolution wall off instantly if moderation goes wrong |

Extra blocked words go in `blocklist.txt`, one per line.

## Endpoints

- `/stats`: online now, countries, peak (with time). Screenshot this after the night.
- `/healthz`: liveness check.

## Not built yet

- The `ssh` terminal version (the Hacker News hook)
- An Open Graph preview image for link shares
