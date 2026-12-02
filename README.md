# LIVE/VIDEO

Low-latency WebRTC live streaming with an AI director embedded in the media
path. You talk; the broadcast changes for every viewer — stats cards, lower
thirds, captions, break countdowns — and the stream records itself so "clip
that" produces a shareable link.

![studio](docs/studio.png)

![program feed with director graphics](docs/program.png)

## Quick start

```bash
npm install
npm run dev            # SFU on :3001, web on :5180
```

- Studio → http://localhost:5180/studio
- Watch  → http://localhost:5180/?room=demo

Go live in the studio, open the watch page in a second window. Both show
**measured** WebRTC stats (`getStats()`: bitrate, RTT, jitter, loss, ICE path).

### Public link (tunnel)

```bash
scripts/demo.sh        # builds the app, serves it from the SFU, prints a trycloudflare.com URL
```

The tunnel carries HTTPS and signaling. **WebRTC media does not go through
the tunnel** — browsers dial the SFU directly over UDP/DTLS-SRTP. That means:

- Same machine / LAN → works out of the box (`ANNOUNCED_IP` is set to your LAN IP).
- Internet viewers → the SFU must be reachable (public IP + UDP 40000-40100),
  or you provide TURN via `ICE_SERVERS` env (see below).

## The pieces

```
Creator (React studio)                      Viewer (React)
 ├─ camera+mic ── publish ──▶ mediasoup SFU ◀── subscribe ──┐
 ├─ voice (push-to-talk STT)                                │
 │      └─▶ director commands ──▶ program feed ─────────────┤
 └─ telemetry / ICE panel                                   │
                                                            │
SFU ──▶ headless Chromium "program" peer:                   │
        subscribes to camera, renders the broadcast layer   │
        on canvas, publishes the composited feed ───────────┘
SFU ──▶ PlainTransport tap ──▶ ffmpeg ──▶ 2s WebM segments
        "clip that" = concat last N segments, no transcode
```

- **One program feed.** The director doesn't add per-viewer UI. It mutates a
  shared composition that is baked into the published video — every viewer
  and the recording see the same thing.
- **The compositor is a real peer.** The program page is a normal
  `mediasoup-client` participant (recv camera, send canvas). The same module
  runs in a headless worker spawned by the SFU and in a visible tab.
- **Clips are free.** Recording taps producers via PlainTransports into
  ffmpeg (`-c copy`, no transcode) writing 2-second WebM segments. A clip is
  a concat of the last N segments — sub-second to produce.

## Voice commands (push-to-talk, hold `V`)

| Say | Effect |
|---|---|
| "how's the stream looking?" | server-side stats card (viewers, bitrate, uptime) |
| "lower third" | name/title card |
| "clip that" | cut + upload last 30s, link in the log |
| "take us to break" / "we're back" | break countdown / clear |
| "say thank you for watching" | caption on stream |

The scripted director is the dependable path (no keys, ~0 latency). Phrases
are matched in `apps/web/src/lib/director.ts`; an LLM tool-calling adapter
can sit in front of the same command surface.

## Measured, not vibes

- **Transport stats** come from `RTCPeerConnection.getStats()` — bitrate,
  RTT, jitter, loss, jitter buffer, selected ICE pair (`udp/srflx ↔ host`).
- **"One-way estimate"** on the watch page is `RTT/2 + jitter buffer`.
  It is labeled as an estimate; true glass-to-glass needs a timestamp
  encoded into the video, which is a stretch goal, not a claim.
- **Agent timing** is measured command-finalized → rendered frame, not
  "voice to graphic".

## Tests

```bash
npm run test:e2e       # publish → SFU → viewer, record → clip, program compositor
```

Playwright drives real Chromium peers (fake camera) through the full stack.

## Honest limitations

- Signaling is a small WS protocol, not WHIP/WHEP.
- Voice input is Chrome's Web Speech API (push-to-talk), not streaming STT.
- The tunnel demo needs direct UDP reachability or TURN for internet viewers.
- Single-node SFU; no auth beyond room ids; recordings are local WebM.
