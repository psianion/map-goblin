// The library's props: what the map already uses, and a fuzzy search of our own (no
// dependency). Pure: no store, no React, no catalogue reads.
import type { Layer } from '@/store/types';

/** The catalogue fields the search reads (a `CatalogEntry` has them all). */
export interface PropEntryLike {
  id: string;
  packId: string;
  set?: string;
  material: string;
  gridSize: string;
  label: string;
  tags: readonly string[];
  /** The pack's variant family; absent, the entry is a family of one. */
  family?: string;
}

/** A set's name as a DM reads it: `demo-door-props` → Door Props, `GG_Cave_Ink` → Cave Ink. */
export function categoryLabel(set: string): string {
  return set
    .replace(/^demo-/i, '')
    .replace(/^GG_/, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/* ── Used on this map ───────────────────────────────────── */

/** How many times each pack asset is placed on the map, over every layer. Imported images are not props. */
export function usedOnMap(layers: readonly Layer[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const layer of layers) {
    if (layer.type !== 'dungeon') continue;
    for (const c of layer.children) {
      if (c.childType !== 'asset' || c.objectType !== 'asset') continue;
      out.set(c.assetId, (out.get(c.assetId) ?? 0) + 1);
    }
  }
  return out;
}

/* ── Search ─────────────────────────────────────────────── */

const CONTIGUOUS = 3;
/** The token starts a word ("brl" on "barrel", not on "umbrella"). */
const WORD_START = 2;
/** The token ends a word: an abbreviation like "brl" ends where "barrel" does. */
const WORD_END = 3;
/** The match starts the text itself. */
const TEXT_START = 1;
/** Per letter skipped between two matched ones. */
const GAP = 1;
/** A token's letters must fall within this many times its length. */
const MAX_SPAN = 2;
/** A token found only outside the label (family, set, tags) scores this much less. */
const OFF_LABEL = 3;

/** A lower-case letter or digit (`ch` is undefined past either end of the text). */
const isWordChar = (ch: string | undefined): boolean => {
  const c = ch === undefined ? -1 : ch.charCodeAt(0);
  return (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
};

/** The best score of one token as a subsequence of `text` (both lower case), or null. `atWords`: only where it starts a word. */
function tokenScore(token: string, text: string, atWords = false): number | null {
  let best: number | null = null;
  for (let start = text.indexOf(token[0]); start !== -1; start = text.indexOf(token[0], start + 1)) {
    const startsWord = start === 0 || !isWordChar(text[start - 1]);
    if (atWords && !startsWord) continue;
    let score = start === 0 ? TEXT_START : 0;
    if (startsWord) score += WORD_START;
    let prev = -1;
    let at = start;
    let ok = true;
    for (let k = 0; k < token.length; k++) {
      const j = k === 0 ? start : text.indexOf(token[k], at);
      if (j === -1) {
        ok = false;
        break;
      }
      score += 1;
      if (k > 0) score += j === prev + 1 ? CONTIGUOUS : -(j - prev - 1) * GAP;
      prev = j;
      at = j + 1;
    }
    // Letters strewn far apart are not a match: the run may be at most twice the token.
    if (!ok || prev - start + 1 > token.length * MAX_SPAN) continue;
    if (prev === text.length - 1 || !isWordChar(text[prev + 1])) score += WORD_END;
    if (best === null || score > best) best = score;
  }
  return best;
}

/**
 * How well `query` matches `text`: every space-separated token must appear in order as a
 * subsequence; runs of contiguous letters and whole words score up, skipped letters score down.
 * 0 when any token is missing. `label` (the start of `text`) is preferred over the rest, where a
 * token counts only at the start of a word: "door" finds the tag `door`, not `indoor`.
 */
export function fuzzyScore(query: string, text: string, label = text): number {
  return tokensScore(queryTokens(query), text.toLowerCase(), label.toLowerCase());
}

/** A query's tokens, lower case. */
function queryTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** `fuzzyScore` for tokens already split and texts already lower case. */
function tokensScore(tokens: readonly string[], lowText: string, lowLabel: string): number {
  if (tokens.length === 0) return 0;
  let total = 0;
  for (const t of tokens) {
    const inLabel = tokenScore(t, lowLabel);
    const inText = inLabel === null ? tokenScore(t, lowText, true) : null;
    if (inLabel === null && inText === null) return 0;
    total += inLabel ?? (inText as number) - OFF_LABEL;
  }
  return Math.max(total, 0.01);
}

/**
 * What a search reads of an entry: its label first, then family, set and tags. A shelf's tag
 * (`group-light`) is left out: it would find every prop on the shelf for one of its words.
 */
export function searchText(e: PropEntryLike): string {
  return [e.label, e.family?.replace(/_/g, ' ') ?? '', e.set ?? '', ...e.tags.filter((t) => !t.startsWith('group-'))].join(' ');
}

/**
 * Each entry's search text and label, lower case, worked out once: a search runs on every
 * keystroke over the same catalogue entries, which do not change while installed.
 */
const lowered = new WeakMap<PropEntryLike, { text: string; label: string }>();

function loweredOf(e: PropEntryLike): { text: string; label: string } {
  let hit = lowered.get(e);
  if (!hit) {
    hit = { text: searchText(e).toLowerCase(), label: e.label.toLowerCase() };
    lowered.set(e, hit);
  }
  return hit;
}

/** The entries matching `query`, best first; ties go to the shorter label. */
export function searchProps<E extends PropEntryLike>(entries: readonly E[], query: string): E[] {
  if (!query.trim()) return [...entries];
  const tokens = queryTokens(query);
  const scored: { e: E; score: number }[] = [];
  for (const e of entries) {
    const low = loweredOf(e);
    const score = tokensScore(tokens, low.text, low.label);
    if (score > 0) scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.label.length - b.e.label.length).map((x) => x.e);
}
