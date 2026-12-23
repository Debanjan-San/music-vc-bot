import type { ZapoClientAdapter } from '../compat.ts';
import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { MusicPlayerService } from '../../features/music/musicPlayerService.ts';

export default defineCommand(
  {
    name: 'stop',
    aliases: ['leave', 'dc'],
    description: 'Stop music, clear the group queue, and leave the voice call',
    category: 'music',
    admin: true,
    cooldown: 3,
  },
  async (ctx) => {
    const stopped = await MusicPlayerService.stop(
      ctx.client as unknown as ZapoClientAdapter,
      ctx.roomId
    );
    if (!stopped) {
      await ctx.reply(formatAlert({ emoji: 'ℹ️', message: 'No active music session in this group.' }));
      return;
    }
    await ctx.reply('Music Stopped\nQueue: Cleared\nVoice Call: Left session cleanly');
  }
);
