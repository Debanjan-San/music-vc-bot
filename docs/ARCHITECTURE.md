# Architecture · music-vc-bot

Single-account WhatsApp music bot that plays in group voice calls, with a pair-code website and cloud session storage. Built for a low-end always-on container on Render or Railway.

Status: **implemented and tested**. The zapo WhatsApp adapter, YouTube resolver, VoIP player, pairing website, and Postgres repositories are all live code (100 tests passing). Remaining work is hardening only, see the roadmap.

Back to [README](../README.md) · Hosting: [DEPLOY.md](DEPLOY.md) · Roadmap: [ROADMAP.md](ROADMAP.md)

---

## 1. Goals and non-goals

### Goals

- One WhatsApp account, one bot worker, many groups and users.
- Music playback inside WhatsApp group voice calls, with a chat-audio fallback.
- Pair-code linking driven by a small website (enter number, receive code, watch it refresh).
- Cloud session storage in Postgres, with encrypted credential backups.
- One shared YouTube cookie managed from the website, encrypted at rest.
- Deployable on Render and Railway, comfortably inside 512 MB to 1 GB RAM.
- History sync disabled to keep memory and disk flat.

### Non-goals

- Multiple bot accounts or multi-tenancy.
- Scaling the WhatsApp connection horizontally. It is a singleton by design.
- Syncing message history, contact lists or media libraries.
- A full admin dashboard. The website only covers pairing, the YouTube cookie and status.
- Downloading and storing a music library. Tracks are streamed or cached briefly.

---

## 2. Constraints and the decisions they force

| Constraint | Consequence |
| --- | --- |
| Serverless functions cannot hold a WhatsApp WebSocket | The bot runs as an always-on container. Render free instances that sleep are not suitable; use an always-on plan or Railway. |
| 512 MB to 1 GB RAM | One active voice call, one ffmpeg decoder, bounded queues, no history sync, small Postgres pool. |
| WebRTC and ffmpeg need real processes | Docker image with `ffmpeg`, not an edge/serverless runtime. |
| One WhatsApp account | A worker lease plus a Postgres advisory lock guarantee a single connection. |
| WhatsApp rate limits pairing and media requests | Pair-code cooldown and exponential backoff, YouTube request limits. |
| Sessions are credentials | Encrypt backups, never log them, never expose them through the website. |

---

## 3. Topology

```
                    +---------------------------+
   owner browser -->|  website (Node http)      |
                    |  pairing / cookie /status |
                    +------------+--------------+
                                 |
                                 v
                    +---------------------------+
                    |        PostgreSQL          |
                    | settings, pairing rows,    |
                    | session backup, lease      |
                    +------------+--------------+
                                 ^
                                 |
                    +------------+--------------+
                    |     bot worker (single)    |
   WhatsApp  <----->|  zapo-js + @zapo-js/voip   |
   voice call <---->|  music player (ffmpeg)     |
                    +------------+--------------+
                                 |
                                 v
                         YouTube (tubepull)
```

The website never talks to WhatsApp. It writes rows, the worker reads them and writes the pair code back. This keeps the web tier stateless and safe to restart.

### Deployment modes

`APP_MODE` selects what a process runs:

| Mode | Runs | Use |
| --- | --- | --- |
| `all` | website + bot worker | One small instance, recommended for this bot |
| `bot` | bot worker only | Split deployment |
| `web` | website only | Separate web tier or local UI work |

All modes share Postgres. `all` is the default because a single 512 MB instance is enough and avoids paying for two services.

---

## 4. Process model

### Bot worker

- Acquires the singleton lease (Postgres advisory lock held on a dedicated connection, plus the `worker_lease` row for visibility and fencing).
- Opens the zapo WhatsApp connection with the Postgres-backed store.
- Runs the pairing broker loop every 2 seconds.
- Renews the lease every tick. If the lease is lost, it stops touching the session and exits.
- Dispatches command messages to the command registry.
- Owns the music sessions (one queue per chat) and the single active voice call.
- Supervises reconnects with exponential backoff and a keepalive watchdog.

### Website

- Stateless HTTP server (`node:http`, no framework).
- Renders the pairing console, the YouTube cookie page and the status page.
- Talks only to Postgres through the repository ports.
- Admin protected by a token, stored as an HMAC cookie. No session credentials are ever sent to the browser.

---

## 5. Data model

