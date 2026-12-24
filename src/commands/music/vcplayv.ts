import type { ZapoClientAdapter } from '../compat.ts';
import { defineCommand } from '../compat.ts';
import { isUserGroupAdmin } from '../compat.ts';
import { MusicPlayerService } from '../../features/music/musicPlayerService.ts';
import { formatDuration, musicQueueManager } from '../../features/music/musicQueueManager.ts';
import { currentVideoProfile } from '../../features/music/videoLimits.ts';

export default defineCommand(
  {
    name: 'vcplayv',
    aliases: ['vplay', 'playv'],
    description: 'Stream a YouTube video on a WhatsApp call link (bot replies with the link; open it to watch)',
    usage: '<song name | YouTube URL>',
    examples: ['lofi hip hop', 'https://youtu.be/dQw4w9WgXcQ'],
    category: 'music',
    cooldown: 5,
    timeoutMs: 120_000,
  },
  async (ctx) => {
    const profile = currentVideoProfile();
    if (!profile.allowVideo) {
      await ctx.reply('📺 Video streaming is disabled on this server. Use vcplay for audio in the voice chat.');
      return;
    }

    const query = ctx.raw.trim();
    if (!query) {
      await ctx.reply(`Invalid usage. Example: ${ctx.prefix}vcplayv lofi hip hop`);
      return;
    }

    await ctx.react('📺').catch(() => null);
    const isAdmin =
      ctx.isMod ||
      ctx.isSubMod ||
      (await isUserGroupAdmin(ctx.client, ctx.roomId, ctx.senderPhone));

    const state = musicQueueManager.get(ctx.roomId);
    if (state?.djOnly && !isAdmin) {
      await ctx.reply('🚫 DJ-only mode is enabled in this group. Only admins can stream video.');
      return;
    }

    const res = await MusicPlayerService.startVideoLink({
      client: ctx.client as unknown as ZapoClientAdapter,
      groupJid: ctx.roomId,
      query,
      requestedBy: ctx.senderName || ctx.senderPhone,
      requestedByPhone: ctx.senderPhone,
    });

    if ('error' in res) {
      await ctx.reply(`🚫 ${res.error}`);
      return;
    }

    await ctx.client.send(ctx.roomId).text(
      [
        '📺 Video stream ready',
        `🎬 ${res.track.title}${res.track.durationSec ? ` (${formatDuration(res.track.durationSec)})` : ''}`,
        `Quality: ${profile.label} (max ${formatDuration(profile.maxDurationSec)} on this server)`,
        `🔗 Watch here: ${res.link}`,
        'Open the link to join the call - the video starts when the first person joins.',
        `Stop anytime with ${ctx.prefix}vcstop`,
      ].join('\n')
    ).reply(ctx.msg.message());
  }
);
