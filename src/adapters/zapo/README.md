# zapo adapter

Back to [README](../../../README.md) · Hosting: [../../../docs/DEPLOY.md](../../../docs/DEPLOY.md) · Design: [../../../docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md)

This folder holds the live WhatsApp adapter: `zapo-js` plus `@zapo-js/voip`, wired to the Postgres-backed store in `adapter.ts`, with the music engine facade in `musicClient.ts` (`createMusicClient`).

## How it is wired

1. The store is `@zapo-js/store-postgres` with table prefix `zapo_music_`, created through `createStore` with every persistence domain on Postgres and messages, threads, and contacts in memory.
2. The client is created with history sync disabled:

   ```ts
   const waClient = new WaClient({
     store,
     sessionId,
     requireFullSync: false,
     history: { enabled: false },
     plugins: [voipPlugin({ maxConcurrentCalls: 1 })],
   });
   ```

3. Pair codes come from `client.auth.requestPairingCode(phone)`. The events `auth_pairing_code`, `auth_paired`, `auth_qr`, and `auth_pairing_required` are forwarded to the pairing broker, which writes the code into Postgres for the website to display.
4. Reconnects are supervised with exponential backoff. The worker lease is the hard guard: a second instance cannot hold the session.
5. `waClient.voip` is exposed to the music engine through `createMusicClient` (start, accept, join, leave, external-audio feed, watermarks, group metadata, LID mapping).
6. On `logged_out`, `device_removed`, or `bad_session`, the broker marks the pairing row errored and the website offers a fresh pair code. The reset button calls `client.logout()` and starts an unpaired client.

## No history sync

History sync is deliberately off. It wastes RAM and disk on a low-end server, and this bot only needs live messages. Auth and Signal state live in Postgres; messages, threads, and contacts stay in memory.
