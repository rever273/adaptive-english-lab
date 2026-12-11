import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiRequestError, addVocabulary, createVocabSession, fetchContextLoopStatus, fetchVocabPractice, fetchVocabulary, fetchWordLessons, patchVocabulary, removeVocabulary, vocabularyWordSpeech, type VocabEntry, type ContextLoopStatus, type VocabPracticeStatus, type WordLessonListResponse } from "../api";
import { ContextLoop } from "./ContextLoop";
import { WordImage } from "../components/WordImage";
import { Practice } from "./Practice";
import { WordLesson } from "./WordLesson";
import { WordTable } from "../components/WordPicker";
import { VocabularyExpressions } from "./VocabularyExpressions";
import { Kbd, isTextField, useKeys } from "../components/hotkeys";

/** the value after it has stopped changing for `ms` (search as you type without a request per keystroke) */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const POS = ["noun", "verb", "adjective", "adverb", "preposition", "conjunction", "pronoun", "determiner", "phrase", "phrasal verb", "idiom", "other"];
const LEVEL_NAME: Record<string, string> = { A1: "beginner", A2: "elementary", B1: "intermediate", B2: "upper intermediate", C1: "advanced", C2: "proficient" };
/** the six CEFR levels as six blocks: A1 fills one, C2 fills all six; the blocks run from green to red */
const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
const AI_TIP = "Written by the local AI. Edit it to make it yours.";

/** text written by the AI is simply shown in blue (with a tooltip); the learner's own text is plain */
function Txt({ text, source, empty }: { text: string; source: "user" | "ai_draft" | null; empty: string }) {
  if (!text) return <span className="muted">{empty}</span>;
  return source === "ai_draft" ? <span className="ai-text" title={AI_TIP}>{text}</span> : <>{text}</>;
}

/**
 * The word with a small card that opens on hover or keyboard focus: the actions (edit, remove) and the facts that do not fit in the table.
 * The card is fixed to the screen, so the table's own scrolling never clips it, and stays open while the pointer is on it.
 */
function WordMenu({ trigger, footer, children }: { trigger: ReactNode; footer: ReactNode; children: ReactNode }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keep = () => { if (timer.current) clearTimeout(timer.current); };
  const show = (el: HTMLElement) => {
    keep();
    const r = el.getBoundingClientRect();
    setAt({ top: Math.min(r.bottom - 2, window.innerHeight - 260), left: Math.max(8, Math.min(r.left + r.width / 2 - 140, window.innerWidth - 296)) });
  };
  const hide = () => {
    keep();
    timer.current = setTimeout(() => setAt(null), 160);
  };
  useEffect(() => keep, []);
  return (
    <span className="word-menu" tabIndex={0} onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={hide} onFocus={(e) => show(e.currentTarget)} onBlur={hide}>
      {trigger}
      {at && createPortal(
        <div className="word-card" style={{ top: at.top, left: at.left }} onMouseEnter={keep} onMouseLeave={hide} onFocus={keep} onBlur={hide}>
          {children}
          <div className="word-card-actions">{footer}</div>
        </div>,
        document.body,
      )}
    </span>
  );
}

/** the word with six small blocks under it, filled up to its level (A1 = one, C2 = six); hovering shows the level */
function Word({ w }: { w: VocabEntry }) {
  const n = w.level ? LEVELS.indexOf(w.level) + 1 : 0;
  if (n === 0) return <strong className="word">{w.lemma}</strong>;
  return (
    <span className="word-lvl" tabIndex={0} data-tip={`${w.level} · ${LEVEL_NAME[w.level!] ?? ""} (AI estimate)`} aria-label={`${w.lemma}, level ${w.level} (AI estimate)`}>
      <strong className="word">{w.lemma}</strong>
      <span className="lvl-segs" aria-hidden="true">
        {LEVELS.map((l, i) => (
          <i key={l} className={i < n ? `on s${i}` : ""} />
        ))}
      </span>
    </span>
  );
}

