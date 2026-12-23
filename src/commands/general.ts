import { defineCommand } from './compat.ts';
import type { BotCommand } from './registry.ts';

export const pingCommand = defineCommand(
  {
    name: 'ping',
    aliases: ['pong'],
    description: 'Check the bot is alive and how long it took to handle this',
    category: 'general',
  },
  async (ctx) => {
    const latencyMs = Math.max(0, Date.now() - ctx.receivedAt);
    await ctx.reply(`Pong! ${latencyMs}ms`);
  }
);

/**
 * Lists every registered command, grouped by category. Takes a getter
 * instead of the registry itself so it can be registered while the
 * registry is still being built.
 */
export function menuCommand(getCommands: () => readonly BotCommand[]) {
  return defineCommand(
    {
      name: 'menu',
      aliases: ['help', 'commands'],
      description: 'List every command and how to use it',
      category: 'general',
    },
    async (ctx) => {
      const commands = [...getCommands()].sort((a, b) => a.name.localeCompare(b.name));

      const musicCommands: BotCommand[] = [];
      const generalCommands: BotCommand[] = [];
      for (const command of commands) {
        if (command.name.startsWith('vc') || ['play', 'skip', 'stop', 'pause', 'resume', 'volume', 'loop', 'shuffle', 'queue', 'nowplaying', 'togglepause', 'stoploop', 'radio'].includes(command.name)) {
          musicCommands.push(command);
        } else {
          generalCommands.push(command);
        }
      }

      const lines: string[] = [];
      if (musicCommands.length > 0) {
        lines.push('🎵 Music');
        for (const command of musicCommands) {
          const usage = command.usage ? ` ${command.usage}` : '';
          lines.push(`${ctx.prefix}${command.name}${usage} · ${command.description}`);
        }
        lines.push('');
      }
      if (generalCommands.length > 0) {
        lines.push('🛠 General');
        for (const command of generalCommands) {
          const usage = command.usage ? ` ${command.usage}` : '';
          lines.push(`${ctx.prefix}${command.name}${usage} · ${command.description}`);
        }
      }
      lines.push('');
      lines.push('Reply to any message with a command, or tap a row in the music player list.');
      await ctx.reply(lines.join('\n'));
    }
  );
}
