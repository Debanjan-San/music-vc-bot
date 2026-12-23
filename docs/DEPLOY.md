# Deployment: Railway and Render

Back to [README](../README.md) · Architecture: [ARCHITECTURE.md](ARCHITECTURE.md) · Roadmap: [ROADMAP.md](ROADMAP.md)

This bot is built to host on **Railway** or **Render**. Both build the same `Dockerfile`, inject `PORT`, and read the committed `railway.json` / `render.yaml` files in this repo.

The bot needs an always-on process with a WebSocket and WebRTC. Sleeping free web services will drop the WhatsApp session every time they spin down, so use an always-on instance (Render Starter or a Railway service kept awake) and run exactly **one instance**. The worker lease stops a second instance, and the loser exits.

**The owner console has no login.** Anyone who can reach its URL can read the pair code, reset the session and change the YouTube cookie. Keep it private (localhost, VPN, SSH tunnel) or put it behind access control (Cloudflare Access, a reverse proxy with basic auth). Do not share the Render or Railway URL as is.

## Environment variables: what each one is and where to get it

The template is `.env.example`. In production you really only need `DATABASE_URL` and `SESSION_ENCRYPTION_KEYS`.

| Variable | Where to get the value | Default | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | Your Postgres provider's dashboard (Neon, Supabase, Railway, Render), see below | none | Memory repositories are used when absent (dev only). |
| `DATABASE_SSL` | `true` for every hosted Postgres, `false` for local docker | `false` | Also implied by `?sslmode=require` in the URL. |
| `SESSION_ENCRYPTION_KEYS` | Generate yourself (command below) | none | `k1:<base64 32 bytes>[,k2:...]`. Needed for backups and the YouTube cookie. |
| `SESSION_ENCRYPTION_PRIMARY_KEY_ID` | The id you chose in the key spec | `k1` | Which key seals new envelopes. |
| `BOT_NUMBER` | WhatsApp on the bot phone: Settings, your number | none | International format, digits only, no `+`. |
| `BOT_NAME` | Pick any display name | `Music Bot` | Shown in logs and cards. |
| `COMMAND_PREFIX` | Pick one | `.` | 1 to 3 characters. |
| `APP_MODE` | Pick | `all` | `all`, `bot` or `web`. One instance uses `all`. |
| `PORT` | Set by the platform | `3000` | Render and Railway inject it. Do not set it there. |
| `MAX_QUEUE_TRACKS` | Tune | `25` | Per chat. |
| `MAX_TRACK_SECONDS` | Tune | `600` | Per track. |
| `VOIP_MAX_CONCURRENT_CALLS` | Tune | `1` | Keep at 1 on low-end hosts. |
| `MUSIC_IDLE_LEAVE_SECONDS` | Tune | `300` | Leave an idle call. |
| `YOUTUBE_COOKIE_FILE` | Optional bootstrap file | none | The website upload is preferred. |
| `FFMPEG_PATH` | `which ffmpeg` | PATH | Only when ffmpeg is not on PATH. |
| `TUBEPULL_FFMPEG_PATH` | `which ffmpeg` | PATH | Overrides the ffmpeg used by tubepull. |
| `YTDLP_PATH` | `which yt-dlp` | `yt-dlp` | Only when yt-dlp is not on PATH. |
| `MUSIC_CHAT_AUDIO_FALLBACK` | `true` or `false` | `true` in code, `false` in `.env.example` | Set `false` for voice-call-only behaviour. When the call cannot open, the track is skipped instead of posted as chat audio. |
| `LOG_LEVEL` | Pick | `info` | `debug`, `info`, `warn`, `error`, `silent`. |
| `NODE_OPTIONS` | Optional tuning | none | `--max-old-space-size=384` on a 512 MB instance. |

Generate the secret:

```bash
# SESSION_ENCRYPTION_KEYS (prefix with k1:)
node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))"
```

Keep the encryption key somewhere safe. Losing it means the stored session backup and YouTube cookie cannot be decrypted (the live session in the zapo tables still works).

## Getting a free cloud Postgres

Any Postgres 14+ works. Free tiers change over time, so check the provider's current pricing page. These four are the usual options.

### Neon (recommended)

1. Open <https://neon.com> and sign up with GitHub or Google.
2. Create a project: name `music-vc-bot`, choose the region closest to your bot host, keep the default Postgres version.
3. On the project dashboard click **Connect** and copy the connection string. It looks like
   `postgresql://user:password@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`.
