/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useStore } from '@/store/store';
import { createDefaultState } from '@/store/factories';
import type { AnyChild, DungeonLayer } from '@/store/types';
import { validateRegistry } from '@/editor/registry/validate';
import { RegistryProvider } from '@/editor/shell/RegistryProvider';
import { resetShell, useShell } from '@/editor/shell/shellStore';
import { registry, type ObjectOf } from '@/editor/registry';
import { Dock } from './Dock';
import { pickTool } from './hooks';
import { Slot } from './Slot';
import { ToolPanel } from './ToolPanel';

const floor = registry.toolById('floor')!;
const ids = (home: 'panel' | 'dock') => registry.settingsByHome('floor', home).map((s) => s.id);
const shown = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-setting]')].map((el) => el.dataset.setting);
const columns = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-composite="dock-column"]')].map((el) => el.dataset.column);

function withRegistry(node: React.ReactNode) {
  return render(<RegistryProvider registry={registry}>{node}</RegistryProvider>);
}

beforeEach(() => {
  useStore.getState().resetToDefault();
  resetShell();
});

afterEach(cleanup);

describe('the registry', () => {
  it('keeps every registry rule', () => {
    expect(validateRegistry(registry, createDefaultState())).toEqual([]);
  });
});

describe('ToolPanel', () => {
  it('renders the panel settings under their captions in registry order', () => {
    const { getByTestId } = withRegistry(<ToolPanel tool={floor} />);
    const panel = getByTestId('shell-tool-panel');
    const captions = [...panel.querySelectorAll<HTMLElement>('[data-section]')].map((el) => el.dataset.section);
    expect(captions).toEqual(['Mode', 'Placement', 'Edge', 'Defaults for new floors']);
    // The shore rows show once Clear water is in hand.
    expect(shown(panel)).toEqual(ids('panel').filter((id) => id !== 'floor.rockOnCut' && !id.startsWith('material.')));
  });

  it('renders none of the dock settings', () => {
    const { getByTestId } = withRegistry(<ToolPanel tool={floor} />);
    const panel = getByTestId('shell-tool-panel');
    for (const id of ids('dock')) expect(panel.querySelector(`[data-setting="${id}"]`)).toBeNull();
  });
});

