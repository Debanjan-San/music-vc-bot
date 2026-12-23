import type { ZapoClientAdapter } from '../compat.ts';
import { formatAlert, formatUsageCard } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { isUserGroupAdmin } from '../compat.ts';
import { MusicPlayerService } from '../../features/music/musicPlayerService.ts';
import { formatDuration } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'vcplay',
    aliases: ['djplay'],
    description: 'Play or queue a song in the group voice chat (silent call, chat audio fallback)',
    usage: '<song name | YouTube URL | playlist URL>',
    examples: ['lofi hip hop', 'https://youtu.be/dQw4w9WgXcQ', 'playlist URL'],
    category: 'music',
    cooldown: 3,
    timeoutMs: 60_000,
  },
  async (ctx) => {
    const query = ctx.raw.trim();
    if (!query) {
      await ctx.reply(
        formatUsageCard({
          command: 'vcplay',
          usage: '<song name | YouTube URL | playlist URL>',
          examples: ['lofi hip hop', 'https://youtu.be/dQw4w9WgXcQ', 'playlist URL'],
          prefix: ctx.prefix,
        })
      );
      return;
    }

    await ctx.react('🎵').catch(() => null);
    const isAdmin =
      ctx.isMod ||
      ctx.isSubMod ||
      (await isUserGroupAdmin(ctx.client, ctx.roomId, ctx.senderPhone));

    const res = await MusicPlayerService.enqueueAndPlay({
      client: ctx.client as unknown as ZapoClientAdapter,
      groupJid: ctx.roomId,
      query,
      requestedBy: ctx.senderName || ctx.senderPhone,
      requestedByPhone: ctx.senderPhone,
      isPrivileged: isAdmin,
    });

    if ('error' in res) {
      await ctx.reply(formatAlert({ emoji: '🚫', message: res.error }));
      return;
    }

    const queuedCount = res.queuedCount ?? 1;

    if ('joinHint' in res && res.joinHint) {
      const label = queuedCount > 1 ? 'Playlist' : 'Track';
      const value =
        queuedCount > 1
          ? `${queuedCount} tracks queued, starting with *${res.track.title}*`
          : `${res.track.title} (queued #${res.position})`;
      await ctx.client.send(ctx.roomId).text(
        `Waiting for Voice Chat\n${label}: ${value}\nNext step: Start a voice chat (or use the running one) and ring me - I will join it and start playing.`
      ).reply(ctx.msg.message());
      return;
    }

    if (queuedCount > 1) {
      await ctx.client.send(ctx.roomId).text(
        `Playlist Queued\nTracks added: ${queuedCount} (first: ${res.track.title})\nControls: ${ctx.prefix}queue · ${ctx.prefix}shuffle · ${ctx.prefix}loop queue · ${ctx.prefix}skip · ${ctx.prefix}pause / ${ctx.prefix}resume`
      ).reply(ctx.msg.message());
      return;
    }

    if (!res.startedNow) {
      await ctx.client.send(ctx.roomId).text(
        `Added to Queue\nTrack: ${res.track.title}\nDuration: ${res.track.durationSec ? formatDuration(res.track.durationSec) : 'Auto'}\nPosition: #${res.position}\nRequested By: ${res.track.requestedBy}`
      ).reply(ctx.msg.message());
    }
  }
);
