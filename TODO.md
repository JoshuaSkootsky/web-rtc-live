# TODO

## Do before demoing on a foreign network

- [ ] **TURN for internet viewers** — the one gap in the "shareable" story
  - Wiring is done and verified: `ICE_SERVERS` (env or `.env`) → signaling →
    every browser; the Signal panel's `turn` row confirms it landed. Tested
    locally with coturn in Docker — browsers reach the server and gather
    candidates from it.
  - What's left:
    - [ ] Sign up for hosted TURN (Metered has a free tier; Twilio works too),
      paste credentials into `.env` — see README "Going public".
    - [ ] On demo day, put the SFU on a public IP (VPS, or port-forward UDP
      40000–40100 with `ANNOUNCED_IP`). TURN fixes the *browser's* NAT, not
      the server's — the SFU must stay reachable.
    - [ ] Verify with a phone on cellular: the Signal panel should read
      `udp/relay ↔ host` — that's the demo beat that proves the setup.

## Next

- [ ] 90-second recorded pitch, produced by the clip feature, linked as the
  "watch first" video at the top of the README.
- [ ] LLM tool-calling adapter behind `planPhrase` in
  `apps/web/src/lib/director.ts` — the command surface (`stats`,
  `lower_third`, `caption`, `countdown`, `clip`) is the seam; the scripted
  director stays as the no-keys fallback so the demo can't die.
- [ ] Glass-to-glass measurement: burn a timestamp into the program feed,
  decode it at the viewer, and report a real end-to-end number.
- [ ] Deploy story for the production checkbox: Dockerfile + a k8s manifest
  with the hostNetwork/NLB rationale written out.
