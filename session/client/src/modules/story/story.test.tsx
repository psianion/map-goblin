import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { useStoryAudience } from './audience';
import { JournalSheet } from './JournalSheet';
import { StoryOverlay } from './StoryOverlay';
import { StoryBody, StoryStrip } from './StoryTab';
import { setReplaying } from '../../replay/replaying';

vi.mock('../triggers/scenePrep', () => ({
  useScenePrep: () => ({ prep: { rooms: [{ roomId: 'r1', readAloud: 'Webs hang thick.', notes: '', treasure: '', traps: [], checks: [] }] }, inertById: {}, roomVerdicts: {}, error: null }),
  useMapRooms: () => new Map([['r1', { id: 'r1', name: 'Gallery' }]]),
}));
vi.mock('../tokens/portrait', () => ({ uploadArt: vi.fn(async () => 'a1') }));
vi.mock('../../shell/portrait', () => ({ usePortraitUrl: (id: string | null) => (id ? `blob:${id}` : null) }));

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };
const pia: PlayerInfo = { identityId: 'p1', name: 'Pia', role: 'player', connected: true };

const story = {
  handouts: [{ id: 'h1', caption: 'Letter', text: 'Meet at dusk.' }],
  shown: null as unknown,
  titleCard: null as unknown,
  journal: [{ id: 'j1', sharedAt: 0, kind: 'handout', ref: 'h1' }],
};

function session(s = story): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [],
    players: [dm, pia],
    modules: { story: s },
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

beforeEach(() => {
  cleanup();
  useStoryAudience.setState({ mode: 'all', chosen: [] });
  useSessionStore.setState({ you: dm, session: session() });
});

describe('Story tab', () => {
  it('shows the title card over the map and hides it', () => {
    const sent = capture();
    useSessionStore.setState({ session: session({ ...story, titleCard: { text: 'x', mode: 'over', shownAt: 1 } }) });
    render(<StoryBody />);
    fireEvent.change(screen.getByTestId('story-title'), { target: { value: 'Chapter two' } });
    fireEvent.click(screen.getByTestId('story-title-show'));
    fireEvent.click(screen.getByTestId('story-title-hide'));
    expect(sent).toEqual([
      expect.objectContaining({ module: 'story', action: 'title-show', payload: { text: 'Chapter two', mode: 'over' } }),
      expect.objectContaining({ module: 'story', action: 'title-hide' }),
    ]);
  });

  it('shares the read-aloud of a keyed room', () => {
    const sent = capture();
    render(<StoryBody />);
    fireEvent.click(screen.getByTestId('story-share'));
    expect(sent[0]).toMatchObject({ action: 'share-readaloud', payload: { roomId: 'r1', sceneId: 'a' } });
    expect(screen.getByTestId('story-journal').textContent).toContain('Letter');
  });

  it('shows a handout to chosen players and adds a new one', () => {
    const sent = capture();
    useStoryAudience.setState({ mode: 'chosen', chosen: ['p1'] });
    render(<StoryStrip />);
    fireEvent.click(screen.getByTestId('handout-show'));
    expect(sent[0]).toMatchObject({ action: 'show', payload: { handoutId: 'h1', audience: ['p1'], mode: 'card' } });
    fireEvent.click(screen.getByTestId('handout-add'));
    fireEvent.change(screen.getByLabelText('Handout caption'), { target: { value: 'Map' } });
    fireEvent.change(screen.getByLabelText('Handout text'), { target: { value: 'X marks it' } });
    fireEvent.click(screen.getByText('Add'));
    expect(sent[1]).toMatchObject({ action: 'handout-upsert', payload: { caption: 'Map', text: 'X marks it' } });
  });

  it('adds a handout that is only an image', async () => {
    const sent = capture();
    render(<StoryStrip />);
    fireEvent.click(screen.getByTestId('handout-add'));
    fireEvent.change(screen.getByLabelText('Handout caption'), { target: { value: 'Map' } });
    expect((screen.getByText('Add') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('handout-image-input'), { target: { files: [new File(['x'], 'map.png', { type: 'image/png' })] } });
    await screen.findByText('Replace image');
    fireEvent.click(screen.getByText('Add'));
    expect(sent[0]).toEqual(expect.objectContaining({ action: 'handout-upsert', payload: { caption: 'Map', assetId: 'a1' } }));
  });

  it('says how many seats still have the handout and the title card up', () => {
    const bo: PlayerInfo = { identityId: 'p2', name: 'Bo', role: 'player', connected: true };
    const s = session({
      ...story,
      shown: { handoutId: 'h1', audience: 'all', mode: 'card', shownAt: 1, dismissed: [{ id: 'p1', name: 'Pia' }] },
      titleCard: { text: 'x', mode: 'over', shownAt: 2, dismissed: [] },
    });
    useSessionStore.setState({ session: { ...s, players: [dm, pia, bo] } });
    render(<StoryStrip />);
    expect(screen.getByTestId('story-showing-count').textContent).toBe('Still up for 1 of 2');
    render(<StoryBody />);
    expect(screen.getByTestId('story-title-count').textContent).toBe('Still up for 2 of 2');
  });

  it('shows an image handout as a thumbnail and deletes a handout after a confirm', () => {
    const sent = capture();
    useSessionStore.setState({ session: session({ ...story, handouts: [{ id: 'h1', caption: 'Map', assetId: 'a1' }] as never }) });
    render(<StoryStrip />);
    expect(screen.getByTestId('handout-thumb').getAttribute('src')).toBe('blob:a1');
    fireEvent.click(screen.getByTestId('handout-delete'));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByTestId('handout-delete-yes'));
    expect(sent[0]).toMatchObject({ module: 'story', action: 'handout-delete', payload: { id: 'h1' } });
  });
});

