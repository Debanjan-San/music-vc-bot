import type { ZapoClientAdapter } from '../compat.ts';
import { defineCommand } from '../compat.ts';
import { MusicPlayerService } from '../../features/music/musicPlayerService.ts';

export default defineCommand(
  {
    name: 'vcstop',
    aliases: ['vstop'],
    description: 'Stop the call-link video stream in this group and leave the call',
    category: 'music',
    admin: true,
    cooldown: 3,
  },
  async (ctx) => {
    const stopped = await MusicPlayerService.stopVideoLink(
      ctx.client as unknown as ZapoClientAdapter,
      ctx.roomId
    );
    if (!stopped) {
      await ctx.reply('ℹ️ No active video link stream in this group.');
      return;
    }
    await ctx.reply('📺 Video stream stopped. The bot left the call.');
  }
);
