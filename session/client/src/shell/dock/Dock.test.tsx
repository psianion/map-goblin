import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Clock } from '@dnd/ui/icons';
import { useSessionStore } from '../../session/store';
import { useTokenInteraction } from '../../modules/tokens/drag';
import { useActiveTool, type ToolId } from '../../session/tools';
import { useDiceSettings } from '../../modules/rolls/dice';
import { armedTool } from './armedTool';
import { useTableShell } from '../tableShell';
import { Dock } from './Dock';
import { dockTabs, registerDockTab } from './registry';
import { useWhenHidden } from './useWhenHidden';
import './tabs';

const Stub = () => <p>stub body</p>;

beforeEach(() => {
  cleanup();
  useTableShell.setState({ dockTab: null, lastDockTab: 'fog', card: null });
  registerDockTab({ id: 'fog', title: 'Fog', icon: Clock, key: '1', Body: Stub });
});

describe('Dock', () => {
  it('lists the eight tabs in order, folded to the tab row', () => {
    render(<Dock />);
    expect(dockTabs().map((t) => t.id)).toEqual(['fog', 'map', 'tokens', 'encounter', 'story', 'scenes', 'dice', 'sound']);
    expect(screen.getAllByRole('tab')).toHaveLength(8);
    expect(screen.queryByTestId('dock-body-fog')).toBeNull();
  });

  it('marks the Sound tab, with why, while table sound is off', async () => {
    const sound = (on: boolean) => useSessionStore.setState({ session: { activeSceneId: null, scenes: [], players: [], modules: { sound: { on } } } } as never);
    sound(true);
    render(<Dock />);
    expect(screen.queryByTestId('dock-tab-sound-mark')).toBeNull();
    act(() => sound(false));
    expect(screen.getByTestId('dock-tab-sound-mark').getAttribute('aria-label')).toBe('Table sound is off, nobody hears anything');
    act(() => screen.getByTestId('dock-tab-sound').focus());
    expect(await screen.findByText('Table sound is off, nobody hears anything')).toBeTruthy();
    act(() => useSessionStore.setState({ session: null }));
  });

  it('opens a tab body on pick and folds it on the same pick', () => {
    render(<Dock />);
    fireEvent.click(screen.getByTestId('dock-tab-map'));
    expect(screen.getByTestId('dock-body-map')).toBeTruthy();
    expect(screen.getByTestId('dock-tab-map').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('dock-tab-map'));
    expect(screen.queryByTestId('dock-body-map')).toBeNull();
  });

  it('shows the open tab context text, and the chevron folds', () => {
    registerDockTab({ id: 'fog', title: 'Fog', icon: Clock, key: '1', Body: Stub, context: () => 'on Web Gallery' });
    render(<Dock />);
    fireEvent.click(screen.getByTestId('dock-tab-fog'));
    expect(screen.getByTestId('dock-context').textContent).toBe('on Web Gallery');
    fireEvent.click(screen.getByTestId('dock-collapse'));
    expect(useTableShell.getState().dockTab).toBeNull();
  });

  // F23: the Encounter row kept "Rolling initiative" after the DM locked the order, because the
  // context was read once per Dock render and nothing re-rendered the Dock on module state.
  it('reads "Round N" once the order is locked, without another click', () => {
    const initiative = (status: 'gathering' | 'running') => ({
      status,
      sceneId: 'a',
      round: 1,
      turn: 0,
      entries: [{ key: 'e1', name: 'Bram', kind: 'pc', identityId: 'p', initiative: 12 }],
      log: [],
    });
    useSessionStore.setState({ session: { activeSceneId: 'a', modules: { initiative: initiative('gathering') } } as never });
    useTableShell.setState({ dockTab: 'encounter' });
    render(<Dock />);
    expect(screen.getByTestId('dock-context').textContent).toBe('Rolling initiative');
    act(() => useSessionStore.setState({ session: { activeSceneId: 'a', modules: { initiative: initiative('running') } } as never }));
    expect(screen.getByTestId('dock-context').textContent).toBe("Round 1 · Bram's turn");
    act(() => useSessionStore.setState({ session: null }));
  });

  // F21: arming placement gave no cue and the next click dropped a second Bram.
  it('folds the dock and names the armed placement, Esc and all', () => {
    useSessionStore.setState({
      session: {
        activeSceneId: 'a',
        scenes: [],
        players: [],
        modules: { tokens: { library: { bram: { id: 'bram', name: 'Bram', kind: 'pc' }, gob: { id: 'gob', name: 'Goblin', kind: 'monster' } }, byScene: {} } },
      } as never,
    });
    useTableShell.setState({ dockTab: 'tokens', lastDockTab: 'tokens' });
    render(<Dock />);
    act(() => useTokenInteraction.getState().setPlacing('bram'));
    expect(useTableShell.getState().dockTab).toBeNull();
    expect(screen.getByTestId('armed-chip').textContent).toBe('Placing Bram: click the map, Alt hides it, Esc stops');
    // A monster lands hidden, so Alt is what shows it.
    act(() => useTokenInteraction.getState().setPlacing('gob'));
    expect(screen.getByTestId('armed-chip').textContent).toBe('Placing Goblin hidden: click the map, Alt shows it, Esc stops');
    act(() => useTokenInteraction.getState().setPlacing(null));
    expect(screen.queryByTestId('armed-chip')).toBeNull();
    act(() => useSessionStore.setState({ session: null }));
  });

  it('names every dock tool with its gesture and the way out, and the template tool', () => {
    const text = (tool: ToolId, detail: string | null = null) => armedTool(null, tool, detail)?.text;
    expect(text('fog', 'Clear')).toBe('Clearing fog, drag on the map, Esc cancels');
    expect(text('fog', 'Cover')).toBe('Painting fog, drag on the map, Esc cancels');
    expect(text('sound')).toBe('Placing a sound, click the map, Esc cancels');
    expect(text('party-start')).toBe('Marking the party start, drag on the map, Esc cancels');
    expect(text('level-spot', 'Cellar')).toBe('Marking the spot for Cellar, drag on the map, Esc cancels');
    expect(text('encounter-area')).toBe('Marking the encounter area, drag on the map, Esc cancels');
    expect(text('template')).toBe('Template');
    expect(armedTool(null, 'ping', null)).toBeNull();
    // With both armed the tool has the pointer, so the words are the tool's.
    expect(armedTool('Bram', 'fog', 'Clear')?.tab).toBe('fog');
    expect(armedTool('Bram', null, null)?.text).toBe('Placing Bram: click the map, Alt hides it, Esc stops');
  });

  it('puts a dock tool down when another tab opens, and keeps it on its own tab and through a fold', () => {
    const tool = () => useActiveTool.getState().activeTool;
    const { pickDockTab, toggleDock } = useTableShell.getState();
    render(<Dock />);
    for (const [id, own] of [['fog', 'fog'], ['sound', 'sound'], ['party-start', 'tokens'], ['level-spot', 'map'], ['encounter-area', 'encounter']] as const) {
      act(() => {
        useTableShell.setState({ dockTab: null, lastDockTab: 'map' });
        useActiveTool.getState().setActiveTool(id);
      });
      act(() => pickDockTab(own));
      act(() => pickDockTab(own));
      expect(tool()).toBe(id);
      act(() => toggleDock());
      act(() => toggleDock());
      expect(tool()).toBe(id);
      act(() => pickDockTab('scenes'));
      expect(tool()).toBeNull();
    }
    // Armed by key on another tab: B brings that tab back without counting as a pick; a digit counts.
    act(() => {
      useTableShell.setState({ dockTab: 'map', lastDockTab: 'map' });
      useActiveTool.getState().setActiveTool('fog');
    });
    act(() => toggleDock());
    act(() => toggleDock());
    expect(tool()).toBe('fog');
    act(() => toggleDock());
    act(() => pickDockTab('map'));
    expect(tool()).toBeNull();
    // A rail tool is no dock tool.
    act(() => useActiveTool.getState().setActiveTool('ping'));
    act(() => pickDockTab('fog'));
    expect(tool()).toBe('ping');
    act(() => useActiveTool.getState().setActiveTool(null));
  });

  it('puts a token placement down when a tab other than Tokens opens', () => {
    render(<Dock />);
    act(() => useTokenInteraction.getState().setPlacing('bram'));
    act(() => useTableShell.getState().pickDockTab('tokens'));
    expect(useTokenInteraction.getState().placingDefId).toBe('bram');
    act(() => useTableShell.getState().pickDockTab('story'));
    expect(useTokenInteraction.getState().placingDefId).toBeNull();
  });

  it('closes a sound card with the Sound tab, and leaves other cards alone', () => {
    const shell = useTableShell.getState;
    act(() => useTableShell.setState({ dockTab: 'sound', lastDockTab: 'sound', card: 'sound:s1' }));
    act(() => shell().pickDockTab('map'));
    expect(shell().card).toBeNull();
    act(() => useTableShell.setState({ dockTab: 'sound', card: 'sound:s1' }));
    act(() => shell().foldDock());
    expect(shell().card).toBeNull();
    act(() => useTableShell.setState({ dockTab: 'sound', card: 'pin:p1' }));
    act(() => shell().foldDock());
    expect(shell().card).toBe('pin:p1');
  });

  it("follows the Dice tab's own mode the moment it changes", () => {
    useTableShell.setState({ dockTab: 'dice', lastDockTab: 'dice' });
    render(<Dock />);
    expect(screen.getByTestId('dock-context').textContent).toBe('Rolling Public');
    act(() => useDiceSettings.getState().set({ mode: 'gmonly' }));
    expect(screen.getByTestId('dock-context').textContent).toBe('Rolling GM only');
    act(() => useDiceSettings.getState().set({ mode: 'public' }));
  });

  it('names the fold button on focus, with its key', async () => {
    render(<Dock />);
    act(() => screen.getByTestId('dock-collapse').focus());
    expect(await screen.findByText('Open the dock (B)')).toBeTruthy();
  });

  // Fog rework default d: the size slider and the other brush stay in reach.
  it('stays open while a fog brush is armed, and names it beside the scene', () => {
    registerDockTab({ id: 'fog', title: 'Fog', icon: Clock, key: '1', Body: Stub, context: () => 'on Testing' });
    useTableShell.setState({ dockTab: 'fog', lastDockTab: 'fog' });
    render(<Dock />);
    act(() => {
      useActiveTool.getState().setActiveTool('fog');
      useActiveTool.getState().setToolDetail('Clear');
    });
    expect(useTableShell.getState().dockTab).toBe('fog');
    expect(screen.getByTestId('dock-context').textContent).toBe('Clearing fog · on Testing');
    expect(screen.queryByTestId('armed-chip')).toBeNull();
    // Folded by hand, the chip names it instead.
    act(() => useTableShell.getState().foldDock());
    expect(screen.getByTestId('armed-chip').textContent).toBe('Clearing fog, drag on the map, Esc cancels');
    act(() => useActiveTool.getState().setActiveTool(null));
  });

  it('gives every tab one body of the same height, across the whole dock', () => {
    render(<Dock />);
    for (const { id } of dockTabs()) {
      act(() => useTableShell.setState({ dockTab: id }));
      expect(screen.getAllByTestId(/^dock-body-/).map((el) => el.dataset.testid)).toEqual([`dock-body-${id}`]);
      expect(screen.getByTestId(`dock-body-${id}`).className).toContain('dock-body');
    }
  });

  it('keeps an opened body with what was typed, hidden and out of reach, and takes its question back', () => {
    const Typed = () => {
      const [name, setName] = useState('');
      const [asking, setAsking] = useState(false);
      useWhenHidden(() => setAsking(false));
      return (
        <>
          <input data-testid="typed" value={name} onChange={(e) => setName(e.target.value)} />
          {asking ? <p>Delete it?</p> : <button onClick={() => setAsking(true)}>Delete</button>}
        </>
      );
    };
    registerDockTab({ id: 'fog', title: 'Fog', icon: Clock, key: '1', Body: Typed });
    useTableShell.setState({ dockTab: 'fog', lastDockTab: 'fog' });
    render(<Dock />);
    fireEvent.change(screen.getByTestId('typed'), { target: { value: 'Old crypt' } });
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByText('Delete it?')).toBeTruthy();
    for (const away of ['scenes', null] as const) {
      act(() => useTableShell.setState({ dockTab: away }));
      expect(screen.queryByTestId('dock-body-fog')).toBeNull();
      expect(screen.getByTestId('typed').closest('[data-dock-hidden]')).toBeTruthy();
      act(() => useTableShell.setState({ dockTab: 'fog' }));
      expect((screen.getByTestId('typed') as HTMLInputElement).value).toBe('Old crypt');
      expect(screen.queryByText('Delete it?')).toBeNull();
      expect(screen.getByTestId('typed').closest('[data-dock-hidden]')).toBeNull();
    }
  });

  it('draws a hidden body again only once it shows', () => {
    const drew = vi.fn();
    const Counted = () => {
      drew();
      return <p>{useSessionStore((s) => s.session?.activeSceneId ?? 'none')}</p>;
    };
    registerDockTab({ id: 'fog', title: 'Fog', icon: Clock, key: '1', Body: Counted });
    useTableShell.setState({ dockTab: 'fog', lastDockTab: 'fog' });
    render(<Dock />);
    act(() => useTableShell.getState().foldDock());
    drew.mockClear();
    act(() => useSessionStore.setState({ session: { activeSceneId: 'b', scenes: [], players: [], modules: {} } as never }));
    expect(drew).not.toHaveBeenCalled();
    act(() => useTableShell.setState({ dockTab: 'fog' }));
    expect(screen.getByText('b')).toBeTruthy();
    act(() => useSessionStore.setState({ session: null }));
  });

  it('swaps a stub for a real body registered under the same id', () => {
    render(<Dock />);
    act(() => registerDockTab({ id: 'fog', title: 'Fog', icon: Clock, key: '1', Body: () => <p>real fog body</p> }));
    fireEvent.click(screen.getByTestId('dock-tab-fog'));
    expect(screen.getByText('real fog body')).toBeTruthy();
  });
});
