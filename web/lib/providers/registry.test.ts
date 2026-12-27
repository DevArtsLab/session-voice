import { describe, expect, it } from "vitest";
import {
  brainKey,
  engineFor,
  getProvider,
  groupVoiceSessions,
  isProviderId,
  NEW_SESSION_ID,
  NONE_REPO,
  providerForState,
  PROVIDER_IDS,
  REGISTRY,
  sessionMismatch,
  sessionRepoTag,
  splitBrain,
} from "./registry";
import type { Session } from "./types";

const session = (id: string, repo?: string): Session =>
  ({ id, title: id, text: "", createdAt: "", repo }) as Session;

describe("registry", () => {
  it("has exactly the four providers in display order", () => {
    expect(PROVIDER_IDS).toEqual(["devin", "elevenlabs", "openrouter", "ollama"]);
  });

  it("every provider has a unique id and a label", () => {
    const ids = new Set(REGISTRY.map((p) => p.id));
    expect(ids.size).toBe(REGISTRY.length);
    for (const p of REGISTRY) expect(p.label.length).toBeGreaterThan(0);
  });

  it("openrouter and ollama share the assistant engine with identical capabilities", () => {
    const or = getProvider("openrouter");
    const ol = getProvider("ollama");
    expect(or.engine).toBe("assistant");
    expect(ol.engine).toBe("assistant");
    expect(or.capabilities).toEqual(ol.capabilities);
  });

  it("devin requires a repo and uses devin sessions", () => {
    const caps = getProvider("devin").capabilities;
    expect(caps.needsRepo).toBe(true);
    expect(caps.repoOptional).toBe(false);
    expect(caps.sessionKind).toBe("devin");
  });

  it("assistant providers allow repo-less chat and voice sessions", () => {
    for (const id of ["openrouter", "ollama"] as const) {
      const caps = getProvider(id).capabilities;
      expect(caps.repoOptional).toBe(true);
      expect(caps.sessionKind).toBe("voice");
      expect(caps.allowNewSession).toBe(true);
    }
  });

  it("elevenlabs has no repo dropdown and no voice picker", () => {
    const caps = getProvider("elevenlabs").capabilities;
    expect(caps.needsRepo).toBe(false);
    expect(caps.hasVoicePicker).toBe(false);
    expect(caps.allowNewSession).toBe(false);
    expect(caps.sessionKind).toBe("voice");
  });

  it("engineFor maps both assistant providers to the shared lane", () => {
    expect(engineFor("devin")).toBe("devin");
    expect(engineFor("elevenlabs")).toBe("elevenlabs");
    expect(engineFor("openrouter")).toBe("assistant");
    expect(engineFor("ollama")).toBe("assistant");
  });
});

describe("providerForState", () => {
  it("passes devin and elevenlabs lanes through", () => {
    expect(providerForState("devin", "")).toBe("devin");
    expect(providerForState("elevenlabs", "")).toBe("elevenlabs");
  });

  it("derives the assistant provider from the brain string", () => {
    expect(providerForState("assistant", "ollama|test-ollama-model:8b")).toBe("ollama");
    expect(providerForState("assistant", "openrouter|free-model")).toBe("openrouter");
  });

  it("falls back to openrouter for an empty or unknown brain", () => {
    expect(providerForState("assistant", "")).toBe("openrouter");
    expect(providerForState("assistant", "bogus|x")).toBe("openrouter");
  });
});

describe("brain helpers", () => {
  it("splits and rejoins losslessly", () => {
    expect(splitBrain("ollama|test-ollama-model:8b")).toEqual({
      provider: "ollama",
      model: "test-ollama-model:8b",
    });
    expect(brainKey("ollama", "test-ollama-model:8b")).toBe("ollama|test-ollama-model:8b");
  });

  it("handles empty input", () => {
    expect(splitBrain("")).toEqual({ provider: "", model: "" });
  });
});

describe("sessionRepoTag", () => {
  it("passes real repo paths through", () => {
    expect(sessionRepoTag("/x/repo")).toBe("/x/repo");
  });

  it("never leaks the no-repo sentinel or empty string", () => {
    expect(sessionRepoTag(NONE_REPO)).toBeUndefined();
    expect(sessionRepoTag("")).toBeUndefined();
  });
});

describe("groupVoiceSessions", () => {
  const sessions = [
    session("a", "/x/repo"),
    session("b"),
    session("c", "/x/other"),
    session("d", "/x/repo"),
  ];

  it("splits repo-linked and untagged sessions", () => {
    const g = groupVoiceSessions(sessions, "/x/repo");
    expect(g.linked.map((s) => s.id)).toEqual(["a", "d"]);
    expect(g.unlinked.map((s) => s.id)).toEqual(["b"]);
  });

  it("sessions of other repos appear in neither group", () => {
    const g = groupVoiceSessions(sessions, "/x/repo");
    expect([...g.linked, ...g.unlinked].map((s) => s.id)).not.toContain("c");
  });

  it("no-repo mode shows only untagged sessions", () => {
    const g = groupVoiceSessions(sessions, NONE_REPO);
    expect(g.linked).toEqual([]);
    expect(g.unlinked.map((s) => s.id)).toEqual(["b"]);
  });
});

describe("sessionMismatch", () => {
  it("flags sessions belonging to another repo", () => {
    expect(sessionMismatch(session("a", "/x/other"), "/x/repo")).toBe(true);
  });

  it("keeps matching and untagged sessions", () => {
    expect(sessionMismatch(session("a", "/x/repo"), "/x/repo")).toBe(false);
    expect(sessionMismatch(session("b"), "/x/repo")).toBe(false);
    expect(sessionMismatch(undefined, "/x/repo")).toBe(false);
  });
});

describe("isProviderId", () => {
  it("accepts registry ids and rejects anything else", () => {
    for (const id of PROVIDER_IDS) expect(isProviderId(id)).toBe(true);
    expect(isProviderId("bogus")).toBe(false);
    expect(isProviderId(NEW_SESSION_ID)).toBe(false);
    expect(isProviderId(undefined)).toBe(false);
  });
});
