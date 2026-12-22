declare module "*/browser-voice.js" {
  export const SpeechRecognition: any;
  export function createRecognizer(opts: any): any;
  export function speak(text: string): Promise<any>;
  export function listen(opts?: { onInterim?: (t: string) => void }): Promise<string>;
  export function stopAll(): void;
  export function stopSpeaking(): void;
  export function setVoiceName(uri: string): void;
  export function apiFetch(input: string, init?: RequestInit): Promise<Response>;
  export function ask(
    system: string,
    messages: { role: string; content: string }[],
    brain?: { provider: string; model: string },
  ): Promise<string>;
  export function llmProviders(): Promise<
    { provider: string; model: string; label: string; available: boolean }[]
  >;
  export function initBrainSelect(el: any): Promise<void>;
}

declare module "*/elevenlabs-client.js" {
  export const Conversation: any;
  export const Scribe: any;
  export const RealtimeEvents: any;
  export const CommitStrategy: any;
}
