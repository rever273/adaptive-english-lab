import { useEffect, useId, useRef, useState } from "react";
import { fetchActivityProgress, type TrackProgress } from "../api";

/** level tiers: a different badge every few levels, so progress feels like a path, not a counter */
const TIERS = [
  { from: 1, name: "Bronze", rim: ["#ffd2a5", "#bb7447", "#68341f"], face: ["#794728", "#371b15"], outline: "M20 2 35 7 33 25 20 38 7 25 5 7Z", inset: "M20 7 30 10.5 29 23 20 33 11 23 10 10.5Z", facets: "M5 7 20 2 20 7 10 10.5 11 23 7 25Z" },
  { from: 5, name: "Silver", rim: ["#f5fbff", "#a1b7cd", "#526781"], face: ["#526c85", "#202e45"], outline: "M20 2 33 7 38 20 33 33 20 38 7 33 2 20 7 7Z", inset: "M20 7 29 11 33 20 29 29 20 33 11 29 7 20 11 11Z", facets: "M2 20 7 7 20 2 20 7 11 11 7 20Z M20 33 29 29 33 20 38 20 33 33 20 38Z" },
  { from: 10, name: "Gold", rim: ["#fff2a0", "#ffc34d", "#a35115"], face: ["#865317", "#422409"], outline: "M20 2 26 7 36 6 33 14 38 18 33 28 26 31 20 38 14 31 7 28 2 18 7 14 4 6 14 7Z", inset: "M20 7 26 12 32 12 29 17 33 19 29 25 24 27 20 32 16 27 11 25 7 19 11 17 8 12 14 12Z", facets: "M2 18 7 14 11 17 7 19 11 25 14 31 7 28Z M38 18 33 14 29 17 33 19 29 25 26 31 33 28Z M14 7 20 2 26 7 26 12 20 7 14 12Z" },
  { from: 20, name: "Platinum", rim: ["#e4fffa", "#65dbc7", "#226981"], face: ["#286a77", "#103544"], outline: "M20 2 25 7 39 10 35 17 36 23 29 29 20 38 11 29 4 23 5 17 1 10 15 7Z", inset: "M20 8 26 12 32 14 30 19 31 22 25 27 20 32 15 27 9 22 10 19 8 14 14 12Z", facets: "M1 10 15 7 14 12 8 14 10 19 5 17Z M39 10 25 7 26 12 32 14 30 19 35 17Z M4 23 9 22 15 27 20 32 20 38 11 29Z" },
  { from: 35, name: "Diamond", rim: ["#f8edff", "#b992ff", "#5243a7"], face: ["#584490", "#242046"], outline: "M20 1 30 6 38 13 39 21 30 32 20 39 10 32 1 21 2 13 10 6Z", inset: "M20 8 29 12 33 20 26 29 20 33 14 29 7 20 11 12Z", facets: "M20 1 30 6 29 12 20 8 11 12 10 6Z M2 13 11 12 7 20 1 21Z M38 13 39 21 33 20 29 12Z M20 33 26 29 30 32 20 39 10 32 14 29Z" },
] as const;
const tierOf = (level: number) => [...TIERS].reverse().find((t) => level >= t.from)!;

