import type { Candidate, Format } from "@english-lab/learning";
import type { Db } from "../../db/open.js";

export interface BankCandidate extends Candidate {
  rubricVersion: string;
  difficulty: string;
}

/**
 * Approved content changes only when exercises are added, reviewed, released or linked to skills and sentence units. All of these
 * tables are append-only in the app (exercise revisions cannot even be updated or deleted), so the last rowid of each is a safe and
 * cheap key (an index lookup, unlike COUNT) for keeping the parsed bank in memory between requests. Exposures, reservations and
 * attempts are never cached here.
 */
const CONTENT_TABLES = ["exercise_revisions", "content_state_events", "content_reviews", "release_items", "exercise_skills", "skill_revisions", "revision_prompt_units", "prompt_units"];
const contentCache = new WeakMap<Db, { signature: string; values: Map<string, unknown> }>();

/** `compute()` once per state of the approved content; the value must be treated as read-only by callers */
export function cachedByContent<T>(db: Db, key: string, compute: () => T): T {
  // inside a transaction the rows read may still be rolled back (and their rowids reused), so nothing read there is kept
  if (db.inTransaction) return compute();
  const signature = (db.prepare(`SELECT ${CONTENT_TABLES.map((t) => `(SELECT COALESCE(MAX(rowid), 0) FROM ${t})`).join(" || '|' || ")} AS s`).get() as { s: string }).s;
  let entry = contentCache.get(db);
  if (entry?.signature !== signature) {
    entry = { signature, values: new Map() };
    contentCache.set(db, entry);
  }
  if (!entry.values.has(key)) entry.values.set(key, compute());
  return entry.values.get(key) as T;
}

interface BankRow {
  revisionId: string;
  exerciseId: string;
  format: Format;
  dimension: "recognition" | "correction" | "production";
  difficulty: string;
  contextId: string;
  templateCluster: string;
  bankRole: "practice" | "diagnostic" | "heldout";
  rubricVersion: string;
  skillId: string;
  family: string;
  noMistake: boolean;
  childCount: number;
  unitFingerprints: readonly string[];
}

function loadBankRows(db: Db, bankRole: "practice" | "diagnostic" | "heldout"): readonly BankRow[] {
  const rows = db
    .prepare(
      `SELECT er.id AS revisionId, er.exercise_id AS exerciseId, er.type AS format, er.dimension AS dimension, er.difficulty AS difficulty,
              er.context_id AS contextId, er.template_cluster AS templateCluster, er.bank_role AS bankRole, er.rubric_version AS rubricVersion,
              er.content_json AS content, sr.skill_id AS skillId, sr.family AS family
         FROM selectable_revisions s
         JOIN exercise_revisions er ON er.id = s.revision_id
         JOIN exercise_skills es ON es.revision_id = er.id AND es.role = 'target'
         JOIN skill_revisions sr ON sr.id = es.skill_revision_id
        WHERE er.bank_role = ? AND json_type(er.content_json, '$.vocabulary') IS NULL
        ORDER BY er.id`,
    )
    .all(bankRole) as Array<Omit<BankRow, "noMistake" | "childCount" | "unitFingerprints"> & { content: string }>;
  const units = new Map<string, string[]>();
  for (const u of db
    .prepare(
      `SELECT rpu.revision_id AS revisionId, u.fingerprint AS fingerprint
         FROM revision_prompt_units rpu JOIN prompt_units u ON u.id = rpu.unit_id
        ORDER BY rpu.revision_id, u.fingerprint`, // all revisions: looked up by the loaded revision ids
    )
    .all() as Array<{ revisionId: string; fingerprint: string }>) {
    (units.get(u.revisionId) ?? units.set(u.revisionId, []).get(u.revisionId)!).push(u.fingerprint);
  }
  return rows.map(({ content: raw, ...r }) => {
    const content = JSON.parse(raw) as { payload: { no_mistake?: boolean; questions?: unknown[] } };
    return {
      ...r,
      noMistake: r.format === "detect_error" && content.payload.no_mistake === true,
      childCount: r.format === "context_reading" ? (content.payload.questions?.length ?? 0) : 1,
      unitFingerprints: units.get(r.revisionId) ?? [],
    };
  });
}

/**
 * Approved + released revisions of one bank role (`selectable_revisions`), with the target skill, family and the sentence
 * units they would reserve. `levels` (TASK_021 target difficulty range) keeps only revisions of those CEFR labels; null = every level. Held-out candidates are never loaded for practice: the bank role is part of the query.
 * The parsed bank is cached per content state; every call still returns new objects, so a caller may change what it gets.
 */
export function loadCandidates(db: Db, bankRole: "practice" | "diagnostic" | "heldout", skillPool: readonly string[] = [], levels: readonly string[] | null = null): BankCandidate[] {
  const rows = cachedByContent(db, `bank:${bankRole}`, () => loadBankRows(db, bankRole));
  const pool = new Set(skillPool);
  return rows
    .filter((r) => (pool.size === 0 || pool.has(r.skillId)) && (levels === null || levels.includes(r.difficulty)))
    .map((r) => ({
      revisionId: r.revisionId,
      exerciseId: r.exerciseId,
      // a block exercise takes a choose_missing_fragment slot: the selector has no quota of its own for it and must not change (TASK_026). reveal/grading use the real type.
      format: ((r.format as string) === "assemble_sentence" ? "choose_missing_fragment" : r.format) as Format,
      dimension: r.dimension,
      skillId: r.skillId,
      family: r.family,
      contextId: r.contextId,
      templateCluster: r.templateCluster,
      bankRole: r.bankRole,
      cohort: `${r.rubricVersion}|${r.difficulty}`,
      noMistake: r.noMistake,
      childCount: r.childCount,
      unitFingerprints: [...r.unitFingerprints],
      rubricVersion: r.rubricVersion,
      difficulty: r.difficulty,
    }));
}

export function loadBlockedFingerprints(db: Db): Set<string> {
  const rows = db
    .prepare(
      `SELECT u.fingerprint AS f FROM exposures e JOIN prompt_units u ON u.id = e.unit_id
       UNION SELECT u.fingerprint FROM prompt_reservations r JOIN prompt_units u ON u.id = r.unit_id`,
    )
    .all() as Array<{ f: string }>;
  return new Set(rows.map((r) => r.f));
}
