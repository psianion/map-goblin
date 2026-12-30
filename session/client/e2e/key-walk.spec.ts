// @play: a player walks their own token with W, A, S and D (docs/plans/wasd-walk).
//
// The map is the outdoor cave with one short free-standing wall added south of the party start, so
// there is a wall with a way round. What each seat sends is read off its socket, with the time.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  CAVE,
  OUTDOOR_CAVE,
  OUTDOOR_CAVE_NAME,
  assertMapLoaded,
  dragToken,
  expect,
  holdDmPass,
  joinTable,
  mintHandoff,
  standUpOutdoorCave,
  test,
  tokenAt,
  tokenPoint,
} from './fixtures';
import { GPU_ARGS } from './ports';

// On the real GPU where there is one: software drawing holds the page's timers up for long enough to stretch the gap between steps.
test.use({ launchOptions: { args: GPU_ARGS } });

const soft = expect.configure({ soft: true });

const SHOTS = process.env.E2E_SHOTS ?? 'test-results';
const START = CAVE.partyStart;

type Sent = { at: number; action: string; payload: { step?: [number, number]; streamed?: boolean } };
type Wire = { moves: Sent[]; errors: string[] };

function listen(page: Page): Wire {
  const wire: Wire = { moves: [], errors: [] };
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => {
      const m = JSON.parse(String(payload)) as { type: string; module?: string; action: string; payload: Sent['payload'] };
      if (m.type === 'command' && m.module === 'tokens' && m.action === 'move') wire.moves.push({ at: Date.now(), action: m.action, payload: m.payload });
    });
    ws.on('framereceived', ({ payload }) => {
      const m = JSON.parse(String(payload)) as { type: string; message?: string };
      if (m.type === 'error') wire.errors.push(m.message ?? '');
    });
  });
  return wire;
}

const gaps = (moves: Sent[]) => moves.slice(1).map((m, i) => m.at - moves[i]!.at);
const clear = (wire: Wire) => {
  wire.moves.length = 0;
  wire.errors.length = 0;
};

async function openFromHandoff(page: Page, table: Awaited<ReturnType<typeof standUpOutdoorCave>>): Promise<string> {
  const code = await mintHandoff(table, table.sceneId);
  await page.goto(`/host?e2e=1#handoff=${code}`);
  await expect(page.getByTestId('campaign-opened')).toBeVisible();
  await page.getByTestId('start-party').click();
  await page.getByTestId('host-open').click();
  await expect(page.locator('[data-page="table"]')).toBeVisible();
  const card = page.getByTestId('invite-card');
  const invite = (await card.getByTestId('invite-code').textContent())!.trim();
  await page.getByTestId('invite-card-hide').click();
  await assertMapLoaded(page, OUTDOOR_CAVE_NAME);
  return invite;
}

/** Send one command from the DM page's own store, so its socket is not superseded. */
const dmSend = (page: Page, module: string, action: string, payload: unknown) =>
  page.evaluate(
    ([m, a, p]) => {
      (window as unknown as { __sessionStore: { getState(): { sendCommand(m: string, a: string, p: unknown): void } } }).__sessionStore
        .getState()
        .sendCommand(m as string, a as string, p);
    },
    [module, action, payload] as const,
  );

const camera = (page: Page) =>
  page.evaluate(() => (window as unknown as { __testProbe: { camera(): { x: number; y: number; scale: number } } }).__testProbe.camera());

