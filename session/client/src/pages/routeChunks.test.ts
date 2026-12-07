// A direct load of a page that draws the game starts its chunks at once; each chunk is fetched
// once; the scene-graph probe comes with the pages that draw a scene.

import { beforeEach, describe, expect, it, vi } from 'vitest';

let loaded = { table: 0, join: 0, replay: 0, sound: 0, probe: 0, prep: 0 };

/** Fresh stand-ins for every chunk, counting what is fetched, and a fresh `routeChunks`. */
async function fresh() {
  vi.resetModules();
  loaded = { table: 0, join: 0, replay: 0, sound: 0, probe: 0, prep: 0 };
  vi.doMock('./GameTable', () => {
    loaded.table++;
    return { default: () => null };
  });
  vi.doMock('./JoinSession', () => {
    loaded.join++;
    return { default: () => null };
  });
  vi.doMock('./Replay', () => {
    loaded.replay++;
    return { default: () => null };
  });
  vi.doMock('../modules/sound/SoundDirector', () => {
    loaded.sound++;
    return { SoundDirector: () => null };
  });
  vi.doMock('../session/prepareTableForJoin', () => {
    loaded.prep++;
    return { prepareTableForJoin: async () => {} };
  });
  vi.doMock('../testProbe', () => ({
    installTestProbe: () => {
      loaded.probe++;
    },
  }));
  return import('./routeChunks');
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.resetModules();
});

describe('routeChunks', () => {
  it('starts nothing for the home page, an opened campaign or the host page', async () => {
    const { startRouteChunks } = await fresh();
    startRouteChunks('/');
    startRouteChunks('/campaign/c1');
    startRouteChunks('/host');
    await settle();
    expect(loaded).toEqual({ table: 0, join: 0, replay: 0, sound: 0, probe: 0, prep: 0 });
  });

  it('a direct load of /table starts the table, its sound and the probe', async () => {
    const { startRouteChunks } = await fresh();
    startRouteChunks('/table');
    await settle();
    expect(loaded).toEqual({ table: 1, join: 0, replay: 0, sound: 1, probe: 1, prep: 1 });
  });

  it('a direct load of /join/CODE starts the join page and the table it leads to', async () => {
    const { startRouteChunks } = await fresh();
    startRouteChunks('/join/ABC234');
    await settle();
    expect(loaded).toMatchObject({ join: 1, table: 1, sound: 1, replay: 0 });
  });

  it('a direct load of /replay/ID starts the replay page, its sound and the probe', async () => {
    const { startRouteChunks } = await fresh();
    startRouteChunks('/replay/s1');
    await settle();
    expect(loaded).toEqual({ table: 0, join: 0, replay: 1, sound: 1, probe: 1, prep: 0 });
  });

  it('warming twice fetches once', async () => {
    const { warmTable, loadTablePage } = await fresh();
    warmTable();
    warmTable();
    const page = await loadTablePage();
    expect(typeof page.default).toBe('function');
    await settle();
    expect(loaded).toMatchObject({ table: 1, sound: 1, probe: 1 });
  });
});
