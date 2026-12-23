export interface CommandContext {
  readonly chatJid: string;
  readonly senderJid: string;
  /** International phone digits of the sender, LID resolved when possible. */
  readonly senderPhone: string;
  /** Display name of the sender, falls back to the phone digits. */
  readonly senderName: string;
  readonly isGroup: boolean;
  readonly args: readonly string[];
  /** Everything after the command name, joined. */
  readonly raw: string;
  /** Active command prefix, for usage text. */
  readonly prefix: string;
  /** Epoch ms when the message was dispatched, used by ping. */
  readonly receivedAt: number;
  /** Original stanza reference, for quoting. */
  readonly quote?: unknown;
  readonly reply: (text: string) => Promise<void>;
}

export interface BotCommand {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly ownerOnly?: boolean;
  run(context: CommandContext): Promise<void>;
}

export class CommandRegistry {
  readonly #commands = new Map<string, BotCommand>();

  register(command: BotCommand): void {
    for (const name of [command.name, ...(command.aliases ?? [])]) {
      const key = name.toLowerCase();
      if (this.#commands.has(key)) throw new Error(`command already registered: ${key}`);
      this.#commands.set(key, command);
    }
  }

  find(name: string): BotCommand | undefined {
    return this.#commands.get(name.toLowerCase());
  }

  list(): readonly BotCommand[] {
    return [...new Set(this.#commands.values())];
  }

  parse(prefix: string, text: string): { command: BotCommand; args: string[] } | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith(prefix)) return null;
    const rest = trimmed.slice(prefix.length).trim();
    if (!rest) return null;
    const parts = rest.split(/\s+/);
    const head = parts[0];
    if (!head) return null;
    const command = this.find(head);
    if (!command) return null;
    return { command, args: parts.slice(1) };
  }
}
