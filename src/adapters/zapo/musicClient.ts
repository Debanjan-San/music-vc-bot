import { readFile } from 'node:fs/promises';
import { proto } from 'zapo-js';
import type { WaClient, WaIncomingMessageEvent } from 'zapo-js';
import type {
  GroupMetadataLike,
  GroupParticipant,
  LowLevelLike,
  MusicAudioOptions,
  MusicClient,
  MusicEventSource,
  MusicListPayload,
  MusicMessageSender,
  RawNode,
  VoipCoordinatorLike,
} from '../../commands/compat.ts';

export interface MusicClientDeps {
  readonly getClient: () => WaClient | null;
  readonly isConnected: () => boolean;
  readonly sendText: (jid: string, text: string, quote?: unknown) => Promise<void>;
  readonly sendAudio: (
    jid: string,
    audio: Uint8Array,
    options: { mimetype: string; seconds?: number; quote?: unknown }
  ) => Promise<void>;
}

function audioMime(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'm4a':
    case 'mp4':
      return 'audio/mp4';
    case 'ogg':
    case 'opus':
      return 'audio/ogg; codecs=opus';
    case 'wav':
      return 'audio/wav';
    case 'flac':
      return 'audio/flac';
    default:
      return 'audio/mpeg';
  }
}

function asQuote(value: unknown): WaIncomingMessageEvent | undefined {
  return value !== null && value !== undefined && typeof value === 'object' && 'key' in value
    ? (value as WaIncomingMessageEvent)
    : undefined;
}

class WaSendBuilder implements MusicMessageSender {
  readonly #jid: string;
  readonly #deps: MusicClientDeps;
  #text = '';
  #list: MusicListPayload | null = null;
  #audio: { filePath: string; options: MusicAudioOptions | null } | null = null;
  #quote: unknown = null;

  constructor(jid: string, deps: MusicClientDeps) {
    this.#jid = jid;
    this.#deps = deps;
  }

  text(content: string): this {
    this.#text = content;
    return this;
  }

  list(payload: MusicListPayload): this {
    this.#list = payload;
    return this;
  }

  audio(filePath: string, options?: MusicAudioOptions): this {
    this.#audio = { filePath, options: options ?? null };
    return this;
  }

  reply(quoted: unknown): this {
    this.#quote = quoted;
    return this;
  }

  then<TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.#flush().then(onfulfilled, onrejected);
  }

  async #flush(): Promise<void> {
    const quoted = asQuote(this.#quote);
    if (this.#list) {
      const client = this.#deps.getClient();
      if (!client) throw new Error('WhatsApp client is not connected');
      const payload = this.#list;
      await client.message.send(
        this.#jid,
        {
          listMessage: {
            title: payload.title ?? '',
            description: payload.text ?? ' ',
            buttonText: payload.buttonText ?? 'Open',
            footerText: payload.footer ?? '',
            listType: proto.Message.ListMessage.ListType.SINGLE_SELECT,
            sections: (payload.sections ?? []).map((section) => ({
              title: section.title ?? '',
              rows: (section.rows ?? []).map((row) => ({
                rowId: String(row.id ?? ''),
                title: String(row.title ?? ''),
                ...(row.description ? { description: row.description } : {}),
              })),
            })),
          },
        },
        quoted ? { quote: quoted } : undefined
      );
      return;
    }
    if (this.#audio) {
      const audio = await readFile(this.#audio.filePath);
      const seconds = this.#audio.options?.seconds;
      await this.#deps.sendAudio(this.#jid, audio, {
        mimetype: audioMime(this.#audio.filePath),
        ...(seconds !== undefined ? { seconds } : {}),
        ...(quoted ? { quote: quoted } : {}),
      });
      return;
    }
    await this.#deps.sendText(this.#jid, this.#text, quoted);
  }
}

/**
 * Implements the MusicClient surface the ported zylis engine expects on top
 * of the live zapo WaClient.
 */
export function createMusicClient(deps: MusicClientDeps): MusicClient {
  const pnToLid = new Map<string, string>();

  const requireClient = (): WaClient => {
    const client = deps.getClient();
    if (!client) throw new Error('WhatsApp client is not connected');
    return client;
  };

  const voip = (): VoipCoordinatorLike | undefined =>
    (deps.getClient() as unknown as { voip?: VoipCoordinatorLike } | null)?.voip;

  // The transport node is structurally a RawNode; the cast keeps the music
  // engine free of a direct zapo-js type import.
  const lowlevel = (): LowLevelLike | undefined => {
    const client = deps.getClient();
    if (!client) return undefined;
    const raw = client.lowlevel;
    return {
      query: (node: RawNode, timeoutMs?: number) =>
        raw.query(node as never, timeoutMs) as unknown as Promise<RawNode>,
      sendNode: (node: RawNode) => raw.sendNode(node as never),
    };
  };

  const metadata = async (groupJid: string): Promise<GroupMetadataLike> => {
    const meta = await requireClient().group.queryGroupMetadata(groupJid);
    const participants = meta.participants.map((participant): GroupParticipant => {
      const digits = (participant.phoneNumber ?? participant.jid).split('@')[0]?.split(':')[0];
      if (digits && participant.lid) pnToLid.set(digits, participant.lid);
      return {
        id: participant.jid,
        jid: participant.jid,
        ...(participant.lid ? { lid: participant.lid } : {}),
        ...(participant.phoneNumber ? { phoneNumber: participant.phoneNumber } : {}),
        admin: participant.isSuperAdmin ? 'superadmin' : participant.isAdmin ? 'admin' : null,
      };
    });
    return { participants };
  };

  return {
    get waClient(): MusicEventSource {
      return requireClient() as unknown as MusicEventSource;
    },
    get voip(): VoipCoordinatorLike | undefined {
      return voip();
    },
    get lowlevel(): LowLevelLike | undefined {
      return lowlevel();
    },
    get isOpen(): boolean {
      return deps.isConnected();
    },
    group: { metadata, cachedMetadata: metadata },
    send: (jid: string) => new WaSendBuilder(jid, deps),
    botJid: () => deps.getClient()?.getCredentials()?.meJid ?? '',
    botLid: () => deps.getClient()?.getCredentials()?.meLid ?? '',
    pnToLid: async (jid: string) => {
      const digits = jid.split('@')[0]?.split(':')[0] ?? '';
      return pnToLid.get(digits) ?? jid;
    },
    isVoipMediaAvailable: async () => voip() !== undefined,
  };
}
