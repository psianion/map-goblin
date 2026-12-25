import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import { useStore } from '@dnd/core/src/store/store';
import { fillRegion, regionOf, setCells } from '@dnd/mechanics/fog';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useToasts } from '../../session/toasts';
import { DEFAULT_FOG_LOOK } from '@dnd/core/src/shared/fogLook';
import { BRUSH_SIZE_KEY, armBrush, useFogBrush, watchFogBrush } from './brush';
import { FogBody } from './FogTab';
import { previewStrata } from './look';

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };
const FRAME = { minX: 0, minY: 0, maxX: 10, maxY: 10 };

function session(fog: unknown): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [{ id: 'a', name: 'Web Gallery', mapId: 'm' }],
    players: [dm],
    modules: { fog: { byScene: { a: fog } } },
  };
}

interface Sent {
  module: string;
  action: string;
  payload: unknown;
}
function capture(): Sent[] {
  const sent: Sent[] = [];
  useSessionStore.setState({ client: { send: (m: Sent) => sent.push(m) } as unknown as WebSocketClient });
  return sent;
}

const fogged = (over: object = {}) => session({ on: true, ...over });

beforeEach(() => {
  cleanup();
  useActiveTool.getState().setActiveTool(null);
  useFogBrush.setState({ op: 'clear', size: 3 });
  useToasts.setState({ toast: null });
  // An imported picture: no floors, so the whole frame is ground.
  useStore.setState({ layers: [], levels: [{ id: 'level-1', name: 'Ground' }] } as never);
  useSessionStore.setState({ you: dm, mapData: { frame: FRAME, layers: [] }, session: session({}), history: { undo: null, redo: null } });
});

