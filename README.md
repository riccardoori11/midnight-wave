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

Until the first midnight (Dec 31, 10:00 UTC), everyone online shares a **practice countdown every 10 minutes**, so early visitors can use the Button together too.

Rehearsals:

- `/?demo=20`: the next midnight is 20 seconds away (Button, countdown, celebration)
- `/?at=2026-12-31T22:59:30Z`: pretend it is that moment (any state: mid-wave, after the end)
- `ssh -p 2222 demo@localhost`: the same 20-second rehearsal in the terminal
- `ssh -p 2222 utc+5:30@localhost`: join the wave as UTC+5:30 (`TZ` is used if your client sends it)

`npm test` checks moderation, the practice schedule and hostile connections.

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

Measured on Dec 26 on one laptop, with load generators and server sharing the machine. In every run 0 connections failed or dropped and no client missed a countdown second. In the firework runs, 5% of browsers fire every 2 s and 10% of terminals every 3 s, non-stop.

| Web | ssh | Server CPU (one core = 100%) | Memory | Longest gap between 1 s updates |
| --- | --- | --- | --- | --- |
| 5,000 | 0 | 22% | 142 MB | 1.06 s |
| 2,000 | 200 | 56% | 327 MB | 1.06 s |
| 3,000 | 1,000 | 76% | 803 MB | 1.18 s |
| 0 | 500, idle | 30% | not measured | not measured |

ssh costs far more than a websocket, so it is capped at 1,500 sessions, and drawing terminals is limited to about a third of the event loop: under heavy load terminals animate more slowly instead of delaying the countdown.

## Deploy (one VPS + a Cloudflare Tunnel)

The tunnel carries the web page, so no web port is open to the internet and there are no certificates to manage. ssh connects to the VPS directly. These steps have **not been run on a real VPS yet**: rehearse them before launch day.

1. **VPS:** Ubuntu or Debian with Node 22 at `/usr/bin/node`, 2 GB RAM (4 GB if you expect 1,000 ssh users). Put this repo in `/opt/midnight-wave` and run `npm install --omit=dev` there.
2. **Move your own sshd to port 2200** and confirm you can log in on 2200 **in a second window before closing the first**. On recent Ubuntu, sshd's port comes from `ssh.socket`, not only `sshd_config`.
3. **Service:** edit the domain in [`deploy/midnight-wave.service`](deploy/midnight-wave.service), copy it to `/etc/systemd/system/`, then `sudo systemctl daemon-reload` and `sudo systemctl enable --now midnight-wave`.
4. **Tunnel:** with your domain on Cloudflare, go to Networking > Tunnels > Create a tunnel, and run the install command it shows on the VPS. Then Routes > Add route > Published application, with service URL `http://localhost:8080`. ([docs](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/))
5. **Turn on countries:** enable the "Add visitor location headers" Managed Transform. Without it there are no flags and no country count. ([docs](https://developers.cloudflare.com/fundamentals/reference/http-headers/)) Check that WebSockets is on under Network.
6. **ssh name:** add an `A` record `ssh.yourdomain` pointing at the VPS, set to **DNS only**. The bare domain goes to the tunnel, which does not serve ssh.
7. **Firewall:** allow inbound 22 and 2200 only.
8. **Back up `/var/lib/midnight-wave/ssh_host_key`.** If it changes, returning visitors get a "host key changed" warning.
9. On each later deploy, bump `?v=N` in `public/index.html`.

Restarting the service disconnects everyone. Browsers reconnect by themselves, terminals do not, so do not deploy on Dec 31.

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
| `PUBLIC_URL` | none | e.g. `https://example.com`; needed for the link preview image |
| `SSH_HOST` | same as `HOST` | Address ssh listens on, so the web port can stay on 127.0.0.1 |
| `SSH_PORT` | 2222 | ssh port; `0` turns the terminal version off |
| `SSH_HINT` | none | Host people type (shown in the terminal and in the web footer) |
| `SSH_HOST_KEY` | `./ssh_host_key` | Where the ssh host key lives |
| `MAX_SSH` | 1500 | Hard cap on ssh sessions |
| `MAX_SSH_PER_IP` | 5 | Per-IP ssh cap |

Extra blocked words go in `blocklist.txt`, one per line: `word` blocks it anywhere inside a word, `=word` only as a whole word.

## Security notes for the ssh server

- Anyone can log in with any username and no password: it is a public toy, and the username only picks a time zone.
- Only an interactive screen is offered. Command execution, sftp, port forwarding (both directions), X11 and agent forwarding are refused (tested with OpenSSH).
- Wall posts have every control character stripped before storage, so nobody can inject escape sequences into other people's terminals.
- A frozen terminal is dropped after about a minute, and a connection that never opens a screen after 20 seconds, so neither inflates the counter for long.
- Websocket clients sending more than about 20 messages a second are disconnected.

## Endpoints

- `/stats`: online now (web and ssh), countries, peak (with time). Screenshot this after the night.
- `/healthz`: liveness check.
