import { Activity } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { audienceKey, storyContext, useStoryAudience } from './audience';
import { uploadArt } from '../tokens/portrait';
import { JournalSheet } from './JournalSheet';
import { StoryOverlay } from './StoryOverlay';
import { StoryBody } from './StoryTab';
import { setReplaying } from '../../replay/replaying';

const { prepNow } = vi.hoisted(() => ({ prepNow: { extra: {} as Record<string, unknown> } }));
vi.mock('../triggers/scenePrep', () => ({
  useScenePrep: () => ({ ...prepNow.extra, prep: { rooms: [{ roomId: 'r1', readAloud: 'Webs hang thick.', notes: '', treasure: '', traps: [], checks: [] }] }, inertById: {}, roomVerdicts: {}, error: prepNow.extra.failed ?? null }),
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
  localStorage.removeItem(audienceKey('c1'));
  prepNow.extra = {};
  useStoryAudience.setState({ mode: 'all', chosen: [], table: null });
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
    expect(screen.getByTestId('story-room-r1').textContent).toBe('Gallery');
  });

  it('lays out its zones, the form for a new handout in the handouts’ place', () => {
    render(<StoryBody />);
    const zones = () => screen.getAllByRole('region').map((z) => z.getAttribute('aria-label'));
    expect(zones()).toEqual(['Handouts go to', 'Handouts', 'Title card', 'Read-aloud', 'Journal']);
    fireEvent.click(screen.getByTestId('handout-add'));
    expect(zones()).toEqual(['Handouts go to', 'Handouts', 'Title card', 'Read-aloud', 'Journal']);
    expect(screen.queryByTestId('handouts')).toBeNull();
    fireEvent.change(screen.getByLabelText('Handout caption'), { target: { value: 'Map' } });
    expect(screen.getByTestId('handout-form').textContent).toContain('3 / 80');
    expect(screen.getByTestId('handout-form').textContent).toContain('0 / 2000');
    // Cancel keeps what was typed for the next time.
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByTestId('handout-add'));
    expect((screen.getByLabelText('Handout caption') as HTMLInputElement).value).toBe('Map');
  });

  it('keeps the journal behind one button with its count', async () => {
    const { unmount } = render(<StoryBody />);
    expect(screen.getByTestId('story-journal-count').textContent).toBe('1 shared');
    expect(screen.queryByTestId('story-journal')).toBeNull();
    fireEvent.click(screen.getByTestId('story-journal-open'));
    expect((await screen.findByTestId('story-journal')).textContent).toContain('Journal1 shared, newest first');
    const entries = () => screen.getAllByTestId('story-journal-entry').map((e) => [...e.firstElementChild!.children].map((c) => c.textContent));
    expect(entries()).toEqual([['Letter', 'Handout']]);
    const more = [
      { id: 'j2', sharedAt: 1, kind: 'readaloud', ref: 'r1', sceneId: 'a' },
      { id: 'j3', sharedAt: 2, kind: 'title', ref: 'Night falls' },
    ];
    act(() => useSessionStore.setState({ session: { ...session({ ...story, journal: [...story.journal, ...more] }), scenes: [{ id: 'a', name: 'The Warren', mapId: 'm' }] } }));
    expect(entries()).toEqual([['Night falls', 'Title card'], ['Gallery', 'Read-aloud on The Warren'], ['Letter', 'Handout']]);
    unmount();
    useSessionStore.setState({ session: session({ ...story, journal: [] }) });
    render(<StoryBody />);
    expect(screen.getByTestId('story-journal-count').textContent).toBe('Nothing shared yet.');
    fireEvent.click(screen.getByTestId('story-journal-open'));
    expect((await screen.findByTestId('story-journal')).textContent).toContain('Nothing shared yet.');
  });

  it('closes the reader and takes the delete question back when the tab is put out of sight', () => {
    const tab = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <StoryBody />
      </Activity>
    );
    const { rerender } = render(tab('visible'));
    fireEvent.click(screen.getByRole('button', { name: 'Read Letter' }));
    fireEvent.click(screen.getByTestId('handout-delete'));
    expect(screen.getByTestId('handout-reader')).toBeTruthy();
    rerender(tab('hidden'));
    rerender(tab('visible'));
    expect(screen.queryByTestId('handout-reader')).toBeNull();
    expect(screen.queryByTestId('handout-delete-confirm')).toBeNull();
  });

  it('shows a handout to chosen players and adds a new one', () => {
    const sent = capture();
    useStoryAudience.setState({ mode: 'chosen', chosen: ['p1'] });
    render(<StoryBody />);
    fireEvent.click(screen.getByTestId('handout-show'));
    expect(sent[0]).toMatchObject({ action: 'show', payload: { handoutId: 'h1', audience: ['p1'], mode: 'card' } });
    fireEvent.click(screen.getByTestId('handout-add'));
    fireEvent.change(screen.getByLabelText('Handout caption'), { target: { value: 'Map' } });
    fireEvent.change(screen.getByLabelText('Handout text'), { target: { value: 'X marks it' } });
    fireEvent.click(screen.getByText('Add'));
    expect(sent[1]).toMatchObject({ action: 'handout-upsert', payload: { caption: 'Map', text: 'X marks it' } });
  });

  it('Chosen with nobody ticked shows to nobody, and says what is missing', () => {
    const sent = capture();
    useStoryAudience.setState({ mode: 'chosen', chosen: [] });
    render(<StoryBody />);
    for (const id of ['handout-show', 'handout-full']) {
      expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByTestId(id));
    }
    expect(screen.getByTestId('handout-nobody').textContent).toBe('Pick who sees it');
    expect(sent).toEqual([]);
    act(() => useStoryAudience.setState({ chosen: ['p1'] }));
    expect(screen.queryByTestId('handout-nobody')).toBeNull();
    fireEvent.click(screen.getByTestId('handout-show'));
    expect(sent).toHaveLength(1);
  });

  it('says the picker is for handouts, and that the title card and the read-aloud go to everyone', () => {
    render(<StoryBody />);
    expect(screen.getByTestId('story-body').textContent).toContain('Handouts go to');
    expect(screen.getAllByText('Everyone sees this')).toHaveLength(2);
  });

  it('remembers the audience of this table across a reload, and lets go of a player who left', () => {
    const { unmount } = render(<StoryBody />);
    fireEvent.click(screen.getByTestId('story-audience-chosen'));
    fireEvent.click(screen.getByRole('button', { name: 'Pia' }));
    unmount();
    // A reload: the store is new, the browser still has the choice.
    useStoryAudience.setState({ mode: 'all', chosen: [], table: null });
    render(<StoryBody />);
    expect(useStoryAudience.getState()).toMatchObject({ mode: 'chosen', chosen: ['p1'] });
    act(() => useSessionStore.setState({ session: { ...session(), players: [dm] } }));
    expect(useStoryAudience.getState()).toMatchObject({ mode: 'chosen', chosen: [] });
    // Another table starts from everyone.
    act(() => useSessionStore.setState({ session: { ...session(), campaignId: 'c2' } }));
    expect(useStoryAudience.getState()).toMatchObject({ mode: 'all', chosen: [] });
  });

  it('a handout that is too long says so and keeps its text', () => {
    const sent = capture();
    render(<StoryBody />);
    fireEvent.click(screen.getByTestId('handout-add'));
    fireEvent.change(screen.getByLabelText('Handout caption'), { target: { value: 'c'.repeat(81) } });
    fireEvent.change(screen.getByLabelText('Handout text'), { target: { value: 't'.repeat(2001) } });
    expect(screen.getByTestId('handout-problem').textContent).toBe('A caption is at most 80 characters. This one has 81.');
    fireEvent.change(screen.getByLabelText('Handout caption'), { target: { value: 'Letter' } });
    expect(screen.getByTestId('handout-problem').textContent).toBe('The text is at most 2000 characters. This one has 2001.');
    fireEvent.submit(screen.getByTestId('handout-form'));
    expect(sent).toEqual([]);
    expect((screen.getByLabelText('Handout text') as HTMLTextAreaElement).value).toHaveLength(2001);
  });

  it('says a campaign is full of handouts, and that a title is too long', () => {
    const sent = capture();
    const handouts = Array.from({ length: 200 }, (_, i) => ({ id: `h${i}`, caption: 'Letter', text: 'x', gmOnly: true }));
    useSessionStore.setState({ session: session({ ...story, handouts }) });
    const { unmount } = render(<StoryBody />);
    expect((screen.getByTestId('handout-add') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('handouts-full').textContent).toBe('A campaign holds at most 200 handouts. Delete one first.');
    unmount();
    render(<StoryBody />);
    fireEvent.change(screen.getByTestId('story-title'), { target: { value: 'x'.repeat(121) } });
    expect((screen.getByTestId('story-title-show') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('story-body').textContent).toContain('A title is at most 120 characters. This one has 121.');
    expect(sent).toEqual([]);
  });

  it('takes the same picture again after a failed upload', async () => {
    vi.mocked(uploadArt).mockClear().mockRejectedValueOnce(new Error('Upload failed.'));
    render(<StoryBody />);
    fireEvent.click(screen.getByTestId('handout-add'));
    const input = screen.getByTestId('handout-image-input') as HTMLInputElement;
    const cleared = vi.spyOn(input, 'value', 'set');
    const files = [new File(['x'], 'map.png', { type: 'image/png' })];
    fireEvent.change(input, { target: { files } });
    expect(cleared).toHaveBeenLastCalledWith('');
    await screen.findByText('Add image');
    fireEvent.change(input, { target: { files } });
    await screen.findByText('Replace image');
    expect(uploadArt).toHaveBeenCalledTimes(2);
  });

  it('read-aloud says it is loading, and that it failed with a way to try again', () => {
    prepNow.extra = { loading: true };
    const { unmount } = render(<StoryBody />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByTestId('story-share')).toBeNull();
    unmount();
    const retry = vi.fn();
    prepNow.extra = { retry, failed: '500' };
    render(<StoryBody />);
    expect(screen.getByText("Could not load this scene's read-aloud text.")).toBeTruthy();
    fireEvent.click(screen.getByTestId('story-prep-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('adds a handout that is only an image', async () => {
    const sent = capture();
    render(<StoryBody />);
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
    render(<StoryBody />);
    expect(screen.getByTestId('story-showing-count').textContent).toBe('Showing · still up for 1 of 2');
    // The shown card carries its own Hide, in Show's place.
    expect(screen.queryByTestId('handout-show')).toBeNull();
    const sent = capture();
    fireEvent.click(screen.getByTestId('handout-hide'));
    expect(sent[0]).toMatchObject({ module: 'story', action: 'hide' });
    expect(storyContext()).toBe('Showing 1 handout');
    expect(screen.getByTestId('story-title-count').textContent).toBe('Still up for 2 of 2');
  });

  it('shows an image handout as a thumbnail and deletes a handout after a confirm', () => {
    const sent = capture();
    useSessionStore.setState({ session: session({ ...story, handouts: [{ id: 'h1', caption: 'Map', assetId: 'a1' }] as never }) });
    render(<StoryBody />);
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

describe('a handout from Handouts, or any other, on screen', () => {
  const card = { id: 'h1', caption: 'The mill', assetId: 'front', back: { assetId: 'back' }, card: '1' };
  const put = (handout: object, more: object = {}, you = pia) =>
    useSessionStore.setState({ you, session: session({ ...story, handouts: [handout], ...more } as never) });
  const shown = (mode = 'card', shownAt = 7) => ({ shown: { handoutId: 'h1', audience: 'all', mode, shownAt, dismissed: [] } });
  const picture = (within: string): string | null | undefined => screen.getByTestId(within).querySelector('img')?.getAttribute('src');

  it('beside the map is the picture alone with its name, turns over, and can be hidden', () => {
    capture();
    put(card, shown());
    render(<StoryOverlay />);
    const root = screen.getByTestId('story-handout');
    expect(root.dataset.mode).toBe('card');
    expect(root.contains(screen.getByRole('img', { name: 'The mill' }))).toBe(true);
    expect(root.textContent).toContain('The mill');
    expect(picture('story-handout')).toBe('blob:front');
    fireEvent.click(screen.getByTestId('handout-turn-over'));
    expect(picture('story-handout')).toBe('blob:back');
    fireEvent.click(screen.getByTestId('story-hide-for-me'));
    expect(screen.queryByTestId('story-handout')).toBeNull();
  });

  it('draws picture and words together, and words alone where the picture would be', () => {
    put({ id: 'h1', caption: 'Letter', assetId: 'front', text: 'Meet at dusk.', from: 'M. Quill' }, shown());
    render(<StoryOverlay />);
    const root = screen.getByTestId('story-handout');
    expect(picture('story-handout')).toBe('blob:front');
    expect(root.textContent).toContain('Meet at dusk.');
    expect(root.textContent).toContain('M. Quill');
    expect(screen.queryByTestId('handout-turn-over')).toBeNull();
    act(() => put(story.handouts[0]!, shown()));
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('Meet at dusk.');
    expect(root.textContent).toContain('Letter');
  });

  it('opens in the reader from its picture or Read closer, which closes on Esc and on Close, and takes the key', () => {
    put(card, shown());
    render(<StoryOverlay />);
    const under = vi.fn();
    window.addEventListener('keydown', under);
    fireEvent.click(screen.getByTestId('handout-read-closer'));
    expect(picture('handout-reader')).toBe('blob:front');
    expect(document.activeElement).toBe(screen.getByTestId('handout-reader-close'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('handout-reader')).toBeNull();
    expect(under).not.toHaveBeenCalled();
    window.removeEventListener('keydown', under);
    fireEvent.click(screen.getByRole('img', { name: 'The mill' }));
    fireEvent.click(screen.getByTestId('handout-reader-close'));
    expect(screen.queryByTestId('handout-reader')).toBeNull();
    expect(screen.getByTestId('story-handout')).toBeTruthy();
  });

  it('closes the reader on a press outside the handout, not on one inside it', () => {
    put(card, shown());
    render(<StoryOverlay />);
    fireEvent.click(screen.getByTestId('handout-read-closer'));
    const zoom = screen.getByTestId('handout-reader-picture');
    fireEvent.click(zoom);
    expect(zoom.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(zoom.parentElement!.parentElement!);
    expect(screen.queryByTestId('handout-reader')).toBeNull();
  });

  it('closes the reader when its showing is replaced, and when its handout goes', () => {
    put(card, shown());
    render(<StoryOverlay />);
    fireEvent.click(screen.getByTestId('handout-read-closer'));
    act(() => put(card, shown('card', 8)));
    expect(screen.getByTestId('story-handout')).toBeTruthy();
    expect(screen.queryByTestId('handout-reader')).toBeNull();
    fireEvent.click(screen.getByTestId('handout-read-closer'));
    act(() => useSessionStore.setState({ session: session({ ...story, handouts: [], ...shown('card', 8) } as never) }));
    expect(screen.queryByTestId('handout-reader')).toBeNull();
  });

  it('opens from the Journal, a picture or words', () => {
    put(card);
    render(<JournalSheet />);
    fireEvent.click(screen.getByTestId('journal-handout-image'));
    expect(picture('handout-reader')).toBe('blob:front');
    fireEvent.click(screen.getByTestId('handout-reader-close'));
    act(() => put(story.handouts[0]!));
    fireEvent.click(screen.getByTestId('journal-handout').querySelector('button')!);
    expect(screen.getByTestId('handout-reader').textContent).toContain('Meet at dusk.');
  });

  it('in a replay offers a back players could see, never a GM-only one', () => {
    setReplaying(true);
    try {
      put(card, shown(), dm);
      render(<StoryOverlay />);
      expect(screen.getByTestId('handout-turn-over')).toBeTruthy();
      act(() => put({ ...card, back: { assetId: 'back', gmOnly: true } }, shown(), dm));
      expect(screen.queryByTestId('handout-turn-over')).toBeNull();
      fireEvent.click(screen.getByTestId('handout-read-closer'));
      expect(screen.queryByTestId('handout-turn-over')).toBeNull();
    } finally {
      setReplaying(false);
    }
  });

  it('turns a tile over in place, says who sees each side, and still shows the handout itself', () => {
    const sent = capture();
    put({ ...card, back: { assetId: 'back', gmOnly: true } }, {}, dm);
    render(<StoryBody />);
    expect(screen.getByTestId('handout-side').textContent).toBe('Front, for players');
    fireEvent.click(screen.getByTestId('handout-turn'));
    expect(screen.getByTestId('handout-thumb').getAttribute('src')).toBe('blob:back');
    expect(screen.getByTestId('handout-side').textContent?.trim()).toBe('GM only');
    fireEvent.click(screen.getByTestId('handout-show'));
    expect(sent[0]).toMatchObject({ action: 'show', payload: { handoutId: 'h1' } });
    act(() => put(card, {}, dm));
    expect(screen.getByTestId('handout-side').textContent).toBe('Back, for players');
  });

  it('gives a GM-only tile Open and Delete, and no way to show it', () => {
    put({ ...card, back: undefined, gmOnly: true }, {}, dm);
    render(<StoryBody />);
    expect(screen.queryByTestId('handout-show')).toBeNull();
    expect(screen.queryByTestId('handout-full')).toBeNull();
    expect(screen.getByTestId('handout-delete')).toBeTruthy();
    expect(screen.getByTestId('handout-side').textContent?.trim()).toBe('GM only');
    fireEvent.click(screen.getByTestId('handout-open'));
    expect(picture('handout-reader')).toBe('blob:front');
  });

  it('opens Handouts in a tab opened by the press, on the card from its pencil, and closes the tab on a failure', async () => {
    put(card, {}, dm);
    useSessionStore.setState({ token: 't' });
    const tab = { opener: 'x', location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as never);
    const ask = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ code: 'c', handoutsUrl: 'https://handouts.example/#link=c&card=1' }));
    render(<StoryBody />);
    fireEvent.click(screen.getByTestId('handout-edit'));
    expect(open).toHaveBeenCalledWith('', '_blank');
    await vi.waitFor(() => expect(tab.location.href).toBe('https://handouts.example/#link=c&card=1'));
    expect(tab.opener).toBeNull();
    expect(JSON.parse(ask.mock.calls[0]![1]!.body as string)).toEqual({ to: 'handouts', card: '1' });
    ask.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }));
    fireEvent.click(screen.getByTestId('handout-make'));
    await vi.waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(JSON.parse(ask.mock.calls[1]![1]!.body as string)).toEqual({ to: 'handouts' });
    vi.restoreAllMocks();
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
