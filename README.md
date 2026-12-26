# Midnight Wave

Count down to 2027 with everyone online, one time zone at a time, in the browser or in a terminal over `ssh`. One Node process serves the page, holds every websocket and runs the ssh server; web and terminal visitors share one room (counter, Button, fireworks, wall). No database, no accounts.

## Run locally

```bash
npm install
npm run dev        # web on http://localhost:8080 (?cc=FR fakes your country), ssh on port 2222
```

```bash
ssh -p 2222 localhost
```

In the terminal: `SPACE` puts your hand on the button (in the last 60 seconds), `F` launches a firework everyone sees, `ENTER` posts a line to the wall, `Q` quits.

Rehearsals:

- `/?demo=20`: the next midnight is 20 seconds away (Button, countdown, celebration)
- `/?at=2026-12-31T22:59:30Z`: pretend it is that moment (any state: mid-wave, after the end)
- `ssh -p 2222 demo@localhost`: the same 20-second rehearsal in the terminal
- `ssh -p 2222 utc+5:30@localhost`: join the wave as UTC+5:30 (ssh can't tell your time zone otherwise; `TZ` is used if your client sends it)

## Code map

| File | What it does |
| --- | --- |
| `core.js` | Shared live state: clients, counts per zone, the Button, fireworks, wall + moderation |
| `server.js` | Static files, websockets, `/stats`; starts the ssh server |
| `ssh.js` | ssh server: anonymous login, keys, one draw loop for all terminals |
| `tui.js` | Terminal rendering: cell grid, block digits, the wave, fireworks, cell-level diffs |
| `public/zones.js` | Time zones and the year, shared by browser and server |
| `public/app.js` | The web page |

## Load tests

```bash
MAX_PER_IP=100000 MAX_SSH_PER_IP=100000 ALLOW_CC_PARAM=1 PORT=8099 SSH_PORT=2299 node server.js
node loadtest.js ws://localhost:8099/ws 5000 40
node loadtest-ssh.js 127.0.0.1 2299 1000 50
```

Measured on Dec 26 on one laptop, with load generators and server sharing the machine:

- **Web only:** 5,000 connections, 0 failed, 0 dropped, every client got 1 tick/s; about 125 MB RAM and a third of one CPU core.
- **Mixed, worst case:** 3,000 web + 1,000 ssh with a non-stop firework storm (150 browsers firing every 2 s, 100 terminals every 3 s): all 4,000 connected, 0 failed, 0 dropped; about 750 MB RAM and 1.5 CPU cores; each terminal received about 6 KB/s. An idle terminal costs far less: it redraws only when the clock ticks or something moves.

ssh is capped at 1,500 sessions by default so it can never crowd out the web page.

## Deploy (one cheap VPS + Cloudflare)

1. VPS with Node 22 (2 GB RAM is plenty; 4 GB if you expect over 1,000 ssh users). Copy this folder, run `npm install --omit=dev`.
2. Move the VPS's own sshd off port 22 first (e.g. `Port 2200` in `/etc/ssh/sshd_config`), check you can still log in on 2200, then free port 22 for Midnight Wave.
3. Run it under systemd with these environment variables:
   - `PORT=8080`
   - `TRUST_PROXY=1` (read real IP and country from Cloudflare headers)
   - `ALLOWED_ORIGINS=https://yourdomain`
   - `SSH_PORT=22` and `SSH_HINT=yourdomain` (or a subdomain, see step 4)
   - `AmbientCapabilities=CAP_NET_BIND_SERVICE` in the unit file, so it can bind port 22 without root
   - `LimitNOFILE=65536` in the unit file
4. DNS on Cloudflare:
   - the web hostname proxied (orange cloud), SSL "Full". Cloudflare passes websockets through on all plans.
   - the ssh hostname **DNS only** (grey cloud): Cloudflare's proxy does not carry raw ssh on normal plans. If the apex is proxied, use a subdomain such as `term.yourdomain` and set `SSH_HINT` to it.
5. Firewall: allow 22 (Midnight Wave ssh) and 2200 (your admin ssh) from anywhere; allow 8080 only from Cloudflare IPs (or put Caddy/nginx in front on 443).
6. **Back up `ssh_host_key`.** It is generated on first start and gitignored. If it changes, every returning visitor gets a "host key changed" warning.
7. On each deploy, bump `?v=N` on the assets in `public/index.html`.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 8080 | HTTP + websocket port |
| `TRUST_PROXY` | off | `1` behind Cloudflare: use `CF-Connecting-IP` and `CF-IPCountry` |
| `ALLOW_CC_PARAM` | off | `1` lets `?cc=XX` set the country (dev and load tests only) |
| `MAX_CONN` | 20000 | Hard cap on websocket connections |
| `MAX_PER_IP` | 50 | Per-IP websocket cap; stops one script from inflating the counter |
| `ALLOWED_ORIGINS` | any | Comma-separated origins allowed to open a websocket |
| `WALL` | on | `0` turns the resolution wall off instantly if moderation goes wrong |
| `SSH_PORT` | 2222 | ssh port; `0` turns the terminal version off |
| `SSH_HINT` | none | Host people type (shown in the terminal and in the web footer) |
| `SSH_HOST_KEY` | `./ssh_host_key` | Where the ssh host key lives |
| `MAX_SSH` | 1500 | Hard cap on ssh sessions |
| `MAX_SSH_PER_IP` | 5 | Per-IP ssh cap |

Extra blocked words go in `blocklist.txt`, one per line.

## Security notes for the ssh server

- Anyone can log in with any username and no password: it is a public toy, and the username only picks a time zone.
- Only an interactive screen is offered. Command execution, sftp, port forwarding (both directions), X11 and agent forwarding are refused (tested with OpenSSH).
- Wall posts have every control character stripped before storage, so nobody can inject escape sequences into other people's terminals.
- Slow or stalled terminals are skipped, then dropped past 1 MB of backlog.

## Endpoints

- `/stats`: online now (web and ssh), countries, peak (with time). Screenshot this after the night.
- `/healthz`: liveness check.

## Not built yet

- An Open Graph preview image for link shares
