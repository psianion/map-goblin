// @sound — table sound, read through `window.__soundProbe()`: the lobby track in the lobby, the
// table track after Start, the combat track while initiative runs, and a placed sound whose gain
// rises as a player's token walks toward it and drops to nothing behind a closed door. Then the
// Board: a loop under the music and a one-shot over both, for every seat. Nothing
// here listens; the probe reports what each tab's mixer is playing and at what gain.
import type { Page } from '@playwright/test';
import { expect, startTable, test } from './fixtures';

interface ProbeVoice {
  key: string;
  soundId: string;
  bus: 'music' | 'sounds';
  gain: number;
  muffled: boolean;
}

type SoundSlice = { music: Record<'lobby' | 'table' | 'combat', string | null>; byScene: Record<string, { id: string }[]>; loops: { id: string; soundId: string }[]; shots: { soundId: string }[] };

interface TablePage {
  __soundProbe?: () => { state: string; voices: ProbeVoice[] };
  __sessionStore: {
    getState(): {
      session: { activeSceneId: string | null; modules: Record<string, unknown> } | null;
      sendCommand(m: string, a: string, p: unknown): void;
    };
  };
  __STORE__?: { getState(): { layers: { type: string; children?: { childType?: string; id: string; position: [number, number]; angle: number; style: string; isSecret: boolean }[] }[] } };
}

const voices = (page: Page): Promise<ProbeVoice[]> =>
  page.evaluate(() => (window as unknown as TablePage).__soundProbe?.().voices ?? []);

const musicNow = async (page: Page): Promise<string | null> => (await voices(page)).find((v) => v.bus === 'music')?.soundId ?? null;

const placedGain = async (page: Page, id: string): Promise<number> => (await voices(page)).find((v) => v.key === `placed:${id}`)?.gain ?? 0;

/** A command from the page's own socket, as a control on it would send it. */
async function send(page: Page, module: string, action: string, payload: unknown): Promise<void> {
  await page.evaluate(
    ([m, a, p]) => (window as unknown as TablePage).__sessionStore.getState().sendCommand(m as string, a as string, p),
    [module, action, payload] as const,
  );
}

const soundSlice = (page: Page): Promise<SoundSlice | null> =>
  page.evaluate(() => ((window as unknown as TablePage).__sessionStore.getState().session?.modules.sound as SoundSlice | undefined) ?? null);

const sceneOf = (page: Page): Promise<string> =>
  page.evaluate(() => (window as unknown as TablePage).__sessionStore.getState().session?.activeSceneId ?? '');

/** The DM moves a token by name over their own socket. */
async function dmMove(page: Page, name: string, to: { x: number; y: number }): Promise<void> {
  await page.evaluate(
    ({ wanted, to }) => {
      const state = (window as unknown as TablePage).__sessionStore.getState();
      const sceneId = state.session?.activeSceneId ?? '';
      const tokens = (state.session?.modules.tokens as { byScene?: Record<string, Record<string, { name: string }>> } | undefined)?.byScene?.[sceneId] ?? {};
      const id = Object.entries(tokens).find(([, t]) => t.name === wanted)?.[0];
      if (!id) throw new Error(`no token ${wanted} on the live scene`);
      state.sendCommand('tokens', 'move', { sceneId, id, x: to.x, y: to.y });
    },
    { wanted: name, to },
  );
}

/** A plain swinging door on the map: where it stands and the unit step across it. */
async function aDoor(page: Page): Promise<{ id: string; at: [number, number]; across: [number, number] }> {
  const door = await page.evaluate(() => {
    const layers = (window as unknown as TablePage).__STORE__?.getState().layers ?? [];
    for (const l of layers) {
      if (l.type !== 'dungeon') continue;
      const d = (l.children ?? []).find((c) => c.childType === 'door' && !c.isSecret && c.style !== 'archway');
      if (d) {
        // The angle runs along the wall, in radians; across it is a quarter turn.
        return { id: d.id, at: d.position, across: [-Math.sin(d.angle), Math.cos(d.angle)] as [number, number] };
      }
    }
    return null;
  });
  expect(door, 'a plain door on the demo map').not.toBeNull();
  return door!;
}

const doorOpen = (page: Page, id: string): Promise<boolean> =>
  page.evaluate((doorId) => {
    const s = (window as unknown as TablePage).__sessionStore.getState().session;
    const scenes = (s?.modules.doors as { byScene?: Record<string, Record<string, { open: boolean }>> } | undefined)?.byScene ?? {};
    return !!scenes[s?.activeSceneId ?? '']?.[doorId]?.open;
  }, id);

