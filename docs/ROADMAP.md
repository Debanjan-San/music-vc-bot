# Roadmap

Back to [README](../README.md) · Hosting: [DEPLOY.md](DEPLOY.md) · Design: [ARCHITECTURE.md](ARCHITECTURE.md)

## Done

### M0: Scaffold and docs

- [x] Architecture, deploy and roadmap docs
- [x] AES-256-GCM envelope with key rotation
- [x] Pair-code state machine, broker and website service
- [x] Music queue and PCM framing
- [x] Netscape YouTube cookie validation
- [x] Lease and fencing logic
- [x] Memory and Postgres repositories
- [x] SQL migration, Dockerfile, Render and Railway manifests

### M1: Pairing and session

- [x] `ZapoWhatsAppAdapter` with `zapo-js`, no history sync
- [x] Forwards `auth_pairing_code`, `auth_paired`, `auth_qr`, `auth_pairing_required`
- [x] Reconnect supervisor with backoff (lease re-acquire on stall)
- [x] Postgres lease row plus fencing tokens (single instance guard)
- [x] Session reset from the website (logout, wipe, reconnect unpaired)
- [x] Pairing works end to end from the website on a real account

### M2: Music in the group

- [x] Port the zylis music engine: queue manager, VoIP player, 12 commands
- [x] YouTube resolver and downloader (tubepull plus yt-dlp) with the shared cookie
- [x] Cookie file bridge (decrypt to a 0600 temp file, TTL refresh, clear on delete)
- [x] Interactive now playing list (pause, skip, stop, loop rows reply as commands)
- [x] Commands quote the triggering message

### M3: Voice-call playback and playlists

- [x] VoIP over `@zapo-js/voip`: join an ongoing voice chat, or start one in small groups
- [x] Any incoming group call is accepted immediately (ring the bot to make it join)
- [x] Stale call legs are left on startup; existing-call reuse instead of failing on the concurrent-call limit
- [x] ffmpeg to mono Float32LE 16 kHz, 20 ms frames, watermark backpressure
- [x] Playlist containers: per-playlist loop (`off`, `track`, `playlist`), per-playlist shuffle, non-playlist tracks interleave in the same queue
- [x] `vendor/wrtc-werift` Termux shim and the `@zapo-js/voip` lightweight-offer patch
- [x] 100 tests passing, typecheck clean

## Next

### M4: Hardening

- [ ] Cookie expiry detection and owner warning
- [ ] Per-group DJ permissions
- [ ] Anti-spam cooldowns per user
- [ ] Structured audit log for console actions (pair, reset, cookie save)
- [ ] 24-hour soak test with RSS tracking on a small instance
- [ ] Max call duration and forced break
- [ ] Graceful ffmpeg and orphan cleanup on shutdown

### M5: Public release polish

- [x] MIT LICENSE and public README
- [x] GitHub repo: Debanjan-San/music-vc-bot
- [ ] Screenshots and a short demo video
- [ ] Support channel and issue templates
- [ ] Versioned releases and changelog
