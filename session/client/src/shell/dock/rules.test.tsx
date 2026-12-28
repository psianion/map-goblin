import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CardRow, ColumnList, HeaderLine, Zone, Zones } from './parts';
import {
  DICE_CARDS,
  DICE_COLUMNS,
  DICE_ZONES,
  ENCOUNTER_CARDS,
  ENCOUNTER_COLUMNS,
  ENCOUNTER_ZONES,
  FOG_ZONES,
  MAP_CARDS,
  MAP_COLUMNS,
  MAP_ZONES,
  SCENE_CARDS,
  SCENE_ZONES,
  SOUND_CARDS,
  SOUND_ZONES,
  STORY_CARDS,
  STORY_COLUMNS,
  STORY_ZONES,
  TOKEN_CARDS,
  TOKEN_ZONES,
  TYPE_ZONES,
  requestCard,
  type CardSize,
  type ZoneSize,
} from './rules';

/** What the dock leaves its zones in a window this wide. */
const zonesIn = (windowWidth: number): number => windowWidth - 102;
/** The gap on each side of a hairline, and the hairline. */
const between = (width: number): number => 2 * (width < 1238 ? 11 : 14) + 1;

/** All of a card row at its largest, plus what stands outside it. */
const cards = (n: number, card: CardSize, outside = 0): number => outside + n * card.max + (n - 1) * 8;

/**
 * The browser's own sharing of a flex row of zones, for the numbers in rules.ts: each starts at its
 * smallest, the spare is shared by weight, and one that reaches its largest hands back the rest.
 */
function share(width: number, zones: { size: ZoneSize; content?: number }[]): number[] {
  const least = (z: ZoneSize) => (width < 1238 ? (z.narrowMin ?? z.min) : z.min);
  const most = zones.map(({ size, content }) => Math.max(least(size), size.max === 'content' ? content! : size.max));
  const at = zones.map((z) => least(z.size));
  const weight = zones.map((z) => (z.size.first ? 1000 : 1));
  const room = width - between(width) * (zones.length - 1);
  const open = new Set(zones.keys());
  for (;;) {
    const spare = room - at.reduce((sum, w) => sum + w, 0);
    if (spare <= 0.001 || open.size === 0) return at;
    const total = [...open].reduce((sum, i) => sum + weight[i]!, 0);
    const full = [...open].filter((i) => at[i]! + (spare * weight[i]!) / total >= most[i]!);
    if (full.length === 0) {
      for (const i of open) at[i]! += (spare * weight[i]!) / total;
      return at;
    }
    for (const i of full) {
      at[i] = most[i]!;
      open.delete(i);
    }
  }
}

const ROWS: Record<string, ZoneSize[]> = {
  Fog: [FOG_ZONES.fog, FOG_ZONES.brush, FOG_ZONES.party, FOG_ZONES.look],
  'Map, a family of cards': [MAP_ZONES.show, MAP_ZONES.family],
  'Map, Labels': [MAP_ZONES.show, MAP_ZONES.labels],
  'Map, Lights with groups': [MAP_ZONES.show, MAP_ZONES.lightsAll, MAP_ZONES.lightsByGroup, MAP_ZONES.lightsByRoom, MAP_ZONES.lights],
  Scenes: [SCENE_ZONES.scenes, SCENE_ZONES.picked],
  Sound: [SOUND_ZONES.table, SOUND_ZONES.music, SOUND_ZONES.board, SOUND_ZONES.placed],
  'Tokens, on the map with every kind and one picked': [
    TOKEN_ZONES.party,
    TOKEN_ZONES.npcs,
    TOKEN_ZONES.monsters,
    TOKEN_ZONES.picked,
    TOKEN_ZONES.who,
    TOKEN_ZONES.shown,
  ],
  'Tokens, a player character’s type': [
    TYPE_ZONES.picture,
    TYPE_ZONES.name,
    TYPE_ZONES.stats,
    TYPE_ZONES.vision,
    TYPE_ZONES.shown,
    TYPE_ZONES.who,
    TYPE_ZONES.save,
  ],
  'Tokens, deleting a type': [TYPE_ZONES.picture, TYPE_ZONES.name, TYPE_ZONES.stats, TYPE_ZONES.vision, TYPE_ZONES.remove],
  'Encounter, before': [ENCOUNTER_ZONES.fighters, ENCOUNTER_ZONES.start, ENCOUNTER_ZONES.selected, ENCOUNTER_ZONES.effects, ENCOUNTER_ZONES.prepped],
  'Encounter, rolling': [ENCOUNTER_ZONES.rolling, ENCOUNTER_ZONES.order, ENCOUNTER_ZONES.selected, ENCOUNTER_ZONES.effects],
  'Encounter, fighting': [ENCOUNTER_ZONES.fight, ENCOUNTER_ZONES.order, ENCOUNTER_ZONES.selected, ENCOUNTER_ZONES.effects],
  Story: [STORY_ZONES.goTo, STORY_ZONES.handouts, STORY_ZONES.title, STORY_ZONES.read, STORY_ZONES.journal],
  'Story, a new handout': [STORY_ZONES.goTo, STORY_ZONES.newHandout, STORY_ZONES.title, STORY_ZONES.read, STORY_ZONES.journal],
  Dice: [DICE_ZONES.roll, DICE_ZONES.ask, DICE_ZONES.requests, DICE_ZONES.tables, DICE_ZONES.saved],
};

