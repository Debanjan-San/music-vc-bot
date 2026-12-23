import { formatUsageCard } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'volume',
    aliases: ['vol'],
    description: 'Set music playback volume (10 to 200%)',
    usage: '<10-200>',
    examples: ['80', '120'],
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const state = musicQueueManager.getOrCreate(ctx.roomId);
    const val = Number.parseInt(ctx.args[0] || '', 10);
    if (!Number.isFinite(val) || val < 10 || val > 200) {
      await ctx.reply(
        formatUsageCard({
          command: 'volume',
          usage: '<10-200>',
          examples: ['80', '120'],
          prefix: ctx.prefix,
        })
      );
      return;
    }
    state.volume = val;
    await ctx.reply(`Volume Updated\nVolume: 🔊 ${val}%\nEffect: Applied immediately`);
  }
);
