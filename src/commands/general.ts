import type { BotCommand } from './registry.ts';

export const pingCommand: BotCommand = {
  name: 'ping',
  aliases: ['pong'],
  description: 'Check the bot is alive and how long it took to handle this',
  async run(context): Promise<void> {
    const latencyMs = Math.max(0, Date.now() - context.receivedAt);
    await context.reply(`Pong! ${latencyMs}ms`);
  },
};

/**
 * Groups commands by category and renders a compact menu.
 */
export function menuCommand(getCommands: () => readonly BotCommand[]): BotCommand {
  return {
    name: 'menu',
    aliases: ['help', 'commands'],
    description: 'List every command and how to use it',
    async run(context): Promise<void> {
      const commands = [...getCommands()].sort((a, b) => a.name.localeCompare(b.name));

      const musicCommands: BotCommand[] = [];
      const generalCommands: BotCommand[] = [];
      for (const command of commands) {
        if (command.name.startsWith('vc') || ['play', 'skip', 'stop', 'pause', 'resume', 'volume', 'loop', 'shuffle', 'queue', 'nowplaying', 'togglepause', 'stoploop'].includes(command.name)) {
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
          lines.push(`${context.prefix}${command.name}${usage} · ${command.description}`);
        }
        lines.push('');
      }
      if (generalCommands.length > 0) {
        lines.push('🛠 General');
        for (const command of generalCommands) {
          const usage = command.usage ? ` ${command.usage}` : '';
          lines.push(`${context.prefix}${command.name}${usage} · ${command.description}`);
        }
      }
      lines.push('');
      lines.push('Reply to any message with a command, or tap a row in the music player list.');
      await context.reply(lines.join('\n'));
    },
  };
}