/** What a row of zones needs at its smallest in a window this wide. */
const least = (windowWidth: number, zones: ZoneSize[]): number => {
  const width = zonesIn(windowWidth);
  return zones.reduce((sum, z) => sum + (width < 1238 ? (z.narrowMin ?? z.min) : z.min), 0) + between(width) * (zones.length - 1);
};

describe('the width rules', () => {
  it('are the ones agreed on', () => {
    expect(FOG_ZONES).toEqual({ fog: { min: 110, max: 140 }, brush: { min: 400, max: 470 }, party: { min: 150, max: 190 }, look: { min: 254, max: 320 } });
    expect(MAP_ZONES).toMatchObject({
      show: { min: 220, max: 250 },
      family: { min: 330, max: 'content', first: true },
      lightsAll: { min: 130, max: 150 },
      lightsByGroup: { min: 150, max: 200 },
      lightsByRoom: { min: 150, max: 200 },
      lights: { min: 280, max: 'content', first: true },
    });
    expect('first' in MAP_ZONES.lightsByGroup).toBe(false);
    expect(MAP_CARDS).toEqual({ family: { min: 150, max: 220 }, level: { min: 200, max: 220 }, light: { min: 132, max: 220 } });
    expect(MAP_COLUMNS.lightSwitches).toMatchObject({ rows: 4, height: 28 });
    expect(SCENE_ZONES).toEqual({ scenes: { min: 330, max: 'content', first: true }, picked: { min: 380, max: 480 } });
    expect(SCENE_CARDS.scene).toEqual({ min: 200, max: 260 });
    expect(SOUND_ZONES).toEqual({
      table: { min: 150, max: 180 },
      music: { min: 312, max: 392 },
      board: { min: 376, max: 472 },
      placed: { min: 270, max: 'content', first: true },
    });
    expect(SOUND_CARDS).toEqual({ track: { min: 52, max: 72 }, sound: { min: 132, max: 190 } });
  });

  it('are the ones agreed on for Tokens, Encounter, Story and Dice', () => {
    expect(TOKEN_ZONES).toEqual({
      party: { min: 78, max: 'content', first: true },
      npcs: { min: 164, max: 'content', first: true },
      monsters: { min: 250, max: 'content', first: true },
      picked: { min: 286, max: 330 },
      who: { min: 152, max: 180 },
      shown: { min: 112, max: 160 },
    });
    expect(TYPE_ZONES).toEqual({
      picture: { min: 248, max: 280, narrowMin: 224 },
      name: { min: 130, max: 180 },
      stats: { min: 104, max: 140 },
      vision: { min: 268, max: 330 },
      shown: { min: 112, max: 140 },
      who: { min: 84, max: 130 },
      save: { min: 98, max: 120 },
      remove: { min: 340, max: 420 },
    });
    expect(TOKEN_CARDS).toEqual({ type: { min: 108, max: 140 }, seat: { min: 264, max: 340 }, token: { min: 78, max: 110 } });
    expect(ENCOUNTER_ZONES).toEqual({
      fighters: { min: 302, max: 420 },
      start: { min: 136, max: 170 },
      rolling: { min: 156, max: 170 },
      fight: { min: 84, max: 100 },
      order: { min: 240, max: 'content', first: true },
      selected: { min: 180, max: 240 },
      effects: { min: 196, max: 330 },
      prepped: { min: 200, max: 'content', first: true },
    });
    expect(ENCOUNTER_CARDS).toEqual({ order: { min: 108, max: 208 }, prepped: { min: 180, max: 230 } });
    expect(ENCOUNTER_COLUMNS).toMatchObject({ fighters: { rows: 3, height: 26 }, effects: { rows: 2, height: 24 } });
    expect(STORY_ZONES).toEqual({
      goTo: { min: 116, max: 150 },
      handouts: { min: 340, max: 'content', first: true },
      newHandout: { min: 400, max: 760, first: true },
      title: { min: 160, max: 200 },
      read: { min: 170, max: 240 },
      journal: { min: 70, max: 90 },
    });
    expect(STORY_CARDS.handout).toEqual({ min: 216, max: 260 });
    expect(STORY_COLUMNS).toMatchObject({ players: { rows: 3, height: 22 }, rooms: { rows: 1 } });
    expect(DICE_ZONES).toEqual({
      roll: { min: 228, max: 270 },
      ask: { min: 174, max: 220 },
      requests: { min: 204, max: 'content' },
      tables: { min: 230, max: 300, first: true },
      saved: { min: 214, max: 270 },
    });
    expect(DICE_COLUMNS).toMatchObject({ players: { rows: 1 }, rolls: { rows: 3, height: 26, wide: true } });
    expect([2, 4, 5, 6, 7, 12].map((n) => requestCard(n))).toEqual([
      DICE_CARDS.request,
      { min: 204, max: 300 },
      { min: 300, max: 300 },
      { min: 300, max: 300 },
      { min: 400, max: 400 },
      { min: 400, max: 400 },
    ]);
  });

  it('leave the tightest rows this much at 1280: Sound, the type of a player character, and every kind of token with one picked', () => {
    expect(zonesIn(1280)).toBe(1178);
    expect(least(1280, ROWS.Sound!)).toBe(1177);
    expect(least(1280, ROWS['Tokens, a player character’s type']!)).toBe(1158);
    expect(least(1280, ROWS['Tokens, on the map with every kind and one picked']!)).toBe(1157);
    // Asking about a delete moves nothing before it.
    expect(least(1280, ROWS['Tokens, deleting a type']!)).toBe(1158);
  });

  it.each(Object.entries(ROWS))('%s fits a 1280 window with every zone at its smallest', (_, zones) => {
    expect(least(1280, zones)).toBeLessThanOrEqual(zonesIn(1280));
  });

  // The gaps and Picture grow at the breakpoint, so a row that fits just under it has to fit just over it.
  it.each(Object.entries(ROWS))('%s fits a window just over the breakpoint', (_, zones) => {
    expect(least(1340, zones)).toBeLessThanOrEqual(zonesIn(1340));
  });

  it('fills a first zone to its largest before the others noticeably grow, then grows them, then leaves the rest empty', () => {
    const content = cards(4, MAP_CARDS.family);
    const map = [{ size: MAP_ZONES.show }, { size: MAP_ZONES.family, content }];
    const [tightShow, tightCards] = share(zonesIn(1280), map);
    expect(tightCards).toBeCloseTo(content, 0);
    expect(tightShow).toBeLessThan(250.1);
    const wide = share(zonesIn(1920), map);
    expect(wide).toEqual([250, content]);
    expect(wide[0]! + wide[1]! + 29).toBeLessThan(zonesIn(1920));
  });

  it('gives way in order as the window narrows: the empty space, the others to their smallest, then the cards', () => {
    const scenes = [{ size: SCENE_ZONES.scenes, content: cards(3, SCENE_CARDS.scene, 110) }, { size: SCENE_ZONES.picked }];
    const at = (windowWidth: number) => share(zonesIn(windowWidth), scenes);
    expect(at(1920)).toEqual([906, 480]);
    const [row, picked] = at(1366);
    expect(picked).toBeLessThan(381);
    expect(row).toBeLessThan(906);
    // Three cards still over their smallest at 1280: nothing scrolls yet.
    const [narrow, still] = at(1280);
    expect(still).toBeCloseTo(380, 0);
    expect((narrow! - 110 - 16) / 3).toBeGreaterThan(SCENE_CARDS.scene.min);
  });

  it('never goes under the smallest, whatever the window: the body scrolls instead', () => {
    const zones = ROWS['Map, Lights with groups']!.map((size) => ({ size, content: 900 }));
    expect(share(700, zones)).toEqual([220, 130, 150, 150, 280]);
  });

  it('takes a zone’s other smallest width under the breakpoint only', () => {
    const picture = [{ size: { min: 248, max: 280, narrowMin: 224 } }];
    expect(share(224, picture)).toEqual([224]);
    expect(share(1238, picture)).toEqual([280]);
  });
});

