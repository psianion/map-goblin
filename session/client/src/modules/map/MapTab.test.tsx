import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import { useStore } from '@dnd/core/src/store/store';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useLevelSpotTarget } from '../../shell/lobby/lobbyState';
import { closeSheet, openSheetNow } from '../../shell/sheets/registry';
import { useTokenInteraction } from '../tokens/drag';
import { token } from '../tokens/playTestSeat';
import { useMapFamily } from './family';
import { resetLabelChoiceForTests } from './labelsPref';
import { MapBody } from './MapTab';

vi.mock('../doors/useLiveDoors', () => ({
  useLiveDoors: () => [
    { door: { id: 'd1', name: 'Gate', position: [1, 1], isSecret: true }, live: { open: false, locked: false, revealed: false } },
  ],
}));
const { prepNow, frameWorldPoint } = vi.hoisted(() => ({ prepNow: { extra: {} as Record<string, unknown> }, frameWorldPoint: vi.fn() }));
vi.mock('../../renderer/camera', async (real) => ({ ...(await real<object>()), frameWorldPoint }));
vi.mock('../triggers/scenePrep', () => ({
  useScenePrep: () => ({
    prep: { triggers: [{ id: 't1', name: 'Bell', enabled: true, when: { kind: 'room-revealed' }, actions: [] }], rooms: [] },
    inertById: {},
    roomVerdicts: {},
    error: null,
    loading: false,
    ...prepNow.extra,
  }),
}));

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };
const pia: PlayerInfo = { identityId: 'p1', name: 'Pia', role: 'player', connected: true };

function session(): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [{ id: 'a', name: 'A', mapId: 'm' }],
    players: [dm, pia],
    modules: { triggers: { byScene: { a: { fired: {}, armed: {}, disabled: {}, lightOverrides: {}, lightEdits: {}, env: {}, prompts: [], log: [], seatLevel: { p1: 'lv2' } } } } },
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

const light = { id: 'l1', childType: 'light', name: 'Brazier', visible: true, intensity: 0.5, position: { x: 2, y: 2 } };

beforeEach(() => {
  cleanup();
  closeSheet();
  prepNow.extra = {};
  localStorage.clear();
  resetLabelChoiceForTests();
  useStore.getState().setActiveLevelId('lv1');
  useMapFamily.setState({ family: 'rooms' });
  useSessionStore.setState({
    you: dm,
    session: session(),
    mapData: { layers: [{ id: 'L', type: 'dungeon', rooms: [{ id: 'r1', name: 'Hall', boundary: [[0, 0], [1, 0], [1, 1]] }], children: [] }] },
  });
  useStore.setState({
    layers: [{ id: 'L', type: 'dungeon', rooms: [], children: [light] }] as never,
    levels: [
      { id: 'lv1', name: 'Ground' },
      { id: 'lv2', name: 'Cellar' },
    ],
  });
});

