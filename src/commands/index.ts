import { menuCommand, pingCommand } from './general.ts';
import { CommandRegistry } from './registry.ts';

export function createDefaultCommandRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registry.register(pingCommand);
  registry.register(menuCommand(() => registry.list()));
  return registry;
}
