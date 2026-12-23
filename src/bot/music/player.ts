import type { PlayerControl } from '../../commands/registry.ts';
import type { MusicTrack } from '../../features/music/musicQueueManager.ts';

/**
 * Placeholder until milestone 3 wires the ffmpeg + VoIP player.
 * Keeping it behind PlayerControl lets commands and the dispatcher be tested
 * without a WhatsApp connection.
 */
export class ScaffoldPlayer implements PlayerControl {
  readonly #nowPlaying = new Map<string, MusicTrack>();

  async play(chatJid: string, track: MusicTrack): Promise<void> {
    this.#nowPlaying.set(chatJid, track);
  }

  async skip(chatJid: string): Promise<MusicTrack | null> {
    const track = this.#nowPlaying.get(chatJid) ?? null;
    this.#nowPlaying.delete(chatJid);
    return track;
  }

  async stop(chatJid: string): Promise<void> {
    this.#nowPlaying.delete(chatJid);
  }

  pause(_chatJid: string): boolean {
    return false;
  }

  resume(_chatJid: string): boolean {
    return false;
  }

  nowPlaying(chatJid: string): MusicTrack | null {
    return this.#nowPlaying.get(chatJid) ?? null;
  }
}