describe('Map tab', () => {
  it('picks a family and shows it beside the list', () => {
    render(<MapBody />);
    expect(screen.getByTestId('map-rooms')).toBeTruthy();
    fireEvent.click(screen.getByTestId('map-family-doors'));
    expect(screen.getByTestId('map-doors')).toBeTruthy();
  });

  it("opens a room's key, and has no fog of its own to change", () => {
    const sent = capture();
    render(<MapBody />);
    expect(screen.queryByText('Reveal')).toBeNull();
    expect(screen.queryByText('Hide')).toBeNull();
    fireEvent.click(screen.getByTestId('room-key'));
    expect(openSheetNow()).toEqual({ id: 'room-key', props: { roomId: 'r1' } });
    expect(sent).toEqual([]);
  });

  it('opens, locks and reveals a secret door', () => {
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'doors' }));
    render(<MapBody />);
    fireEvent.click(screen.getByTestId('door-toggle'));
    fireEvent.click(screen.getByTestId('door-lock'));
    fireEvent.click(screen.getByTestId('door-reveal-secret'));
    expect(sent.map((m) => [m.module, m.action])).toEqual([
      ['doors', 'toggle'],
      ['doors', 'lock'],
      ['doors', 'reveal-secret'],
    ]);
  });

  it('turns a light off', () => {
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'lights' }));
    render(<MapBody />);
    fireEvent.click(within(screen.getByTestId('map-lights')).getByRole('switch'));
    expect(sent[0]).toMatchObject({ module: 'triggers', action: 'set-lights', payload: { ids: ['l1'], on: false } });
  });

  it('says Loading, then why the triggers are missing with a way to ask again, never "none"', () => {
    prepNow.extra = { prep: null, loading: true };
    act(() => useMapFamily.setState({ family: 'triggers' }));
    const { rerender } = render(<MapBody />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    const retry = vi.fn();
    prepNow.extra = { prep: null, error: 'boom', retry };
    rerender(<MapBody key="again" />);
    expect(screen.getByText("Could not load this scene's notes.")).toBeTruthy();
    expect(screen.queryByText('No triggers on this scene.')).toBeNull();
    fireEvent.click(screen.getByTestId('prep-retry'));
    expect(retry).toHaveBeenCalled();
  });

  it('says why a trigger switched off in the map file cannot be switched here', () => {
    prepNow.extra = { prep: { triggers: [{ id: 't1', name: 'Bell', enabled: false, when: { kind: 'room-revealed' }, actions: [] }], rooms: [] } };
    act(() => useMapFamily.setState({ family: 'triggers' }));
    render(<MapBody />);
    expect(screen.getByRole('switch').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Off in the map file. Turn it on in the editor.')).toBeTruthy();
  });

  it('names each tile’s level, and takes the DM to a door’s level before framing it', () => {
    const sent = capture();
    useSessionStore.setState({
      mapData: {
        layers: [
          { id: 'L1', type: 'dungeon', levelId: 'lv1', rooms: [{ id: 'r1', name: 'Hall', boundary: [[0, 0], [1, 0], [1, 1]] }], children: [] },
          { id: 'L2', type: 'dungeon', levelId: 'lv2', rooms: [], children: [{ id: 'd1', childType: 'door' }] },
        ],
      },
    });
    const { rerender } = render(<MapBody />);
    expect(screen.getByTestId('tile-level').textContent).toBe('Ground');
    act(() => useMapFamily.setState({ family: 'doors' }));
    rerender(<MapBody />);
    expect(screen.getByTestId('tile-level').textContent).toBe('Cellar');
    fireEvent.click(screen.getByText('Gate'));
    expect(sent).toEqual([expect.objectContaining({ module: 'triggers', action: 'set-dm-level', payload: { levelId: 'lv2' } })]);
    expect(frameWorldPoint).toHaveBeenLastCalledWith(1, 1);
    // On the level already shown there is nothing to switch.
    act(() => useStore.getState().setActiveLevelId('lv2'));
    fireEvent.click(screen.getByText('Gate'));
    expect(sent).toHaveLength(1);
    // A one-level scene names no level.
    act(() => useStore.setState({ levels: [{ id: 'lv1', name: 'Ground' }] }));
    expect(screen.queryByTestId('tile-level')).toBeNull();
  });

  it('counts the lights of every level, as All on and All off reach them, and says "1 light"', () => {
    const on = (levelId: string, id: string) => ({ id: levelId, type: 'dungeon', levelId, rooms: [], children: [{ ...light, id }] });
    useStore.setState({ layers: [on('lv1', 'a'), on('lv2', 'b')] as never });
    act(() => useMapFamily.setState({ family: 'lights' }));
    render(<MapBody />);
    expect(screen.getByText('2 lights')).toBeTruthy();
    expect(screen.getByText('on every level')).toBeTruthy();
    expect(screen.getByTestId('map-count-lights').textContent).toBe('2');
    act(() => useStore.setState({ levels: [{ id: 'lv1', name: 'Ground' }], layers: [on('lv1', 'a')] as never }));
    expect(screen.getByText('1 light')).toBeTruthy();
    expect(screen.queryByText('on every level')).toBeNull();
    act(() => useMapFamily.setState({ family: 'doors' }));
    expect(screen.getByTestId('map-count-doors').textContent).toBe('1');
    expect(screen.getByText(/^0 locked\./)).toBeTruthy();
  });

  it('numbers the lights the map left unnamed', () => {
    useStore.setState({ layers: [{ id: 'L', type: 'dungeon', rooms: [], children: [light, { ...light, id: 'l2', name: '' }, { ...light, id: 'l3', name: undefined }] }] as never });
    act(() => useMapFamily.setState({ family: 'lights' }));
    render(<MapBody />);
    expect(screen.getByRole('switch', { name: 'Brazier on' })).toBeTruthy();
    expect(screen.getByText('Light 2')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Light 3 on' })).toBeTruthy();
  });

  it('marks what each room’s key holds, by name, and says when it holds nothing', () => {
    const key = (over: object) => ({ roomId: 'r1', readAloud: '', notes: '', treasure: '', traps: [], checks: [], ...over });
    const marks = () => screen.queryAllByTestId('room-key-mark').map((el) => el.getAttribute('aria-label'));
    const { rerender } = render(<MapBody />);
    expect(screen.getByText('Nothing in its key yet')).toBeTruthy();
    prepNow.extra = { prep: { triggers: [], rooms: [key({ readAloud: 'Cold air.', encounter: { name: 'Ogre', monsters: [] }, notes: 'Trapped.', treasure: '20 gp', checks: [{}] })] } };
    rerender(<MapBody key="full" />);
    expect(marks()).toEqual(['Read-aloud', 'Encounter', 'Notes', 'Treasure, Checks']);
    // While the notes load, or could not be, a room is not called empty.
    prepNow.extra = { prep: null, loading: true };
    rerender(<MapBody key="loading" />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText('Nothing in its key yet')).toBeNull();
    expect(screen.getByTestId('map-count-triggers').textContent).toBe('');
    prepNow.extra = { prep: null, error: 'boom' };
    rerender(<MapBody key="failed" />);
    expect(screen.getByTestId('prep-retry')).toBeTruthy();
    expect(screen.queryByText('Nothing in its key yet')).toBeNull();
  });

  it('switches a crossing kind from its card', () => {
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'crossings' }));
    render(<MapBody />);
    const first = within(screen.getByTestId('map-crossings')).getAllByRole('switch')[0]!;
    const was = first.getAttribute('aria-checked') === 'true';
    fireEvent.click(first);
    expect(sent[0]).toMatchObject({ module: 'crossings', action: 'set-blocks', payload: { blocks: !was } });
  });

  it('sends a brightness still waiting when the light goes out of sight', () => {
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'lights' }));
    render(<MapBody />);
    fireEvent.change(within(screen.getByRole('group', { name: 'Brazier brightness' })).getByRole('slider', { hidden: true }), { target: { value: '80' } });
    expect(sent).toEqual([]);
    act(() => useMapFamily.setState({ family: 'rooms' }));
    expect(sent).toEqual([expect.objectContaining({ action: 'set-light', payload: { lightId: 'l1', patch: { intensity: 0.8 } } })]);
  });

  it('fires a trigger', () => {
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'triggers' }));
    render(<MapBody />);
    fireEvent.click(screen.getByTestId('trigger-fire'));
    expect(sent[0]).toMatchObject({ module: 'triggers', action: 'fire', payload: { triggerId: 't1' } });
    expect((screen.getByTestId('trigger-rearm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('re-arms a fired trigger', () => {
    const s = session();
    (s.modules.triggers as { byScene: { a: { fired: Record<string, number> } } }).byScene.a.fired = { t1: 1000 };
    useSessionStore.setState({ session: s });
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'triggers' }));
    render(<MapBody />);
    expect((screen.getByTestId('trigger-fire') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('trigger-rearm'));
    expect(sent[0]).toMatchObject({ module: 'triggers', action: 'rearm', payload: { triggerId: 't1' } });
  });

  it('shows who sees each level and goes to one', () => {
    const sent = capture();
    act(() => useMapFamily.setState({ family: 'levels' }));
    render(<MapBody />);
    expect(screen.getAllByTestId('level-seat-p1').map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    fireEvent.click(screen.getAllByTestId('level-go')[1]!);
    expect(sent[0]).toMatchObject({ action: 'set-dm-level', payload: { levelId: 'lv2' } });
  });

  describe('a level’s spot and who is brought there', () => {
    const area = { x0: 1, y0: 1, x1: 3, y1: 3 };
    const start = { partyStart: { a: { ...area, levelId: 'lv1' } } };
    const both = { ...start, levelSpots: { a: { lv2: { ...area, levelId: 'lv2' } } } };
    const pcs = [token({ id: 'bram', kind: 'pc' }), token({ id: 'gob' })];
    const show = (tokens: object, onMap = pcs) => {
      const s = session();
      s.modules.tokens = { library: {}, byScene: { a: Object.fromEntries(onMap.map((t) => [t.id, t])) }, ...tokens };
      useSessionStore.setState({ session: s });
      const sent = capture();
      useMapFamily.setState({ family: 'levels' });
      render(<MapBody />);
      return () => sent.map((m) => [m.module, m.action, m.payload]);
    };
    const texts = (id: string) => screen.getAllByTestId(id).map((b) => b.textContent);
    const button = (id: string, nth: number) => screen.getAllByTestId(id)[nth] as HTMLButtonElement;
    beforeEach(() => {
      act(() => {
        useActiveTool.getState().setActiveTool(null);
        useTokenInteraction.getState().select(null);
      });
    });

    it('says what each button does, and tags the party start’s level', () => {
      show(start);
      expect(texts('level-spot')).toEqual(['Move spot', 'Set spot']);
      expect(texts('level-bring')).toEqual(['Bring party', 'Bring party']);
      expect(screen.getAllByTestId('level-party-start')).toHaveLength(1);
      expect(within(screen.getByTestId('map-levels').children[0] as HTMLElement).getByText('Party start')).toBeTruthy();
      act(() => useTokenInteraction.getState().selectMany(['bram', 'gob']));
      expect(texts('level-bring')).toEqual(['Bring 2 selected', 'Bring 2 selected']);
    });

    it('arms the spot tool for its level, going there first; a second click puts it down', () => {
      const sent = show(start);
      fireEvent.click(button('level-spot', 1));
      expect(sent()).toEqual([['triggers', 'set-dm-level', { levelId: 'lv2' }]]);
      expect(useActiveTool.getState()).toMatchObject({ activeTool: 'level-spot', toolDetail: 'Cellar' });
      expect(useLevelSpotTarget.getState().target).toEqual({ levelId: 'lv2' });
      expect(screen.getAllByTestId('level-spot').map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
      fireEvent.click(button('level-spot', 1));
      expect(useActiveTool.getState().activeTool).toBeNull();
      // On the level already shown there is nothing to switch.
      fireEvent.click(button('level-spot', 0));
      expect(sent()).toHaveLength(1);
    });

    it('brings the party, or the selected tokens, then shows the DM that level', () => {
      const sent = show(both);
      fireEvent.click(button('level-bring', 1));
      act(() => useTokenInteraction.getState().selectMany(['gob']));
      fireEvent.click(button('level-bring', 0));
      expect(sent()).toEqual([
        ['tokens', 'bring', { levelId: 'lv2' }],
        ['triggers', 'set-dm-level', { levelId: 'lv2' }],
        ['tokens', 'bring', { levelId: 'lv1', targets: ['gob'] }],
      ]);
      expect(useActiveTool.getState().activeTool).toBeNull();
    });

    it('with no spot on the level, asks for it first and keeps who was to come', () => {
      const sent = show(start);
      fireEvent.click(button('level-bring', 1));
      expect(sent()).toEqual([['triggers', 'set-dm-level', { levelId: 'lv2' }]]);
      expect(useActiveTool.getState().activeTool).toBe('level-spot');
      expect(useLevelSpotTarget.getState().target).toEqual({ levelId: 'lv2', thenBring: 'party' });
      act(() => useTokenInteraction.getState().selectMany(['gob']));
      fireEvent.click(button('level-bring', 1));
      expect(useLevelSpotTarget.getState().target).toEqual({ levelId: 'lv2', thenBring: ['gob'] });
    });

    it('has nobody to bring with no character on the map and nothing selected, and says so', () => {
      show(both, [token({ id: 'gob' })]);
      expect(button('level-bring', 0).disabled).toBe(true);
      expect(screen.getByText(/^No character on this map to bring\./)).toBeTruthy();
      act(() => useTokenInteraction.getState().selectMany(['gob']));
      expect(button('level-bring', 0).disabled).toBe(false);
      expect(screen.queryByText(/^No character on this map to bring\./)).toBeNull();
    });
  });

  it('toggles the map labels', () => {
    act(() => useMapFamily.setState({ family: 'labels' }));
    render(<MapBody />);
    fireEvent.click(screen.getByRole('switch'));
    expect(useStore.getState().ui.labelsHidden).toBe(!false);
  });
});

