/**
 * Voice-call surface exposed by @zapo-js/voip through the zapo client.
 * Mirrors the calls used by the existing music player so the adapter can be
 * implemented without changing the player service.
 */

export interface VoipCallSnapshot {
  readonly callId: string;
  readonly groupJid: string | null;
  readonly state: string;
}

export interface VoipFeedWatermarks {
  readonly pauseMs: number;
  readonly resumeMs: number;
}

export interface VoipPort {
  /** Start an audio call in a group and return its call id. */
  startCall(input: { groupJid: string }): Promise<string>;
  /** Accept an incoming group call (ring) and return its call id. */
  acceptCall(callId: string): Promise<void>;
  getCall(callId: string): VoipCallSnapshot | null;
  /** Switch the call to externally supplied PCM instead of the mic. */
  setExternalAudioMode(callId: string, enabled: boolean): void;
  /** Feed Float32LE mono 16 kHz samples, returns buffered milliseconds. */
  feedLiveAudio(callId: string, samples: Float32Array): number;
  getLiveBufferMs(callId: string): number;
  getFeedWatermarksMs(): VoipFeedWatermarks;
  endCall(callId: string): Promise<void>;
}

export interface VoipEvents {
  readonly onCallState: (call: {
    callId?: string;
    groupJid?: string;
    state?: string;
    endReason?: string;
  }) => void;
  readonly onCallEnded: (call: {
    callId?: string;
    joinable?: boolean;
    isGroupCall?: boolean;
    groupJid?: string;
  }) => void;
  readonly onCallError: (error: unknown) => void;
}
