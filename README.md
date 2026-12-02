# LIVE/VIDEO

Low-latency WebRTC streaming with an AI director embedded in the media path.
Talk to it — "how's the stream looking?", "clip that", "take us to break" — and
the broadcast itself changes for every viewer. Graphics are composited
server-side, so what viewers see is exactly what gets recorded.

![the program feed taking director commands](docs/demo.gif)

## Run the demo

```bash
npm install
npm run demo
```

That's it. The script checks prerequisites (deps, ffmpeg, a browser for the
headless compositor), builds the app, and serves everything from one process:

- **studio** → http://localhost:3001/studio?room=demo
- **watch** → http://localhost:3001/?room=demo
- **program** → http://localhost:3001/program?room=demo — the compositor, visible

Press **Go live**, then open the watch page. Hold **V** (or the hold-to-talk
button) and speak:

| Say | What happens |
|---|---|
| "how's the stream looking?" | server-side stats card: real viewers, bitrate, uptime |
| "lower third" | name/title card, animated in |
| "say thank you for watching" | the words appear on the broadcast |
| "clip that" | last 30s cut from the rolling recorder, link in the log |
| "take us to break" / "we're back" | countdown scene / clear |

Every button in the Director panel does the same thing if you'd rather click.

```bash
npm run demo -- --tunnel   # plus a public trycloudflare.com URL
npm run test:e2e           # drives the whole stack with real Chromium peers
```

The GIF above was recorded by `scripts/capture-demo.mjs` against the real
stack — the numbers in it are live `getStats()` data, not mockup text.

## What you're watching

```
Creator (React studio)                         Viewer (React)
 ├─ camera+mic ── publish ──▶ mediasoup SFU ◀── subscribe ─┐
 ├─ voice (push-to-talk STT)                              │
 │      └─▶ director commands ─────────────────────────────┤
 └─ telemetry / ICE panel                                 ▼
                                             the program feed
SFU ──▶ headless Chromium "program" peer:
        subscribes to the camera over WebRTC, renders the
        broadcast layer on canvas, publishes it back as a
        new producer — a real peer, not a screen share.

SFU ──▶ PlainTransport tap ──▶ ffmpeg ──▶ 2s WebM segments
        a clip = concat of the last N segments, `-c copy`
```

The director doesn't add per-viewer UI. It mutates a shared composition that
is baked into the published video — every viewer and the recording see the
same thing. That's the difference between an overlay and a broadcast layer.

## The interesting parts

**The compositor is a WebRTC peer.** `apps/web/src/pages/Program.tsx` is a
normal `mediasoup-client` participant with two transports: it consumes the
camera, draws the broadcast layer on a canvas, and publishes
`canvas.captureStream()` back to the SFU. The SFU spawns it headlessly per
room (`services/sfu/src/program-worker.ts`), and you can open the same page
in a tab to watch it work.

**Recording taps RTP, not the browser.** `services/sfu/src/recorder.ts`
consumes each producer through a `PlainTransport` into ffmpeg with
`-c copy` — no transcode on the hot path — writing 2-second WebM segments.
Two things that bit, worth writing down:

- ffmpeg interleaves two RTP sequence spaces into one jitter buffer if you
  put audio and video m-lines in a single SDP. It then stalls on tens of
  thousands of phantom packet losses and records ~2fps. One SDP per track
  (separate jitter buffers) fixed it.
- The WebM segment muxer only cuts on a keyframe, and WebRTC encoders don't
  send them on a schedule. The recorder asks the encoder for one every 2
  seconds (`consumer.requestKeyFrame()`), which is also why clips start clean.

**Clips are cheap because the substrate is always on.** `POST /api/clip`
concats the last N segments and remuxes — it returns in well under a second,
even while the stream is running.

## Honest numbers

Everything on screen is measured, and labeled for what it is:

- **Transport stats** (studio + watch HUD) come from
  `RTCPeerConnection.getStats()`: bitrate, RTT, jitter, loss, jitter buffer,
  and the selected ICE pair (`udp/prflx ↔ host` in the Signal panel) — the
  auditable answer to "is this really WebRTC?"
- **"One-way estimate"** on the watch page is `RTT/2 + jitter buffer`. Through
  the full chain — camera → SFU → compositor → SFU → viewer — that's
  typically **120–160 ms** locally. True glass-to-glass needs a timestamp
  burned into the video; that's a stretch goal, not a claim.
- **The stats card** is the SFU counting its own packets: real viewer count,
  real inbound bitrate from `producer.getStats()`, real room uptime.

## Going public

`npm run demo -- --tunnel` prints a `trycloudflare.com` URL. The tunnel
carries HTTPS and signaling; **WebRTC media does not ride the tunnel** —
browsers dial the SFU directly over UDP/DTLS-SRTP:

- viewers on your machine / LAN → works out of the box
- internet viewers → two conditions: the SFU on a public IP (or
  port-forwarded UDP 40000–40100 via `ANNOUNCED_IP`), **and** TURN for
  cellular/corporate networks — TURN fixes the *browser's* NAT, not the
  server's, so the SFU must stay reachable either way

TURN is one `.env` away. Create credentials on a hosted TURN service
(Metered TURN has a free tier; Twilio works too), copy `.env.example` to
`.env`, and paste them into `ICE_SERVERS`. Every browser receives the servers
via signaling — the Signal panel's `turn` row confirms it landed, and a
viewer that only works via relay shows `udp/relay ↔ host` in its ICE pair.
Self-hosting coturn works too:

```bash
docker run --network host coturn/coturn:latest turnserver -n --lt-cred-mech \
  --user=live:hunter2 --realm=live.video --listening-port=3478 \
  --min-port=49160 --max-port=49200 --no-cli
```

## Repo layout

```
apps/web/          studio, watch, and program pages (React + mediasoup-client)
packages/protocol  the signaling wire format, shared by both sides
packages/renderer  the broadcast layer: canvas scene graph for overlays
services/sfu/      mediasoup router, signaling, recorder, clips, compositor supervisor
scripts/           demo.mjs (one-command run), capture-demo.mjs (hero GIF)
tests/             Playwright e2e: publish→viewer, record→clip, compositor
```

CI runs typecheck plus the full e2e suite on every push:
`.github/workflows/ci.yml`.

## Honest limitations

- Signaling is a small WS protocol, not WHIP/WHEP.
- Voice input is Chrome's Web Speech API (push-to-talk); the phrase planner
  (`apps/web/src/lib/director.ts`) is a seam for a real LLM tool-caller.
- Single-node SFU, no auth beyond room ids, recordings land on local disk.
- The headless compositor adds one encode (~50–100 ms) — that's the price of
  server-side graphics, and the trade-off is stated rather than hidden.

MIT — see LICENSE.