function Row({ w, onChanged }: { w: VocabEntry; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  // the fields start with what is shown (your text or the AI draft), so a small fix is just a few keystrokes
  const [tr, setTr] = useState(w.translation.text);
  const [ex, setEx] = useState(w.example.text);
  const [co, setCo] = useState(w.collocations.items.join(", "));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pos, setPos] = useState(w.pos === "unknown" ? "" : w.pos);
  const [msg, setMsg] = useState<string | null>(null);
  const [rev, setRev] = useState(w.userRevision);
  const [speaking, setSpeaking] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const play = async () => {
    setSpeaking(true); setSpeechError(null);
    try {
      const blob = await vocabularyWordSpeech(w.id);
      if (!blob) throw new Error("Pronunciation unavailable.");
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.addEventListener("ended", () => URL.revokeObjectURL(url), { once: true });
      audio.addEventListener("error", () => URL.revokeObjectURL(url), { once: true });
      try { await audio.play(); } catch (e) { URL.revokeObjectURL(url); throw e; }
    } catch (e) { setSpeechError(e instanceof Error ? e.message : "Could not play pronunciation."); }
    finally { setSpeaking(false); }
  };
  useEffect(() => setRev(w.userRevision), [w.userRevision]);

  const save = async () => {
    setMsg(null);
    try {
      await patchVocabulary(w.id, { expectedRevision: rev, translationRu: tr, exampleEn: ex, collocations: co.split(",").map((x) => x.trim()).filter(Boolean), ...(pos ? { pos } : {}) });
      setOpen(false);
      onChanged();
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === "REVISION_CONFLICT") {
        const cur = (e.details as { current?: VocabEntry; currentRevision?: number } | null)?.current;
        if (cur) setRev(cur.userRevision);
        setMsg(`${e.message} Current translation: “${cur?.translation.text ?? ""}”. Check it and press Save again if you still want your version.`);
        onChanged();
      } else setMsg(e instanceof ApiRequestError ? e.message : "Could not save.");
    }
  };
  const remove = async () => {
    setMsg(null);
    try {
      await removeVocabulary(w.id);
      onChanged();
    } catch (e) {
      setMsg(e instanceof ApiRequestError ? e.message : "Could not remove the word.");
      setOpen(true);
    }
  };
  const toggle = async (learned: boolean) => {
    try {
      await patchVocabulary(w.id, { learned });
      onChanged();
    } catch {
      /* the checkbox returns to its saved state on reload */
    }
  };

  return (
    <>
      <tr data-testid="vocab-row" className={w.learned ? "row-learned" : undefined}>
        <td className="c narrow"><input type="checkbox" checked={w.learned} onChange={(e) => void toggle(e.target.checked)} aria-label={`${w.lemma} learned`} /></td>
        <td className="c"><WordImage word={w.lemma} /></td>
        <td className="c">
          <WordMenu
            trigger={<Word w={w} />}
            footer={
              <div className="icon-actions">
                <button className={`icon-btn${open ? " icon-btn-on" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} title={open ? "Close" : "Edit"} aria-label={open ? "Close" : `Edit ${w.lemma}`}>
                  <i className={`pi ${open ? "pi-times" : "pi-pencil"}`} aria-hidden="true" />
                </button>
                {confirmRemove ? (
                  <>
                    <span className="small muted">Remove “{w.lemma}”?</span>
                    <button className="icon-btn icon-btn-danger" onClick={() => void remove()} title={`Remove “${w.lemma}”`} aria-label={`Remove ${w.lemma}`} data-testid="remove-confirm">
                      <i className="pi pi-check" aria-hidden="true" />
                    </button>
                    <button className="icon-btn" onClick={() => setConfirmRemove(false)} title="Keep the word" aria-label="Keep the word">
                      <i className="pi pi-times" aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <button className="icon-btn icon-btn-danger" onClick={() => setConfirmRemove(true)} title="Remove" aria-label={`Remove ${w.lemma}`} data-testid="remove-word">
                    <i className="pi pi-trash" aria-hidden="true" />
                  </button>
                )}
              </div>
            }
          >
            <dl className="word-facts">
              {w.surfaceForms.length > 0 && (<><dt>Forms you met</dt><dd>{w.surfaceForms.join(", ")}</dd></>)}
              {w.lexicon && w.lexicon.irregularForms.length > 0 && (<><dt>Irregular forms</dt><dd>{w.lexicon.irregularForms.join(" · ")}</dd></>)}
              {w.level && (<><dt>Level</dt><dd>{w.level} · {LEVEL_NAME[w.level] ?? ""} <span className="muted">(AI estimate)</span></dd></>)}
              {w.lexicon?.frequency != null && (<><dt>Frequency</dt><dd title="Figure from your old word list: higher means more common">{w.lexicon.frequency}</dd></>)}
              <dt>Last shown</dt><dd>{w.lastSeen ? new Date(w.lastSeen).toLocaleDateString("en-AU") : "never"}</dd>
              <dt>Saved</dt><dd>{new Date(w.createdAt).toLocaleDateString("en-AU")}</dd>
            </dl>
            {w.draftPredatesEdit && <div className="muted small">The AI draft was written before your last edit.</div>}
          </WordMenu>
          {w.lexicon?.transcription && <div className="muted small" data-testid="vocab-transcription">{w.lexicon.transcription}</div>}
          <button type="button" className="icon-btn" onClick={() => void play()} disabled={speaking} title="Play pronunciation" aria-label={`Play pronunciation of ${w.lemma}`}><i className="pi pi-volume-up" aria-hidden="true" /></button>
          {speechError && <div className="small notice notice-warn" role="alert">{speechError}</div>}
        </td>
        <td className="c">
          <Txt text={w.translation.text} source={w.translation.source} empty={w.aiPending ? "waiting for the AI…" : w.aiError ? "AI translation failed — see AI Tasks" : "—"} />
        </td>
        <td className="small description" data-testid="vocab-definition">{w.lexicon?.definitionRu ? w.lexicon.definitionRu : <span className="muted">{w.aiPending || !w.lexicon ? "…" : "—"}</span>}</td>
        <td className="small synonyms">{w.lexicon && w.lexicon.synonyms.length > 0 ? w.lexicon.synonyms.join(", ") : <span className="muted">{w.aiPending || !w.lexicon ? "…" : "—"}</span>}</td>
        <td className="c small">{w.pos === "unknown" ? <span className="muted">—</span> : w.posSource === "ai_draft" ? <span className="ai-text" title={AI_TIP}>{w.pos}</span> : w.pos}</td>
        <td className="small collocations"><Txt text={w.collocations.items.join(", ")} source={w.collocations.source} empty="—" /></td>
        <td className="small example"><Txt text={w.example.text} source={w.example.source} empty={w.aiExampleOmitted ? "AI example unavailable" : "—"} /></td>
        <td className="c num narrow" data-testid="vocab-strength" title={w.strength ? `Strength ${w.strength.value} of 10 (${w.strength.version}). Evidence (successes / misses): Practice ${w.strength.parts.practice.success}/${w.strength.parts.practice.miss}, One Word ${w.strength.parts.oneWord.success}/${w.strength.parts.oneWord.miss}, Context Loop ${w.strength.parts.contextLoop.success}/${w.strength.parts.contextLoop.miss}, checks ${w.strength.parts.checks.success}/${w.strength.parts.checks.miss}` : "No practice yet"}>{w.strength ? w.strength.value.toFixed(1) : "—"}</td>
        <td className="c num narrow" title="How many vocabulary-practice tasks on this word you have answered (first tries)">{w.practised}</td>
        <td className="c num narrow" title="How many times the word appears in approved exercises">{w.bank.occurrences}</td>
        <td className="c num narrow" title="How many times you were actually shown it">{w.displayed.occurrences}</td>
      </tr>
      {open && (
        <tr className="edit-row">
          <td colSpan={13}>
            {msg && <p className="notice notice-warn small" role="alert">{msg}</p>}
            <div className="form-grid">
              <label>Translation (Russian)<input value={tr} onChange={(e) => setTr(e.target.value)} /></label>
              <label>Part of speech<select value={pos} onChange={(e) => setPos(e.target.value)}><option value="">(not set)</option>{POS.map((p) => <option key={p}>{p}</option>)}</select></label>
              <label>Example<input value={ex} onChange={(e) => setEx(e.target.value)} /></label>
              <label>Collocations (comma separated)<input value={co} onChange={(e) => setCo(e.target.value)} /></label>
            </div>
            <div className="actions">
              <button className="btn btn-primary" onClick={() => void save()}><i className="pi pi-check" aria-hidden="true" /> Save</button>
              <span className="muted small">Saving makes this text yours: the AI never overwrites it.</span>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

const loadPref = (): boolean => {
  try {
    return localStorage.getItem("vocab.notLearned") === "1";
  } catch {
    return false;
  }
};

/** Vocabulary Practice: a short vocabulary-only session from approved exercises for the words in this dictionary (no flashcards, no timer) */
function PracticeCard({ status, onStart, onStudio, error }: { status: VocabPracticeStatus | null; onStart: (count?: number) => void; onStudio: () => void; error: string | null }) {
  const short = status?.shortage ?? null;
  return (
    <div className="vocab-mode vocab-practice" data-testid="vocab-practice">
      <h3><i className="pi pi-bolt" aria-hidden="true" /> Vocabulary Practice</h3>
      <p className="muted small">Short tasks with your words in new sentences: choose the word, type it, or pick its natural partner.</p>
      {status && (
        <div className="mini-stats" role="list">
          <span role="listitem" title="Approved exercises for your words whose sentences you have never seen"><strong>{status.freshAvailable ?? status.available}</strong> new exercises</span>
          <span role="listitem" title="Words that have at least one new approved exercise"><strong>{status.wordsWithContexts}</strong> words ready</span>
          {(status.repeatStock ?? 0) > 0 && <span role="listitem" title="Sentences you have seen before. Some may come back with a Repeat label, mostly after a miss"><strong>{status.repeatStock}</strong> seen before</span>}
        </div>
      )}
      {short && (
        <p className="notice notice-warn small" data-testid="vocab-shortage">
          <i className="pi pi-info-circle" aria-hidden="true" /> {short.message} <button className="link" onClick={onStudio}>Content Studio</button>
        </p>
      )}
      {error && <p className="notice notice-error small" role="alert">{error}</p>}
      <button className="btn btn-primary has-kbd vocab-mode-go" disabled={!status || status.available === 0} onClick={() => status && onStart(short ? status.available : undefined)} data-testid="start-vocab">
        <Kbd k="P" />
        <i className="pi pi-play" aria-hidden="true" /> {status && short && status.available > 0 ? `Practise ${status.available} task${status.available === 1 ? "" : "s"}` : `Practise · ${status?.taskCount ?? 0} tasks`}
      </button>
    </div>
  );
}

const loadHideCompleted = (): boolean => {
  try {
    return localStorage.getItem("vocab.wl.hideCompleted") === "1";
  } catch {
    return false;
  }
};

/** Single Word Practice: one word from the dictionary, five short steps in its own ready-made lesson. The word is chosen in a dialog. */
function SingleWordCard({ data, onChoose }: { data: WordLessonListResponse | null; onChoose: () => void }) {
  return (
    <div className="vocab-mode wl-block" id="single-word-practice">
      <h3><i className="pi pi-star" aria-hidden="true" /> Single Word Practice</h3>
      <p className="muted small">One word in five short steps: examples, recall, rewriting, a sentence from an idea, then your own. Hints are always there.</p>
      {data && <div className="mini-stats" role="list"><span role="listitem" data-testid="wl-coverage"><strong>{data.coverage.ready} / {data.coverage.eligible}</strong> words have a lesson</span></div>}
      <button className="btn btn-primary vocab-mode-go" onClick={onChoose} data-testid="wl-choose"><i className="pi pi-list" aria-hidden="true" /> Choose a word</button>
    </div>
  );
}

function SingleWordDialog({ data, hideCompleted, onHideCompleted, onPick, onStudio, onClose, inputRef }: { data: WordLessonListResponse | null; hideCompleted: boolean; onHideCompleted: (v: boolean) => void; onPick: (lessonId: string) => void; onStudio: () => void; onClose: () => void; inputRef: React.RefObject<HTMLInputElement | null> }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.removeEventListener("keydown", esc);
  }, [onClose, inputRef]);
  return createPortal(
    <div className="vocab-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="wl-dialog-h" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card vocab-dialog wl-block" data-testid="word-lesson-block">
        <div className="vocab-dialog-head">
          <h3 id="wl-dialog-h"><i className="pi pi-star" aria-hidden="true" /> Single Word Practice</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close"><i className="pi pi-times" aria-hidden="true" /></button>
        </div>
        <div className="wl-pick-row">
          <WordTable lessons={data?.lessons ?? []} hideCompleted={hideCompleted} onPick={(l) => onPick(l.lessonId)} inputRef={inputRef} />
          <label className="inline toggle"><input type="checkbox" checked={hideCompleted} onChange={(e) => onHideCompleted(e.target.checked)} data-testid="wl-hide-completed" /> Hide learned words</label>
        </div>
        {data && data.lessons.length === 0 && <p className="muted small">No lessons yet: <button className="link" onClick={onStudio}>prepare them in Content Studio → Vocabulary</button>.</p>}
      </div>
    </div>,
    document.body,
  );
}

/** Context Loop (TASK_037): recall a word's meaning inside short ready-made sentences; missed words come back, recalled ones in a new context. */
function ContextLoopCard({ status, onStart, onStudio }: { status: ContextLoopStatus | null; onStart: () => void; onStudio: () => void }) {
  return (
    <div className="vocab-mode cl-block" data-testid="context-loop-card">
      <h3><i className="pi pi-sync" aria-hidden="true" /> Context Loop</h3>
      <p className="muted small">Recall what a word means in a short sentence, then reveal it. Missed words come back after a few cards; recalled ones return in a new sentence.</p>
      {status && (
        <div className="mini-stats" role="list">
          <span role="listitem"><strong>{status.playableWords}</strong> words ready</span>
          {status.missingWords > 0 && <span role="listitem"><strong>{status.missingWords}</strong> need sentences · <button className="link" onClick={onStudio}>Prepare</button></span>}
        </div>
      )}
      <button className="btn btn-primary has-kbd vocab-mode-go" disabled={!status || (status.playableWords === 0 && !status.activeSessionId)} onClick={onStart} data-testid="start-context-loop">
        <Kbd k="C" />
        <i className="pi pi-play" aria-hidden="true" /> {status?.activeSessionId ? "Continue Context Loop" : "Start Context Loop"}
      </button>
    </div>
  );
}

export function Vocabulary({ onNavigate, dailyStart = false, wordLessonFocus = false, contextLoopStart = false, onDailyDone }: { onNavigate?: (page: "vocabulary" | "analytics" | "studio") => void; dailyStart?: boolean; wordLessonFocus?: boolean; contextLoopStart?: boolean; onDailyDone?: () => void } = {}) {
  const [words, setWords] = useState<VocabEntry[] | null>(null);
  const [practice, setPractice] = useState<VocabPracticeStatus | null>(null);
  const [practising, setPractising] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [totals, setTotals] = useState<{ words: number; learned: number; bankOccurrences: number; displayedOccurrences: number } | null>(null);
  const [q, setQ] = useState("");
  const [newWord, setNewWord] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notLearned, setNotLearned] = useState(loadPref);
  const [visibleCount, setVisibleCount] = useState(50);
  const [matchingTotal, setMatchingTotal] = useState(0);
  const moreRef = useRef<HTMLDivElement>(null);
  const loadGeneration = useRef(0);
  // the dictionary has two parts: words (the practice mode and everything below) and expressions (phrases of several words)
  const [part, setPart] = useState<"words" | "expressions">("words");
  // Single Word Practice: the ready lessons, the lesson being played, and the filter for finished ones
  const [lessons, setLessons] = useState<WordLessonListResponse | null>(null);
  const [lesson, setLesson] = useState<string | null>(null);
  const [hideCompleted, setHideCompleted] = useState(loadHideCompleted);
  const pickerBox = useRef<HTMLInputElement>(null);
  const [choosing, setChoosing] = useState(false);
  // Context Loop: its status and whether its screen is open (the screen starts or continues the one open session)
  const [loopStatus, setLoopStatus] = useState<ContextLoopStatus | null>(null);
  const [looping, setLooping] = useState(false);
  const loadLoop = useCallback(async () => {
    try {
      setLoopStatus(await fetchContextLoopStatus());
    } catch {
      /* the dictionary works without it */
    }
  }, []);
  useEffect(() => {
    void loadLoop();
  }, [loadLoop]);
  const loopStarted = useRef(false);
  useEffect(() => {
    if (!contextLoopStart || loopStarted.current || !loopStatus) return;
    loopStarted.current = true;
    if (loopStatus.playableWords > 0 || loopStatus.activeSessionId) setLooping(true);
  }, [contextLoopStart, loopStatus]);
  const loadLessons = useCallback(async () => {
    try {
      setLessons(await fetchWordLessons());
    } catch {
      /* the dictionary works without it */
    }
  }, []);
  useEffect(() => {
    void loadLessons();
  }, [loadLessons]);
  useEffect(() => {
    try {
      localStorage.setItem("vocab.wl.hideCompleted", hideCompleted ? "1" : "0");
    } catch {
      /* a convenience only */
    }
  }, [hideCompleted]);
  // the Daily Practice button opens the word dialog, which is the only place a word is chosen
  const focused = useRef(false);
  useEffect(() => {
    if (!wordLessonFocus || focused.current || !lessons || lesson || practising) return;
    focused.current = true;
    setPart("words");
    setChoosing(true);
  }, [wordLessonFocus, lessons, lesson, practising]);

  const loadPractice = useCallback(async () => {
    try {
      const st = await fetchVocabPractice();
      setPractice(st);
      if (st.activeSessionId) setPractising(true); // an open vocabulary session continues where it was left
    } catch {
      /* the dictionary works without it */
    }
  }, []);
  useEffect(() => {
    void loadPractice();
  }, [loadPractice]);

  const start = async (count?: number) => {
    setStartError(null);
    try {
      await createVocabSession(count);
      setPractising(true);
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === "SESSION_ACTIVE") setStartError("Another session is still open. Finish it first (Practice tab, or here if it is a vocabulary session).");
      else setStartError(e instanceof ApiRequestError ? e.message : "Could not start the session.");
      void loadPractice();
    }
  };

  const dailyStarted = useRef(false);
  useEffect(() => {
    if (!dailyStart || !practice || dailyStarted.current) return;
    dailyStarted.current = true;
    if (!practice.activeSessionId && practice.available > 0) void start(practice.shortage ? practice.available : undefined);
  }, [dailyStart, practice]);

  const query = useDebounced(q.trim(), 250);
  const load = useCallback(async () => {
    try {
      const generation = ++loadGeneration.current;
      const r = await fetchVocabulary(query, { limit: visibleCount, notLearned });
      if (generation !== loadGeneration.current) return;
      setMatchingTotal(r.total);
      setWords(r.words);
      setTotals(r.totals);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Cannot load the vocabulary.");
    }
  }, [query, visibleCount, notLearned]);
  // The table is only read while it is on screen: a practice session, a lesson or the Context Loop never pays for it.
  // It reloads when the window gets focus again, and every few seconds only while the local AI is still writing drafts for the words shown.
  const onDictionary = !practising && !lesson && !looping && part === "words";
  const waitingForAi = words?.some((w) => w.aiPending) ?? false;
  useEffect(() => {
    if (onDictionary) void load();
  }, [load, onDictionary]);
  useEffect(() => {
    if (!onDictionary) return;
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("focus", refresh);
    const timer = waitingForAi ? window.setInterval(refresh, 6000) : undefined;
    return () => { window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [load, onDictionary, waitingForAi]);
  const reload = useCallback(() => void load(), [load]);
  useEffect(() => {
    try {
      localStorage.setItem("vocab.notLearned", notLearned ? "1" : "0");
    } catch {
      /* a convenience only */
    }
  }, [notLearned]);

  const add = async () => {
    setError(null);
    try {
      await addVocabulary(newWord);
      setNewWord("");
      await load();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Could not save the word.");
    }
  };

  const shown = (words ?? []).filter((w) => !notLearned || !w.learned);
  useEffect(() => { setVisibleCount(50); }, [query, notLearned]);
  useEffect(() => {
    const el = moreRef.current;
    if (!el || shown.length < visibleCount || shown.length >= matchingTotal) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setVisibleCount((n) => n + 50); }, { rootMargin: '300px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, shown.length, matchingTotal]);
  // keys: P starts a practice session, / jumps to the search box (never while typing)
  useKeys((e) => {
    if (practising || lesson || looping || choosing || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTextField(e.target)) return;
    if (e.key === "/") {
      e.preventDefault();
      searchBox.current?.focus();
    } else if (e.key.toLowerCase() === "p" && practice && practice.available > 0 && !(e.target instanceof HTMLElement && e.target.closest("button, a"))) {
      e.preventDefault();
      void start(practice.shortage ? practice.available : undefined);
    } else if (e.key.toLowerCase() === "c" && loopStatus && (loopStatus.playableWords > 0 || loopStatus.activeSessionId) && !(e.target instanceof HTMLElement && e.target.closest("button, a"))) {
      e.preventDefault();
      setLooping(true);
    }
  });
  if (lesson) {
    return (
      <WordLesson
        lessonId={lesson}
        {...(wordLessonFocus && onDailyDone ? { onFinished: () => { setLesson(null); onDailyDone(); } } : {})}
        onExit={() => {
          setLesson(null);
          void loadLessons();
        }}
      />
    );
  }
  if (looping) {
    const back = () => {
      setLooping(false);
      void loadLoop();
    };
    return <ContextLoop onExit={back} {...(contextLoopStart && onDailyDone ? { onFinished: () => { back(); onDailyDone(); } } : {})} />;
  }
  if (practising) {
    return (
      <Practice
        category="vocabulary"
        onDailyDone={onDailyDone}
        onExit={() => {
          setPractising(false); // the table reloads by itself once it is on screen again
          void loadPractice();
        }}
        onNavigate={(pg) => onNavigate?.(pg)}
      />
    );
  }
  return (
    <section className="card" aria-labelledby="vo-h">
      <h2 id="vo-h"><i className="pi pi-bookmark" aria-hidden="true" /> Vocabulary</h2>
      <div className="segmented" role="radiogroup" aria-label="Dictionary part">
        <label className={part === "words" ? "on" : ""}><input type="radio" name="vocab-part" checked={part === "words"} onChange={() => setPart("words")} data-testid="vocab-part-words" /> Words</label>
        <label className={part === "expressions" ? "on" : ""}><input type="radio" name="vocab-part" checked={part === "expressions"} onChange={() => setPart("expressions")} data-testid="vocab-part-expressions" /> Expressions</label>
      </div>
      {part === "expressions" ? <VocabularyExpressions /> : <>
      <p className="lede">Words you saved while practising. Saving is instant; the local AI adds a translation in the background (shown in <span className="ai-text">blue</span>), and anything you write yourself is never replaced. The dotted line under a word shows its level, from green (A1) to red (C2) — hover to see it.</p>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <div className="vocab-modes">
        <PracticeCard status={practice} onStart={(c) => void start(c)} onStudio={() => onNavigate?.("studio")} error={startError} />
        <SingleWordCard data={lessons} onChoose={() => setChoosing(true)} />
        <ContextLoopCard status={loopStatus} onStart={() => setLooping(true)} onStudio={() => onNavigate?.("studio")} />
      </div>
      {choosing && <SingleWordDialog data={lessons} hideCompleted={hideCompleted} onHideCompleted={setHideCompleted} onPick={(id) => { setChoosing(false); setLesson(id); }} onStudio={() => { setChoosing(false); onNavigate?.("studio"); }} onClose={() => setChoosing(false)} inputRef={pickerBox} />}
      <div className="toolbar">
        <div className="field-add">
          <input value={newWord} onChange={(e) => setNewWord(e.target.value)} onKeyDown={(e) => e.key === "Enter" && newWord.trim() && void add()} placeholder="Add a word or a short phrase" aria-label="Add a word" data-testid="new-word" />
          <button className="btn btn-ok" disabled={!newWord.trim()} onClick={() => void add()}><i className="pi pi-plus" aria-hidden="true" /> Add</button>
        </div>
        <div className="field-search">
          <i className="pi pi-search" aria-hidden="true" />
          <input ref={searchBox} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search words" />
          <kbd className="slash-key" aria-hidden="true">/</kbd>
        </div>
        <label className="inline toggle"><input type="checkbox" checked={notLearned} onChange={(e) => setNotLearned(e.target.checked)} data-testid="only-not-learned" /> Only words I have not learned</label>
      </div>
      {totals && (
        <p className="muted small" data-testid="vocab-totals">
          {totals.words} words · {totals.learned} marked learned · seen in approved exercises {totals.bankOccurrences} times, actually shown to you {totals.displayedOccurrences} times (counted separately)
        </p>
      )}
      {words === null ? (
        <p role="status">Loading…</p>
      ) : words.length === 0 ? (
        <p className="muted">Nothing saved yet. While you practise, select a word in the exercise and press “Add to vocabulary”.</p>
      ) : shown.length === 0 ? (
        <p className="muted">Every word here is marked learned. Untick the filter to see them.</p>
      ) : (
        <div className="table-wrap vocab-dictionary-wrap">
          <table className="data-table vocab-dictionary-table" data-testid="vocab-table">
            <thead>
              <tr>
                <th className="narrow" title="Learned"><i className="pi pi-check-square" aria-hidden="true" /><span className="visually-hidden">Learned</span></th>
                <th>Image</th>
                <th title="Hover a word to edit or remove it and to see more about it">Word</th>
                <th>Translation</th>
                <th title="Short Russian explanation of the meaning (written by the local AI)">Description</th>
                <th title="Written by the local AI">Synonyms</th>
                <th>Part of speech</th>
                <th>Collocations</th>
                <th>Example</th>
                <th className="narrow" title="How well you know the word, 0-10, from all three vocabulary modes (a new sentence and another day count most; repeats of the same sentence count little)">Strength</th>
                <th className="narrow" title="Vocabulary-practice tasks on this word that you have answered">Tried</th>
                <th className="narrow" title="Occurrences in approved exercises">In bank</th>
                <th className="narrow" title="Times you were actually shown the word">Seen</th>
              </tr>
            </thead>
            <tbody>{shown.slice(0, visibleCount).map((w) => <Row key={`${w.id}:${w.userRevision}:${w.translation.text}`} w={w} onChanged={reload} />)}</tbody>
          </table>
          {shown.length < matchingTotal && <div ref={moreRef} role="status" className="small muted">Loading more words...</div>}
        </div>
      )}
      <p className="muted small">Newest shown first. Marking a word learned does not change any score.</p>
      </>}
    </section>
  );
}