test.describe('@sound table sound', () => {
  test('lobby, table and combat music, and a placed sound heard from the token, stopped by a shut door', async ({ hostSession, joinAsPlayer }) => {
    const dm = hostSession.page;
    const sam = await joinAsPlayer('Sam');
    await expect(sam.getByTestId('lobby')).toBeVisible();

    // The lobby plays the lobby slot.
    const music = (await soundSlice(dm))?.music ?? { lobby: 'forest-exploration', table: 'forest-exploration', combat: 'battle-theme-a' };
    await expect.poll(() => musicNow(sam), { timeout: 30_000 }).toBe(music.lobby);

    // Start: the table slot.
    await startTable(dm, sam, 'Bram');
    await expect(sam.getByTestId('game-canvas')).toBeVisible();
    await expect.poll(() => musicNow(sam), { timeout: 30_000 }).toBe(music.table);

    // Initiative running on this scene: the combat slot; ended, back to the table's.
    await send(dm, 'initiative', 'start', { entries: [{ name: 'Goblin', kind: 'npc' }] });
    await send(dm, 'initiative', 'begin', {});
    await expect.poll(() => musicNow(sam), { timeout: 30_000 }).toBe(music.combat);
    await send(dm, 'initiative', 'end', {});
    await expect.poll(() => musicNow(sam), { timeout: 30_000 }).toBe(music.table);

    // A fireplace two and a half cells past a door; the door opened.
    const sceneId = await sceneOf(dm);
    const door = await aDoor(dm);
    const along = (k: number) => ({ x: door.at[0] + door.across[0] * k, y: door.at[1] + door.across[1] * k });
    const fire = along(2.5);
    await send(dm, 'sound', 'place', { sceneId, soundId: 'fireplace', x: Math.floor(fire.x) + 0.5, y: Math.floor(fire.y) + 0.5 });
    await expect.poll(async () => (await soundSlice(dm))?.byScene[sceneId]?.length ?? 0).toBe(1);
    const placedId = (await soundSlice(dm))!.byScene[sceneId]![0]!.id;
    await send(dm, 'sound', 'update', { sceneId, id: placedId, patch: { range: 8 } });
    if (!(await doorOpen(dm, door.id))) await send(dm, 'doors', 'toggle', { sceneId, id: door.id });
    await expect.poll(() => doorOpen(dm, door.id)).toBe(true);

    // Walking toward it, through the open door, the gain rises at every step.
    const gains: number[] = [];
    for (const k of [-3.5, -1.5, 0.5, 1.5]) {
      await dmMove(dm, 'Bram', along(k));
      const before = gains.at(-1) ?? 0;
      await expect.poll(() => placedGain(sam, placedId), { timeout: 15_000 }).toBeGreaterThan(before);
      gains.push(await placedGain(sam, placedId));
    }
    expect(gains).toEqual([...gains].sort((a, b) => a - b));

    // Back on the far side of the door, then the door shut: nothing.
    await dmMove(dm, 'Bram', along(-1.5));
    await expect.poll(() => placedGain(sam, placedId), { timeout: 15_000 }).toBeGreaterThan(0);
    await send(dm, 'doors', 'toggle', { sceneId, id: door.id });
    await expect.poll(() => doorOpen(dm, door.id)).toBe(false);
    await expect.poll(() => placedGain(sam, placedId), { timeout: 15_000 }).toBe(0);
  });

  test('whispers under the music for every seat, then a scream, one press each', async ({ hostSession, joinAsPlayer }) => {
    const dm = hostSession.page;
    const sam = await joinAsPlayer('Sam');
    await expect(sam.getByTestId('lobby')).toBeVisible();
    await startTable(dm, sam, 'Bram');
    const music = (await soundSlice(dm))!.music.table;
    for (const page of [dm, sam]) await expect.poll(() => musicNow(page), { timeout: 30_000 }).toBe(music);

    await dm.getByTestId('dock-tab-sound').click();
    const whispers = dm.getByTestId('sound-board-ghost-whispers');
    await whispers.click();
    await expect(whispers).toHaveAttribute('aria-pressed', 'true');
    const loopId = (await soundSlice(dm))!.loops[0]!.id;
    const loopOf = async (page: Page) => (await voices(page)).find((v) => v.key === `loop:${loopId}`);
    for (const page of [dm, sam]) {
      await expect.poll(() => loopOf(page), { timeout: 15_000 }).toMatchObject({ soundId: 'ghost-whispers', bus: 'sounds', gain: 0.5, muffled: false });
      expect(await musicNow(page)).toBe(music);
    }

    // A one-shot is no voice of its own in the probe: its file is fetched to be played, once.
    const fetched = sam.waitForResponse((r) => r.url().includes('/sounds/woman-scream') && r.ok());
    await dm.getByTestId('sound-board-woman-scream').click();
    await fetched;
    await expect.poll(async () => (await soundSlice(sam))?.shots.map((s) => s.soundId)).toEqual(['woman-scream']);
    expect(await musicNow(sam)).toBe(music);
    expect(await loopOf(sam)).toBeDefined();

    await dm.getByRole('button', { name: 'Stop Whispers' }).click();
    for (const page of [dm, sam]) await expect.poll(() => loopOf(page)).toBeUndefined();
    expect(await musicNow(sam)).toBe(music);
  });
});
