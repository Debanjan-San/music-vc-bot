import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'pause',
    description: 'Pause the current music playback',
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const state = musicQueueManager.get(ctx.roomId);
    if (!state || !state.isPlaying) {
      await ctx.reply(formatAlert({ emoji: 'ℹ️', message: 'Nothing is playing right now.' }));
      return;
    }
    if (state.isPaused) {
      await ctx.reply(formatAlert({ emoji: '⏸️', message: 'Playback is already paused.' }));
      return;
    }
    state.isPaused = true;
    await ctx.reply(`Playback Paused\nTrack: ${state.current?.title || 'Unknown'}\nStatus: ⏸️ Paused`);
  }
);
