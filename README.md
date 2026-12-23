# music-vc-bot

Single-account WhatsApp music bot that plays in group voice calls, with a pair-code website, cloud session storage, encrypted YouTube cookie, and full playlist support.

> **Author:** Debanjan-San  
> **License:** MIT  
> **Note:** This entire project (code, patches, docs, website, and README) was written by AI.

## What it does

- Links **one WhatsApp account** through a website pair-code console
- Stores the session in **Postgres** so redeploys don't require re-pairing
- Encrypts session backups and the shared YouTube cookie at rest (AES-256-GCM)
- Plays music in **WhatsApp group voice calls** via `@zapo-js/voip`
- Supports **playlists** with per-playlist loop modes (`track` / `playlist`)
- Runs one voice call at a time, bounded queues, history sync disabled
- Works on **Termux / Android arm64** (no native WebRTC build needed)
- Deploys on **Render**, **Railway**, or any Docker host

## Commands

All commands are group-only (the bot ignores DMs).

| Command | Description |
|---------|-------------|
| `.ping` | Check if the bot is alive |
| `.menu` | List all commands grouped by category |
| `.vcplay <song \| YouTube URL \| playlist URL>` | Play or queue a song in the group voice chat |
| `.skip` | Skip the current track |
| `.stop` | Stop playback, clear queue, leave call |
| `.pause` | Pause playback |
| `.resume` | Resume playback |
| `.togglepause` | Toggle pause/resume |
| `.queue` | Show the group queue |
| `.nowplaying` | Show current track and progress |
| `.volume <10-200>` | Set playback volume |
| `.loop <off\|track\|queue>` | Set repeat mode |
| `.stoploop` | Turn off loop mode |
| `.shuffle` | Shuffle the queue |

## Stack

- **Node 22.18+** with TypeScript (type stripping, no build step)
- `zapo-js` + `@zapo-js/voip` — WhatsApp connection and voice calls
- `@zapo-js/store-postgres` — cloud session storage in Postgres
- `tubepull` + `yt-dlp` — YouTube search and audio download
- `ffmpeg` — PCM decoding for voice-call playback
- Zero-dependency `node:http` website for pairing and status

## Termux / Android arm64

This bot runs on Android/Termux without a native WebRTC build. Two patches make that possible:

1. **`vendor/wrtc-werift`** — a pure-JS `@roamhq/wrtc` stand-in backed by werift
2. **`patches/@zapo-js__voip@1.5.0.patch`** — adds `lightweight: '1'` to the group-call offer stanza

### Install on Termux

```bash
pkg install nodejs-lts ffmpeg yt-dlp git
git clone https://github.com/Debanjan-San/music-vc-bot.git
cd music-vc-bot
cp .env.example .env
# edit .env with your DATABASE_URL, SESSION_ENCRYPTION_KEYS, ADMIN_TOKEN
pnpm install
pnpm db:migrate
pnpm dev
```

`ffmpeg-static` may fail to build on arm64 — that's expected and harmless; the bot uses Termux's system ffmpeg.

## Deployment

### Render

1. Push the repo to GitHub
2. Create a **Web Service** from the GitHub repo
3. Set environment variables: `DATABASE_URL`, `SESSION_ENCRYPTION_KEYS`, `ADMIN_TOKEN`, `PUBLIC_BASE_URL`
4. Health check path: `/healthz`
5. Use the **Starter** plan (free plan sleeps and drops the WhatsApp session)

### Railway

1. Create a project from the GitHub repo
2. Add a **Postgres** plugin or use an external database
3. Set environment variables: `DATABASE_URL`, `SESSION_ENCRYPTION_KEYS`, `ADMIN_TOKEN`, `PUBLIC_BASE_URL`
4. Health check path: `/healthz`

### Docker Compose (local)

```bash
cp .env.example .env
docker compose up --build
```

### Local development

```bash
cp .env.example .env
# edit .env
pnpm install
pnpm db:migrate
pnpm dev          # website on http://localhost:3000
```

## Environment variables

