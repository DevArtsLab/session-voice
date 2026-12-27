import type { MutableRefObject } from "react";

/**
 * Services the shell (the React component tree) provides to provider runtimes.
 * Provider modules never import React state directly; they receive these
 * capabilities when the shell invokes them, which keeps providers isolated
 * and independently testable.
 */
export interface ShellServices {
  /** Append a permanent line to the conversation log. */
  log(who: string, msg: string): void;
  /** Append or replace the in-progress (interim transcript) line. */
  logLive(who: string, msg: string): void;
  /** Drop all interim lines. */
  clearLive(): void;
  /** Status line next to the activity dot; empty string clears. */
  setStatus(msg: string): void;
  /** Speak a reply aloud unless muted; markdown already stripped. */
  speakReply(text: string): Promise<void>;
  /** Run the shared listen/think/speak loop until stopped. */
  voiceLoop(opening: string, send: (heard: string) => Promise<unknown>): Promise<void>;
  /** Stop the shared voice loop and any in-flight speech. */
  stopBrowserVoice(): void;
  /** Whether the shared voice loop is currently running. */
  isBrowserRunning(): boolean;
  /** Mark the shared voice loop as running or stopped. */
  setBrowserRunning(on: boolean): void;
  /** Show or hide the End/Mute controls. */
  setEndVisible(on: boolean): void;
  /** Start a fresh transcript file for a new conversation. */
  beginTranscript(title: string | null, sessionId?: string): void;
  /** Whether the log is currently being tracked for transcript save. */
  isTranscriptActive(): boolean;
  /** Persist the current conversation transcript if it has unsaved lines. */
  saveConversationIfDirty(): Promise<void>;
  /** End the live ElevenLabs conversation, if any. */
  endElevenConversation(): Promise<void>;
  /** Browser speech recognition + synthesis available in this browser. */
  browserVoiceSupported(): Promise<boolean>;
  /** Prompt templates, fetched once and cached. */
  getPrompts(): Promise<Record<string, string>>;
  /** Ref mirror of voiceMuted for use inside long-running loops. */
  voiceMutedRef: MutableRefObject<boolean>;
  /** Ref mirror of micMuted for use inside long-running loops. */
  micMutedRef: MutableRefObject<boolean>;
}
