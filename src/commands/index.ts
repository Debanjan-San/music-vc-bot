import { menuCommand, pingCommand } from './general.ts';
import { toBotCommand } from './compat.ts';
import type { MusicRuntime } from './compat.ts';
import { CommandRegistry } from './registry.ts';

export function createDefaultCommandRegistry(runtime: MusicRuntime): CommandRegistry {
  const registry = new CommandRegistry();
  registry.register(toBotCommand(pingCommand, runtime));
  registry.register(toBotCommand(menuCommand(() => registry.list()), runtime));
  return registry;
}