describe('player side', () => {
  it('puts a shown handout up full screen, hides it for this seat at once and tells the server', () => {
    const sent = capture();
    useSessionStore.setState({ you: pia, session: session({ ...story, shown: { handoutId: 'h1', audience: 'all', mode: 'full', shownAt: 7, dismissed: [] } }) });
    render(<StoryOverlay />);
    expect(screen.getByTestId('story-handout').getAttribute('data-mode')).toBe('full');
    fireEvent.click(screen.getByTestId('story-hide-for-me'));
    expect(screen.queryByTestId('story-handout')).toBeNull();
    expect(sent).toEqual([expect.objectContaining({ module: 'story', action: 'dismiss', payload: { what: 'handout', shownAt: 7 } })]);
  });

  it('stays hidden after a remount with a fresh store, once the server stops sending it', () => {
    capture();
    const showing = { handoutId: 'h1', audience: 'all', mode: 'card', shownAt: 7, dismissed: [] };
    useSessionStore.setState({ you: pia, session: session({ ...story, shown: showing }) });
    render(<StoryOverlay />);
    fireEvent.click(screen.getByTestId('story-hide-for-me'));
    cleanup();
    // The reload: a new page, and the server's snapshot leaves out what this seat dismissed.
    useSessionStore.setState({ you: pia, session: session({ ...story, shown: null }) });
    render(<StoryOverlay />);
    expect(screen.queryByTestId('story-handout')).toBeNull();
    // The DM shows it again: a new showing reaches the seat that hid the last one.
    act(() => useSessionStore.setState({ session: session({ ...story, shown: { ...showing, shownAt: 9 } }) }));
    expect(screen.getByTestId('story-handout')).toBeTruthy();
  });

  it('hides the title card for this seat and tells the server which showing', () => {
    const sent = capture();
    useSessionStore.setState({ you: pia, session: session({ ...story, titleCard: { text: 'Night falls', mode: 'over', shownAt: 3, dismissed: [] } }) });
    render(<StoryOverlay />);
    fireEvent.click(screen.getByTestId('story-title-hide-for-me'));
    expect(screen.queryByTestId('story-title-card')).toBeNull();
    expect(sent[0]).toMatchObject({ module: 'story', action: 'dismiss', payload: { what: 'title', shownAt: 3 } });
  });

  it('keeps shown handouts and title cards in the Journal', () => {
    useSessionStore.setState({ you: pia, session: session({ ...story, journal: [...story.journal, { id: 'j2', sharedAt: 1, kind: 'title', ref: 'Night falls' }] }) });
    render(<JournalSheet />);
    expect(screen.getByTestId('journal-handout').textContent).toContain('Letter');
    expect(screen.getByTestId('journal-feed').textContent).toContain('Night falls');
  });

  it('shows the image of a handout this seat was shown in the Journal', () => {
    useSessionStore.setState({ you: pia, session: session({ ...story, handouts: [{ id: 'h1', caption: 'Map', assetId: 'a1' }] as never }) });
    render(<JournalSheet />);
    expect(screen.getByTestId('journal-handout-image').getAttribute('src')).toBe('blob:a1');
  });
});

describe('a replay', () => {
  it('draws the handout and the title card on its DM seat, with nothing to hide them', () => {
    setReplaying(true);
    try {
      useSessionStore.setState({
        you: dm,
        session: session({
          ...story,
          shown: { handoutId: 'h1', audience: 'all', mode: 'card', shownAt: 7, dismissed: [] },
          titleCard: { text: 'Night falls', mode: 'over', shownAt: 3, dismissed: [] },
        }),
      });
      render(<StoryOverlay />);
      expect(screen.getByTestId('story-handout').textContent).toContain('Letter');
      expect(screen.getByTestId('story-title-card').textContent).toContain('Night falls');
      expect(screen.queryByTestId('story-hide-for-me')).toBeNull();
      expect(screen.queryByTestId('story-title-hide-for-me')).toBeNull();
    } finally {
      setReplaying(false);
    }
  });

  it('leaves out a handout and a title card shown before the recording began, and draws ones shown after', () => {
    setReplaying(true, 5);
    try {
      const showing = (handoutAt: number, titleAt: number) =>
        session({
          ...story,
          shown: { handoutId: 'h1', audience: 'all', mode: 'card', shownAt: handoutAt, dismissed: [] },
          titleCard: { text: 'Night falls', mode: 'full', shownAt: titleAt, dismissed: [] },
        });
      useSessionStore.setState({ you: dm, session: showing(4, 3) });
      render(<StoryOverlay />);
      expect(screen.queryByTestId('story-handout')).toBeNull();
      expect(screen.queryByTestId('story-title-card')).toBeNull();
      act(() => useSessionStore.setState({ session: showing(6, 5) }));
      expect(screen.getByTestId('story-handout').textContent).toContain('Letter');
      expect(screen.getByTestId('story-title-card').textContent).toContain('Night falls');
    } finally {
      setReplaying(false);
    }
  });
});