4. Put it in `DATABASE_URL`. Use the pooled host (the one containing `-pooler`) for the bot.
5. Set `DATABASE_SSL=true`.
6. Run the migration (below). If the pooler refuses DDL, run it once with the direct (non-pooler) string.
7. Free branches sleep when idle and wake on the first connection. The bot keeps a connection open, so this mostly affects the first start.

### Supabase

1. Open <https://supabase.com>, create an account and a **New project**. Save the database password it asks for.
2. Wait for provisioning, then go to **Project Settings → Database → Connection string → URI**.
3. For a long-running bot the direct connection (port 5432) is fine. If your host is IPv4 only and the direct host is IPv6, use the pooler: port 6543 (transaction mode) or 5432 (session mode).
4. Replace `[YOUR-PASSWORD]` with the database password, put it in `DATABASE_URL`, set `DATABASE_SSL=true`.

### Railway

1. In your Railway project add a **Postgres** service.
2. Open its **Variables** and copy `DATABASE_URL`, or in the bot service reference it as `${{Postgres.DATABASE_URL}}`.
3. Internal URLs do not need SSL (`DATABASE_SSL=false`); the public proxy URL does (`true`).

### Render Postgres

1. **New → Postgres**, same region as the bot.
2. Copy the **Internal Database URL** (same region) or the **External** one.
3. Render requires SSL: `DATABASE_SSL=true`.

### Local docker compose

```bash
docker compose up postgres
# DATABASE_URL=postgres://music:music@localhost:5432/music_vc
# DATABASE_SSL=false
```

### Run the migration

```bash
DATABASE_URL='postgresql://...' DATABASE_SSL=true pnpm db:migrate
```

Or with `psql`:

```bash
psql "$DATABASE_URL" -f migrations/0001_init.sql
```

Keep the pool small on free tiers: the app opens at most 3 connections.

## Where to set the variables

### Local and Termux

```bash
cp .env.example .env
# edit .env with your values
pnpm dev
```

`pnpm dev` and `pnpm start` load `.env` automatically (`--env-file-if-exists`). You can also `export KEY=value` in the shell. `.env` is gitignored; never commit it.

### Render

- Dashboard: your service → **Environment** → **Add Environment Variable**, then redeploy.
- Or edit `render.yaml`: `sync: false` means Render asks you for the value in the dashboard, `generateValue: true` lets Render create one.
- `PORT` is injected by Render. Do not set it.

### Railway

- Service → **Variables** → raw editor, paste `KEY=value` lines.
- Or with the CLI: `railway variables --set "DATABASE_URL=..."`.
- `PORT` is injected by Railway. Attach the Postgres service and reference its URL.

### Docker

- `docker compose` reads `.env` for `${...}` interpolation, and `env_file: .env` passes it into the container. Values under `environment:` override it.
- Plain Docker: `docker run --env-file .env -p 3000:3000 music-vc-bot`.

### Any other host

Use its secret/environment store (GitHub Actions secrets, systemd `EnvironmentFile=`, Fly secrets). The rule is the same everywhere: secrets in the platform, never in the repository.


## Railway (recommended)

1. Push the repository to GitHub.
2. In Railway, create a new project from the GitHub repo. Railway detects `railway.json` and the `Dockerfile` automatically.
3. Add a **Postgres** service to the same project, or use an external database (Neon or Supabase, see above).
4. On the bot service, set the variables:
   - `DATABASE_URL`: reference the Postgres service (`${{Postgres.DATABASE_URL}}`) or paste the public URL.
   - `DATABASE_SSL`: `false` for the internal Railway URL, `true` for the public proxy URL.
   - `SESSION_ENCRYPTION_KEYS`: your generated `k1:...` key.
   - `APP_MODE`: `all`
   - `MUSIC_CHAT_AUDIO_FALLBACK`: `false`
   Do not set `PORT`. Railway injects it.
5. Set replicas to **1**. Two instances fight over one WhatsApp session; the lease makes the second one exit.
6. Run the migration once from the bot service shell: `pnpm db:migrate`
7. Deploy. The health check is `/healthz`. Railway restarts the container on failure.
8. Open the bot service domain and pair (see the first-run checklist below).

Notes:

