// How the dock shares its width: every zone's smallest and largest width, which zones take the
// spare width first, card sizes and rows per column. The components read these numbers, so a
// correction to a width is made here and nowhere else. All in px at 100% UI scale; they reach the
// page as rem, so the View menu's scale carries them.

export interface ZoneSize {
  /** A zone never goes below this; past it the body scrolls sideways as a whole. */
  min: number;
  /** `content`: all its cards at their largest, plus gaps. */
  max: number | 'content';
  /** Takes spare width before every zone that is not. */
  first?: true;
  /** The smallest width on a narrow dock (`NARROW`), when that is another one. */
  narrowMin?: number;
}

export interface CardSize {
  min: number;
  max: number;
}

/** A list that fills a column top to bottom, then starts the next. */
export interface ColumnSize {
  /** Rows in a column, and a row's height. */
  rows: number;
  height: number;
  /** Space between rows, and between columns. */
  rowGap: number;
  columnGap: number;
  /** One column is as wide as the zone; without it, as wide as its widest item. */
  wide?: true;
}

export const FOG_ZONES = {
  fog: { min: 110, max: 140 },
  brush: { min: 400, max: 470 },
  party: { min: 150, max: 190 },
  look: { min: 254, max: 320 },
} satisfies Record<string, ZoneSize>;

export const MAP_ZONES = {
  show: { min: 220, max: 250 },
  /** The picked family's cards: Rooms, Doors, Triggers, Levels and Crossings alike. */
  family: { min: 330, max: 'content', first: true },
  labels: { min: 220, max: 320 },
  lightsAll: { min: 130, max: 150 },
  /** Only on a map with light groups. */
  lightsByGroup: { min: 150, max: 200 },
  lightsByRoom: { min: 150, max: 200 },
  lights: { min: 280, max: 'content', first: true },
} satisfies Record<string, ZoneSize>;

export const MAP_CARDS = {
  family: { min: 150, max: 220 },
  /** Its two buttons side by side, whole. */
  level: { min: 200, max: 220 },
  light: { min: 132, max: 220 },
} satisfies Record<string, CardSize>;

export const MAP_COLUMNS = {
  lightSwitches: { rows: 4, height: 28, rowGap: 0, columnGap: 14, wide: true },
  levelSeats: { rows: 2, height: 22, rowGap: 5, columnGap: 6 },
} satisfies Record<string, ColumnSize>;

export const SCENE_ZONES = {
  scenes: { min: 330, max: 'content', first: true },
  picked: { min: 380, max: 480 },
} satisfies Record<string, ZoneSize>;

export const SCENE_CARDS = { scene: { min: 200, max: 260 } } satisfies Record<string, CardSize>;

export const SOUND_ZONES = {
  /** The switch, and a chip for each thing playing. */
  table: { min: 150, max: 180 },
  /** Four tracks and None at 56. */
  music: { min: 312, max: 392 },
  /** Two rows of six tiles at 56. */
  board: { min: 376, max: 472 },
  placed: { min: 270, max: 'content', first: true },
} satisfies Record<string, ZoneSize>;

export const SOUND_CARDS = {
  track: { min: 52, max: 72 },
  sound: { min: 132, max: 190 },
} satisfies Record<string, CardSize>;

/** On the map: a zone for each kind of token there is, then the picked one's three. */
export const TOKEN_ZONES = {
  party: { min: 78, max: 'content', first: true },
  /** Two cards at their smallest: with a token picked, a map with NPCs still fits a 1280 window. */
  npcs: { min: 164, max: 'content', first: true },
  monsters: { min: 250, max: 'content', first: true },
  picked: { min: 286, max: 330 },
  who: { min: 152, max: 180 },
  shown: { min: 112, max: 160 },
} satisfies Record<string, ZoneSize>;

/** The token type editor; a character's Token settings use the same picture, shown and save zones. */
export const TYPE_ZONES = {
  picture: { min: 248, max: 280, narrowMin: 224 },
  name: { min: 130, max: 180 },
  stats: { min: 104, max: 140 },
  vision: { min: 268, max: 330 },
  shown: { min: 112, max: 140 },
  /** Player characters only. */
  who: { min: 84, max: 130 },
  save: { min: 98, max: 120 },
  /** The Delete question, in place of the shown, who and save zones and no wider than they were. */
  remove: { min: 340, max: 420 },
} satisfies Record<string, ZoneSize>;

export const TOKEN_CARDS = {
  type: { min: 108, max: 140 },
  seat: { min: 264, max: 340 },
  /** A token on the map, and a character to hand to a seat. */
  token: { min: 78, max: 110 },
} satisfies Record<string, CardSize>;

export const ENCOUNTER_ZONES = {
  fighters: { min: 302, max: 420 },
  start: { min: 136, max: 170 },
  rolling: { min: 156, max: 170 },
  fight: { min: 84, max: 100 },
  order: { min: 240, max: 'content', first: true },
  selected: { min: 180, max: 240 },
  effects: { min: 196, max: 330 },
  prepped: { min: 200, max: 'content', first: true },
} satisfies Record<string, ZoneSize>;

export const ENCOUNTER_CARDS = {
  order: { min: 108, max: 208 },
  prepped: { min: 180, max: 230 },
} satisfies Record<string, CardSize>;

export const ENCOUNTER_COLUMNS = {
  fighters: { rows: 3, height: 26, rowGap: 5, columnGap: 6 },
  effects: { rows: 2, height: 24, rowGap: 5, columnGap: 6 },
  /** What the selection has. */
  conditions: { rows: 1, height: 22, rowGap: 0, columnGap: 6 },
} satisfies Record<string, ColumnSize>;

export const STORY_ZONES = {
  goTo: { min: 116, max: 150 },
  handouts: { min: 340, max: 'content', first: true },
  newHandout: { min: 400, max: 760, first: true },
  title: { min: 160, max: 200 },
  read: { min: 170, max: 240 },
  journal: { min: 70, max: 90 },
} satisfies Record<string, ZoneSize>;

export const STORY_CARDS = { handout: { min: 216, max: 260 } } satisfies Record<string, CardSize>;

export const STORY_COLUMNS = {
  players: { rows: 3, height: 22, rowGap: 5, columnGap: 6 },
  rooms: { rows: 1, height: 22, rowGap: 0, columnGap: 4 },
} satisfies Record<string, ColumnSize>;

export const DICE_ZONES = {
  roll: { min: 228, max: 270 },
  ask: { min: 174, max: 220 },
  requests: { min: 204, max: 'content' },
  tables: { min: 230, max: 300, first: true },
  saved: { min: 214, max: 270 },
} satisfies Record<string, ZoneSize>;

export const DICE_CARDS = { request: { min: 204, max: 300 } } satisfies Record<string, CardSize>;

/** A request card holds its answers two to a column, so many of them need a wider one. */
export const requestCard = (answers: number): CardSize =>
  answers >= 7 ? { min: 400, max: 400 } : answers >= 5 ? { min: 300, max: 300 } : DICE_CARDS.request;

export const DICE_COLUMNS = {
  players: { rows: 1, height: 22, rowGap: 0, columnGap: 4 },
  /** Tables and saved rolls; a row less while the form under them says what is wrong. */
  rolls: { rows: 3, height: 26, rowGap: 0, columnGap: 14, wide: true },
  rollsShort: { rows: 2, height: 26, rowGap: 0, columnGap: 14, wide: true },
} satisfies Record<string, ColumnSize>;

/** px at 100% as rem. */
export const rem = (px: number): string => `${px / 16}rem`;
