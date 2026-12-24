/**
 * Compatibility layer between the ported zylis music engine and this bot.
 *
 * The music code was written against `ZapoClientAdapter` and the zylis command
 * framework. This file defines the exact subset it needs so the engine stays
 * portable and can be wired to the zapo adapter in src/adapters/zapo.
 */
import type { BotCommand, CommandContext as BotCommandContext } from './registry.ts';

// ---------------------------------------------------------------------------
// WhatsApp client facade
// ---------------------------------------------------------------------------

export interface GroupParticipant {
  readonly id: string;
  readonly jid?: string;
  readonly lid?: string;
  readonly phoneNumber?: string;
  readonly admin?: string | null;
}

export interface GroupMetadataLike {
  readonly participants: readonly GroupParticipant[];
}

export interface VoipCallHandle {
  readonly state?: string;
  readonly stateData?: {
    readonly state?: string;
    readonly endReason?: string;
  };
}

/** Mirrors the @zapo-js/voip coordinator methods the music engine calls. */
export interface VoipCoordinatorLike {
  startCall(options: {
    groupJid: string;
    participants: readonly { jid: string }[];
    isVideo?: boolean;
  }): Promise<string>;
  acceptCall(callId: string): Promise<void>;
  joinCall(callId: string): Promise<void>;
  leaveCall(callId: string): Promise<void>;
  getCall(callId: string): VoipCallHandle | null | undefined;
  getCalls(): readonly (VoipCallHandle & { readonly callId: string; readonly groupJid?: string })[];
  setExternalAudioMode(callId: string, enabled: boolean): void;
  feedLiveAudio(callId: string, samples: Float32Array): number;
  getLiveBufferMs(callId: string): number;
  getFeedWatermarksMs(): { pauseMs: number; resumeMs: number };
  /** Video plane, when the voip build supports it. */
  setVideoEnabled?(callId: string, enabled: boolean): Promise<void> | void;
  setScreenShare?(callId: string, enabled: boolean): Promise<void> | void;
  feedLiveVideo?(callId: string, unit: Uint8Array, timestampUs: number): number;
  requestVideoKeyFrame?(callId: string, ssrc?: number): boolean;
}

// ---------------------------------------------------------------------------
// Raw stanza escape hatch (call links and other control-plane IQs)
// ---------------------------------------------------------------------------

/** Minimal structural copy of the transport's binary node. */
export interface RawNode {
  tag: string;
  attrs: Record<string, string>;
  content?: RawNode[] | Uint8Array | string;
}

/** The `client.lowlevel` subset used for control-plane IQs. */
export interface LowLevelLike {
  query(node: RawNode, timeoutMs?: number): Promise<RawNode>;
  sendNode(node: RawNode): Promise<void>;
}

/** The player only subscribes to events on the underlying WaClient. */
export interface MusicEventSource {
  on(event: string, listener: (...args: never[]) => void): void;
  off(event: string, listener: (...args: never[]) => void): void;
}

export interface MusicListRow {
  readonly id?: string;
  readonly title?: string;
  readonly description?: string;
}

export interface MusicListSection {
  readonly title?: string;
  readonly rows?: readonly MusicListRow[];
}

export interface MusicListPayload {
  readonly title?: string;
  readonly text?: string;
  readonly footer?: string;
  readonly buttonText?: string;
  readonly sections?: readonly MusicListSection[];
}

export interface MusicAudioOptions {
  readonly ptt?: boolean;
  readonly seconds?: number;
}

export interface MusicMessageSender extends PromiseLike<void> {
  text(content: string): MusicMessageSender;
  list(payload: MusicListPayload): MusicMessageSender;
  audio(filePath: string, options?: MusicAudioOptions): MusicMessageSender;
  reply(quoted: unknown): MusicMessageSender;
}

export interface MusicGroupApi {
  metadata(groupJid: string): Promise<GroupMetadataLike>;
  cachedMetadata(groupJid: string): Promise<GroupMetadataLike>;
}

export interface MusicClient {
  readonly waClient: MusicEventSource;
  readonly voip: VoipCoordinatorLike | undefined;
  readonly isOpen: boolean;
  readonly group: MusicGroupApi;
  /** Raw node send/query, when the adapter exposes it (call links need it). */
  readonly lowlevel?: LowLevelLike | undefined;
  send(jid: string): MusicMessageSender;
  botJid(): string;
  botLid(): string;
  pnToLid(jid: string): Promise<string>;
  isVoipMediaAvailable(): Promise<boolean>;
}

