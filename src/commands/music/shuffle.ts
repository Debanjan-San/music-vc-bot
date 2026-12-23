import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'shuffle',
    aliases: ['shufle', 'mix'],
    description: 'Shuffle the upcoming music queue (great for playlists)',
    category: 'music',
    cooldown: 3,
  },
  async (ctx) => {
    const state = musicQueueManager.get(ctx.roomId);
    if (!state || state.queue.length < 2) {
      await ctx.reply(
        formatAlert({ emoji: '🔀', message: 'I need at least 2 queued tracks to shuffle.' })
      );
      return;
    }

    for (let i = state.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.queue[i], state.queue[j]] = [state.queue[j]!, state.queue[i]!];
    }

    await ctx.reply(`Queue Shuffled\nTracks: ${state.queue.length} upcoming\nNext up: ${state.queue[0]?.title ?? '-'}`);
  }
);
