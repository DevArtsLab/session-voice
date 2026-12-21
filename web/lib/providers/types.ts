import type { Session, Workdir } from "@/lib/api";

export type ProviderId = "devin" | "elevenlabs" | "openrouter" | "ollama";
export type EngineKind = "devin" | "elevenlabs" | "assistant";
export type SessionKind = "devin" | "voice" | "none";

export interface ProviderCapabilities {
  /** Show the repo dropdown. */
  needsRepo: boolean;
  /** Offer the "No repo (general chat)" item. */
  repoOptional: boolean;
  /** Which session list the session dropdown shows, or none. */
  sessionKind: SessionKind;
  /** Allow starting a brand-new session from the dropdown / voice. */
  allowNewSession: boolean;
  /** Show the model picker. */
  hasModelPicker: boolean;
  /** Show the voice picker (spoken replies). */
  hasVoicePicker: boolean;
}

export interface ProviderDef {
  id: ProviderId;
  label: string;
  engine: EngineKind;
  capabilities: ProviderCapabilities;
}

export interface SessionGroups {
  linked: Session[];
  unlinked: Session[];
}

export interface Brain {
  provider: string;
  model: string;
}

export type { Session, Workdir };
