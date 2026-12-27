import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/api";
import { startAssistantConversation } from "./assistant";
import { NONE_REPO } from "./registry";

const mocks = vi.hoisted(() => ({ ask: vi.fn() }));

vi.mock("@/lib/browser-voice.js", () => ({ ask: mocks.ask }));

const session = (repo?: string): Session =>
  ({ id: "s1", title: "title", text: "session text", createdAt: "", repo }) as Session;

const shell = () =>
  ({
    log: vi.fn(),
    logLive: vi.fn(),
    clearLive: vi.fn(),
    setStatus: vi.fn(),
    speakReply: vi.fn(),
    voiceLoop: vi.fn(async () => { }),
    stopBrowserVoice: vi.fn(),
    isBrowserRunning: vi.fn(() => true),
    setBrowserRunning: vi.fn(),
    setEndVisible: vi.fn(),
    beginTranscript: vi.fn(),
    saveConversationIfDirty: vi.fn(),
    endElevenConversation: vi.fn(async () => { }),
    browserVoiceSupported: vi.fn(async () => true),
    getPrompts: vi.fn(async () => ({
      companion_system: "companion {session_title} {session_text}",
      voice_chat_system: "general {session_title} {session_text}",
    })),
    voiceMutedRef: { current: false },
    micMutedRef: { current: false },
  }) as any;

const brain = { provider: "openrouter", model: "model" };

describe("startAssistantConversation", () => {
  beforeEach(() => {
    mocks.ask.mockReset();
    mocks.ask.mockResolvedValue("answer");
  });

  it("uses the no-tool general prompt in no-repo mode", async () => {
    await startAssistantConversation(session(), brain, "brain", shell(), "hello", {
      cwd: NONE_REPO,
    });
    const [system, messages, options] = mocks.ask.mock.calls[0];
    expect(system).toBe("general title session text");
    expect(messages[0]).toEqual({ role: "user", content: "hello" });
    expect(options).toMatchObject({ tools: false, cwd: undefined });
  });

  it("uses the companion prompt and enables tools with a repo", async () => {
    await startAssistantConversation(
      session("/x/repo"),
      brain,
      "brain",
      shell(),
      "hello",
      {
        cwd: "/x/repo",
      },
    );
    const [system, messages, options] = mocks.ask.mock.calls[0];
    expect(system).toBe("companion title session text");
    expect(messages[0]).toEqual({ role: "user", content: "hello" });
    expect(options).toMatchObject({ tools: true, cwd: "/x/repo" });
  });

  it("lets explicit no-repo mode win over a tagged session", async () => {
    await startAssistantConversation(
      session("/x/repo"),
      brain,
      "brain",
      shell(),
      "hello",
      {
        cwd: NONE_REPO,
      },
    );
    const [system, , options] = mocks.ask.mock.calls[0];
    expect(system).toBe("general title session text");
    expect(options).toMatchObject({ tools: false, cwd: undefined });
  });

  it("keeps the canned opening only for unseeded sessions", async () => {
    await startAssistantConversation(session(), brain, "brain", shell(), undefined, {
      cwd: NONE_REPO,
    });
    const [, messages] = mocks.ask.mock.calls[0];
    expect(messages[0].content).toContain("In one sentence");
  });
});
