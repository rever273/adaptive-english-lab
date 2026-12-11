-- Old decisions and reviews retain their original meaning.
ALTER TABLE vocab_typing_events ADD COLUMN is_confirmation INTEGER NOT NULL DEFAULT 0
  CHECK (is_confirmation IN (0, 1) AND (is_confirmation = 0 OR stage = 'learning'));
ALTER TABLE vocab_typing_reviews ADD COLUMN hint_count INTEGER NOT NULL DEFAULT 0
  CHECK (hint_count >= 0);

CREATE TABLE vocab_typing_hints (
  client_event_id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES vocab_typing_sessions(id),
  card_index INTEGER NOT NULL CHECK (card_index >= 0),
  lemma TEXT NOT NULL,
  sentence_id TEXT NOT NULL,
  letters INTEGER NOT NULL CHECK (letters > 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY (sentence_id, lemma) REFERENCES vocab_typing_sentence_targets(sentence_id, lemma),
  UNIQUE (session_id, card_index, lemma, sentence_id, letters)
);
CREATE TRIGGER vocab_typing_hints_no_update BEFORE UPDATE ON vocab_typing_hints
BEGIN SELECT RAISE(ABORT, 'vocab_typing_hints is append-only'); END;
CREATE TRIGGER vocab_typing_hints_no_delete BEFORE DELETE ON vocab_typing_hints
BEGIN SELECT RAISE(ABORT, 'vocab_typing_hints is append-only'); END;
