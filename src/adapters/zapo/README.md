# zapo adapter

This folder is where `zapo-js` + `@zapo-js/voip` get wired in. The scaffold only
ships the port (`src/ports/whatsapp.ts`, `src/ports/voip.ts`) and a stub that
throws a clear "not implemented" error.

## What the real adapter must do

1. Create the Postgres-backed store (`@zapo-js/store-postgres`) with a table
   prefix per bot, as in `zylis-bot-zapo/src/core/zapo-factory.ts`.
2. Create the client with history sync disabled:

   ```ts
   const waClient = new WaClient({
     store,
     sessionId,
     requireFullSync: false,
     history: { enabled: false },
     plugins: [voipPlugin({ maxConcurrentCalls: 1 })],
   });
   ```

3. Request the pair code with `waClient.auth.requestPairingCode(botNumber)` and
   forward `auth_pairing_code`, `auth_paired`, `auth_qr`,
   `auth_pairing_required` to the `WhatsAppConnectionHandlers`.
4. Supervise reconnects with exponential backoff and a keepalive watchdog
   (reference: `scheduleReconnect` and the keepalive timer in the zylis repo).
5. Expose the VoIP methods listed in `src/ports/voip.ts` from
   `waClient.voip` and forward `voip_call_state`, `voip_call_ended`,
   `voip_call_error`.
6. On `logged_out` / `device_removed` / `bad_session`, call
   `onDisconnect(reason)` so the broker marks the pairing row as errored and the
   website can ask for a new pair code.

## No history sync

History sync is deliberately off: it wastes RAM and disk on a low-end server,
and this bot only needs live messages. The store keeps auth/signal state in
Postgres and messages/threads/contacts in memory.
