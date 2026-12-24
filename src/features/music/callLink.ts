/**
 * WhatsApp call links: create, preview and join reusable
 * `https://call.whatsapp.com/<media>/<token>` URLs.
 *
 * The stanza shapes mirror WhatsApp Web call signaling, as implemented by
 * Baileys (`lib/Socket/chats.js` createCallLink) and whatsapp-rust
 * (`wacore/src/stanza/group_call.rs`). All requests are IQs addressed to the
 * `@call` server through the raw-node escape hatch:
 *
 *   create:  <call id to="@call"><link_create media/></call>
 *   preview: <call id to="@call"><link_query token media/></call>
 *   join:    <call id to="@call"><link_join token media>
 *              <audio enc="opus" rate="16000"/>
 *              <video dec="H264" device_orientation="0"/>   (video only)
 *              <net medium="2"/>
 *              <capability ver="1">bytes</capability>
 *            </link_join></call>
 *
 * The join ack answers like an initial group-call offer ack: it carries
 * `<group_info call-id call-creator media ...>` when admitted, or a
 * `<waiting_room call-id call-creator link-token media enabled is_admin>` when
 * an admin still has to admit this endpoint.
 */
import { randomBytes } from 'node:crypto';
import type { MusicClient, RawNode } from '../../commands/compat.ts';

export type CallLinkMedia = 'audio' | 'video';

export interface CallLink {
  readonly token: string;
  readonly media: CallLinkMedia;
  readonly url: string;
}

export interface CallLinkPreview {
  readonly token: string;
  readonly media: CallLinkMedia;
  readonly creator: string;
  readonly creatorPn?: string;
  readonly waitingRoomEnabled: boolean;
  readonly isAdmin: boolean;
}

export interface WaitingRoomUser {
  readonly jid: string;
  readonly pn?: string;
  readonly state: string;
}

export interface WaitingRoom {
  readonly callId: string;
  readonly callCreator: string;
  readonly linkToken: string;
  readonly media: CallLinkMedia;
  readonly enabled: boolean;
  readonly isAdmin: boolean;
  readonly users: readonly WaitingRoomUser[];
}

export type CallLinkJoin =
  | {
      readonly status: 'admitted';
      readonly callId: string;
      readonly callCreator: string;
      readonly media: CallLinkMedia;
      readonly participants: readonly string[];
      readonly waitingRoom?: WaitingRoom;
    }
  | {
      readonly status: 'waiting';
      readonly callId: string;
      readonly callCreator: string;
      readonly media: CallLinkMedia;
      readonly waitingRoom: WaitingRoom;
    };

/** Capability blobs from whatsapp-rust `wacore/src/stanza/call.rs`. */
export const CAPABILITY_OFFER = Uint8Array.from([0x01, 0x05, 0xf7, 0x09, 0xe0, 0xbb, 0x13]);
export const CAPABILITY_VIDEO_OFFER = Uint8Array.from([0x01, 0x05, 0xf7, 0x09, 0xe0, 0xbb, 0x53]);

/**
 * The call service address as zapo-js must spell it. On the wire a bare
 * `@call` is a JID pair with an empty user (Baileys/whatsmeow encode it that
 * way) and the server silently drops the stanza when it arrives as a plain
 * string. zapo's encoder only takes the JID-pair path when the user part is
 * non-empty or a device suffix is present, so `:0@call` (empty user, device
 * 0) is used: it encodes to the identical JID pair with an empty user.
 * Verified live: the server answers `<ack class="call">` only for this form.
 */
const CALL_SERVER_JID = ':0@call';

export function callLinkUrl(media: CallLinkMedia, token: string): string {
  return `https://call.whatsapp.com/${media}/${token}`;
}

/**
 * Parses a call link URL (or bare token). Accepts the `call.whatsapp.com`,
 * regional `call.*.whatsapp.com` and `web.whatsapp.com/call` forms.
 */
export function parseCallLink(
  input: string,
  fallbackMedia: CallLinkMedia = 'video'
): { media: CallLinkMedia; token: string; url: string } | null {
  const text = input.trim();
  if (!text) return null;
  const match =
    /^https:\/\/(?:call(?:\.[a-z0-9.-]+)?\.whatsapp\.com|web\.whatsapp\.com\/call)\/(voice|audio|video)\/([A-Za-z0-9_-]+)/i.exec(
      text
    );
  if (match) {
    const media: CallLinkMedia = match[1]!.toLowerCase() === 'video' ? 'video' : 'audio';
    const token = match[2]!;
    return { media, token, url: callLinkUrl(media, token) };
  }
  if (/^[A-Za-z0-9_-]{8,}$/.test(text)) {
    return { media: fallbackMedia, token: text, url: callLinkUrl(fallbackMedia, text) };
  }
  return null;
}

function requestId(): string {
  // 32 uppercase hex chars, the stanza-id format WhatsApp call signaling uses.
  return randomBytes(16).toString('hex').toUpperCase();
}

function findChild(node: RawNode, tag: string): RawNode | undefined {
  if (!Array.isArray(node.content)) return undefined;
  return node.content.find((child) => child.tag === tag);
}

function children(node: RawNode, tag: string): readonly RawNode[] {
  if (!Array.isArray(node.content)) return [];
  return node.content.filter((child) => child.tag === tag);
}

function requireLowlevel(client: MusicClient): NonNullable<MusicClient['lowlevel']> {
  if (!client.lowlevel) {
    throw new Error('This adapter does not expose raw stanzas, so call links are unavailable.');
  }
  return client.lowlevel;
}

