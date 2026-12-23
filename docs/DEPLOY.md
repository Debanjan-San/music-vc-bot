# Deployment · Render and Railway

The bot needs an always-on process with a WebSocket and WebRTC. Sleeping free web services will drop the WhatsApp session every time they spin down, so use an always-on instance (Render Starter or a Railway service with no sleep).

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
| `PUBLIC_BASE_URL` | Your deployed URL, or `http://localhost:3000` locally | `http://localhost:PORT` | HTTPS makes the admin cookie `Secure`. |
| `MAX_QUEUE_TRACKS` | Tune | `25` | Per chat. |
| `MAX_TRACK_SECONDS` | Tune | `600` | Per track. |
| `VOIP_MAX_CONCURRENT_CALLS` | Tune | `1` | Keep at 1 on low-end hosts. |
| `MUSIC_IDLE_LEAVE_SECONDS` | Tune | `300` | Leave an idle call. |
| `YOUTUBE_COOKIE_FILE` | Optional bootstrap file | none | The website upload is preferred. |
| `FFMPEG_PATH` | `which ffmpeg` | PATH | Only when ffmpeg is not on PATH. |
| `TUBEPULL_FFMPEG_PATH` | `which ffmpeg` | PATH | Overrides the ffmpeg used by tubepull. |
| `YTDLP_PATH` | `which yt-dlp` | `yt-dlp` | Only when yt-dlp is not on PATH. |
| `MUSIC_CHAT_AUDIO_FALLBACK` | `true` or `false` | `true` | Send chat audio when the call cannot be joined. |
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


## Render

1. Push the repository to GitHub.
2. Create a Blueprint from `render.yaml`, or a Web Service with runtime Docker.
3. Set `DATABASE_URL` and `SESSION_ENCRYPTION_KEYS`.
4. Health check path: `/healthz`.
5. Open the site and enter the bot number.

Notes:

- `plan: starter` is deliberate. The free plan sleeps and kills the session.
- The Docker image includes ffmpeg.
- Render injects `PORT`; the app listens on it.
- The build needs `pnpm-workspace.yaml`, `patches/` and `vendor/`, all copied by the Dockerfile. Skipping them breaks the `@zapo-js/voip` patch or the Termux WebRTC link.

## Railway

1. Create a project from the repository. Railway detects `railway.json` and the Dockerfile.
2. Add a Postgres plugin or use an external database.
3. Set the environment variables from the table above.
4. Set `PUBLIC_BASE_URL` to the Railway domain.
5. Health check: `/healthz`.

Notes:

- Railway injects `PORT` and restarts the container on failure.
- The first deploy can take a few minutes because of the Docker build.
- Enable a volume only if you later add on-disk caches. The session is in Postgres.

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
3. Admin login works.
4. Enter the bot number and get a pair code.
5. Enter the code on the phone.
6. The pairing row becomes `linked`.
7. Send `.play <song>` in a group (after milestone 2/3 adapters are in).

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
| Bot connected but no music | Resolver or VoIP adapter still stubbed | Check the milestone status in the roadmap. |