- The first deploy can take a few minutes because of the Docker build.
- Enable a volume only if you later add on-disk caches. The session is in Postgres.
- Keep the service awake (no scale-to-zero). A sleeping service drops the WhatsApp session.

## Render

1. Push the repository to GitHub.
2. In Render, choose **New, Blueprint** and select this repository. Render reads `render.yaml` and creates the web service with the `Dockerfile`.
3. When prompted, fill in the secret values:
   - `DATABASE_URL`: internal URL of a Render Postgres in the same region, or the pooled URL from Neon or Supabase.
   - `SESSION_ENCRYPTION_KEYS`: your generated `k1:...` key.
4. Deploy. Health check path: `/healthz`. Do not set `PORT`; Render injects it.
5. Run the migration once from the service shell: `pnpm db:migrate`
6. Open the `onrender.com` URL and pair (see the first-run checklist below).

Notes:

- `plan: starter` in `render.yaml` is deliberate. The free plan spins down and kills the session.
- Change `region: oregon` in `render.yaml` to the region closest to your users if needed. Keep the database in the same region.
- The Docker image includes ffmpeg.
- The build needs `pnpm-workspace.yaml`, `patches/` and `vendor/`, all copied by the Dockerfile. Skipping them breaks the `@zapo-js/voip` patch or the Termux WebRTC link.

## Local docker compose

```bash
cp .env.example .env
docker compose up --build
```

This starts Postgres plus the bot on port 3000. Run `pnpm db:migrate` against `localhost:5432` once.

## Termux (Android)

```bash
pkg install nodejs-lts ffmpeg yt-dlp
pnpm install
pnpm test
pnpm dev
```

- No native WebRTC build is needed: `@roamhq/wrtc` is linked to the werift shim in `vendor/wrtc-werift`.
- Keep `pnpm-workspace.yaml` and `patches/` in the repo, or the `@zapo-js/voip` patch is not applied.
- `ffmpeg-static` may fail to build on arm64. It is optional: the bot uses the Termux ffmpeg.
- Temp media goes to `$TMPDIR`, which Node picks up automatically.

## First-run checklist

1. `pnpm db:migrate` succeeds.
2. The site loads and `/healthz` returns `{"ok":true}`.
3. Enter the bot number with the country picker. The pair code appears on its own and renews when it expires.
4. Enter the code on the phone: WhatsApp, Linked devices, Link a device, Link with phone number instead.
5. The pairing row becomes `linked` and the badge shows `connected`.
6. Add the bot to a group, start a voice chat (or use a small group under 10 members), and send `.vcplay <song>`. If the bot cannot create the voice chat (WhatsApp error 411), start the voice chat yourself and ring the bot: it joins automatically.

## Moving hosts without re-pairing

- Keep the same `DATABASE_URL` and encryption keys. The zapo auth tables and the sealed backup travel with the database.
- Stop the old worker first. The advisory lock prevents two connections, but a clean handover is faster.
- If the session is rejected, WhatsApp logged it out: wipe the auth tables and pair again.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Pairing stays `queued` | Worker not running or holds no lease | Check logs, `APP_MODE`, the lease row. |
| Pair code request fails with 429 | WhatsApp rate limit | Wait for the backoff window shown on the page. |
| `lease-held` warning | Another instance is running | Stop the duplicate, or wait for the 45 s expiry. |
| `logged_out` / `bad_session` | Session was invalidated | Wipe the session and re-pair. |
| Cookie upload rejected | No YouTube login cookie or wrong format | Export cookies.txt while signed in to YouTube. |
| Bot connected but no music | No voice chat to stream into, or `MUSIC_CHAT_AUDIO_FALLBACK` behaviour | Start a voice chat and ring the bot, or use a small group. Check the `[music]` log lines for offer and feed errors. |
| Voice call refused with error 411 | WhatsApp refused the group offer (existing voice chat, or group over the start cap) | Start the voice chat yourself and ring the bot. The bot joins automatically. |
| `max concurrent calls reached` | A stale call leg from a previous run still counts | Restart the service. Stale legs are left on startup, and the limit can be raised with `VOIP_MAX_CONCURRENT_CALLS=2`. |

---

Next: [ARCHITECTURE.md](ARCHITECTURE.md) for how pairing, sessions and the music pipeline work inside. Back to [README](../README.md).
