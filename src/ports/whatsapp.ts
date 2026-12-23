/**
 * Transport-facing WhatsApp surface. The zapo adapter implements this in
 * milestone 1; commands and services only depend on this interface.
 */

export interface IncomingMessage {
  readonly id: string;
  readonly chatJid: string;
  readonly senderJid: string;
  /** Alternate addressing for the sender: PN when the chat is LID-addressed. */
  readonly senderAltJid?: string;
  /** Sender display name from the stanza, when present. */
  readonly senderName?: string;
  /** Selected row/button id from an interactive reply. */
  readonly selection?: string;
  readonly text: string;
  readonly isGroup: boolean;
  readonly mentionedMe: boolean;
  /** Opaque reference to the original stanza, used to quote it in replies. */
  readonly quote?: unknown;
}

export interface PairingCode {
  readonly code: string;
  readonly expiresAt: number;
}

export interface WhatsAppConnectionHandlers {
  readonly onMessage: (message: IncomingMessage) => Promise<void>;
  readonly onPairingCode: (pairing: PairingCode) => Promise<void>;
  readonly onPaired: () => Promise<void>;
  readonly onDisconnect: (reason: string) => Promise<void>;
}

export interface WhatsAppStatus {
  readonly connected: boolean;
  readonly paired: boolean;
  readonly meJid: string | null;
}

export interface AudioSendOptions {
  readonly mimetype: string;
  readonly seconds?: number;
  readonly quote?: unknown;
}

export interface WhatsAppPort {
  connect(handlers: WhatsAppConnectionHandlers): Promise<void>;
  requestPairingCode(phone: string): Promise<PairingCode>;
  sendText(jid: string, text: string, quote?: unknown): Promise<void>;
  sendAudio(jid: string, audio: Uint8Array, options: AudioSendOptions): Promise<void>;
  status(): WhatsAppStatus;
  /** Logs the session out, wipes its stored credentials and starts a fresh one. */
  resetSession(): Promise<void>;
  disconnect(): Promise<void>;
}