function LevelBadge({ level, tier }: { level: number; tier: (typeof TIERS)[number] }) {
  const id = useId();
  const number = String(level);
  const fontSize = number.length <= 2 ? 14 : number.length === 3 ? 11 : 9;
  // The pointed shields have their widest inset above the centre of the view box.
  const faceCenter = tier.name === "Bronze" || tier.name === "Gold" ? 18.5 : 20;
  const numberWidth = tier.name === "Bronze" || tier.name === "Gold" ? 16 : 18;
  return (
    <svg className="xp-badge" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-rim`} x2=".75" y2="1">
          <stop stopColor={tier.rim[0]} />
          <stop offset=".46" stopColor={tier.rim[1]} />
          <stop offset="1" stopColor={tier.rim[2]} />
        </linearGradient>
        <linearGradient id={`${id}-face`} x2="0" y2="1">
          <stop stopColor={tier.face[0]} />
          <stop offset="1" stopColor={tier.face[1]} />
        </linearGradient>
      </defs>
      <path d={tier.outline} fill={`url(#${id}-rim)`} stroke="#0c1020" strokeWidth=".8" strokeLinejoin="round" />
      <path d={tier.facets} fill="#fff" opacity=".3" />
      <path d={tier.inset} fill={`url(#${id}-face)`} stroke={tier.rim[0]} strokeOpacity=".55" strokeWidth=".85" />
      <text
        className="xp-level"
        x="20"
        y={faceCenter + fontSize * 0.36}
        textAnchor="middle"
        fontSize={fontSize}
        textLength={number.length >= 3 ? numberWidth : undefined}
        lengthAdjust="spacingAndGlyphs"
      >
        {number}
      </text>
    </svg>
  );
}

const TRACK = {
  grammar: { label: "Grammar", icon: "pi-pencil", xpHint: "10 XP for every task you get right on the first try, and for every Grammar Cloze sentence you get right; nothing for mistakes, “I don’t know” or skips. Activity, not a grade." },
  vocabulary: { label: "Vocabulary", icon: "pi-bookmark-fill", xpHint: "10 XP for every task you get right on the first try, and up to 50 XP for a finished One Word lesson (in proportion to its score); Grammar Cloze pays only right answers. Activity, not a grade." },
  conversation: { label: "Conversation", icon: "pi-comments", xpHint: "10 XP for every answer you write in a conversation. Activity, not a grade." },
  typing: { label: "Typing", icon: "pi-bullseye", xpHint: "XP for every completed Words or Books level, and for every Audio Dictation sentence you type correctly (less with hints or the translation); nothing for losses or interrupted attempts. Activity, not a grade." },
} as const;
type TrackKey = keyof typeof TRACK;

function Track({ p, gained, levelUp }: { p: TrackProgress; gained: number; levelUp: boolean }) {
  const t = TRACK[p.track];
  const tier = tierOf(p.level);
  const pct = Math.round((p.withinLevel / p.threshold) * 100);
  const label = `${t.label}: level ${p.level} (${tier.name}), ${p.withinLevel} of ${p.threshold} XP to the next level, ${p.total} XP in total`;
  return (
    <div className={`xp-track xp-${p.track} tier-${tier.name.toLowerCase()}${levelUp ? " xp-levelup" : ""}`} tabIndex={0} aria-label={label} data-testid={`xp-${p.track}`}>
      <LevelBadge level={p.level} tier={tier} />
      <span className="xp-body" aria-hidden="true">
        <span className="xp-name">
          <i className={`pi ${t.icon}`} /> {t.label} <span className="xp-lv">Lv {p.level}</span>
        </span>
        <span className="xp-bar">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className="xp-num">{p.withinLevel} / {p.threshold} XP</span>
      </span>
      {gained > 0 && <span className="xp-gain" key={`${p.total}`} aria-hidden="true">+{gained} XP</span>}
      <span className="xp-tip" role="tooltip">
        <strong>{t.label} · {tier.name} · Level {p.level}</strong>
        <br />
        {p.withinLevel} / {p.threshold} XP to level {p.level + 1} · {p.total} XP total
        <br />
        <span className="muted">{t.xpHint}</span>
      </span>
    </div>
  );
}

/**
 * Independent progress tracks in the header: Grammar, Vocabulary, Typing and Conversation, each from its own server XP ledger.
 * A finished task/level shows a small “+XP” and the bar fills smoothly; a new level makes the badge glow once. No pop-ups, no confetti.
 */
export function XpTracks() {
  const [p, setP] = useState<Record<TrackKey, TrackProgress> | null>(null);
  const prev = useRef<Record<TrackKey, TrackProgress> | null>(null);
  const [fx, setFx] = useState<Record<string, { gained: number; levelUp: boolean }>>({});

  useEffect(() => {
    let off = false;
    let clear: number | undefined;
    const load = () =>
      fetchActivityProgress()
        .then((r) => {
          if (off) return;
          const before = prev.current;
          if (before) {
            const next: Record<string, { gained: number; levelUp: boolean }> = {};
            for (const k of ["grammar", "vocabulary", "typing", "conversation"] as const) {
              const gained = r[k].total - before[k].total;
              if (gained > 0) next[k] = { gained, levelUp: r[k].level > before[k].level };
            }
            if (Object.keys(next).length) {
              setFx(next);
              window.clearTimeout(clear);
              clear = window.setTimeout(() => setFx({}), 2200);
            }
          }
          prev.current = r;
          setP(r);
        })
        .catch(() => undefined);
    void load();
    const t = window.setInterval(load, 15_000);
    window.addEventListener("el:xp", load);
    return () => {
      off = true;
      window.clearInterval(t);
      window.clearTimeout(clear);
      window.removeEventListener("el:xp", load);
    };
  }, []);

  if (!p) return null;
  return (
    <div className="xp-tracks" aria-label="Your levels">
      <Track p={p.grammar} gained={fx.grammar?.gained ?? 0} levelUp={fx.grammar?.levelUp ?? false} />
      <Track p={p.vocabulary} gained={fx.vocabulary?.gained ?? 0} levelUp={fx.vocabulary?.levelUp ?? false} />
      <Track p={p.typing} gained={fx.typing?.gained ?? 0} levelUp={fx.typing?.levelUp ?? false} />
      <Track p={p.conversation} gained={fx.conversation?.gained ?? 0} levelUp={fx.conversation?.levelUp ?? false} />
    </div>
  );
}