test('@play walking a token with W A S D', async ({ page, newContext }, testInfo) => {
  test.setTimeout(300_000);
  const map = JSON.parse(readFileSync(OUTDOOR_CAVE, 'utf8')) as { layers: { id: string; standaloneWalls?: unknown[] }[] };
  map.layers
    .find((l) => l.id === 'layer-ground')!
    .standaloneWalls!.push({ id: 'wall-south', points: [[14, 9], [17, 9]], wallType: 'normal', direction: 'both', color: '#000000', roughness: 0 });
  const file = testInfo.outputPath('key-walk.ggvtt');
  writeFileSync(file, JSON.stringify(map));

  const table = await standUpOutdoorCave(`Walk ${Date.now().toString(36)}`, file);
  await holdDmPass(page, table);
  const dmWire = listen(page);
  const invite = await openFromHandoff(page, table);

  const context = await newContext({ viewport: { width: 1440, height: 900 } });
  const player = await context.newPage();
  const wire = listen(player);
  await joinTable(player, invite, 'Pim');
  await player.getByTestId('lobby-pc').filter({ hasText: 'Bram' }).click();
  await expect(player.getByTestId('lobby-mine')).toHaveText('Bram');
  await page.getByTestId('lobby-start').click();
  await expect.poll(() => tokenAt(player, 'Bram')).toEqual(START);
  await expect(player.getByTestId('loading-screen')).toBeHidden({ timeout: 30_000 });
  await assertMapLoaded(player, OUTDOOR_CAVE_NAME);

  const at = (x: number, y: number) => soft.poll(() => tokenAt(player, 'Bram'), { timeout: 5000 }).toEqual({ x, y });
  const tap = async (...keys: string[]) => {
    for (const k of keys) await player.keyboard.down(k);
    for (const k of keys) await player.keyboard.up(k);
  };
  const hold = async (key: string, ms: number) => {
    await player.keyboard.down(key);
    await player.waitForTimeout(ms);
    await player.keyboard.up(key);
  };
  const settle = () => player.waitForTimeout(700);
  /** Puts Bram somewhere by the DM's hand, and clears what was recorded. */
  const put = async (x: number, y: number) => {
    const id = await page.evaluate(() => {
      const s = (window as unknown as { __sessionStore: { getState(): { session: { activeSceneId: string; modules: { tokens: { byScene: Record<string, Record<string, { id: string; name: string }>> } } } } } }).__sessionStore.getState().session;
      return Object.values(s.modules.tokens.byScene[s.activeSceneId]!).find((t) => t.name === 'Bram')!.id;
    });
    await dmSend(page, 'tokens', 'move', { id, x, y });
    await expect.poll(() => tokenAt(player, 'Bram')).toEqual({ x, y });
    await settle();
    clear(wire);
    clear(dmWire);
  };

  await test.step('one key, one square', async () => {
    clear(wire);
    await tap('KeyW');
    await at(15.5, 6.5);
    await settle();
    await tap('KeyS');
    await at(15.5, 7.5);
    await settle();
    await tap('KeyA');
    await at(14.5, 7.5);
    await settle();
    await tap('KeyD');
    await at(15.5, 7.5);
    await settle();
    soft(wire.moves.map((m) => m.payload.step)).toEqual([[0, -1], [0, 1], [-1, 0], [1, 0]]);
    soft(wire.moves.filter((m) => m.payload.streamed)).toEqual([]);
  });

  await test.step('two keys, one diagonal square', async () => {
    clear(wire);
    await tap('KeyW', 'KeyD');
    await at(16.5, 6.5);
    await settle();
    await tap('KeyS', 'KeyA');
    await at(15.5, 7.5);
    await settle();
    soft(wire.moves.map((m) => m.payload.step)).toEqual([[1, -1], [-1, 1]]);
  });

  await test.step('fast taps keep 400 ms apart', async () => {
    await put(15.5, 7.5);
    // Two quick taps: both step, the second once the gap is up.
    await tap('KeyW');
    await player.waitForTimeout(100);
    await tap('KeyW');
    await player.waitForTimeout(900);
    soft(wire.moves).toHaveLength(2);
    console.log('two quick taps, gap ms:', gaps(wire.moves).join(','));
    soft(Math.min(...gaps(wire.moves))).toBeGreaterThanOrEqual(385);
    await at(15.5, 5.5);

    await put(15.5, 7.5);
    // A run of taps 150 ms apart.
    // Timed inside the page too, with any task long enough to hold a timer up.
    await player.evaluate(() => {
      const w = window as unknown as { __walk: { sent: number[]; long: number[] } };
      w.__walk = { sent: [], long: [] };
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (String(data).includes('"action":"move"')) w.__walk.sent.push(performance.now());
        send.call(this, data);
      };
      new PerformanceObserver((list) => w.__walk.long.push(...list.getEntries().map((e) => Math.round(e.duration)))).observe({ entryTypes: ['longtask'] });
    });
    const tapped: number[] = [];
    for (let i = 0; i < 10; i++) {
      tapped.push(Date.now());
      await tap(i % 2 ? 'KeyS' : 'KeyW');
      await player.waitForTimeout(150);
    }
    await player.waitForTimeout(900);
    console.log('tap intervals ms:', tapped.slice(1).map((t, i) => t - tapped[i]!).join(','));
    console.log('10 taps at ~150 ms, steps sent:', wire.moves.length, 'gaps ms:', gaps(wire.moves).join(','));
    const inPage = await player.evaluate(() => (window as unknown as { __walk: { sent: number[]; long: number[] } }).__walk);
    const own = inPage.sent.slice(1).map((t, i) => Math.round(t - inPage.sent[i]!));
    console.log('in-page gaps ms:', own.join(','), '| long tasks ms:', inPage.long.join(','));
    soft(Math.min(...own)).toBeGreaterThanOrEqual(395);
    soft(Math.max(...own)).toBeLessThan(550);
    soft(wire.errors).toEqual([]);
  });

  await test.step('a held key walks one square a second', async () => {
    await put(15.5, 7.5);
    await hold('KeyW', 3400);
    await player.waitForTimeout(1500);
    console.log('held 3.4 s, gaps ms:', gaps(wire.moves).join(','));
    soft(wire.moves).toHaveLength(4);
    for (const g of gaps(wire.moves)) {
      soft(g).toBeGreaterThanOrEqual(950);
      soft(g).toBeLessThan(1200);
    }
    await at(15.5, 3.5);
  });

  await test.step('a step into a wall is refused once and ends the held walk', async () => {
    await put(15.5, 8.5);
    await player.keyboard.down('KeyS');
    await player.waitForTimeout(500);
    await soft(player.getByText('The way there is blocked.')).toHaveCount(1);
    await player.screenshot({ path: join(SHOTS, 'wall-refusal.png') });
    await player.waitForTimeout(3000);
    await player.keyboard.up('KeyS');
    soft(wire.moves).toHaveLength(1);
    soft(wire.errors).toHaveLength(1);
    console.log('wall refusal:', wire.errors.join(' | '));
    soft(await tokenAt(player, 'Bram')).toEqual({ x: 15.5, y: 8.5 });
  });

  await test.step('the wall with a way round: a drag to the same square is accepted', async () => {
    clear(wire);
    await dragToken(player, 'Bram', { x: 15.5, y: 9.5 });
    await at(15.5, 9.5);
    await settle();
    soft(wire.errors).toEqual([]);
  });

  await test.step('typing in the roll field walks nothing', async () => {
    await put(START.x, START.y);
    await player.keyboard.press('/');
    const field = player.getByTestId('roll-bar-formula');
    await soft(field).toBeFocused();
    await player.keyboard.type('wasd', { delay: 100 });
    await player.keyboard.down('KeyW');
    await player.waitForTimeout(1500);
    await player.keyboard.up('KeyW');
    await soft(field).toHaveValue(/wasd/i);
    soft(wire.moves).toEqual([]);
    soft(await tokenAt(player, 'Bram')).toEqual(START);
    await field.fill('');
    await field.blur();
  });

  await test.step('a held walk stops at a shut door, which is named as a drag names it', async () => {
    await put(15.5, 7.5);
    const closed = player.getByText(/^(Hall door|The door) is closed\.$/);
    await player.keyboard.down('KeyA');
    await player.waitForTimeout(3600);
    await soft(closed).toHaveCount(1);
    const stepWords = await closed.first().textContent();
    await player.screenshot({ path: join(SHOTS, 'door-refusal.png') });
    await player.waitForTimeout(2000);
    await player.keyboard.up('KeyA');
    soft(wire.moves).toHaveLength(4);
    soft(wire.errors).toHaveLength(1);
    soft(await tokenAt(player, 'Bram')).toEqual({ x: 12.5, y: 7.5 });
    // Once the toast has gone, a drag into the hall gives its own words.
    await expect(closed).toHaveCount(0, { timeout: 10_000 });
    clear(wire);
    await dragToken(player, 'Bram', CAVE.inHall);
    await soft(closed.first()).toBeVisible();
    const dragWords = await closed.first().textContent();
    console.log('door step:', stepWords, '| door drag:', dragWords);
    soft(stepWords).toBe(dragWords);
  });

  await test.step('the DM’s keys never walk a token, and W and D keep their tools', async () => {
    await put(START.x, START.y);
    // With Bram selected on the DM's seat.
    await page.getByTestId('game-canvas').click({ position: await tokenPoint(page, 'Bram') });
    // The fog brush needs fog on for the scene.
    await dmSend(page, 'fog', 'set-on', { sceneId: table.sceneId, on: true });
    await page.waitForTimeout(700);
    clear(dmWire);
    for (const key of ['KeyA', 'KeyS']) {
      await page.keyboard.down(key);
      await page.waitForTimeout(300);
      await page.keyboard.up(key);
    }
    await page.keyboard.press('KeyW');
    await soft(page.getByTestId('rail-select')).toHaveAttribute('aria-pressed', 'false');
    await soft(page.getByTestId('rail-draw')).toHaveAttribute('aria-pressed', 'false');
    await page.screenshot({ path: join(SHOTS, 'dm-after-w.png') });
    await page.keyboard.press('KeyD');
    await soft(page.getByTestId('rail-draw')).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(1200);
    soft(dmWire.moves).toEqual([]);
    soft(wire.moves).toEqual([]);
    soft(await tokenAt(page, 'Bram')).toEqual(START);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('KeyV');
    await dmSend(page, 'fog', 'set-on', { sceneId: table.sceneId, on: false });
  });

  await test.step('the camera slides with the token and keeps its zoom', async () => {
    await put(START.x, START.y);
    for (let i = 0; i < 8; i++) await player.keyboard.press('+');
    await player.waitForTimeout(600);
    const before = await camera(player);
    await player.keyboard.down('KeyW');
    await player.waitForTimeout(5400);
    await player.keyboard.up('KeyW');
    await player.waitForTimeout(800);
    const after = await camera(player);
    const token = await tokenPoint(player, 'Bram');
    const box = (await player.getByTestId('game-canvas').boundingBox())!;
    console.log('camera before', JSON.stringify(before), 'after', JSON.stringify(after), 'token on canvas', JSON.stringify(token), 'canvas', box.width, box.height, 'at', JSON.stringify(await tokenAt(player, 'Bram')));
    soft(after.scale).toBeCloseTo(before.scale, 5);
    soft(Math.abs(after.x - before.x) + Math.abs(after.y - before.y)).toBeGreaterThan(1);
    soft(token.y).toBeGreaterThan(0);
    soft(token.y).toBeLessThan(box.height);
    soft(token.x).toBeGreaterThan(0);
    soft(token.x).toBeLessThan(box.width);
    await player.screenshot({ path: join(SHOTS, 'camera-follow.png') });
    await player.keyboard.press('0');
    await player.waitForTimeout(600);
  });

  await test.step('in a fight with the speed limit on: off turn refused, on turn stops at the reach', async () => {
    await put(START.x, START.y);
    await dmSend(page, 'table', 'limit-speed', { on: true });
    await dmSend(page, 'tokens', 'place', { sceneId: table.sceneId, name: 'Rat', x: 24.5, y: 12.5 });
    await expect.poll(() => tokenAt(page, 'Rat')).not.toBeNull();
    await page.evaluate((sceneId) => {
      type T = { id: string; name: string; ownerId?: string };
      const store = (window as unknown as { __sessionStore: { getState(): { session: { modules: { tokens: { byScene: Record<string, Record<string, T>> } } }; sendCommand(m: string, a: string, p: unknown): void } } }).__sessionStore.getState();
      const all = Object.values(store.session.modules.tokens.byScene[sceneId]!);
      const bram = all.find((t) => t.name === 'Bram')!;
      const rat = all.find((t) => t.name === 'Rat')!;
      // 10 ft: two squares, and four with a Dash, so the reach ends well inside the map.
      store.sendCommand('tokens', 'update', { id: bram.id, speedOverride: 10 });
      store.sendCommand('initiative', 'start', {
        sceneId,
        entries: [
          { name: 'Rat', kind: 'npc', tokenId: rat.id, initiative: 20 },
          { name: 'Bram', kind: 'pc', tokenId: bram.id, identityId: bram.ownerId, initiative: 10 },
        ],
      });
      store.sendCommand('initiative', 'begin', {});
    }, table.sceneId);
    await expect(player.getByTestId('turn-bar')).toBeVisible();
    await settle();
    clear(wire);
    await player.keyboard.down('KeyW');
    await player.waitForTimeout(2500);
    await player.keyboard.up('KeyW');
    await soft(player.getByText("It is not Bram's turn.")).toHaveCount(1);
    soft(await tokenAt(player, 'Bram')).toEqual(START);
    console.log('off turn: moves sent', wire.moves.length, 'errors', wire.errors.join(' | '));

    await dmSend(page, 'initiative', 'next', {});
    await player.waitForTimeout(1500);
    clear(wire);
    await player.keyboard.down('KeyW');
    await player.waitForTimeout(9000);
    await player.keyboard.up('KeyW');
    console.log('on turn: moves sent', wire.moves.length, 'errors', wire.errors.join(' | '), 'at', JSON.stringify(await tokenAt(player, 'Bram')));
    soft(wire.errors).toHaveLength(1);
    soft(wire.errors[0]).toContain('farther than Bram can move');
    soft(wire.moves.length).toBeLessThan(9);
  });
});