describe('the dock pieces read the rules', () => {
  afterEach(cleanup);

  it('hands a zone its widths in rem, and its weight', () => {
    render(
      <Zones>
        <Zone label="Rooms" hint="What a key holds" size={MAP_ZONES.family}>
          cards
        </Zone>
        <Zone label="Picture" size={{ min: 248, max: 280, narrowMin: 224 }}>
          art
        </Zone>
      </Zones>,
    );
    const first = screen.getByRole('region', { name: 'Rooms' }).style;
    expect([first.getPropertyValue('--zone-wide-min'), first.getPropertyValue('--zone-max'), first.getPropertyValue('--zone-grow')]).toEqual(['20.625rem', 'max-content', '1000']);
    expect(screen.getByText('What a key holds').className).toContain('truncate');
    const second = screen.getByRole('region', { name: 'Picture' }).style;
    expect([second.getPropertyValue('--zone-narrow-min'), second.getPropertyValue('--zone-max'), second.getPropertyValue('--zone-grow')]).toEqual(['14rem', '17.5rem', '1']);
  });

  it('hands a card row and a column list theirs, and only a header line’s hint shortens', () => {
    render(
      <>
        <CardRow size={SOUND_CARDS.sound} data-testid="cards">
          <li>a</li>
        </CardRow>
        <ColumnList size={MAP_COLUMNS.lightSwitches} data-testid="list">
          <li>a</li>
        </ColumnList>
        <HeaderLine hint="Nothing is hidden">
          <button>Hide all</button>
        </HeaderLine>
      </>,
    );
    expect(screen.getByTestId('cards').style.getPropertyValue('--card-min')).toBe('8.25rem');
    expect(screen.getByTestId('cards').style.getPropertyValue('--card-max')).toBe('11.875rem');
    const list = screen.getByTestId('list');
    expect([list.style.getPropertyValue('--column-rows'), list.style.getPropertyValue('--row-height'), list.hasAttribute('data-wide')]).toEqual(['4', '1.75rem', true]);
    expect(screen.getByText('Nothing is hidden').className).toContain('truncate');
  });

  it('fades a side only while it has more, as deep as what is hidden, and turns a wheel sideways', () => {
    render(
      <CardRow size={SOUND_CARDS.sound} data-testid="cards">
        <li>a</li>
      </CardRow>,
    );
    const row = screen.getByTestId('cards');
    const fades = () => [row.style.getPropertyValue('--fade-left'), row.style.getPropertyValue('--fade-right')];
    expect(row.hasAttribute('data-more')).toBe(false);
    Object.defineProperty(row, 'scrollWidth', { value: 500 });
    Object.defineProperty(row, 'clientWidth', { value: 300 });
    const turn = new WheelEvent('wheel', { deltaY: 180, cancelable: true });
    row.dispatchEvent(turn);
    expect(turn.defaultPrevented).toBe(true);
    expect(row.scrollLeft).toBe(180);
    row.dispatchEvent(new Event('scroll'));
    expect(row.hasAttribute('data-more')).toBe(true);
    expect(fades()).toEqual(['min(2rem, 180px)', 'min(2rem, 20px)']);
    row.dispatchEvent(new WheelEvent('wheel', { deltaY: 180, cancelable: true }));
    row.dispatchEvent(new Event('scroll'));
    expect(fades()).toEqual(['min(2rem, 200px)', '0px']);
    // At its end the wheel is the page's again.
    const past = new WheelEvent('wheel', { deltaY: 10, cancelable: true });
    row.dispatchEvent(past);
    expect(past.defaultPrevented).toBe(false);
  });
});
