import { afterAll, describe, expect, it, vi } from "vitest";

class FakeAudio {
  static instances: FakeAudio[] = [];
  paused = false;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public src: string) {
    FakeAudio.instances.push(this);
  }

  play() {
    return new Promise<void>(() => { });
  }

  pause() {
    this.paused = true;
  }
}

const speechSynthesisMock = {
  getVoices: vi.fn(() => []),
  cancel: vi.fn(),
  speak: vi.fn(),
  resume: vi.fn(),
  onvoiceschanged: null,
};

const storage = new Map<string, string>();
const fetchMock = vi.fn(async (_input?: RequestInfo, _init?: RequestInit) => ({
  ok: true,
  status: 200,
  blob: async () => new Blob(["audio"]),
  json: async () => ({}),
}));

vi.stubGlobal("window", {
  SpeechRecognition: class { },
  speechSynthesis: speechSynthesisMock,
});
vi.stubGlobal("speechSynthesis", speechSynthesisMock);
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
});
vi.stubGlobal("location", { hash: "", search: "", pathname: "/" });
vi.stubGlobal("history", { replaceState: vi.fn() });
vi.stubGlobal("document", { getElementById: vi.fn(() => null) });
vi.stubGlobal("Audio", FakeAudio);
vi.stubGlobal("fetch", fetchMock);

afterAll(() => vi.unstubAllGlobals());

describe("stopSpeaking", () => {
  it("resolves interrupted Piper playback without falling back to browser speech", async () => {
    const voice = await import("./browser-voice.js");
    voice.setVoiceName("piper:test");
    const pending = voice.speak("hello");
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));

    voice.stopSpeaking();

    await expect(pending).resolves.toBeNull();
    expect(FakeAudio.instances[0].paused).toBe(true);
    expect(speechSynthesisMock.speak).not.toHaveBeenCalled();
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
  });
});
