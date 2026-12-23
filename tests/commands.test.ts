import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchMessage } from '../src/bot/dispatch.ts';
import { createDefaultCommandRegistry } from '../src/commands/index.ts';
import type { BotCommand, CommandContext } from '../src/commands/registry.ts';
import type { IncomingMessage } from '../src/ports/whatsapp.ts';
import { SimpleSendBuilder } from '../src/commands/compat.ts';
import type { MusicClient } from '../src/commands/compat.ts';

function stubMusicClient(): MusicClient {
  return {
    waClient: { on: () => undefined, off: () => undefined },
    voip: undefined,
    isOpen: false,
    group: {
      metadata: async () => ({ participants: [] }),
      cachedMetadata: async () => ({ participants: [] }),
    },
    send: (jid: string) => new SimpleSendBuilder(async () => undefined, jid),
    botJid: () => '',
    botLid: () => '',
    pnToLid: async (jid: string) => jid,
    isVoipMediaAvailable: async () => false,
  };
}

function setup() {
  const registry = createDefaultCommandRegistry({ client: stubMusicClient(), prefix: '.' });
  const replies: string[] = [];
  return {
    registry,
    replies,
    deps: {
      registry,
      prefix: '.',
      sendText: async (_jid: string, text: string) => {
        replies.push(text);
      },
    },
  };
}

function message(text: string, isGroup = true): IncomingMessage {
  return {
    id: 'msg-1',
    chatJid: '120363@g.us',
    senderJid: '1555@s.whatsapp.net',
    text,
    isGroup,
    mentionedMe: false,
    quote: { key: { id: 'quoted-1' } },
  };
}

test('registry parses prefixed commands with arguments', () => {
  const { registry } = setup();
  registry.register({
    name: 'echo',
    description: 'echo args',
    async run() {
      return;
    },
  });
  const parsed = registry.parse('.', '.echo hello world');
  assert.equal(parsed?.command.name, 'echo');
  assert.deepEqual(parsed?.args, ['hello', 'world']);
  assert.equal(registry.parse('.', 'hello'), null);
  assert.equal(registry.parse('.', '.nope'), null);
  assert.equal(registry.parse('.', '.'), null);
  assert.equal(registry.find('pong')?.name, 'ping');
});

test('duplicate command names are rejected', () => {
  const { registry } = setup();
  assert.throws(() => registry.register(registry.find('ping')!), /already registered/);
});

test('dispatch fills the command context, including the quote', async () => {
  const { registry, deps } = setup();
  let captured: CommandContext | null = null;
  const probe: BotCommand = {
    name: 'probe',
    description: 'captures the context',
    async run(context) {
      captured = context;
    },
  };
  registry.register(probe);
  await dispatchMessage(deps, message('.probe one  two'));
  assert.ok(captured);
  const context = captured as CommandContext;
  assert.equal(context.chatJid, '120363@g.us');
  assert.equal(context.prefix, '.');
  assert.equal(context.raw, 'one two');
  assert.deepEqual(context.args, ['one', 'two']);
  assert.deepEqual(context.quote, { key: { id: 'quoted-1' } });
});

test('ping replies with latency', async () => {
  const { deps, replies } = setup();
  const handled = await dispatchMessage(deps, message('.ping'));
  assert.equal(handled, true);
  assert.match(replies[0] ?? '', /^Pong! \d+ms$/);
});

test('menu lists commands grouped by category', async () => {
  const { deps, replies } = setup();
  await dispatchMessage(deps, message('.menu'));
  const menu = replies[0] ?? '';
  assert.match(menu, /🛠 General/);
  assert.match(menu, /\.ping · Check the bot is alive/);
  assert.match(menu, /\.menu · List every command/);
});

test('direct messages are ignored because the bot is group only', async () => {
  const { deps, replies } = setup();
  const handled = await dispatchMessage(deps, message('.ping', false));
  assert.equal(handled, false);
  assert.equal(replies.length, 0);
});

test('non-command messages are ignored', async () => {
  const { deps, replies } = setup();
  assert.equal(await dispatchMessage(deps, message('just chatting')), false);
  assert.equal(replies.length, 0);
});
