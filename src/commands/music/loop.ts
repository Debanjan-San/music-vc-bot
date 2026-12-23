import { defineCommand } from '../compat.ts';
import { musicQueueManager, type LoopMode } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'loop',
    aliases: ['repeat'],
    description: 'Set music repeat mode (off, track, or queue)',
    usage: '<off|track|queue>',
    examples: ['track', 'queue', 'off'],
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const arg = (ctx.args[0] || '').toLowerCase();
    if (arg !== 'off' && arg !== 'track' && arg !== 'queue') {
      await ctx.reply(`Invalid usage. Example: ${ctx.prefix}loop track`);
      return;
    }
    const mode = musicQueueManager.setLoopMode(ctx.roomId, arg as LoopMode);
    const label = mode === 'track' ? '🔂 Track' : mode === 'queue' ? '🔁 Queue' : '🚫 Off';
    await ctx.reply(`Loop Mode Updated\nLoop Mode: ${label}`);
  }
);