Defined in `migrations/0001_init.sql`:

| Table | Purpose |
| --- | --- |
| `pairing_sessions` | Pairing lifecycle: phone, status (`queued`, `code`, `linked`, `expired`, `error`), code and expiry, attempts, next request time, last error. A partial unique index allows one active row. |
| `settings` | Key/value store: sealed YouTube cookie, cookie metadata, bot status JSON, bot number. |
| `session_backups` | AES-256-GCM sealed credential snapshots, newest three kept. |
| `worker_lease` | Visible lease row with holder, fencing token and expiry. |

The live zapo auth/signal state lives in its own Postgres tables (`@zapo-js/store-postgres`) with a per-bot prefix. Message, thread and contact stores stay in memory because history sync is disabled.

### Encrypted envelope

`src/core/crypto/envelope.ts`:

```
magic "MVB1" | keyIdLen (1) | keyId | iv (12) | tag (16) | ciphertext
```

- AES-256-GCM, 32-byte keys.
- AAD binds the ciphertext to its use: `whatsapp-session-backup` or `youtube-cookie`.
- The key id is stored in clear for rotation. Old keys stay in the ring until every envelope is re-sealed.
- Decryption failures are generic (`envelope authentication failed`) so they do not leak details.

---

## 6. Pairing flow

1. Owner opens `/` and enters the bot number.
2. `POST /api/pairing/start` validates the number and creates a `queued` row.
3. The bot worker's pairing broker picks up the row on its next tick.
4. It calls `waClient.auth.requestPairingCode(number)`.
5. On success it writes status `code`, the 8-character code and its expiry. On failure it writes `error`, the reason and a backoff timestamp (5, 10, 20, ... up to 60 minutes).
6. The website polls `/api/pairing/current` every 3 seconds and shows the code, a countdown and the cooldown.
7. WhatsApp may emit `auth_pairing_code` again. The broker updates the row, so the website shows the new code automatically.
8. The owner enters the code on the bot's phone: WhatsApp, Linked devices, Link a device, Link with phone number instead.
9. `auth_paired` marks the row `linked`. The same worker keeps running with the now-authenticated session.
10. If the code expires, the broker requests another one once the cooldown allows it.

Rate limiting: at least 60 seconds between pair-code requests, and exponential backoff after failures, because WhatsApp extends its 429 window when the handshake is hammered.

---

## 7. Session storage, encryption and the singleton lock

### Live session

`@zapo-js/store-postgres` keeps auth credentials, Signal keys, pre-keys, sessions, identity keys, sender keys, app state and privacy tokens in Postgres. Providers for messages, threads and contacts are memory. This is the "cloud session" that survives deploys and restarts.

### Backups

`SessionBackupService` seals the credentials blob with the envelope key ring and stores it in `session_backups`. Written after a successful pairing and on a schedule (milestone 1). To restore on a new host:

1. Deploy with the same `SESSION_ENCRYPTION_KEYS` and primary key id.
2. Run the restore script (milestone 1) to load the newest backup into the zapo auth store.
3. Start the worker. If WhatsApp rejects the session, it is logged out and must be re-paired.

### Key rotation

`SESSION_ENCRYPTION_KEYS=k1:...,k2:...` and `SESSION_ENCRYPTION_PRIMARY_KEY_ID=k2`. New envelopes use `k2`, old ones remain readable with `k1`. Re-seal and drop `k1` once nothing references it.

### One connection only

- A dedicated Postgres connection holds `pg_advisory_lock(<constant>)` for the worker's lifetime. The lock disappears automatically if the process dies.
- `worker_lease` duplicates that information for the website and for fencing decisions.
- A second worker finds the advisory lock taken and exits with a clear warning instead of fighting over the session.

### Logged out

If WhatsApp reports `logged_out`, `device_removed` or `bad_session`, the worker marks the pairing row `error`, wipes the auth store and the backup, and the website asks for a new pair code. It never retries a dead session forever.

---

## 8. WhatsApp client configuration (no history sync)

The adapter is milestone 1. Reference: `zylis-bot-zapo/src/core/zapo-factory.ts`.

```ts
const waClient = new WaClient({
  store,
  sessionId,
  requireFullSync: false,
  history: { enabled: false },
  plugins: [voipPlugin({ maxConcurrentCalls: 1 })],
});
```

