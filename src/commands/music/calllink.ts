import { defineCommand } from '../compat.ts';
import {
  createCallLink,
  joinCallLink,
  parseCallLink,
  previewCallLink,
} from '../../features/music/callLink.ts';

function usage(prefix: string): string {
  return [
    'Call Links',
    `${prefix}vclink             create a video call link`,
    `${prefix}vclink audio       create an audio call link`,
    `${prefix}vclink preview <link>`,
    `${prefix}vclink join <link>`,
  ].join('\n');
}

export default defineCommand(
  {
    name: 'vclink',
    aliases: ['calllink'],
    description: 'Create, preview or join a WhatsApp call link (video by default)',
    usage: '[audio | preview <link> | join <link>]',
    examples: ['', 'audio', 'join https://call.whatsapp.com/video/AbCd1234'],
    category: 'music',
    cooldown: 5,
  },
  async (ctx) => {
    const sub = (ctx.args[0] ?? '').toLowerCase();

    if (sub === 'preview') {
      const link = ctx.args.slice(1).join(' ').trim();
      if (!parseCallLink(link)) {
        await ctx.reply(usage(ctx.prefix));
        return;
      }
      try {
        const preview = await previewCallLink(ctx.client, link);
        await ctx.reply(
          [
            'Call Link Preview',
            `Media: ${preview.media}`,
            `Creator: ${preview.creator || 'unknown'}`,
            `Waiting room: ${preview.waitingRoomEnabled ? 'on' : 'off'}`,
            `You are admin: ${preview.isAdmin ? 'yes' : 'no'}`,
          ].join('\n')
        );
      } catch (error) {
        await ctx.reply(`Could not preview that link: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }

    if (sub === 'join') {
      const link = ctx.args.slice(1).join(' ').trim();
      if (!parseCallLink(link)) {
        await ctx.reply(usage(ctx.prefix));
        return;
      }
      try {
        const joined = await joinCallLink(ctx.client, link, { video: true });
        if (joined.status === 'waiting') {
          await ctx.reply(
            `Waiting Room\nAn admin of this call link has to admit me before I can join.\nCall: ${joined.callId}`
          );
          return;
        }
        let joinedCall = false;
        if (ctx.client.voip) {
          try {
            await ctx.client.voip.joinCall(joined.callId);
            joinedCall = true;
          } catch (error) {
            console.warn(
              `[calllink] admitted but voip join failed: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
        await ctx.reply(
          [
            'Call Link Joined',
            `Media: ${joined.media}`,
            `Call: ${joined.callId}`,
            `Creator: ${joined.callCreator || 'unknown'}`,
            `Participants: ${joined.participants.length}`,
            `Media engine: ${joinedCall ? 'attached' : 'not attached (join manually or retry) '}`,
          ].join('\n')
        );
      } catch (error) {
        await ctx.reply(`Could not join that link: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }

    if (sub !== '' && sub !== 'audio' && sub !== 'video') {
      await ctx.reply(usage(ctx.prefix));
      return;
    }

    try {
      const link = await createCallLink(ctx.client, sub === 'audio' ? 'audio' : 'video');
      await ctx.reply(
        [
          `${link.media === 'video' ? 'Video' : 'Audio'} Call Link`,
          link.url,
          'Share it: the first person to open it starts the call.',
        ].join('\n')
      );
    } catch (error) {
      await ctx.reply(`Could not create a call link: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
);
