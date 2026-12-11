/**
 * The queue of a Learning session (D168), a pure function of the stored plan, the answers so far and the sentences hidden since (like
 * `contextLoop/queue.ts`). Nothing about the queue is stored as state: re-running the function on the same inputs gives the same next card.
 *
 *  - due words start with a full-sentence confirmation, then regular learning, then blanks for confirmed words;
 *  - "Still learning" brings a word back after at least `gap` other cards, in another sentence if there is one, at most `maxShows` times a session;
 *  - "Learned" removes the word from this session;
 *  - a failed check returns the word to contextual learning in a later session;
 *  - with fewer words than the gap the word may return sooner (it cannot be kept out of a short queue).
 */
export const LEARN_QUEUE_VERSION = "vt-learn-v2";
export const QUEUE_DEFAULTS = { gap: 3, maxShows: 4 } as const;

export interface PlanSentence {
  id: string;
  /** shown for this word in an earlier session (D64/D68: not new evidence; used last and labelled) */
  seenBefore: boolean;
}
export interface PlanWord {
  lemma: string;
  kind: "check" | "learn";
  /** never typed in a sentence before */
  isNew: boolean;
  sentences: PlanSentence[];
}
export interface LearnPlan {
  version: string;
  params: { maxCards: number; gap: number; maxShows: number };
  words: PlanWord[];
}

export type AnswerKind = "learned" | "still" | "confirmed" | "unconfirmed" | "check_pass" | "check_fail" | "check_skipped";
export interface Answer {
  cardIndex: number;
  lemma: string;
  sentenceId: string;
  kind: AnswerKind;
}

export interface NextCard {
  cardIndex: number;
  kind: "check" | "learn";
  word: PlanWord;
  sentenceId: string;
  seenBefore: boolean;
  /** which showing of the word as a learning card this is (1-based) */
  show: number;
  confirmation?: boolean;
}

interface WordState {
  word: PlanWord;
  order: number;
  /** learning cards answered */
  shows: number;
  /** index of the last answered card of this word */
  last: number;
  done: boolean;
  checked: boolean;
  confirmed: boolean;
  used: string[];
}

const pairKey = (lemma: string, sentenceId: string): string => `${lemma}:${sentenceId}`;

/** `hidden` holds `lemma:sentenceId` pairs the learner flagged (or that were hidden otherwise) after the plan was made */
export function nextCard(plan: LearnPlan, answers: readonly Answer[], hidden: ReadonlySet<string> = new Set()): NextCard | null {
  const cardIndex = answers.length;
  if (cardIndex >= plan.params.maxCards) return null;
  const staged = plan.version === LEARN_QUEUE_VERSION;
  const states = new Map<string, WordState>(plan.words.map((word, order) => [word.lemma, { word, order, shows: 0, last: -1, done: false, checked: false, confirmed: false, used: [] }]));
  let appended = plan.words.length;
  let blanksStarted = false;
  for (const a of answers) {
    const s = states.get(a.lemma);
    if (!s) continue;
    s.last = a.cardIndex;
    s.used.push(a.sentenceId);
    if (a.kind === "learned") s.done = true;
    else if (a.kind === "unconfirmed") {
      s.checked = true;
      s.order = appended++;
    }
    else if (a.kind === "confirmed") s.confirmed = true;
    else if (a.kind === "still") {
      s.shows++;
      if (s.shows >= plan.params.maxShows) s.done = true;
    } else {
      blanksStarted = true;
      s.checked = true;
      s.done = staged || a.kind !== "check_fail";
      if (!s.done) s.order = appended++;
    }
  }
  const usable = (s: WordState): PlanSentence[] => s.word.sentences.filter((x) => !hidden.has(pairKey(s.word.lemma, x.id)));
  const open = [...states.values()].filter((s) => !s.done && usable(s).length > 0).sort((a, b) => a.order - b.order);
  if (open.length === 0) return null;
  if (!staged) {
    const pick = pickContext(open, cardIndex, plan.params.gap);
    return cardFor(pick, cardIndex, usable(pick), pick.word.kind === "check" && !pick.checked, false);
  }
  const confirmation = open.find((s) => s.word.kind === "check" && !s.confirmed && !s.checked);
  if (confirmation && !blanksStarted) return cardFor(confirmation, cardIndex, usable(confirmation), false, true);
  const recalls = open.filter((s) => s.confirmed);
  const context = open.filter((s) => s.word.kind === "learn" || s.checked);
  if (!blanksStarted && context.length > 0 && plan.params.maxCards - cardIndex > recalls.length) {
    const pick = pickContext(context, cardIndex, plan.params.gap);
    return cardFor(pick, cardIndex, usable(pick), false, false);
  }
  const recall = recalls[0];
  return recall ? cardFor(recall, cardIndex, usable(recall), true, false) : null;
}

function pickContext(open: WordState[], cardIndex: number, gap: number): WordState {
  // returns (a word met in this session) are eligible after `gap` other cards; a word that was never shown is always eligible
  const waited = (s: WordState): number => cardIndex - s.last - 1;
  const eligible = open.filter((s) => s.last < 0 || waited(s) >= gap);
  const returning = eligible.filter((s) => s.last >= 0).sort((a, b) => a.last - b.last);
  const others = open.filter((s) => s.last !== cardIndex - 1);
  return returning[0] ?? eligible[0] ?? (others.length > 0 ? others : open).sort((a, b) => a.last - b.last)[0]!;
}

function cardFor(pick: WordState, cardIndex: number, options: PlanSentence[], isCheck: boolean, confirmation: boolean): NextCard {
  // Recognition can use a familiar sentence and leave a fresh one for recall.
  const familiar = confirmation ? options.find((x) => x.seenBefore) : undefined;
  const chosen = familiar ?? options.find((x) => !pick.used.includes(x.id)) ?? [...options].sort((a, b) => pick.used.lastIndexOf(a.id) - pick.used.lastIndexOf(b.id))[0]!;
  return { cardIndex, kind: isCheck ? "check" : "learn", word: pick.word, sentenceId: chosen.id, seenBefore: chosen.seenBefore, show: pick.shows + 1, ...(confirmation ? { confirmation } : {}) };
}

export interface QueueSummary {
  cards: number;
  learned: number;
  stillLearning: number;
  checksPassed: number;
  checksFailed: number;
}

export function summarise(answers: readonly Answer[]): QueueSummary {
  const learned = new Set(answers.filter((a) => a.kind === "learned").map((a) => a.lemma));
  const still = new Set(answers.filter((a) => a.kind === "still" || a.kind === "unconfirmed" || a.kind === "check_fail").map((a) => a.lemma));
  return {
    cards: answers.length,
    learned: learned.size,
    stillLearning: [...still].filter((l) => !learned.has(l)).length,
    checksPassed: answers.filter((a) => a.kind === "check_pass").length,
    checksFailed: answers.filter((a) => a.kind === "check_fail").length,
  };
}
