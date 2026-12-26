// @levels: level spots at the table. The DM marks a level's spot, brings the party to it, undoes and
// redoes, and the outlines stay on the DM's map. Screenshots go to SHOTS_DIR, else the test's output.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { assertMapLoaded, expect, hostMap, joinTable, startTable, test, tokenPoint, worldPoint } from './fixtures';

const TWO_LEVELS = join(import.meta.dirname, '../../testdata/two-levels.ggvtt');

test.use({ viewport: { width: 1280, height: 720 } });

type Rect = { x0: number; y0: number; x1: number; y1: number; levelId?: string };
interface Seen {
  session: {
    activeSceneId: string;
    modules: {
      tokens: {
        byScene: Record<string, Record<string, { id: string; name: string; x: number; y: number; levelId?: string }>>;
        partyStart?: Record<string, Rect>;
        levelSpots?: Record<string, Record<string, Rect>>;
      };
    };
  };
  sendCommand(m: string, a: string, p: unknown): void;
}

/** The token and the spots, read from the page's session store (`window.__sessionStore`). */
const read = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __sessionStore: { getState(): Seen } }).__sessionStore.getState().session;
    const tokens = s.modules.tokens;
    const t = Object.values(tokens.byScene[s.activeSceneId] ?? {}).find((v) => v.name === 'Bram');
    return {
      token: t ? { levelId: t.levelId ?? null, x: t.x, y: t.y } : null,
      partyStart: tokens.partyStart?.[s.activeSceneId] ?? null,
      spots: tokens.levelSpots?.[s.activeSceneId] ?? {},
    };
  });

const inside = (t: { x: number; y: number }, r: Rect) =>
  Math.floor(t.x) >= r.x0 && Math.floor(t.x) <= r.x1 && Math.floor(t.y) >= r.y0 && Math.floor(t.y) <= r.y1;

/** What lies on top at a point of the map element: the canvas, or whatever covers it. */
async function onTop(page: Page, at: { x: number; y: number }) {
  const box = (await page.getByTestId('game-canvas').boundingBox())!;
  const p = { x: box.x + at.x, y: box.y + at.y };
  const what = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el ? `${el.tagName}${el.closest('[data-testid]') ? `[${el.closest('[data-testid]')!.getAttribute('data-testid')}]` : ''}` : 'nothing';
  }, p);
  return { ...p, what };
}

