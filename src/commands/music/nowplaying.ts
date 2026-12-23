import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { formatDuration, musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'nowplaying',
    aliases: ['np'],
    description: 'Show the currently playing track and progress',
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const state = musicQueueManager.get(ctx.roomId);
    if (!state || !state.current) {
      await ctx.reply(formatAlert({ emoji: 'ℹ️', message: 'Nothing is playing right now.' }));
      return;
    }

    const elapsedSec = state.startedAtMs ? Math.floor((Date.now() - state.startedAtMs) / 1000) : 0;
    const durStr = state.current.durationSec
      ? `${formatDuration(elapsedSec)} / ${formatDuration(state.current.durationSec)}`
      : formatDuration(elapsedSec);

    const modeText = state.mode === 'voip' ? 'Group Voice Call' : 'Group Chat Audio';
    await ctx.client.send(ctx.roomId).text(
      `${state.isPaused ? 'Paused' : 'Now Playing'}\nTrack: ${state.current.title}\nProgress: ${durStr}\nRequested By: ${state.current.requestedBy}\nMode: ${modeText}\nSettings: Vol ${state.volume}% • Loop ${state.loopMode}`
    ).reply(ctx.msg.message());
  }
);
