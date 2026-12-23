import type { CommandRegistry, PlayerControl, MusicResolver } from '../commands/registry.ts';
import type { MusicSessionRegistry } from './music/sessionRegistry.ts';
import type { IncomingMessage } from '../ports/whatsapp.ts';

export interface DispatchDeps {
  readonly registry: CommandRegistry;
  readonly prefix: string;
  readonly sessions: MusicSessionRegistry;
  readonly resolver: MusicResolver;
  readonly player: PlayerControl;
  readonly sendText: (jid: string, text: string, quote?: unknown) => Promise<void>;
  readonly sendAudio?: (
    jid: string,
    audio: Uint8Array,
    options: { mimetype: string; seconds?: number; quote?: unknown }
  ) => Promise<void>;
}

function jidDigits(jid: string): string {
  return jid.split('@')[0]?.split(':')[0] ?? jid;
}

/** Prefer the PN form when WhatsApp addressed the sender by LID. */
function senderPhone(message: IncomingMessage): string {
  for (const jid of [message.senderJid, message.senderAltJid]) {
    if (jid && jid.endsWith('@s.whatsapp.net')) return jidDigits(jid);
  }
  return jidDigits(message.senderJid);
}

/**
 * Turns an incoming message into a command context.
 * The bot is group only, so direct messages are ignored entirely.
 * Returns true when a command ran, false when the message was ignored.
 */
export async function dispatchMessage(
  deps: DispatchDeps,
  message: IncomingMessage
): Promise<boolean> {
  if (!message.isGroup) return false;
  // Interactive list/button replies carry ids like "cmd:skip".
  const text =
    message.selection?.startsWith('cmd:')
      ? `${deps.prefix}${message.selection.slice('cmd:'.length)}`
      : message.text;
  const parsed = deps.registry.parse(deps.prefix, text);
  if (!parsed) return false;
  const phone = senderPhone(message);
  const sendAudio = deps.sendAudio;
  await parsed.command.run({
    chatJid: message.chatJid,
    senderJid: message.senderJid,
    senderPhone: phone,
    senderName: message.senderName || phone,
    isGroup: true,
    args: parsed.args,
    raw: parsed.args.join(' '),
    prefix: deps.prefix,
    receivedAt: Date.now(),
    ...(message.quote !== undefined ? { quote: message.quote } : {}),
    queue: deps.sessions.queueFor(message.chatJid),
    resolver: deps.resolver,
    player: deps.player,
    reply: (text) => deps.sendText(message.chatJid, text, message.quote),
    ...(sendAudio
      ? {
          sendAudio: (audio, options) =>
            sendAudio(message.chatJid, audio, { ...options, quote: message.quote }),
        }
      : {}),
  });
  return true;
}
