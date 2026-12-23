import type { VoipEvents, VoipFeedWatermarks, VoipPort } from '../../ports/voip.ts';

/** Real implementation wraps `waClient.voip` from `@zapo-js/voip`. */
export class VoipNotImplementedError extends Error {
  constructor() {
    super('VoIP adapter is not implemented in the scaffold yet. See docs/ARCHITECTURE.md.');
    this.name = 'VoipNotImplementedError';
  }
}

export class ZapoVoipAdapter implements VoipPort {
  readonly #events: VoipEvents;

  constructor(events: VoipEvents) {
    this.#events = events;
  }

  async startCall(_input: { groupJid: string }): Promise<string> {
    throw new VoipNotImplementedError();
  }

  async acceptCall(_callId: string): Promise<void> {
    throw new VoipNotImplementedError();
  }

  getCall(_callId: string): null {
    return null;
  }

  setExternalAudioMode(_callId: string, _enabled: boolean): void {
    throw new VoipNotImplementedError();
  }

  feedLiveAudio(_callId: string, _samples: Float32Array): number {
    throw new VoipNotImplementedError();
  }

  getLiveBufferMs(_callId: string): number {
    return 0;
  }

  getFeedWatermarksMs(): VoipFeedWatermarks {
    return { pauseMs: 500, resumeMs: 160 };
  }

  async endCall(_callId: string): Promise<void> {
    throw new VoipNotImplementedError();
  }

  /** Forwarded by the zapo adapter once the voip plugin is wired. */
  emitState(call: Parameters<VoipEvents['onCallState']>[0]): void {
    this.#events.onCallState(call);
  }
}