describe('Fog tab', () => {
  it('shows only the Fog card and one line while fog is off', () => {
    render(<FogBody />);
    expect(screen.getByTestId('fog-body').getAttribute('data-fog')).toBe('off');
    expect(screen.getByTestId('fog-switch').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('Nothing is hidden')).toBeTruthy();
    expect(screen.getByText('Turn fog on to cover the map.')).toBeTruthy();
    expect(screen.queryByTestId('fog-brush-clear')).toBeNull();
    expect(screen.queryByTestId('fog-auto-explore')).toBeNull();
  });

  it('turns fog on from the card, and arms the Clear brush once it is on', () => {
    const sent = capture();
    render(<FogBody />);
    fireEvent.click(screen.getByTestId('fog-switch'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ module: 'fog', action: 'set-on', payload: { on: true } });
    expect(useActiveTool.getState().activeTool).toBeNull();
    act(() => useSessionStore.setState({ session: fogged() }));
    expect(useActiveTool.getState()).toMatchObject({ activeTool: 'fog', toolDetail: 'Clear' });
    expect(useFogBrush.getState().op).toBe('clear');
  });

  it('arms nothing when the table refuses, nor when fog comes on by another hand', () => {
    capture();
    render(<FogBody />);
    fireEvent.click(screen.getByTestId('fog-switch'));
    act(() => useSessionStore.setState({ lastError: { code: 'invalid-command', message: 'that scene is too large to fog: it is over 512 by 512 cells', at: 1 } }));
    act(() => useSessionStore.setState({ session: fogged() }));
    expect(useActiveTool.getState().activeTool).toBeNull();
  });

  it('puts the brush down when the scene’s fog goes off or the live scene changes, not on a stroke', () => {
    const down = watchFogBrush();
    const tool = () => useActiveTool.getState().activeTool;
    useSessionStore.setState({ session: fogged() });
    armBrush('clear');
    useSessionStore.setState({ session: fogged({ cleared: { 'level-1': fillRegion(regionOf(FRAME)!) } }) });
    expect(tool()).toBe('fog');
    useSessionStore.setState({ session: session({}) });
    expect(tool()).toBeNull();
    useSessionStore.setState({ session: fogged() });
    armBrush('fog');
    useSessionStore.setState({ session: { ...session({}), activeSceneId: 'b', modules: { fog: { byScene: { b: { on: true } } } } } });
    expect(tool()).toBeNull();
    down();
  });

  it('remembers the brush size in this browser, within its range', () => {
    useFogBrush.getState().setSize(5);
    expect(localStorage.getItem(BRUSH_SIZE_KEY)).toBe('5');
    useFogBrush.getState().setSize(9);
    expect(useFogBrush.getState().size).toBe(5);
    localStorage.removeItem(BRUSH_SIZE_KEY);
  });

  it('starts from the remembered size, and from 3 when what was kept is no size', async () => {
    for (const [kept, size] of [['4', 4], ['lots', 3], [null, 3]] as const) {
      if (kept === null) localStorage.removeItem(BRUSH_SIZE_KEY);
      else localStorage.setItem(BRUSH_SIZE_KEY, kept);
      vi.resetModules();
      const fresh = await import('./brush');
      expect(fresh.useFogBrush.getState().size).toBe(size);
    }
    localStorage.removeItem(BRUSH_SIZE_KEY);
  });

  it('shows each card on with the ink ring, a filled chip and a different icon', () => {
    useSessionStore.setState({ session: fogged({ autoExplore: false }) });
    const { rerender } = render(<FogBody />);
    const sw = screen.getByTestId('fog-switch');
    expect(sw.getAttribute('aria-pressed')).toBe('true');
    expect(sw.className).toContain('ring-ink');
    expect(screen.getByTestId('fog-switch-icon').className).toContain('bg-ink');
    expect(screen.getByTestId('fog-switch-icon').getAttribute('data-icon')).toBe('Cloud');

    const auto = screen.getByTestId('fog-auto-explore');
    expect(auto.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('fog-auto-explore-icon').className).toContain('bg-bg');
    const offIcon = screen.getByTestId('fog-auto-explore-icon').getAttribute('data-icon');
    useSessionStore.setState({ session: fogged() });
    rerender(<FogBody />);
    expect(screen.getByTestId('fog-auto-explore').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('fog-auto-explore-icon').getAttribute('data-icon')).not.toBe(offIcon);
    expect(screen.getByText('Tokens clear what they see')).toBeTruthy();
  });

  it('sends each card its command', () => {
    useSessionStore.setState({ session: fogged() });
    const sent = capture();
    render(<FogBody />);
    fireEvent.click(screen.getByTestId('fog-auto-explore'));
    expect(sent.at(-1)).toMatchObject({ action: 'set-auto-explore', payload: { autoExplore: false } });

    fireEvent.click(screen.getByTestId('fog-brush-fog'));
    expect(useActiveTool.getState()).toMatchObject({ activeTool: 'fog', toolDetail: 'Cover' });
    expect(screen.getByTestId('fog-brush-fog').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('fog-brush-clear').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('fog-brush-clear'));
    expect(useFogBrush.getState().op).toBe('clear');
    // The armed brush's own card puts it down.
    fireEvent.click(screen.getByTestId('fog-brush-clear'));
    expect(useActiveTool.getState().activeTool).toBeNull();

    // Turning fog off puts an armed brush down with it.
    fireEvent.click(screen.getByTestId('fog-brush-clear'));
    fireEvent.click(screen.getByTestId('fog-switch'));
    expect(sent.at(-1)).toMatchObject({ action: 'set-on', payload: { on: false } });
    expect(useActiveTool.getState().activeTool).toBeNull();
  });

  it('reads the share of the ground still fogged', () => {
    useSessionStore.setState({ session: fogged() });
    const { rerender } = render(<FogBody />);
    expect(screen.getByText('100% of the map')).toBeTruthy();
    const top: [number, number][] = [];
    for (let row = 0; row < 5; row++) for (let col = 0; col < 10; col++) top.push([col, row]);
    useSessionStore.setState({ session: fogged({ cleared: { 'level-1': setCells(regionOf(FRAME)!, top) } }) });
    rerender(<FogBody />);
    expect(screen.getByText('50% of the map')).toBeTruthy();
    useSessionStore.setState({ session: fogged({ cleared: { 'level-1': fillRegion(regionOf(FRAME)!) } }) });
    rerender(<FogBody />);
    expect(screen.getByText('0% of the map')).toBeTruthy();
  });

  it('offers Undo after Clear all and Fog all, which is the table’s undo while that step is on top', () => {
    useSessionStore.setState({ session: fogged({ cleared: { 'level-1': fillRegion(regionOf(FRAME)!) } }) });
    const sent = capture();
    render(<FogBody />);
    fireEvent.click(screen.getByTestId('fog-fog-all'));
    expect(sent.at(-1)).toMatchObject({ module: 'fog', action: 'fog-all', payload: {} });
    useSessionStore.getState().applyServerMessage({ type: 'history', undo: { module: 'fog', action: 'fog-all' }, redo: null });
    const toast = useToasts.getState().toast!;
    expect(toast.action?.label).toBe('Undo');
    toast.action!.onAction();
    expect(sent.at(-1)).toEqual({ type: 'history', op: 'undo' });
  });

  it('drops the Undo once another step lands on top of the bulk act', () => {
    useSessionStore.setState({ session: fogged() });
    const sent = capture();
    render(<FogBody />);
    fireEvent.click(screen.getByTestId('fog-clear-all'));
    useSessionStore.getState().applyServerMessage({ type: 'history', undo: { module: 'fog', action: 'clear-all' }, redo: null });
    useSessionStore.getState().applyServerMessage({ type: 'history', undo: { module: 'tokens', action: 'move' }, redo: null });
    const toast = useToasts.getState().toast!;
    expect(toast.message).toBe('Cleared the fog from the whole map.');
    expect(toast.action).toBeUndefined();
    expect(sent.filter((m) => (m as { type?: string }).type === 'history')).toEqual([]);
  });

  it('draws the Look still as billowed cloud in the look’s own colours', () => {
    const look = { ...DEFAULT_FOG_LOOK, base: '#5f6d64', layers: DEFAULT_FOG_LOOK.layers.map((l, i) => (i === 2 ? { ...l, tint: '#ff0000' } : l)) };
    useSessionStore.setState({ session: fogged({ look }) });
    render(<FogBody />);
    const preview = screen.getByTestId('fog-look-preview');
    expect(preview.querySelector('svg > rect')!.getAttribute('fill')).toBe('#5f6d64');
    // One noise field per layer, cut into lobes and filled with that layer's tint.
    const filters = preview.querySelectorAll('filter');
    expect(filters).toHaveLength(3);
    for (const f of filters) expect(f.querySelector('feTurbulence')!.getAttribute('type')).toBe('fractalNoise');
    expect(filters[2]!.querySelector('feColorMatrix')!.getAttribute('values')).toMatch(/^0 0 0 0 1\.000 0 0 0 0 0\.000 0 0 0 0 0\.000 /);
    expect(preview.querySelectorAll('rect[data-stratum]')).toHaveLength(3);
  });
});

describe('previewStrata', () => {
  it('cuts more of the field into cloud the stronger a layer is', () => {
    const at = (strength: number) =>
      Number(previewStrata({ ...DEFAULT_FOG_LOOK, layers: DEFAULT_FOG_LOOK.layers.map((l) => ({ ...l, strength })) as typeof DEFAULT_FOG_LOOK.layers })[0]!.matrix.split(' ').at(-1));
    expect(at(1)).toBeGreaterThan(at(0.5));
    expect(at(0.5)).toBeGreaterThan(at(0));
  });
});
