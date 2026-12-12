// One picture per style, its colours on swatches: a pack names one style of art in several colours
// by name alone (FA_Wall_Wood_Light_B, FA_Wall_Wood_Dark_B), and a picker shows the style once.
// Pure: names in, styles and runs out, so the pickers and the asset library group alike.

/** A name read as a style of art in one of its colours. */
export interface StyleName {
  /** What tells this style from every other, in any picker: its kind and its style. */
  key: string;
  /** The style in words, as its tile names it: Wood B, Stone cliff A1, Wooden flooring A. */
  style: string;
  /** The colour in words: Light, Earthy, Ashen. */
  colour: string;
}

/** `PlasterWood` as words: Plaster and wood. */
function camelWords(s: string): string {
  const text = s
    .split(/(?<=[a-z])(?=[A-Z])/)
    .map((w) => w.toLowerCase())
    .join(' and ');
  return text[0].toUpperCase() + text.slice(1);
}

/** `Wooden_Flooring_` as words: Wooden flooring. */
const words = (s: string): string => {
  const text = s.replace(/_+$/, '').replace(/_/g, ' ').toLowerCase();
  return text[0].toUpperCase() + text.slice(1);
};

/** A wall set: `<pack>_Wall_<Material>_<Colour>_<Style>` (FA_Wall_Wood_Light_B). */
const WALL = /^[A-Z]+_Wall_([A-Za-z]+)_([A-Za-z]+)_([A-Z]\d?)$/;
/** A cliff kit: `<pack>_Cliff_<Material>_<Colour>_<Tier>` (FA_Cliff_Stone_Earthy_A1). Each tier is a style of its own. */
const CLIFF = /^[A-Z]+_Cliff_([A-Za-z]+)_([A-Za-z]+)_([A-Z]\d?)$/;
/**
 * A floor's material: `<pack>_<Words>_<Style>_<Colour>`, a size maybe after (FA_Wooden_Flooring_A_Ashen,
 * FA_Wooden_Flooring_A_Walnut_5x5). A numbered texture (FA_Grass_A_01) names no colour.
 */
const FLOOR = /^[A-Z]+_((?:[A-Z][a-z]+_)+)([A-Z]\d?)_([A-Z][a-z]+)(?:_\d+x\d+)?$/;

/**
 * A wall set's id, a cliff kit's id or a floor's material read as a style and a colour; null for a
 * name of any other shape, which stays a tile of its own.
 */
export function parseStyleName(name: string): StyleName | null {
  let m = WALL.exec(name);
  if (m) {
    const style = `${camelWords(m[1])} ${m[3]}`;
    return { key: `wall:${style}`, style, colour: camelWords(m[2]) };
  }
  m = CLIFF.exec(name);
  if (m) {
    const style = `${camelWords(m[1])} cliff ${m[3]}`;
    return { key: `cliff:${style}`, style, colour: camelWords(m[2]) };
  }
  m = FLOOR.exec(name);
  if (m) {
    const style = `${words(m[1])} ${m[2]}`;
    return { key: `floor:${style}`, style, colour: m[3] };
  }
  return null;
}

/**
 * A tile's name under its heading: the pack's prefix (FA, GG) and the leading words the heading
 * already says left off, so what tells two tiles apart shows. Wooden flooring A under Wooden
 * floors reads Flooring A, Plaster and wood A1 under Plaster and wood reads A1. The last word stays.
 */
export function nameUnder(name: string, heading: string | undefined): string {
  const words = name.replace(/^(FA|GG)[\s_]+/, '').split(/[\s_]+/).filter(Boolean);
  const said = new Set((heading ?? '').toLowerCase().split(/[\s_-]+/).filter(Boolean));
  let i = 0;
  while (i < words.length - 1 && said.has(words[i].toLowerCase().replace(/,$/, ''))) i++;
  const text = words.slice(i).join(' ');
  return text ? text[0].toUpperCase() + text.slice(1) : name;
}

/** One place in a picker: a tile of its own, or a style standing for its colours. */
export type StyleCell<T> =
  | { kind: 'one'; item: T }
  | { kind: 'style'; key: string; style: string; members: { item: T; colour: string }[] };

/**
 * Items as a picker shows them: each style once, where its first colour stood, holding its colours
 * in their order; an item whose name reads as no style, or the only colour of its style, stays as it is.
 */
export function groupStyles<T>(items: readonly T[], styleOf: (item: T) => StyleName | null | undefined): StyleCell<T>[] {
  const cells: (StyleCell<T> & { kind: 'style' })[] = [];
  const out: StyleCell<T>[] = [];
  const byKey = new Map<string, StyleCell<T> & { kind: 'style' }>();
  for (const item of items) {
    const s = styleOf(item);
    if (!s) {
      out.push({ kind: 'one', item });
      continue;
    }
    let cell = byKey.get(s.key);
    if (!cell) {
      cell = { kind: 'style', key: s.key, style: s.style, members: [] };
      byKey.set(s.key, cell);
      cells.push(cell);
      out.push(cell);
    }
    cell.members.push({ item, colour: s.colour });
  }
  return out.map((c) => (c.kind === 'style' && c.members.length === 1 ? { kind: 'one', item: c.members[0].item } : c));
}

/**
 * The colour a style's tile shows: the picked one, else the colour last used for the style (by
 * name, so a picker and the library share it), else the first. With `wanted` (a search, Used),
 * only a wanted colour is shown while the style has one.
 */
export function shownMember<T>(
  members: readonly { item: T; colour: string }[],
  idOf: (item: T) => string,
  picked: string | undefined,
  lastColour: string | undefined,
  wanted?: (item: T) => boolean,
): { item: T; colour: string } {
  const ok = (m: { item: T }) => !wanted || wanted(m.item);
  return (
    members.find((m) => picked !== undefined && idOf(m.item) === picked && ok(m)) ??
    members.find((m) => lastColour !== undefined && m.colour === lastColour && ok(m)) ??
    members.find(ok) ??
    members[0]
  );
}
