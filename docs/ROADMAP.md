# Roadmap

## M0 · Scaffold (done)

- [x] Architecture, deploy and roadmap docs
- [x] AES-256-GCM envelope with key rotation
- [x] Pair-code state machine, broker and website service
- [x] Music queue and PCM framing
- [x] Netscape YouTube cookie validation
- [x] Lease and fencing logic
- [x] Memory and Postgres repositories
- [x] Pairing website with session status, reset and cookie upload
- [x] Bot worker skeleton, command registry and dispatch
- [x] SQL migration, Dockerfile, Render and Railway manifests
- [x] Port the zylis music engine: queue manager, VoIP player, 12 commands
- [x] Port the YouTube downloader with the shared cookie (tubepull + yt-dlp)
- [x] `vendor/wrtc-werift` Termux shim and the `@zapo-js/voip` patch
- [x] Cookie file bridge (decrypt, 0600 temp file, TTL refresh)
- [x] 88 tests passing, typecheck clean

## M1 · Pairing and session

- [ ] Implement `ZapoWhatsAppAdapter` with `zapo-js` and `no history sync`
- [ ] Forward `auth_pairing_code`, `auth_paired`, `auth_qr`, `auth_pairing_required`
- [ ] Reconnect supervisor with backoff and keepalive watchdog
- [ ] Postgres advisory lock on a dedicated connection
- [ ] Session backup after pairing and on a schedule
- [ ] Restore script for host migration
- [ ] Wipe auth state on logged out
- [ ] Postgres repository integration tests (`TEST_DATABASE_URL`)
- [ ] End-to-end pairing test with a fake transport

Acceptance: pair from the website, restart the container, still paired, second instance refuses to connect.

## M2 · Music in chat

- [ ] `tubepull` resolver with search and URL support
- [x] Shared cookie temp file (0600) with TTL refresh and cleanup
- [ ] Chat audio fallback player
- [ ] Command cooldowns and per-user queue limits
- [ ] Track metadata and duration caps
- [ ] Resolver tests with fixtures

Acceptance: `.play` sends audio in a group, `.queue`, `.skip`, `.stop` behave.

## M3 · Voice-call playback

- [ ] `VoipPort` implementation over `@zapo-js/voip`
- [ ] Join an ongoing group call, or start one
- [ ] ffmpeg to mono Float32LE 16 kHz
- [ ] `PcmFramer` feed with watermark backpressure
- [ ] Call lifecycle: state, ended, error
- [ ] Idle leave, one call at a time
- [ ] `pause`, `resume`, `volume`, `loop`, `shuffle`
- [ ] Manual VC checklist on a real group
- [ ] Termux VC smoke test with the werift shim

Acceptance: music plays in a group voice call, skip and stop are responsive, a dropped call recovers.

## M4 · Hardening

- [ ] Cookie expiry detection and owner warning
- [ ] Per-group DJ permissions
- [ ] Anti-spam cooldowns per user
- [ ] Structured audit log for admin actions
- [ ] 24-hour soak test with RSS tracking
- [ ] Max call duration and forced break
- [ ] Graceful ffmpeg/orphan cleanup on shutdown

## M5 · Public release

- [ ] License
- [ ] Public README, screenshots and demo
- [ ] Support channel and issue templates
- [ ] Versioned releases and changelog
- [ ] Deployment one-click buttons for Render and Railway
