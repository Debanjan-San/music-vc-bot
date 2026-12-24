# music-vc-bot

![License](https://img.shields.io/github/license/Debanjan-San/music-vc-bot) ![Node](https://img.shields.io/badge/node-%3E%3D22.18-brightgreen)

Single-account WhatsApp music bot. It links one WhatsApp number through a website pair code, stores the session in Postgres, and plays music inside WhatsApp group voice calls. It can also stream YouTube videos onto WhatsApp call links. Playlists, queue controls, an encrypted YouTube cookie, and Termux support are built in.

> **Author:** Debanjan-San
> **License:** MIT (see [LICENSE](LICENSE))
> **Note:** This whole project was found and made by AI: the code, the patches, the website, and these docs.

## Features

- Pair one WhatsApp number from the website with an 8 digit code. No login page, no admin token.
- Music in group voice calls: the bot creates a silent voice chat in small groups, and joins an existing voice chat when you ring it.
- Video streaming on call links: `.vcplayv <YouTube URL>` makes the bot create a WhatsApp video call link, join it, and stream the video + audio into the call. Anyone who opens the link watches. Quality and duration limits auto-scale to the server's CPU/RAM (see Video streaming).
- Call links on demand: `.vclink` creates, previews, and joins reusable `call.whatsapp.com` links (audio or video, waiting-room aware).
- Playlists stay together as containers. You can loop one song, loop the whole playlist, or shuffle only the playlist, and still add normal songs after it.
- Live radio from the free Radio Browser directory (about 40k stations): browse by country and city with list buttons, search by station name, or type `.radio <country>` / `.radio <country> <city>` directly. Stations play in the same queue as songs, with automatic reconnect.
- Interactive now playing list with buttons for pause, skip, stop, and loop.
- Session in Postgres, so redeploys do not need re-pairing. The YouTube cookie is encrypted with AES-256-GCM.
- History sync is off. Only live group messages are processed.
- Runs on Termux / Android arm64 with no native WebRTC build (see the patch section below).
- Built to host on **Railway** or **Render** with one small always-on container.

## Commands

All commands are group only. The bot ignores direct messages. Default prefix is `.`.

| Command | What it does |
| --- | --- |
| `.ping` | Replies with latency, for example `Pong! 12ms` |
| `.menu` | Lists all commands grouped by category |
| `.vcplay <song, YouTube URL or playlist URL>` | Queue and play a song or a whole playlist in the voice chat |
| `.vcplayv <song or YouTube URL>` | Stream the video on a WhatsApp call link: the bot replies with the link and streams into it |
| `.vcstop` | Stop the call-link video stream and leave the call (admin) |
| `.radio [country \| country city \| search <query>]` | Browse live radio by country/city or search stations, then play one in the voice chat |
| `.skip` | Skip the current track (vote skip for normal members) |
| `.stop` | Stop playback, clear the queue, leave the call |
| `.pause` | Pause playback |
| `.resume` | Resume playback |
| `.togglepause` | Switch between paused and playing |
| `.queue [page]` | Show the group queue, 10 tracks per page |
| `.nowplaying` | Show the current track and progress |
| `.volume <10-200>` | Set playback volume |
| `.loop <off, track, queue>` | Set global loop mode |
| `.stoploop` | Turn loop off |
| `.shuffle` | Shuffle the upcoming queue |
| `.vclink [audio] \| preview <link> \| join <link>` | Create, preview, or join a WhatsApp call link |

Radio behavior worth knowing:

- `.radio` opens a country list. Tap a country, then a city or region, then a station. Typing works too: `.radio India`, `.radio India Maharashtra`, or `.radio search lofi`.
- A station never ends on its own. It plays until someone skips it, stops playback, or the stream dies and fails 5 reconnects. Items queued after a station play after it is skipped.
- The now playing card for radio shows radio buttons (Change Station, View Queue) instead of loop buttons.

Playlist behavior worth knowing:

- A playlist URL adds every track as one playlist, capped by the queue limit.
- `.loop playlist` style behavior is handled per playlist inside the queue manager (`setPlaylistLoop`): loop the current track, loop the whole playlist, or play once.
- Normal songs added after a playlist play after it. The queue is one ordered list, playlists are tagged groups inside it.

## System requirements

| Requirement | Minimum | Recommended | Comfortable |
| --- | --- | --- | --- |
| CPU | 2 cores | 4 cores | 8 cores |
| RAM | 2 GB | 4 GB | 8 GB |
| Video (`.vcplayv`) | 240p @15fps, ≤10 min videos | 360p @24fps, ≤30 min | 480p @24fps, ≤60 min |

- **Runtime:** Node `>=22.18.0` with `pnpm`. TypeScript runs directly, no build step.
- **Database:** one Postgres (hosted free tiers work; local Docker Postgres via `docker compose up postgres` also works). The WhatsApp session lives there, so redeploys do not need re-pairing.
- **Binaries on PATH:** `ffmpeg` and `yt-dlp` (override yt-dlp with `YTDLP_PATH`).
- **Process:** exactly **one** always-on instance. A database lease stops a second instance.
- **Network:** outbound access to WhatsApp, YouTube, and the Radio Browser directory.
- **Termux / Android arm64:** supported via the werift WebRTC stand-in and voip patch (see below). A modern phone (8 cores / 8 GB) runs the comfortable tier.

## Video streaming (`.vcplayv`)

`.vcplayv <song or YouTube URL>` works differently from `.vcplay`:

1. The bot resolves the video and checks it against the server's video profile (spec-based limits above).
2. It creates a WhatsApp **video call link**, joins the call, and replies in chat with the link.
3. Encoders start when the first person opens the link: the bot downloads the video at profile quality, then streams H.264 video + audio into the call in realtime.
4. `.vcstop` (admin) ends the stream and leaves the call. One link stream per group; starting a new one replaces the old.

Queue controls (`.skip`, `.loop`, …) apply to the `.vcplay` voice-chat queue, not to link streams. Over-limit videos are rejected before streaming starts; set `MUSIC_VIDEO=off` to disable `.vcplayv` entirely.

Lip sync: voices can sit behind the picture by the jitter-buffer delay, so the bot trims the first 300ms of audio by default. Tune with `MUSIC_VIDEO_AUDIO_DELAY_MS` (positive = voices lag, drop more; negative = voices lead, delay audio start).

## Quick start (local or Termux)

### 1. Get a database URL

You need one Postgres database. Free options: Neon (recommended), Supabase, Railway Postgres, or Render Postgres. The full click-by-click guide is in [docs/DEPLOY.md](docs/DEPLOY.md#getting-a-free-cloud-postgres).

With docker compose on your own machine you also get a local Postgres:

```bash
docker compose up postgres
# DATABASE_URL=postgres://music:music@localhost:5432/music_vc
```

### 2. Create your env file

```bash
cp .env.example .env
```

Set at least these two values in `.env`:

```bash
DATABASE_URL=postgresql://user:pass@host:5432/dbname?sslmode=require
SESSION_ENCRYPTION_KEYS=k1:REPLACE_WITH_A_32_BYTE_BASE64_KEY
```

Generate the encryption key with:

```bash
node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))"
```

Keep that key safe. Without it the stored YouTube cookie cannot be decrypted.

### 3. Install and migrate

```bash
pnpm install
pnpm db:migrate
pnpm dev
```

### 4. Pair the bot

1. Open `http://localhost:3000`.
2. Pick the country, type the WhatsApp number without the country code, and submit. The code renews automatically, there is no button to press for a new code.
3. On the bot phone: **WhatsApp, Linked devices, Link a device, Link with phone number instead**, then enter the code.
4. The badge on the page switches to `connected`.

### 5. Play music

1. Add the bot number to a WhatsApp group.
2. Small groups (10 members or fewer): send `.vcplay <song>`. The bot creates the voice chat.
3. Existing voice chat, or a bigger group: start the voice chat yourself, ring the bot, then send `.vcplay <song>`. The bot joins and streams into it.

## Host it: Railway or Render

The bot needs **one always-on process** with a WebSocket and WebRTC. Do not use a sleeping free web service: every spin-down drops the WhatsApp session. Run exactly **one instance**. Two instances fight over the same session (the lease stops the second one, and the loser exits).

Both platforms build the same `Dockerfile`, which installs `ffmpeg`, applies the VoIP patch, and links the werift shim. Full details, env table, and troubleshooting: [docs/DEPLOY.md](docs/DEPLOY.md).

### Option A: Railway

Railway is the smoothest option. It reads `railway.json` in this repo.

1. Go to [railway.com](https://railway.com), sign in, and create a new project from this GitHub repository (`Debanjan-San/music-vc-bot`).
2. In the same project, add a **Postgres** service.
3. On the bot service, open **Variables** and set:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | Reference the Postgres service: `${{Postgres.DATABASE_URL}}`, or paste the public URL |
   | `DATABASE_SSL` | `false` for the internal Railway URL, `true` for the public proxy URL |
   | `SESSION_ENCRYPTION_KEYS` | `k1:<your generated key>` |
   | `APP_MODE` | `all` |
   | `MUSIC_CHAT_AUDIO_FALLBACK` | `false` (voice call only, no audio files in chat) |

   Do **not** set `PORT`. Railway injects it.
4. Set the replica count to **1**.
5. Run the migration once: open the bot service shell (or run `railway run pnpm db:migrate` from the CLI) so the tables exist.
6. Deploy. Railway uses the health check `/healthz` and restarts the container on failure.
7. Open the Railway domain for the bot service and pair as in step 4 above.

### Option B: Render

Render reads `render.yaml` in this repo (Blueprint). Use the **Starter** plan or higher: the free plan sleeps and kills the WhatsApp session.

1. Push this repo to GitHub (already done for `Debanjan-San/music-vc-bot`).
2. Go to [render.com](https://render.com), choose **New, Blueprint**, and select this repository. Render reads `render.yaml` and creates the web service.
3. When prompted, fill in the secret values:
   - `DATABASE_URL`: internal URL of a Render Postgres in the **same region**, or the pooled URL from Neon/Supabase.
   - `SESSION_ENCRYPTION_KEYS`: your generated `k1:...` key.
4. Deploy. Health check path is `/healthz`.
   Do **not** set `PORT`. Render injects it.
5. Run the migration once from the Render shell (service page, **Shell**) with `pnpm db:migrate`, or locally with the external database URL.
6. Open the `onrender.com` URL and pair as in step 4 above.

> Warning: the owner console has no login. Anyone with the URL can read the pair code and reset the session. Keep the URL private, or put it behind Cloudflare Access or a VPN. See [docs/DEPLOY.md](docs/DEPLOY.md).

### Option C: Docker Compose (own server)

```bash
cp .env.example .env
# edit .env: DATABASE_URL can stay local, docker-compose.yml overrides it to the bundled Postgres
docker compose up --build
pnpm db:migrate
```

## How the Termux patch works

Termux on Android has no prebuilt `@roamhq/wrtc` binary, so the normal voice stack fails there. Two local changes fix it, and they are committed in this repo:

1. **`vendor/wrtc-werift/`**: a package named `@roamhq/wrtc` whose implementation is [werift](https://www.npmjs.com/package/werift), a pure TypeScript WebRTC stack. `package.json` links it with `"@roamhq/wrtc": "link:vendor/wrtc-werift"`, so `@zapo-js/voip` imports a standard `RTCPeerConnection` with zero native builds.
2. **`patches/@zapo-js__voip@1.5.0.patch`**: adds `lightweight: '1'` to the group call offer stanza. pnpm applies it on install through `patchedDependencies` in `pnpm-workspace.yaml`. The group call offer then works in constrained setups instead of being refused.

Keep `pnpm-workspace.yaml`, `patches/`, and `vendor/` in the repo. The `Dockerfile` copies all three before `pnpm install`, so Railway and Render get the patched build too. Deleting any of them breaks voice calls.

On Termux:

```bash
pkg install nodejs-lts ffmpeg yt-dlp git
git clone https://github.com/Debanjan-San/music-vc-bot.git
cd music-vc-bot
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm dev
```

The optional `ffmpeg-static` dependency may fail to build on arm64. That is expected and harmless: the bot uses the system ffmpeg from Termux.

## Website

| Page | Purpose |
| --- | --- |
| `/` | Pairing: country search, number input, code tiles with copy, cancel, reset session |
| `/cookie` | Upload or paste the shared YouTube `cookies.txt` |
| `/status` | Live connected or disconnected badge |
| `/healthz` | Health check for Railway and Render |

## Environment variables

Only two are required in production: `DATABASE_URL` and `SESSION_ENCRYPTION_KEYS`. Everything else has a default. The full table with where to get each value is in [docs/DEPLOY.md](docs/DEPLOY.md#environment-variables-what-each-one-is-and-where-to-get-it).

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | none | Postgres URL. Without it the bot uses in-memory storage (dev only). |
| `DATABASE_SSL` | `false` | `true` for hosted Postgres (Neon, Supabase, Render). |
| `SESSION_ENCRYPTION_KEYS` | none | `k1:<base64 32 bytes>[,k2:...]`, seals the YouTube cookie. |
| `COMMAND_PREFIX` | `.` | 1 to 3 characters. |
| `APP_MODE` | `all` | `all` (bot + website), `bot`, or `web`. |
| `MUSIC_CHAT_AUDIO_FALLBACK` | `true` | Set `false` to never send audio files to chat. |
| `MUSIC_VIDEO` | on | Set `off` to disable `.vcplayv` video streaming. |
| `MUSIC_VIDEO_MAX_HEIGHT` | auto (240/360/480 by CPU/RAM) | Cap `.vcplayv` video height. |
| `MUSIC_VIDEO_FPS` | auto (15/24) | Cap `.vcplayv` frame rate. |
| `MUSIC_VIDEO_MAX_SECONDS` | auto (600/1800/3600 by CPU/RAM) | Max `.vcplayv` video duration. |
| `MUSIC_VIDEO_AUDIO_DELAY_MS` | `300` | Lip-sync trim for `.vcplayv` (positive: voices lag; negative: voices lead). |
| `VOIP_MAX_CONCURRENT_CALLS` | `1` | Keep at 1 on small hosts. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent`. |

`PORT` is injected by Railway and Render. Never set it there.

## Docs

| Doc | Read it for |
| --- | --- |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Railway and Render hosting, free Postgres setup, every env var, first-run checklist, troubleshooting |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Pairing flow, session storage and encryption, music pipeline, security model, resource budget |
| [docs/ROADMAP.md](docs/ROADMAP.md) | What is done and what is next |
| [src/adapters/zapo/README.md](src/adapters/zapo/README.md) | How the zapo adapter is wired (no history sync, events, VoIP) |

## Project structure

```
src/
  index.ts                  entrypoint, APP_MODE wiring
  config.ts                 env parsing and validation
  commands/                 all WhatsApp commands
    registry.ts             command registry and context types
    compat.ts               bridge from the zylis music engine
    general.ts              ping and menu
    music/                  music, radio, video-link and call-link commands
  features/music/           music engine: player service, queue manager, call links, video feed + limits
  features/download/        YouTube search, playlist listing, downloads, cookie file
  adapters/
    zapo/                   live WhatsApp adapter, history sync off
    postgres/               SQL repositories and migration runner
    memory/                 in-memory repositories for tests and dev
    youtube/                resolver used by the simple play path
  core/                     crypto envelope, pairing machine, leases, queues
  bot/                      worker, dispatch, music sessions
  web/                      pairing website (no login)
  ports/                    repository, WhatsApp and VoIP interfaces
  shared/                   clock, logger, phone, message formatting
migrations/                 SQL schema (0001_init.sql)
patches/                    @zapo-js/voip patch (lightweight group offer)
vendor/wrtc-werift/         werift stand-in for @roamhq/wrtc (Termux)
tests/                      node:test suites
```

## Testing

```bash
pnpm test        # node --test, 106 tests
pnpm typecheck   # tsc --noEmit
```

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 Debanjan-San.

**Disclaimer:** This entire repository (code, patches, docs, website, and this README) was generated by AI. Use at your own risk. WhatsApp automation can violate WhatsApp's Terms of Service. Use a secondary number and proceed responsibly.
