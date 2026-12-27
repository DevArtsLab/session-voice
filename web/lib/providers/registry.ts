import type { Brain, ProviderDef, ProviderId, Session, SessionGroups } from "./types";

export type { Brain, ProviderId, SessionGroups } from "./types";

/** Sentinel for the "No repo (general chat)" repo-dropdown item. */
export const NONE_REPO = "__none__";
/** Sentinel for the "New session" session-dropdown item. */
export const NEW_SESSION_ID = "__new__";

const voiceSessionCaps = {
  needsRepo: true,
  repoOptional: true,
  sessionKind: "voice",
  allowNewSession: true,
  hasModelPicker: true,
  hasVoicePicker: true,
} as const;

export const REGISTRY: readonly ProviderDef[] = [
  {
    id: "devin",
    label: "Devin",
    engine: "devin",
    capabilities: {
      needsRepo: true,
      repoOptional: false,
      sessionKind: "devin",
      allowNewSession: true,
      hasModelPicker: true,
      hasVoicePicker: true,
    },
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    engine: "elevenlabs",
    capabilities: {
      needsRepo: false,
      repoOptional: false,
      sessionKind: "voice",
      allowNewSession: false,
      hasModelPicker: true,
      hasVoicePicker: false,
    },
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    engine: "assistant",
    capabilities: { ...voiceSessionCaps },
  },
  {
    id: "ollama",
    label: "Ollama",
    engine: "assistant",
    capabilities: { ...voiceSessionCaps },
  },
] as const;

export const PROVIDER_IDS = REGISTRY.map((p) => p.id);

export function getProvider(id: ProviderId): ProviderDef {
  const def = REGISTRY.find((p) => p.id === id);
  if (!def) throw new Error(`unknown provider: ${id}`);
  return def;
}

export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === "string" && PROVIDER_IDS.includes(v as ProviderId);
}

/** The legacy agent state machine collapses assistant providers into one lane. */
export function engineFor(id: ProviderId): ProviderDef["engine"] {
  return getProvider(id).engine;
}

/**
 * Derives the active provider id from the legacy (agent, brain) pair.
 * Assistant providers are encoded inside the brain string, not the agent lane.
 */
export function providerForState(
  agent: "devin" | "assistant" | "elevenlabs",
  brain: string,
): ProviderId {
  if (agent === "assistant") {
    const provider = splitBrain(brain).provider;
    return isProviderId(provider) && provider !== "devin" && provider !== "elevenlabs"
      ? provider
      : "openrouter";
  }
  return agent;
}

export function splitBrain(brain: string): Brain {
  const [provider = "", model = ""] = brain.split("|");
  return { provider, model };
}

export function brainKey(provider: string, model: string): string {
  return `${provider}|${model}`;
}

/** Repo value to stamp on a new session; sentinel and empty mean untagged. */
export function sessionRepoTag(cwd: string): string | undefined {
  return cwd && cwd !== NONE_REPO ? cwd : undefined;
}

/** Groups voice sessions for the dropdown: repo-linked first, then untagged. */
export function groupVoiceSessions(sessions: Session[], cwd: string): SessionGroups {
  return {
    linked: sessions.filter((s) => s.repo === cwd),
    unlinked: sessions.filter((s) => !s.repo),
  };
}

/**
 * True when a selected voice session does not belong to the given repo and
 * must be cleared on repo switch. Untagged sessions survive every switch.
 */
export function sessionMismatch(session: Session | undefined, cwd: string): boolean {
  return !!session?.repo && session.repo !== cwd;
}