| Variable | Required | Default | Notes |
|----------|----------|---------|-------|
| `DATABASE_URL` | yes | none | Postgres URL (Neon, Supabase, Railway, Render) |
| `DATABASE_SSL` | no | `false` | `true` for hosted Postgres |
| `SESSION_ENCRYPTION_KEYS` | yes | none | `k1:<base64 32 bytes>[,k2:...]` |
| `SESSION_ENCRYPTION_PRIMARY_KEY_ID` | no | `k1` | Which key seals new envelopes |
| `ADMIN_TOKEN` | yes | none | Protects pairing/cookie pages |
| `BOT_NUMBER` | no | none | International format, digits only |
| `COMMAND_PREFIX` | no | `.` | 1-3 characters |
| `APP_MODE` | no | `all` | `all`, `bot` or `web` |
| `PUBLIC_BASE_URL` | no | `http://localhost:3000` | HTTPS sets Secure flag on admin cookie |
| `MAX_QUEUE_TRACKS` | no | `25` | Per chat |
| `MAX_TRACK_SECONDS` | no | `600` | Per track |
| `VOIP_MAX_CONCURRENT_CALLS` | no | `1` | Keep at 1 on low-end hosts |
| `LOG_LEVEL` | no | `info` | `debug`, `info`, `warn`, `error`, `silent` |

Generate keys:

```bash
node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))"
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

## Website

The owner console is at `http://<host>:3000`:

- **`/`** — Pair the bot (country selector, number input, pair code tiles, copy button)
- **`/cookie`** — Upload or paste a YouTube `cookies.txt` (encrypted before storage)
- **`/status`** — Live bot connection status

No login/admin token by default — keep the URL private.

## Architecture

```
owner browser --> website (pairing / cookie / status)
                      |
                      v
              PostgreSQL (settings, pairing, backups, lease)
                      ^
                      |
              bot worker (single instance)
              <--- WhatsApp WebSocket --- zapo-js + @zapo-js/voip
              <--- voice call --- WebRTC (werift on Termux)
                      |
                      v
                 YouTube (tubepull / yt-dlp)
```

Key design decisions:

- **One worker only** — Postgres advisory lock + lease row prevents two instances from fighting over the WhatsApp session
- **No history sync** — `history: { enabled: false }` keeps RAM flat on low-end hosts
- **Encrypted at rest** — Session backups and YouTube cookie are sealed with AES-256-GCM; plaintext never reaches logs or the website
- **Pair-code cooldown** — 60s between requests, exponential backoff on WhatsApp 429s
- **Flat queue with playlist containers** — Playlists are tagged with `playlistId`; loop mode (`track`/`playlist`) applies per-playlist; non-playlist tracks interleave naturally

## Project structure

```
src/
  index.ts                 # entrypoint, APP_MODE wiring
  config.ts                # env parsing and validation
  core/
    crypto/envelope.ts     # AES-256-GCM envelope + key rotation
    pairing/               # pair-code state machine + broker
    session/               # lease/fencing + encrypted backups
  features/music/          # music engine (player, queue manager)
  commands/                # all commands (registry + music commands)
  adapters/
    zapo/                  # WhatsApp adapter + MusicClient facade
    voip/                  # VoIP port
    youtube/               # tubepull resolver
    memory/                # in-memory repositories (dev/tests)
    postgres/              # SQL repositories + migration runner
  web/                     # pairing website (no login)
  ports/                   # repository, WhatsApp, VoIP interfaces
  shared/                  # clock, logger, crypto, phone, message
migrations/                # SQL schema
patches/                   # @zapo-js/voip patch
vendor/wrtc-werift/        # werift stand-in for @roamhq/wrtc (Termux)
tests/                     # node:test suites
```

## Testing

```bash
pnpm test      # node --test (100 tests)
pnpm typecheck # tsc --noEmit
```

## License

MIT License

Copyright (c) 2026 Debanjan-San

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

**Disclaimer:** This entire repository (source code, patches, documentation, website, and this README) was generated by AI. Use at your own risk. WhatsApp automation may violate WhatsApp's Terms of Service; use a secondary account and proceed responsibly.