function asMedia(value: string | undefined, fallback: CallLinkMedia): CallLinkMedia {
  if (value === 'video') return 'video';
  if (value === 'audio' || value === 'voice') return 'audio';
  return fallback;
}

function callRequest(action: RawNode): RawNode {
  return { tag: 'call', attrs: { id: requestId(), to: CALL_SERVER_JID }, content: [action] };
}

/** Creates a reusable call link; the first joiner starts the call. */
export async function createCallLink(
  client: MusicClient,
  media: CallLinkMedia = 'video',
  timeoutMs = 15_000
): Promise<CallLink> {
  const ack = await requireLowlevel(client).query(
    callRequest({ tag: 'link_create', attrs: { media } }),
    timeoutMs
  );
  const child = findChild(ack, 'link_create');
  const token = child?.attrs['token'];
  if (!token) throw new Error('WhatsApp did not return a call-link token.');
  const ackMedia = asMedia(child?.attrs['media'], media);
  return { token, media: ackMedia, url: callLinkUrl(ackMedia, token) };
}

/** Looks a link up without joining: creator, waiting room and admin flags. */
export async function previewCallLink(
  client: MusicClient,
  link: string,
  timeoutMs = 15_000
): Promise<CallLinkPreview> {
  const parsed = parseCallLink(link);
  if (!parsed) throw new Error(`Not a call link: ${link}`);
  const ack = await requireLowlevel(client).query(
    callRequest({ tag: 'link_query', attrs: { token: parsed.token, media: parsed.media } }),
    timeoutMs
  );
  const child = findChild(ack, 'link_query');
  if (!child) throw new Error('WhatsApp did not answer the call-link query.');
  const waiting = findChild(child, 'waiting_room');
  return {
    token: child.attrs['token'] ?? parsed.token,
    media: asMedia(child.attrs['media'], parsed.media),
    creator: child.attrs['link_creator'] ?? '',
    ...(child.attrs['link_creator_pn'] ? { creatorPn: child.attrs['link_creator_pn'] } : {}),
    waitingRoomEnabled: waiting?.attrs['enabled'] === '1' || waiting?.attrs['enabled'] === 'true',
    isAdmin: waiting?.attrs['is_admin'] === '1' || waiting?.attrs['is_admin'] === 'true',
  };
}

function parseWaitingRoom(node: RawNode): WaitingRoom {
  return {
    callId: node.attrs['call-id'] ?? '',
    callCreator: node.attrs['call-creator'] ?? '',
    linkToken: node.attrs['link-token'] ?? '',
    media: asMedia(node.attrs['media'], 'audio'),
    enabled: node.attrs['enabled'] === '1' || node.attrs['enabled'] === 'true',
    isAdmin: node.attrs['is_admin'] === '1' || node.attrs['is_admin'] === 'true',
    users: children(node, 'user').map((user) => ({
      jid: user.attrs['jid'] ?? '',
      ...(user.attrs['user_pn'] ? { pn: user.attrs['user_pn'] } : {}),
      state: user.attrs['state'] ?? '',
    })),
  };
}

/**
 * Requests admission through a call link. Returns the call identity from the
 * ack; when a waiting room is in play the caller must wait for an admin admit
 * (`waiting_room_update`) before media can start.
 */
export async function joinCallLink(
  client: MusicClient,
  link: string,
  options: { video?: boolean; timeoutMs?: number } = {}
): Promise<CallLinkJoin> {
  const parsed = parseCallLink(link);
  if (!parsed) throw new Error(`Not a call link: ${link}`);
  const media: CallLinkMedia = options.video === false ? 'audio' : parsed.media;
  const capability = media === 'video' ? CAPABILITY_VIDEO_OFFER : CAPABILITY_OFFER;

  const action: RawNode = {
    tag: 'link_join',
    attrs: { token: parsed.token, media },
    content: [
      { tag: 'audio', attrs: { enc: 'opus', rate: '16000' } },
      ...(media === 'video'
        ? [{ tag: 'video', attrs: { dec: 'H264', device_orientation: '0' } } satisfies RawNode]
        : []),
      { tag: 'net', attrs: { medium: '2' } },
      { tag: 'capability', attrs: { ver: '1' }, content: capability },
    ],
  };

  const ack = await requireLowlevel(client).query(callRequest(action), options.timeoutMs ?? 20_000);
  const waiting = findChild(ack, 'waiting_room');
  const group = findChild(ack, 'group_info');
  if (!waiting && !group) {
    throw new Error('The call-link join was not admitted and has no waiting room.');
  }
  const waitingRoom = waiting ? parseWaitingRoom(waiting) : undefined;
  const callId = waitingRoom?.callId ?? group?.attrs['call-id'] ?? '';
  const callCreator = waitingRoom?.callCreator ?? group?.attrs['call-creator'] ?? '';
  const ackMedia = waitingRoom?.media ?? asMedia(group?.attrs['media'], media);

  if (waitingRoom && waitingRoom.enabled && !group) {
    return { status: 'waiting', callId, callCreator, media: ackMedia, waitingRoom };
  }
  const participants = group
    ? children(group, 'user').map((user) => user.attrs['jid'] ?? '')
    : [];
  return {
    status: 'admitted',
    callId,
    callCreator,
    media: ackMedia,
    participants,
    ...(waitingRoom ? { waitingRoom } : {}),
  };
}
