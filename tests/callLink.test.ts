import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_OFFER,
  CAPABILITY_VIDEO_OFFER,
  callLinkUrl,
  createCallLink,
  joinCallLink,
  parseCallLink,
  previewCallLink,
} from '../src/features/music/callLink.ts';
import type { MusicClient, RawNode } from '../src/commands/compat.ts';

interface Query {
  readonly node: RawNode;
  readonly timeoutMs?: number;
}

function fakeClient(respond: (node: RawNode) => RawNode): { client: MusicClient; queries: Query[] } {
  const queries: Query[] = [];
  const client = {
    lowlevel: {
      async query(node: RawNode, timeoutMs?: number): Promise<RawNode> {
        queries.push({ node, ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
        return respond(node);
      },
      async sendNode(): Promise<void> {
        throw new Error('sendNode is not used by call links');
      },
    },
  } as unknown as MusicClient;
  return { client, queries };
}

function child(node: RawNode, tag: string): RawNode | undefined {
  return Array.isArray(node.content) ? node.content.find((c) => c.tag === tag) : undefined;
}

test('parseCallLink accepts URL forms and bare tokens', () => {
  assert.deepEqual(parseCallLink('https://call.whatsapp.com/video/AbCd1234'), {
    media: 'video',
    token: 'AbCd1234',
    url: 'https://call.whatsapp.com/video/AbCd1234',
  });
  assert.equal(parseCallLink('https://call.whatsapp.com/voice/XyZ_9876')?.media, 'audio');
  assert.equal(parseCallLink('https://call.de1.whatsapp.com/video/Tok12345')?.token, 'Tok12345');
  assert.equal(parseCallLink('https://web.whatsapp.com/call/audio/Tok12345')?.media, 'audio');
  assert.equal(parseCallLink('BareToken123', 'audio')?.media, 'audio');
  assert.equal(parseCallLink(''), null);
  assert.equal(parseCallLink('not a link'), null);
  assert.equal(callLinkUrl('video', 'T'), 'https://call.whatsapp.com/video/T');
});

test('createCallLink sends the link_create IQ and parses the token', async () => {
  const { client, queries } = fakeClient((): RawNode => ({
    tag: 'call',
    attrs: { from: '@call' },
    content: [{ tag: 'link_create', attrs: { token: 'Tok12345678', media: 'video' } }],
  }));
  const link = await createCallLink(client, 'video');
  assert.equal(link.token, 'Tok12345678');
  assert.equal(link.media, 'video');
  assert.equal(link.url, 'https://call.whatsapp.com/video/Tok12345678');

  const sent = queries[0]!.node;
  assert.equal(sent.tag, 'call');
  assert.equal(sent.attrs['to'], ':0@call');
  assert.ok(sent.attrs['id']);
  const action = child(sent, 'link_create');
  assert.ok(action);
  assert.equal(action.attrs['media'], 'video');
});

test('createCallLink refuses an ack without a token', async () => {
  const { client } = fakeClient(() => ({ tag: 'call', attrs: {}, content: [] }));
  await assert.rejects(createCallLink(client, 'video'), /did not return a call-link token/);
});

test('previewCallLink sends link_query and reads the waiting room flags', async () => {
  const { client, queries } = fakeClient((): RawNode => ({
    tag: 'call',
    attrs: {},
    content: [
      {
        tag: 'link_query',
        attrs: { token: 'Tok12345678', media: 'video', link_creator: '111@lid', link_creator_pn: '111@s.whatsapp.net' },
        content: [{ tag: 'waiting_room', attrs: { enabled: '1', is_admin: '0' } }],
      },
    ],
  }));
  const preview = await previewCallLink(client, 'https://call.whatsapp.com/video/Tok12345678');
  assert.equal(preview.creator, '111@lid');
  assert.equal(preview.creatorPn, '111@s.whatsapp.net');
  assert.equal(preview.waitingRoomEnabled, true);
  assert.equal(preview.isAdmin, false);

  const action = child(queries[0]!.node, 'link_query');
  assert.ok(action);
  assert.equal(action.attrs['token'], 'Tok12345678');
  assert.equal(action.attrs['media'], 'video');
});

test('joinCallLink builds the full video join stanza and parses group_info', async () => {
  const { client, queries } = fakeClient((): RawNode => ({
    tag: 'call',
    attrs: {},
    content: [
      {
        tag: 'group_info',
        attrs: { 'call-id': 'CALLID123', 'call-creator': '222@lid', media: 'video' },
        content: [{ tag: 'user', attrs: { jid: '222@lid' } }, { tag: 'user', attrs: { jid: '333@lid' } }],
      },
    ],
  }));
  const joined = await joinCallLink(client, 'https://call.whatsapp.com/video/Tok12345678');
  assert.equal(joined.status, 'admitted');
  if (joined.status === 'admitted') {
    assert.equal(joined.callId, 'CALLID123');
    assert.equal(joined.callCreator, '222@lid');
    assert.equal(joined.media, 'video');
    assert.deepEqual(joined.participants, ['222@lid', '333@lid']);
  }

  const action = child(queries[0]!.node, 'link_join');
  assert.ok(action);
  assert.equal(action.attrs['token'], 'Tok12345678');
  assert.equal(action.attrs['media'], 'video');
  assert.deepEqual(child(action, 'audio')?.attrs, { enc: 'opus', rate: '16000' });
  assert.deepEqual(child(action, 'video')?.attrs, { dec: 'H264', device_orientation: '0' });
  assert.deepEqual(child(action, 'net')?.attrs, { medium: '2' });
  const capability = child(action, 'capability');
  assert.equal(capability?.attrs['ver'], '1');
  assert.deepEqual(Uint8Array.from(capability?.content as Uint8Array), CAPABILITY_VIDEO_OFFER);
});

test('joinCallLink audio join omits the video node and uses the audio capability', async () => {
  const { client, queries } = fakeClient((): RawNode => ({
    tag: 'call',
    attrs: {},
    content: [
      {
        tag: 'group_info',
        attrs: { 'call-id': 'CALLID456', 'call-creator': '222@lid', media: 'audio' },
        content: [],
      },
    ],
  }));
  const joined = await joinCallLink(client, 'https://call.whatsapp.com/audio/Tok12345678');
  assert.equal(joined.status, 'admitted');
  const action = child(queries[0]!.node, 'link_join');
  assert.ok(action);
  assert.equal(action.attrs['media'], 'audio');
  assert.equal(child(action, 'video'), undefined);
  assert.deepEqual(Uint8Array.from(child(action, 'capability')?.content as Uint8Array), CAPABILITY_OFFER);
});

test('joinCallLink reports the waiting room when an admin must admit us', async () => {
  const { client } = fakeClient((): RawNode => ({
    tag: 'call',
    attrs: {},
    content: [
      {
        tag: 'waiting_room',
        attrs: {
          'call-id': 'CALLID789',
          'call-creator': '222@lid',
          'link-token': 'Tok12345678',
          media: 'video',
          enabled: '1',
          is_admin: '0',
        },
        content: [{ tag: 'user', attrs: { jid: '444@lid', state: 'waiting' } }],
      },
    ],
  }));
  const joined = await joinCallLink(client, 'https://call.whatsapp.com/video/Tok12345678');
  assert.equal(joined.status, 'waiting');
  if (joined.status === 'waiting') {
    assert.equal(joined.callId, 'CALLID789');
    assert.equal(joined.waitingRoom.enabled, true);
    assert.deepEqual(joined.waitingRoom.users.map((u) => u.jid), ['444@lid']);
  }
});

test('joinCallLink rejects an ack with neither group_info nor waiting_room', async () => {
  const { client } = fakeClient(() => ({ tag: 'call', attrs: {}, content: [] }));
  await assert.rejects(joinCallLink(client, 'https://call.whatsapp.com/video/Tok12345678'), /not admitted/);
});

test('call links require an adapter with raw stanza access', async () => {
  const bare = {} as MusicClient;
  await assert.rejects(createCallLink(bare, 'video'), /raw stanzas/);
});