test('@levels level spots: mark, bring, undo, outlines', async ({ page, newContext }) => {
  test.setTimeout(300_000);
  const shots = process.env.SHOTS_DIR ?? test.info().outputDir;
  mkdirSync(shots, { recursive: true });
  const shot = (p: Page, name: string) => p.screenshot({ path: join(shots, `${name}.png`) });
  const log = (line: string) => console.log(line);
  const errors: string[] = [];
  const watch = (p: Page, who: string) => {
    p.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
    p.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
    p.on('response', (r) => r.status() >= 400 && errors.push(`${who} ${r.status()} ${new URL(r.url()).pathname}`));
  };
  page.setDefaultTimeout(15_000);
  watch(page, 'dm');

  // A step that fails is logged and pictured, the walk goes on, and the test fails at the end.
  const failed: string[] = [];
  const step = async (name: string, body: () => Promise<void>) => {
    try {
      await body();
      log(`STEP ${name}: PASS`);
    } catch (e) {
      failed.push(name);
      log(`STEP ${name}: FAIL ${(e as Error).message.slice(0, 700)}`);
      await shot(page, `${name}-fail`);
    }
  };

  // 1. Table, player, Start.
  const table = await hostMap(page, TWO_LEVELS, 'Two Levels');
  await page.evaluate(() => {
    (window as unknown as { __sessionStore: { getState(): Seen } }).__sessionStore
      .getState()
      .sendCommand('tokens', 'library-upsert', { name: 'Bram', kind: 'pc', size: 'medium', disposition: 'friendly', hp: { max: 24 } });
  });
  const player = await (await newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  player.setDefaultTimeout(15_000);
  watch(player, 'player');
  await joinTable(player, table.inviteCode, 'Pim');
  await startTable(page, player, 'Bram');
  await assertMapLoaded(player, 'Two Levels');
  await expect.poll(async () => (await read(page)).token).not.toBeNull();
  const hide = page.getByTestId('invite-card-hide');
  if (await hide.isVisible()) await hide.click();
  log(`start: ${JSON.stringify(await read(page))}`);
  await shot(page, '01-started-dm');
  await shot(player, '01-started-player');

  const levels = page.getByTestId('map-levels');
  const card = (id: string): Locator => levels.locator(`[data-level-id="${id}"]`);
  const party = page.getByTestId('party-start-outline');
  const arrival = page.getByTestId('level-spot-outline');
  const openLevels = async () => {
    if (!(await page.getByTestId('map-body').isVisible())) await page.getByTestId('dock-tab-map').click();
    if (!(await levels.isVisible())) await page.getByTestId('map-family-levels').click();
    await expect(levels).toBeVisible();
  };
  const go = async (id: string) => {
    const b = card(id).getByTestId('level-go');
    if (await b.isEnabled()) await b.click();
    await expect(b).toHaveText('Showing');
  };

  let tagged = '';
  let other = '';
  await step('02-levels-zone', async () => {
    await openLevels();
    await shot(page, '02-levels-page');
    await page.getByTestId('dock').screenshot({ path: join(shots, '02-levels-dock.png') });
    const ids = await levels.locator('[data-level-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-level-id')!));
    for (const id of ids) {
      if (await card(id).getByTestId('level-party-start').count()) tagged = id;
      else other = id;
      const c = (await card(id).boundingBox())!;
      const fmt = (b: { x: number; y: number; width: number; height: number }) =>
        `x=${b.x.toFixed(1)} y=${b.y.toFixed(1)} r=${(b.x + b.width).toFixed(1)} b=${(b.y + b.height).toFixed(1)}`;
      const sizes = await card(id).evaluate((el) => `scroll ${el.scrollWidth}x${el.scrollHeight} client ${el.clientWidth}x${el.clientHeight}`);
      log(`card ${id}: ${fmt(c)} ${sizes} text=${JSON.stringify(await card(id).innerText())}`);
      for (const tid of ['level-go', 'level-spot', 'level-bring']) {
        const loc = card(id).getByTestId(tid);
        const b = (await loc.boundingBox())!;
        const fits = b.x >= c.x && b.y >= c.y && b.x + b.width <= c.x + c.width + 0.5 && b.y + b.height <= c.y + c.height + 0.5;
        const clip = await loc.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { textCut: el.scrollWidth > el.clientWidth, covered: !el.contains(hit) };
        });
        log(`  ${tid} "${await loc.innerText()}" ${fmt(b)} insideCard=${fits} textCut=${clip.textCut} covered=${clip.covered}`);
      }
    }
    const dock = (await page.getByTestId('dock').boundingBox())!;
    log(`dock: ${JSON.stringify(dock)} viewport 1280x720; tagged=${tagged} other=${other}`);
    await expect(levels.locator('[data-level-id]')).toHaveCount(2);
    await expect(levels.getByTestId('level-party-start')).toHaveCount(1);
    await expect(card(tagged).getByTestId('level-spot')).toHaveText('Move spot');
    await expect(card(other).getByTestId('level-spot')).toHaveText('Set spot');
    for (const id of [tagged, other]) await expect(card(id).getByTestId('level-bring')).toHaveText('Bring party');
  });
  if (!tagged || !other) {
    tagged ||= 'lvl-high';
    other ||= 'lvl-low';
  }

  const before = (await read(page)).token!;
  let after = before;
  await step('03-bring-no-spot', async () => {
    await openLevels();
    await card(other).getByTestId('level-bring').click();
    await expect(card(other).getByTestId('level-go')).toHaveText('Showing');
    const said = await page.getByText(/Marking the spot for/).allInnerTexts();
    log(`marking text: ${JSON.stringify(said)}`);
    expect(said.length).toBeGreaterThan(0);
    await shot(page, '03a-armed');
    // Cells 3..5 of open floor; the first candidate whose two corners have the canvas on top.
    let drag: { a: { x: number; y: number }; b: { x: number; y: number }; cell: number[] } | null = null;
    for (const [cx, cy] of [[7, 3], [7, 4], [8, 3], [7, 2], [3, 3], [3, 5], [9, 3]]) {
      const a = await onTop(page, await worldPoint(page, cx! + 0.5, cy! + 0.5));
      const b = await onTop(page, await worldPoint(page, cx! + 2.5, cy! + 2.5));
      log(`candidate ${cx},${cy}: ${a.what} / ${b.what}`);
      if (a.what.startsWith('CANVAS') && b.what.startsWith('CANVAS')) {
        drag = { a, b, cell: [cx!, cy!] };
        break;
      }
    }
    expect(drag, 'a 3x3 patch of floor clear of the dock and strip').not.toBeNull();
    await page.mouse.move(drag!.a.x, drag!.a.y);
    await page.mouse.down();
    await page.mouse.move(drag!.b.x, drag!.b.y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await read(page)).token?.levelId).toBe(other);
    const now = await read(page);
    after = now.token!;
    log(`dragged from cell ${drag!.cell}; spot=${JSON.stringify(now.spots[other])} token before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    await shot(page, '03b-brought');
    await expect(arrival).toBeVisible();
    await expect(arrival).toHaveText('Arrival');
    expect(inside(after, now.spots[other]!)).toBe(true);
    await expect(card(other).getByTestId('level-spot')).toHaveText('Move spot');
  });

  await step('04-player', async () => {
    const name = await card(other).locator('span[title]').first().getAttribute('title');
    await expect(player.getByTestId('title-level')).toContainText(name!);
    await expect.poll(async () => (await read(player)).token?.levelId).toBe(other);
    log(`player title-level="${await player.getByTestId('title-level').innerText()}" token=${JSON.stringify((await read(player)).token)} tokenPoint=${JSON.stringify(await tokenPoint(player, 'Bram'))}`);
    await player.waitForTimeout(1500);
    await shot(player, '04-player');
    for (const id of ['party-start-outline', 'level-spot-outline', 'map-levels', 'level-spot', 'level-bring']) await expect(player.getByTestId(id)).toHaveCount(0);
  });

  await step('05-undo-redo', async () => {
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await read(page)).token).toEqual(before);
    log(`undo: ${JSON.stringify(await read(page))}`);
    await shot(page, '05a-undone');
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await read(page)).token).toEqual(after);
    log(`redo: ${JSON.stringify((await read(page)).token)}`);
    await shot(page, '05b-redone');
  });

  await step('06-outlines', async () => {
    await openLevels();
    await go(tagged);
    await expect(party).toBeVisible();
    await expect(party).toHaveText('Party start');
    await expect(arrival).toHaveCount(0);
    await shot(page, '06a-tagged');
    await go(other);
    await expect(arrival).toBeVisible();
    await expect(party).toHaveCount(0);
    await shot(page, '06b-other');
    await page.getByTestId('dock-tab-tokens').click();
    await expect(arrival).toHaveCount(0);
    await expect(party).toHaveCount(0);
    await shot(page, '06c-tokens-tab');
  });

  await step('07-bring-selected', async () => {
    await openLevels();
    const current = (await read(page)).token!;
    await go(current.levelId ?? 'lvl-high');
    await page.waitForTimeout(800);
    const at = await onTop(page, await tokenPoint(page, 'Bram'));
    log(`token click at ${at.x.toFixed(0)},${at.y.toFixed(0)} top=${at.what}`);
    await page.mouse.click(at.x, at.y);
    await openLevels();
    log(`bring labels: ${JSON.stringify(await levels.getByTestId('level-bring').allInnerTexts())}`);
    await shot(page, '07a-selected');
    for (const id of [tagged, other]) await expect(card(id).getByTestId('level-bring')).toHaveText('Bring 1 selected');
    await card(tagged).getByTestId('level-bring').click();
    await expect.poll(async () => (await read(page)).token?.levelId).toBe(tagged);
    const now = await read(page);
    log(`after bring: token=${JSON.stringify(now.token)} partyStart=${JSON.stringify(now.partyStart)}`);
    await expect(card(tagged).getByTestId('level-go')).toHaveText('Showing');
    await page.waitForTimeout(800);
    await shot(page, '07b-brought');
    expect(inside(now.token!, now.partyStart!)).toBe(true);
  });

  log(`CONSOLE ERRORS (${errors.length}): ${JSON.stringify(errors.slice(0, 20))}`);
  expect(failed, 'steps that failed').toEqual([]);
});
