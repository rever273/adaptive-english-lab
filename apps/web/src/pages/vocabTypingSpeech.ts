type Clip = (signal: AbortSignal) => Promise<Blob | null>;

let speech: AbortController | undefined;

export function stopVocabSpeech(): void {
  speech?.abort();
  speech = undefined;
}

/** One playback sequence across both Vocabulary Typing stages and speech providers. */
export async function playVocabSpeech(...clips: Clip[]): Promise<void> {
  stopVocabSpeech();
  const controller = new AbortController();
  const { signal } = controller;
  speech = controller;
  try {
    for (const load of clips) {
      if (signal.aborted) break;
      try {
        const blob = await load(signal);
        if (blob && !signal.aborted) await playClip(blob, signal);
      } catch {
        // A missing or blocked clip may still be followed by the next provider's clip.
      }
    }
  } finally {
    if (speech === controller) speech = undefined;
  }
}

async function playClip(blob: Blob, signal: AbortSignal): Promise<void> {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const cancel = () => {
    audio.pause();
    finish();
  };
  audio.addEventListener("ended", finish);
  audio.addEventListener("error", finish);
  signal.addEventListener("abort", cancel);
  try {
    await Promise.race([audio.play().then(() => done), done]);
  } finally {
    signal.removeEventListener("abort", cancel);
    audio.removeEventListener("ended", finish);
    audio.removeEventListener("error", finish);
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}
