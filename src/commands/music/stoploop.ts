import { defineCommand } from '../compat.ts';
import { musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'stoploop',
    aliases: ['loopoff'],
    description: 'Turn off music loop / repeat mode',
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    musicQueueManager.setLoopMode(ctx.roomId, 'off');
    await ctx.reply('Loop Stopped\nLoop Mode: 🚫 Off');
  }
);