describe('Dock', () => {
  it('renders the dock settings and none of the panel settings', () => {
    act(() => useStore.getState().setActiveTool('regularPolygon'));
    const { getByTestId } = withRegistry(<Dock />);
    const dock = getByTestId('shell-dock');
    // Step width shows once Steps is above 0.
    expect(shown(dock)).toEqual(ids('dock').filter((id) => id !== 'floor.stepWidth'));
    for (const id of ids('panel')) expect(dock.querySelector(`[data-setting="${id}"]`)).toBeNull();
    expect(columns(dock)).toEqual(['level', 'layers', 'family', 'setup', 'Shape', 'Walls', 'Edit', 'Height', 'Steps', 'look']);
  });

  it('shows the family of the tool in hand, else of the open flyout, and picks from it', () => {
    act(() => useStore.getState().setActiveTool('wall'));
    const { getByTestId } = withRegistry(<Dock />);
    const family = () => getByTestId('shell-dock').querySelector<HTMLElement>('[data-column="family"]')!;
    const names = () => [...family().querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(names()).toEqual(registry.familyOfTool('wall')!.tools.map((t) => t.label));
    expect(family().querySelector('[aria-label="Wall"]')?.getAttribute('aria-pressed')).toBe('true');
    act(() => useShell.getState().setFlyout('text'));
    expect(names()).toEqual(registry.families.find((f) => f.id === 'text')!.tools.map((t) => t.label));
    act(() => family().querySelector<HTMLElement>('[aria-label="Zone"]')!.click());
    expect(useStore.getState().tools.activeTool).toBe('zone');
    expect(useShell.getState().flyout).toBeNull();
  });

  it('sets up the walls from Draw room’s Set up tab, Draw room staying in hand, and goes back on a tool change', () => {
    act(() => useStore.getState().setActiveTool('roomRect'));
    const { getByTestId } = withRegistry(<Dock />);
    const dock = () => getByTestId('shell-dock');
    expect(columns(dock())).toEqual(['level', 'layers', 'family', 'setup', 'Shape', 'look']);
    const setup = () => dock().querySelector<HTMLElement>('[data-column="setup"]')!;
    expect([...setup().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Draw room', 'Walls', 'Doors']);
    act(() => [...setup().querySelectorAll('button')].find((b) => b.textContent === 'Walls')!.click());
    expect(useShell.getState().dockTab).toBe('walls');
    expect(useStore.getState().tools.activeTool).toBe('roomRect');
    expect(columns(dock())).toContain('look');
    expect(shown(dock())).toEqual(expect.arrayContaining(['wall.cornerStyle']));
    expect(shown(dock())).not.toContain('rooms.shape');
    expect(dock().querySelector('[data-column="look"]')?.getAttribute('data-testid')).toBe('design-wall-look');
    act(() => useStore.getState().setActiveTool('wall'));
    expect(useShell.getState().dockTab).toBeNull();
    expect([...setup().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Wall', 'Floor', 'Doors']);
  });

  it('hides Sides unless Regular is picked', () => {
    act(() => useStore.getState().setActiveTool('polygon'));
    const { getByTestId } = withRegistry(<Dock />);
    expect(getByTestId('shell-dock').querySelector('[data-setting="floor.sides"]')).toBeNull();
  });

  it('keeps one height whatever the tool, and only the last tool\'s own columns under Select', () => {
    const { getByTestId } = withRegistry(<Dock />);
    const heights: string[] = [];
    const height = () => {
      const dock = getByTestId('shell-dock');
      // Every column is the dock's own height too, so none can push it.
      for (const col of dock.querySelectorAll('[data-composite="dock-column"]')) expect(col.className).toContain('h-[112px]');
      heights.push(dock.className.match(/\bh-\[\d+px\]/)?.[0] ?? '');
    };
    for (const tool of ['rectangle', 'regularPolygon', 'wall', 'terrain', 'select'] as const) {
      act(() => useStore.getState().setActiveTool(tool));
      height();
    }
    expect(new Set(heights)).toEqual(new Set(['h-[112px]']));
    expect(columns(getByTestId('shell-dock'))).toEqual(['level', 'layers']);
    act(() => useShell.getState().setLastTool('floor'));
    expect(columns(getByTestId('shell-dock'))).toEqual(['level', 'layers', 'family', 'look']);
  });
});

describe('the dock never cuts anything off', () => {
  /** Every tool in the registry, and each of its Set up tabs. */
  const fronts = registry.tools.flatMap((t) => [null, ...(t.tabs ?? [])].map((tab) => ({ tool: t, tab, name: tab ? `${t.label}, ${tab.label}` : t.label })));
  const front = ({ tool, tab }: (typeof fronts)[number]) => {
    const { getByTestId } = withRegistry(<Dock />);
    act(() => pickTool(tool));
    act(() => useShell.getState().setDockTab(tab?.id ?? null));
    return getByTestId('shell-dock');
  };

  it.each(fronts)('$name: its columns stand in a row that scrolls, and nothing round them hides', (f) => {
    const dock = front(f);
    const all = [...dock.querySelectorAll('[data-composite="dock-column"]')];
    expect(all.length).toBeGreaterThan(1);
    const row = dock.querySelector('.dock-scroll')!;
    for (const col of all) expect(col.parentElement).toBe(row);
    expect(row.parentElement).toBe(dock);
    for (const el of [dock, row]) expect(el.className).not.toMatch(/overflow/);
  });

  it.each(fronts)('$name: a column of pictures is a strip that scrolls', (f) => {
    const dock = front(f);
    for (const col of dock.querySelectorAll<HTMLElement>('[data-composite="dock-column"]')) {
      // A picker shown as its picked tile alone has no row to scroll.
      for (const t of col.querySelectorAll('[data-slot="tile-thumb"]')) {
        expect(t.closest('[data-composite="dock-strip"], [data-swatch-picked]'), col.dataset.column).not.toBeNull();
      }
    }
    // The tool's own columns are its pictures, a strip even before the packs bring any.
    for (const def of f.tab ? (f.tab.columns ?? []) : f.tool.dock) {
      const { container, unmount } = withRegistry(<def.render tool={f.tool} />);
      if (container.firstChild) expect(container.querySelector('[data-composite="dock-strip"], [data-swatch-picked]'), def.id).not.toBeNull();
      unmount();
    }
  });

  it('the row’s style scrolls sideways', () => {
    const css = readFileSync('../packages/ui/src/components/dock-scroll.css', 'utf8');
    expect(css).toMatch(/\.dock-scroll \{[^}]*overflow: auto hidden;/);
    expect(readFileSync('src/index.css', 'utf8')).toContain('@dnd/ui/components/dock-scroll.css');
  });
});

describe('the Zone tool', () => {
  it('shows a picked zone’s card with More and Prep overview, and Prep overview with nothing picked', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const zone = { id: 'z1', name: 'Pit', childType: 'zone', visible: true, shape: { kind: 'circle', position: { x: 3, y: 3 }, radius: 1 } } as unknown as AnyChild;
    act(() => {
      state.addChild(layer.id, zone);
      useStore.getState().setActiveTool('zone');
    });
    const { getByTestId, queryByTestId } = withRegistry(<Slot />);
    const panel = getByTestId('shell-tool-panel');
    expect(panel.dataset.tool).toBe('zone');
    const prep = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Prep overview')!;
    act(() => prep.click());
    expect(useShell.getState().sheet).toBe('prep');
    act(() => useStore.getState().setSelectedIds(['z1']));
    expect(queryByTestId('shell-tool-panel')).toBeNull();
    const card = getByTestId('shell-card');
    expect(card.dataset.kind).toBe('zone');
    const names = [...card.querySelectorAll('button')].map((b) => b.textContent);
    expect(names).toEqual(expect.arrayContaining(['More…', 'Prep overview']));
  });
});

describe('Card', () => {
  it('renders the picked kind\'s fields and verbs, delete last', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const shape = {
      id: 'floor-1', name: 'Floor', childType: 'shape', visible: true, locked: false, opacity: 1,
      shapeType: 'rectangle', contours: [[[0, 0], [6, 0], [6, 4], [0, 4]]],
      textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
    } as unknown as AnyChild;
    act(() => {
      state.addChild(layer.id, shape);
      useStore.getState().setActiveTool('select');
      useStore.getState().setSelectedIds(['floor-1']);
    });
    const { getByTestId } = withRegistry(<Slot />);
    const card = getByTestId('shell-card');
    expect(card.dataset.kind).toBe('shape');
    // A field that only means something with a texture (Tint, the Fill fold) stays out for a plain floor.
    const live = useStore.getState().layers.flatMap((l) => ('children' in l ? l.children : [])).find((c) => c.id === 'floor-1') as ObjectOf<'shape'>;
    const fields = registry.cardForKind('shape')!.fields;
    expect(shown(card)).toEqual(fields.filter((f) => !f.visibleWhen || f.visibleWhen(live)).map((f) => f.id));
    expect(card.querySelector('[data-setting="card.floor.size"]')?.textContent).toContain('6 × 4 sq');
    const verbs = [...card.querySelectorAll('[data-composite="action-row"] button')];
    expect(verbs).toHaveLength(8);
    expect(verbs.at(-1)?.getAttribute('aria-label')).toBe('Delete');
  });
});

describe('picked stairs', () => {
  it('show the Stairs card with Kit, Width, Length, the dials and Delete under Select and under the Door tool; a picked door keeps the Door panel', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const plateau = {
      id: 'p1', name: 'p1', childType: 'plateau', visible: true, contours: [[[10, 10], [14, 10], [14, 14], [10, 14]]], height: 1, edge: 'cliff',
      stairs: [{ id: 's1', ring: 0, from: 1, to: 2 }],
    } as unknown as AnyChild;
    act(() => state.addChild(layer.id, plateau));
    const { getByTestId, queryByTestId } = withRegistry(<Slot />);
    for (const tool of ['select', 'door'] as const) {
      act(() => {
        useStore.getState().setActiveTool(tool);
        useStore.getState().setSelectedIds(['stairs:p1:s1']);
      });
      const card = getByTestId('shell-card');
      expect(card.dataset.kind).toBe('stairs');
      expect(shown(card)).toEqual(['card.stairs.kit', 'card.stairs.width', 'card.stairs.length', 'card.stairs.step', 'card.stairs.shadeAuto', 'card.stairs.shadeLength']);
      expect([...card.querySelectorAll('[data-composite="action-row"] button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Delete']);
    }
    act(() => useStore.getState().setSelectedIds(['p1']));
    expect(queryByTestId('shell-card')).toBeNull();
    expect(getByTestId('shell-tool-panel').dataset.tool).toBe('door');
  });

  it('show the stairway card for stairs drawn as a line, under Select and under the Door tool, with Flip, Node mode and Delete', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const way = { id: 'w1', name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 4]]], width: 2, curve: false } as unknown as AnyChild;
    act(() => state.addChild(layer.id, way));
    const { getByTestId } = withRegistry(<Slot />);
    for (const tool of ['select', 'door'] as const) {
      act(() => {
        useStore.getState().setActiveTool(tool);
        useStore.getState().setSelectedIds(['w1']);
      });
      const card = getByTestId('shell-card');
      expect(card.dataset.kind).toBe('stairway');
      expect(shown(card)).toEqual(expect.arrayContaining(['card.stairway.width', 'card.stairway.step', 'card.stairway.shadeLength', 'card.stairway.leadsTo', 'card.stairway.length', 'card.stairway.curve']));
      expect([...card.querySelectorAll('[data-composite="action-row"] button')].map((b) => b.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Flip', 'Delete']));
    }
  });
});

describe('a picked cave mouth', () => {
  it('shows the Cave mouth card with Kit, Width and Delete under Select and under the Door tool', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const plateau = {
      id: 'p1', name: 'p1', childType: 'plateau', visible: true, contours: [[[10, 10], [14, 10], [14, 14], [10, 14]]], height: 1, edge: 'cliff',
      entrances: [{ id: 'm1', ring: 0, from: 1, to: 3 }],
    } as unknown as AnyChild;
    act(() => state.addChild(layer.id, plateau));
    const { getByTestId } = withRegistry(<Slot />);
    for (const tool of ['select', 'door'] as const) {
      act(() => {
        useStore.getState().setActiveTool(tool);
        useStore.getState().setSelectedIds(['entrance:p1:m1']);
      });
      const card = getByTestId('shell-card');
      expect(card.dataset.kind).toBe('entrance');
      expect(shown(card)).toEqual(['card.entrance.kit', 'card.entrance.width']);
      expect([...card.querySelectorAll('[data-composite="action-row"] button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Delete']);
    }
  });
});

describe('a typed dock slider', () => {
  it('takes a typed Feather in percent on Enter, clamped to the range, and drops it on Escape', () => {
    act(() => useStore.getState().setActiveTool('material'));
    act(() => useStore.getState().setEraseMode(true));
    const { getByTestId } = withRegistry(<Dock />);
    const dock = () => getByTestId('shell-dock');
    const type = (text: string, key: string) => {
      act(() => dock().querySelector<HTMLElement>('[aria-label="Feather: type a value"]')!.click());
      const field = dock().querySelector<HTMLInputElement>('[data-setting="material.feather"] input[inputmode="decimal"]')!;
      act(() => {
        fireEvent.change(field, { target: { value: text } });
        fireEvent.keyDown(field, { key });
      });
    };
    expect(dock().querySelector('[data-setting="material.feather"] [aria-label="Feather: type a value"]')!.textContent).toBe('50%');
    type('35', 'Enter');
    expect(useStore.getState().tools.settings.material.feather).toBe(0.35);
    type('500', 'Enter');
    expect(useStore.getState().tools.settings.material.feather).toBe(1);
    type('10', 'Escape');
    expect(useStore.getState().tools.settings.material.feather).toBe(1);
    expect(dock().querySelector('[data-setting="material.feather"] input[inputmode="decimal"]')).toBeNull();
  });
});