describe('Map tab: light groups and rooms', () => {
  const lamp = (id: string, x: number, over: Record<string, unknown> = {}) => ({
    id,
    childType: 'light',
    name: id,
    visible: true,
    radius: 2,
    featherRadius: 1,
    intensity: 1,
    color: '#ffffff',
    falloff: 'quadratic',
    position: { x, y: 1 },
    ...over,
  });
  const square: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ];

  beforeEach(() => {
    useStore.setState({
      layers: [
        {
          id: 'L',
          type: 'dungeon',
          levelId: 'lv1',
          visible: true,
          locked: false,
          rooms: [{ id: 'hall', name: 'Great hall', anchor: [2, 2], face: square }],
          children: [
            lamp('s1', 1, { group: 'Hall sconces' }),
            lamp('s2', 2, { group: 'Hall sconces', visible: false }),
            lamp('far', 9, { group: 'Hall sconces' }),
            lamp('void', 3, { darkness: true }),
          ],
        },
      ] as never,
      levels: [{ id: 'lv1', name: 'Ground' }],
    });
    act(() => useMapFamily.setState({ family: 'lights' }));
  });

  it('lists each group and each room that holds lights, with a count and a switch', () => {
    render(<MapBody />);
    const groups = within(screen.getByTestId('light-groups'));
    expect(groups.getByText('Hall sconces')).toBeTruthy();
    expect(groups.getByText('2 of 3 on')).toBeTruthy();
    const rooms = within(screen.getByTestId('light-rooms'));
    expect(rooms.getByText('Great hall')).toBeTruthy();
    // The darkness source is not one of the room's lights.
    expect(rooms.getByText('1 of 2 on')).toBeTruthy();
  });

  it('sends set-lights with the group`s ids, and the room`s with their group mates, darkness left out', () => {
    // The group switch turns every mate on at once on this screen, so the room reads all on after it.
    const sent = capture();
    render(<MapBody />);
    fireEvent.click(within(screen.getByTestId('light-groups')).getByRole('switch'));
    fireEvent.click(within(screen.getByTestId('light-rooms')).getByRole('switch'));
    expect(sent.map((m) => [m.action, m.payload])).toEqual([
      ['set-lights', { ids: ['s1', 's2', 'far'], on: true }],
      ['set-lights', { ids: ['s1', 's2', 'far'], on: false }],
    ]);
  });

  it('says there are no groups, and shows neither By group nor By room, on a map without them', () => {
    useStore.setState({ layers: [{ id: 'L', type: 'dungeon', visible: true, locked: false, rooms: [], children: [lamp('a', 1)] }] as never });
    render(<MapBody />);
    expect(screen.getByText('No groups. Group lights on their card in the editor.')).toBeTruthy();
    expect(screen.queryByTestId('light-rooms')).toBeNull();
    expect(screen.queryByRole('region', { name: 'By group' })).toBeNull();
  });
});