/** The ported code refers to this name; keep it as an alias. */
export type ZapoClientAdapter = MusicClient;

export class SimpleSendBuilder implements MusicMessageSender {
  readonly #deliver: (jid: string, text: string) => Promise<void>;
  readonly #jid: string;
  #text = '';

  constructor(deliver: (jid: string, text: string) => Promise<void>, jid: string) {
    this.#deliver = deliver;
    this.#jid = jid;
  }

  text(content: string): this {
    this.#text = content;
    return this;
  }

  /** Scaffold stand-in: the real adapter sends an interactive list. */
  list(payload: MusicListPayload): this {
    this.#text = [payload.title, payload.text, payload.footer].filter(Boolean).join('\n\n');
    return this;
  }

  /** Scaffold stand-in: the real adapter uploads the audio file. */
  audio(filePath: string, _options?: MusicAudioOptions): this {
    this.#text = `Audio ready: ${filePath}`;
    return this;
  }

  reply(_quoted: unknown): this {
    return this;
  }

  then<TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.#deliver(this.#jid, this.#text).then(onfulfilled, onrejected);
  }
}

/** Group-admin check used by play/skip. */
export async function isUserGroupAdmin(
  client: MusicClient,
  groupId: string,
  userPhone: string
): Promise<boolean> {
  if (!groupId.endsWith('@g.us')) return false;
  try {
    const meta = await client.group.cachedMetadata(groupId);
    const digits = userPhone.replace(/[^0-9]/g, '');
    return meta.participants.some((participant) => {
      const jidDigits = (participant.jid ?? participant.id).split('@')[0]?.split(':')[0] ?? '';
      const phoneDigits = (participant.phoneNumber ?? '').split('@')[0]?.split(':')[0] ?? '';
      const matches = jidDigits === digits || phoneDigits === digits;
      return matches && (participant.admin === 'admin' || participant.admin === 'superadmin');
    });
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Command framework facade
// ---------------------------------------------------------------------------

export interface MusicCommandConfig {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly description?: string;
  readonly usage?: string;
  readonly examples?: readonly string[];
  readonly category?: string;
  readonly cooldown?: number;
  readonly timeoutMs?: number;
  readonly admin?: boolean;
}

export interface MusicCommandMessage {
  message(): unknown;
}

export interface MusicCommandContext {
  readonly client: MusicClient;
  readonly roomId: string;
  readonly senderPhone: string;
  readonly senderName: string;
  readonly args: readonly string[];
  readonly raw: string;
  readonly prefix: string;
  /** Epoch ms when the message was dispatched, used by ping. */
  readonly receivedAt: number;
  readonly isMod: boolean;
  readonly isSubMod: boolean;
  readonly msg: MusicCommandMessage;
  reply(text: string): Promise<void>;
  react(emoji: string): Promise<void>;
}

export interface MusicCommandDefinition {
  readonly config: MusicCommandConfig;
  readonly execute: (context: MusicCommandContext) => Promise<void>;
}

export function defineCommand(
  options: MusicCommandConfig,
  execute: (context: MusicCommandContext) => Promise<void>
): MusicCommandDefinition {
  return { config: options, execute };
}

// ---------------------------------------------------------------------------
// Bridge to the bot registry
// ---------------------------------------------------------------------------

export interface MusicRuntime {
  readonly client: MusicClient;
  readonly prefix: string;
  readonly react?: (roomId: string, emoji: string) => Promise<void>;
}

export function toBotCommand(
  definition: MusicCommandDefinition,
  runtime: MusicRuntime
): BotCommand {
  const { config } = definition;
  return {
    name: config.name,
    ...(config.aliases ? { aliases: config.aliases } : {}),
    description: config.description ?? '',
    ...(config.usage ? { usage: config.usage } : {}),
    async run(context: BotCommandContext): Promise<void> {
      await definition.execute(buildMusicContext(context, runtime));
    },
  };
}

function buildMusicContext(
  context: BotCommandContext,
  runtime: MusicRuntime
): MusicCommandContext {
  return {
    client: runtime.client,
    roomId: context.chatJid,
    senderPhone: context.senderPhone,
    senderName: context.senderName,
    args: [...context.args],
    raw: context.raw,
    prefix: context.prefix || runtime.prefix,
    receivedAt: context.receivedAt,
    isMod: false,
    isSubMod: false,
    msg: { message: () => context.quote ?? null },
    reply: context.reply,
    async react(emoji: string): Promise<void> {
      await runtime.react?.(context.chatJid, emoji);
    },
  };
}
