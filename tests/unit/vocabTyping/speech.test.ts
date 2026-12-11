import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playVocabSpeech, stopVocabSpeech } from "../../../apps/web/src/pages/vocabTypingSpeech";

const clips: FakeAudio[] = [];
class FakeAudio extends EventTarget {
  constructor() {
    super();
    clips.push(this);
  }
  play = vi.fn(async () => {});
  pause = vi.fn();
  load = vi.fn();
  removeAttribute = vi.fn();
}

beforeEach(() => {
  clips.length = 0;
  vi.stubGlobal("Audio", FakeAudio);
});
afterEach(() => {
  stopVocabSpeech();
  vi.unstubAllGlobals();
});

const blob = new Blob(["audio"]);

describe("Vocabulary Typing speech", () => {
  it("waits for ElevenLabs playback to end before starting Piper", async () => {
    const piper = vi.fn(async () => blob);
    const playing = playVocabSpeech(async () => blob, piper);
    await vi.waitFor(() => expect(clips).toHaveLength(1));
    expect(piper).not.toHaveBeenCalled();
    clips[0]!.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(clips).toHaveLength(2));
    clips[1]!.dispatchEvent(new Event("ended"));
    await playing;
  });

  it("stops an old playing clip immediately and cancels its queued sentence when Listen is pressed", async () => {
    const queued = vi.fn(async () => blob);
    const old = playVocabSpeech(async () => blob, queued);
    await vi.waitFor(() => expect(clips).toHaveLength(1));
    const replay = playVocabSpeech(async () => blob);
    expect(clips[0]!.pause).toHaveBeenCalledOnce();
    await old;
    expect(queued).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(clips).toHaveLength(2));
    stopVocabSpeech();
    await replay;
    expect(clips[1]!.pause).toHaveBeenCalledOnce();
  });

  it("ignores a response for a departed card even if the provider finishes after cancellation", async () => {
    let resolve!: (blob: Blob) => void;
    const pending = new Promise<Blob>((done) => { resolve = done; });
    const load = vi.fn((_signal: AbortSignal) => pending);
    const playing = playVocabSpeech(load);
    stopVocabSpeech();
    expect(load.mock.calls[0]![0].aborted).toBe(true);
    resolve(blob);
    await playing;
    expect(clips).toHaveLength(0);
  });
});
