import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { formatDuration, musicQueueManager } from '../../features/music/musicQueueManager.ts';

const PAGE_SIZE = 10;

export default defineCommand(
  {
    name: 'queue',
    aliases: ['q'],
    description: 'View the group music queue (paginated for big groups)',
    usage: '[page]',
    examples: ['1', '2'],
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const state = musicQueueManager.get(ctx.roomId);
    if (!state || (!state.current && state.queue.length === 0)) {
      await ctx.reply(
        formatAlert({ emoji: '🎵', message: `The music queue is empty. Use *${ctx.prefix}vcplay <song | playlist URL>* to add tracks!` })
      );
      return;
    }

    const totalPages = Math.max(1, Math.ceil(state.queue.length / PAGE_SIZE));
    const pageRaw = Number.parseInt(ctx.args[0] || '1', 10);
    const page = Number.isFinite(pageRaw) ? Math.min(totalPages, Math.max(1, pageRaw)) : 1;
    const start = (page - 1) * PAGE_SIZE;
    const slice = state.queue.slice(start, start + PAGE_SIZE);

    const lines = slice.map(
      (t, i) =>
        `${start + i + 1}. *${t.title}* (${t.durationSec ? formatDuration(t.durationSec) : 'Auto'}) · ${t.requestedBy}`
    );

    const totalSec =
      (state.current?.durationSec ?? 0) +
      state.queue.reduce((acc, t) => acc + (t.durationSec || 0), 0);

    const nowPlayingLine = state.current
      ? `Now Playing: ${state.current.title} (${state.current.durationSec ? formatDuration(state.current.durationSec) : 'Auto'})\n`
      : '';
    const settingsLine = `Vol ${state.volume}% • Loop ${state.loopMode} • Total ${formatDuration(totalSec)}`;
    const upNextLine = lines.length > 0 ? `Up Next (${state.queue.length}):\n${lines.join('\n')}` : 'Up Next (0): No upcoming tracks.';
    await ctx.client.send(ctx.roomId).text(
      `Music Queue (Page ${page}/${totalPages})\n${nowPlayingLine}${upNextLine}\n${settingsLine}`
    ).reply(ctx.msg.message());
  }
);