- `history.enabled: false` and `requireFullSync: false` skip the history blob entirely.
- Media is downloaded only on demand (a command that needs it), never automatically.
- The supervisor reconnects with exponential backoff, jitter, and a keepalive watchdog that forces a reconnect after two failed presence pings.
- Pairing events are forwarded to the broker: `auth_pairing_code`, `auth_paired`, `auth_qr`, `auth_pairing_required`.

---

## 9. Music pipeline

### 9.1 Resolve

`tubepull` searches or resolves the query. Limits: max 25 queued tracks, max 600 seconds per track by default. The resolver returns title, URL and duration.

### 9.2 Cookie

When a shared cookie exists, the cookie service decrypts it, writes a `0600` temp file, passes the path to the resolver, and deletes it in a `finally` block. The cookie never appears in a command line, a log line or a chat message.

### 9.3 Decode

ffmpeg converts any source to the format the zapo VoIP feed expects:

```
ffmpeg -hide_banner -loglevel error -i <source> \
  -vn -ac 1 -ar 16000 -f f32le pipe:1
```

- Mono Float32LE at 16 kHz.
- 20 ms frames: 320 samples, 1280 bytes.
- `PcmFramer` turns arbitrary byte chunks into whole frames with a bounded leftover buffer.
- Volume is clamped to 0.1x to 2x and applied in place.

### 9.4 Feed

```
source -> ffmpeg -> PcmFramer -> volume -> feedLiveAudio(callId, samples)
                                               |
                                   buffered ms > pauseMs  -> wait
                                   buffered ms < resumeMs -> continue
```

- `setExternalAudioMode(callId, true)` before feeding.
- `getFeedWatermarksMs()` provides the pause/resume thresholds for backpressure.
- `getLiveBufferMs(callId)` is used to sleep between chunks instead of busy looping.
- One active call globally (`VOIP_MAX_CONCURRENT_CALLS=1`), one ffmpeg per call.
- Idle for `MUSIC_IDLE_LEAVE_SECONDS` leaves the call and frees the decoder.

### 9.5 Call lifecycle

- Join an ongoing group call from a ring, or start one with `voip.startCall({ groupJid })`.
- Watch `voip_call_state`, `voip_call_ended`, `voip_call_error`.
- On call end: kill ffmpeg, clear the call state, keep the queue so a rejoin resumes.
- On track end: `queue.advance()`, start the next decode.
- On skip: kill ffmpeg, `queue.skip()`.
- On stop: kill ffmpeg, clear the queue, end the call.

### 9.6 Chat fallback

If the call cannot be joined (limits, unsupported group, error), the player can send the audio file to the chat instead. This keeps `play` useful while VC support is being stabilised.

### 9.7 Commands

`ping` in the scaffold registry, plus the ported engine: `vcplay`, `skip`, `stop`, `pause`, `resume`, `togglepause`, `queue`, `nowplaying`, `volume`, `loop`, `stoploop`, `shuffle`.

The bot is group only. Direct messages are ignored before any command parsing, so no command needs a per-command group flag.

### 9.8 Ported zylis music engine

The complete music engine from `zylis-bot-zapo` is ported into `src/features/music` and `src/features/download`, not reimplemented:

| File | Origin | Notes |
| --- | --- | --- |
| `musicQueueManager.ts` | `features/music/services` | Per-group state, queue caps, per-user caps, idle timers |
| `musicPlayerService.ts` | `features/music/services` | 1087 lines: joining/starting calls, ffmpeg pump, prefetch, cache, skip votes, chat fallback |
| `commands/*.ts` | `features/music/commands` | 12 commands: vcplay, skip, stop, pause, resume, togglepause, queue, nowplaying, volume, loop, stoploop, shuffle |
| `youtube.ts` | `features/download/services` | Search, playlist listing, info and download through tubepull or yt-dlp |
| `message.ts`, `format.ts`, `http.ts`, `heavyGate.ts`, `ffmpeg.ts` | `src/shared` | Plain-text formatting and I/O helpers the engine needs |

`src/commands/compat.ts` is the seam. It defines the exact `ZapoClientAdapter` surface the engine uses (VoIP, waClient events, group metadata, bot JIDs, a chainable sender) and bridges the 12 commands into the new `CommandRegistry`. The live zapo adapter implements that surface through `src/adapters/zapo/musicClient.ts`.

### 9.9 Termux support and the VoIP patch

