import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'resume',
    aliases: ['unpause'],
    description: 'Resume paused music playback',
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const state = musicQueueManager.get(ctx.roomId);
    if (!state || !state.isPlaying) {
      await ctx.reply(formatAlert({ emoji: 'ℹ️', message: 'Nothing is playing right now.' }));
      return;
    }
    if (!state.isPaused) {
      await ctx.reply(formatAlert({ emoji: '▶️', message: 'Playback is not paused.' }));
      return;
    }
    state.isPaused = false;
    await ctx.reply(`Playback Resumed\nTrack: ${state.current?.title || 'Unknown'}\nStatus: ▶️ Playing`);
  }
);
