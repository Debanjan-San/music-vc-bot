import type { CommandRegistry } from '../registry.ts';
import { toBotCommand } from '../compat.ts';
import type { MusicRuntime } from '../compat.ts';
import calllink from './calllink.ts';
import loop from './loop.ts';
import nowplaying from './nowplaying.ts';
import radio from './radio.ts';
import pause from './pause.ts';
import play from './play.ts';
import queue from './queue.ts';
import resume from './resume.ts';
import shuffle from './shuffle.ts';
import skip from './skip.ts';
import stop from './stop.ts';
import stoploop from './stoploop.ts';
import togglepause from './togglepause.ts';
import volume from './volume.ts';
import vcplayv from './vcplayv.ts';
import vcstop from './vcstop.ts';

export const musicCommandDefinitions = [
  play,
  skip,
  stop,
  pause,
  resume,
  togglepause,
  queue,
  nowplaying,
  volume,
  loop,
  stoploop,
  shuffle,
  radio,
  calllink,
  vcplayv,
  vcstop,
] as const;

export function registerMusicCommands(registry: CommandRegistry, runtime: MusicRuntime): void {
  for (const definition of musicCommandDefinitions) {
    registry.register(toBotCommand(definition, runtime));
  }
}
