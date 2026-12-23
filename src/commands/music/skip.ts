import { formatAlert } from '../../shared/message.ts';
import { defineCommand } from '../compat.ts';
import { isUserGroupAdmin } from '../compat.ts';
import { MusicPlayerService } from '../../features/music/musicPlayerService.ts';
import { MUSIC_LIMITS, musicQueueManager } from '../../features/music/musicQueueManager.ts';

export default defineCommand(
  {
    name: 'skip',
    aliases: ['next', 'voteskip'],
    description: 'Skip the current track (instant for admins/requester, vote-skip for members)',
    category: 'music',
    cooldown: 2,
  },
  async (ctx) => {
    const state = musicQueueManager.get(ctx.roomId);
    if (!state || !state.isPlaying || !state.current) {
      await ctx.reply(formatAlert({ emoji: 'ℹ️', message: 'Nothing is playing right now.' }));
      return;
    }

    const isAdmin =
      ctx.isMod ||
      ctx.isSubMod ||
      state.current.requestedByPhone === ctx.senderPhone ||
      (await isUserGroupAdmin(ctx.client, ctx.roomId, ctx.senderPhone));

    if (isAdmin) {
      const title = state.current.title;
      MusicPlayerService.skip(ctx.roomId);
      await ctx.reply(`Track Skipped\nSkipped: ${title}\nBy: ${ctx.senderName || ctx.senderPhone}`);
      return;
    }

    state.skipVotes.add(ctx.senderPhone);
    const votes = state.skipVotes.size;
    if (votes >= MUSIC_LIMITS.VOTE_SKIP_THRESHOLD) {
      const title = state.current.title;
      MusicPlayerService.skip(ctx.roomId);
      await ctx.reply(`Vote-Skip Passed\nSkipped: ${title}\nVotes: ${votes}/${MUSIC_LIMITS.VOTE_SKIP_THRESHOLD}`);
      return;
    }

    await ctx.reply(
      formatAlert({
        emoji: '🗳️',
        message: `Vote to skip *${state.current.title}*: ${votes}/${MUSIC_LIMITS.VOTE_SKIP_THRESHOLD} votes.`,
      })
    );
  }
);