Two pieces make voice calls work on Android arm64:

1. `vendor/wrtc-werift` is a package named `@roamhq/wrtc` whose implementation is werift (pure TypeScript WebRTC). `package.json` links it with `"@roamhq/wrtc": "link:vendor/wrtc-werift"`, so `@zapo-js/voip` gets a standard `RTCPeerConnection` without a native prebuild.
2. `patches/@zapo-js__voip@1.5.0.patch` adds `lightweight: '1'` to the group-call offer stanza. Without it the offer carries the full group info and is rejected or oversized on constrained setups.

pnpm applies the patch through `patches` in `pnpm-workspace.yaml`. The lockfile records it, so `pnpm install --frozen-lockfile` reproduces the exact patched package. Both files must be copied into Docker builds, which the Dockerfile does.

---

## 10. YouTube cookie lifecycle

1. Owner opens `/cookie` (admin).
2. Uploads or pastes a Netscape `cookies.txt` exported while signed in to YouTube.
3. `validateYoutubeCookieFile` checks size (max 512 KiB), NUL bytes, line format (7 tab-separated fields), at least one youtube.com or google.com cookie, and at least one known login cookie (`SID`, `SAPISID`, `__Secure-3PSID`, ...).
4. Only YouTube/Google domains are kept, deduplicated by domain+path+name.
5. The normalised file is sealed with AES-256-GCM and stored in `settings`. Non-secret metadata (counts, domains, timestamp) is stored separately for the UI.
6. The website only ever returns the metadata. There is no read-back endpoint for the cookie itself.
7. In the bot process, `YouTubeCookieFile` decrypts it, writes a 0600 temp file, hands the path to tubepull and yt-dlp, and refreshes it every 10 minutes. The cookie never appears in a command line, a log line or a chat message.
8. Delete removes both the sealed value and the metadata.

Expired cookies produce YouTube bot checks. The symptom is resolver errors, and the fix is uploading a fresh export. A warning in the status page is a milestone 4 item.

---

## 11. Website

The console is deliberately login-free: it is meant to be reached only by the owner.

| Route | Purpose |
| --- | --- |
| `GET /` | Pairing console: number form, pair code, session status |
| `GET /assets/app.css` | Styles |
| `GET /healthz` | Health check |
| `GET /cookie` | YouTube cookie page |
| `GET /status` | Status page |
| `GET /api/pairing/current` | Latest pairing row |
| `POST /api/pairing/start` | Create a pairing request |
| `POST /api/pairing/refresh` | Request a new code when the cooldown allows |
| `POST /api/pairing/cancel` | Delete the active request |
| `POST /api/session/reset` | Flag the worker to log out and wipe the session |
| `GET /api/cookie` | Cookie metadata only |
| `POST /api/cookie` | Validate, seal, store |
| `DELETE /api/cookie` | Remove |
| `GET /api/status` | Bot status JSON and latest pairing |

- No accounts, no cookies, no login. Access control is the deployment's job: localhost, a VPN, or an authenticating proxy.
- The session card shows connected/disconnected, paired, and the account, written by the worker into `settings`.
- "Reset session and get new login" sets `session.reset.requested`; the worker performs `client.logout()` and reconnects unpaired.
- All HTML interpolated from data is escaped. The cookie page has no endpoint that returns secrets.
- The CSS is served with a content hash in the URL so a deploy is never masked by a stale browser cache.

---

## 12. Security model

### Assets

1. WhatsApp session credentials (full account access).
2. The shared YouTube cookie.
3. The encryption keys.

### Threats and mitigations

| Threat | Mitigation |
| --- | --- |
| Database leak | Session backups and the YouTube cookie are sealed with AES-256-GCM. Keys live in env vars, not in Postgres. |
| Console reachable by strangers | No secrets are rendered beyond the current pair code; still, deploy behind access control and keep the URL private. |
| Pair-code abuse | One active row, 60 s cooldown, exponential backoff on 429. |
| Shell injection | `spawn` with argument arrays only. User text is never passed to a shell. |
| SSRF through media URLs | Resolver restricts to YouTube via tubepull. No arbitrary URL fetch in the download path. |
| Cookie exfiltration through logs | Logger redacts keys matching cookie/token/secret/key. Cookie values are never logged. |
| Cookie exfiltration through the web | No read-back route. Only metadata is rendered. |
| XSS through pairing metadata | `escapeHtml` on every interpolated value. |
| Two workers fighting over the session | Advisory lock plus lease row with fencing tokens. |
| Message spam | Per-user cooldowns, per-chat queue limits, one call per instance (milestone 4 adds more). |
| Memory exhaustion | Bounded queues, 512 KiB cookie cap, 16 KiB JSON body cap, no history sync, temp files cleaned up. |

