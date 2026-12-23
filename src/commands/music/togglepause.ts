import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'togglepause',
    aliases: ['playpause'],
    description: 'Toggle between pausing and resuming the current music playback',
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const res = musicQueueManager.togglePause(ctx.roomId);
    if (!res.ok) {
      await ctx.reply(formatAlert({ emoji: 'ℹ️', message: res.reason }));
      return;
    }

    await ctx.reply(
      `${res.isPaused ? 'Playback Paused' : 'Playback Resumed'}\nTrack: ${res.title}\nStatus: ${res.isPaused ? '⏸️ Paused' : '▶️ Playing'}`
    );
  }
);
