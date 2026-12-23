import { MusicQueue, type QueueLimits } from '../../features/music/musicQueueManager.ts';

/** One queue per chat, bounded by the low-end deployment limits. */
export class MusicSessionRegistry {
  readonly #sessions = new Map<string, MusicQueue>();
  readonly #limits: QueueLimits;

  constructor(limits: QueueLimits) {
    this.#limits = limits;
  }

  queueFor(chatJid: string): MusicQueue {
    const existing = this.#sessions.get(chatJid);
    if (existing) return existing;
    const queue = new MusicQueue(this.#limits);
    this.#sessions.set(chatJid, queue);
    return queue;
  }

  dispose(chatJid: string): boolean {
    return this.#sessions.delete(chatJid);
  }

  get size(): number {
    return this.#sessions.size;
  }
}