Privacy: messages are processed in memory and not persisted. Media files are temporary. The bot stores only settings, pairing rows and the encrypted session.

---

## 13. Resource budget and low-end tuning

| Component | Approx. RAM |
| --- | --- |
| Node process, bot + web | 90 to 160 MB |
| werift / WebRTC call | 40 to 120 MB depending on participants |
| ffmpeg decode | 20 to 50 MB |
| Postgres driver pool (max 3) | small, connections are remote |
| Session store caches | bounded TTL caches |

Target: 512 MB with one call, 1 GB for headroom. Knobs:

- `VOIP_MAX_CONCURRENT_CALLS=1`
- `MAX_QUEUE_TRACKS=25`, `MAX_TRACK_SECONDS=600`
- `MUSIC_IDLE_LEAVE_SECONDS=300`
- Postgres pool max 3, 30 s idle timeout
- History sync off, media on demand
- `NODE_OPTIONS=--max-old-space-size=384` on a 512 MB instance

CPU: one ffmpeg decode and one Opus encode per call. A shared vCPU on Render/Railway is enough for a single call.

Disk: streamed temp files only, deleted after use. No persistent volume required. The Postgres-backed session means redeploys do not re-pair.

---

## 14. Failure modes and recovery

| Failure | Behaviour |
| --- | --- |
| Worker crash | Platform restarts it. The advisory lock is released, the lease expires after 45 s, the new process takes over. |
| Duplicate worker | Second instance sees the lock/lease and exits with a warning. |
| Session logged out | Row marked `error`, auth state and backup wiped, website asks for a new pair code. |
| Postgres down | Repositories fail, the worker retries with backoff, no messages are lost because nothing is persisted from chats. |
| Pair code 429 | Status `error`, backoff 5 to 60 minutes, website shows the retry time. |
| Call dropped | ffmpeg killed, call state cleared, queue kept, `play` can rejoin. |
| ffmpeg crash | Track skipped, error replied to the chat. |
| YouTube bot check | Resolver error, owner uploads a fresh cookie. |
| Code expired | Broker requests a new one after the cooldown, website updates automatically. |
| Cookie upload invalid | 400 with the reason, the previous cookie stays untouched. |

---

## 15. Testing strategy

- Pure unit tests: envelope crypto, key ring, lease/fencing, pair-code machine and broker, queue, PCM framing, cookie validation, phone parsing, logger redaction.
- Integration tests: the HTTP website against memory repositories (pairing API, session reset, encrypted cookie upload, 404s, health check).
- Repository tests against real Postgres with `TEST_DATABASE_URL` (milestone 1).
- Adapter tests with a fake zapo transport (milestone 1).
- Manual voice-call checklist on a real group: join, play, pause, skip, call end, reconnect (milestone 3).
- Low-end soak: 24 hours with history off, watching RSS.

Run:

```bash
pnpm test
pnpm typecheck
```

---

## 16. Milestones

| Milestone | Scope |
| --- | --- |
| M0-M3 (done) | Docs, core logic, pairing broker, Postgres repositories, website, zylis music engine port, zapo adapter, YouTube resolver with shared cookie, VoIP player (join/start call, PCM feed, playlist containers), Termux vendor shim, VoIP patch, tests, deploy files |
| M4 | Hardening: cookie expiry warning, per-group DJ permissions, anti-spam cooldowns, soak test |
| M5 | Public release polish: screenshots, demo, support channel, versioned releases |

See [ROADMAP.md](ROADMAP.md) for the detailed checklist.

---

## 17. Open questions

1. Should the bot also play in one-to-one calls or only groups?
2. Per-group DJ permissions for a public bot, or anyone can queue?
3. Maximum continuous call time before a forced break?
4. Keep `@zapo-js/store-postgres` or own the store schema for easier backups?
5. Alert the owner when the YouTube cookie expires, via WhatsApp DM or only the status page?
6. Free-tier Postgres (Neon/Supabase) connection limits versus the pool size.
