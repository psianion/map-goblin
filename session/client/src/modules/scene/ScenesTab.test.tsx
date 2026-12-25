import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { UNREACHABLE } from '../../session/auth';
import { useToasts } from '../../session/toasts';
import { prepareScene, usePreparedScenes } from './prepared';
import { ScenesBody, ScenesStrip } from './ScenesTab';
import { sceneError, useSceneLibrary } from './store';

const { prefetch } = vi.hoisted(() => ({ prefetch: vi.fn(async () => {}) }));
vi.mock('../../session/loadSceneMap', () => ({ prefetchSceneMap: prefetch }));

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };

function session(): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [],
    players: [dm],
    modules: {},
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

const remove = vi.fn(async () => {});
const rename = vi.fn(async () => {});
const republish = vi.fn(async () => {});

beforeEach(() => {
  cleanup();
  remove.mockClear();
  rename.mockClear();
  republish.mockClear();
  useToasts.setState({ toast: null });
  usePreparedScenes.setState({ ready: { b: 'm2' }, pending: {} });
  useSessionStore.setState({ you: dm, session: session(), token: null });
  useSceneLibrary.setState({
    scenes: [
      { id: 'a', name: 'Web Gallery', sortIndex: 0, visibleToPlayers: true, mapId: 'm1', updatedAt: 0 },
      { id: 'b', name: 'Crypt', sortIndex: 1, visibleToPlayers: true, mapId: 'm2', updatedAt: 0 },
    ],
    error: null,
    busy: false,
    uploading: null,
    refresh: async () => {},
    remove,
    rename,
    republish,
  });
});

describe('Scenes tab', () => {
  it('shows Live and Ready and switches now', () => {
    const sent = capture();
    render(<ScenesStrip />);
    const cards = screen.getAllByTestId('scene-card');
    expect(within(cards[0]!).getByTestId('scene-live')).toBeTruthy();
    expect(within(cards[1]!).getByTestId('scene-ready')).toBeTruthy();
    fireEvent.click(within(cards[1]!).getByTestId('scene-switch'));
    expect(sent[0]).toMatchObject({ module: 'scenes', action: 'activate', payload: { sceneId: 'b' } });
  });

  it('renames a picked scene and deletes it behind the confirm', () => {
    render(
      <>
        <ScenesBody />
        <ScenesStrip />
      </>,
    );
    fireEvent.click(screen.getByText('Crypt'));
    fireEvent.change(screen.getByTestId('scene-rename'), { target: { value: 'Old crypt' } });
    fireEvent.click(screen.getByText('Rename'));
    expect(rename).toHaveBeenCalledWith('b', 'Old crypt');
    fireEvent.click(screen.getByTestId('scene-delete'));
    expect(screen.getByTestId('scene-delete-confirm').textContent).toContain('Fog, tokens and notes go too.');
    fireEvent.click(screen.getByTestId('scene-delete-yes'));
    expect(remove).toHaveBeenCalledWith('b');
  });

  const both = () =>
    render(
      <>
        <ScenesBody />
        <ScenesStrip />
      </>,
    );
  const pick = (name: string) => fireEvent.click(within(screen.getByTestId('scenes-strip')).getByText(name));
  const off = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;

  it('drops the typed name and the delete question when another scene is picked, and the last error', () => {
    useSceneLibrary.setState({ scenes: [...useSceneLibrary.getState().scenes, { id: 'c', name: 'Mill', sortIndex: 2, visibleToPlayers: true, mapId: 'm3', updatedAt: 0 }], error: 'Old news.' });
    both();
    pick('Crypt');
    expect(screen.queryByText('Old news.')).toBeNull();
    fireEvent.change(screen.getByTestId('scene-rename'), { target: { value: 'Old crypt' } });
    fireEvent.click(screen.getByTestId('scene-delete'));
    pick('Mill');
    expect(screen.queryByTestId('scene-delete-confirm')).toBeNull();
    expect((screen.getByTestId('scene-rename') as HTMLInputElement).value).toBe('');
  });

  it('will not delete or hide the live scene, says why, and marks its card Live alone', () => {
    useSceneLibrary.setState({ scenes: [{ id: 'a', name: 'Web Gallery', sortIndex: 0, visibleToPlayers: false, mapId: 'm1', updatedAt: 0 }] });
    both();
    pick('Web Gallery');
    expect(off('scene-delete')).toBe(true);
    expect(screen.getByText('This scene is live. Switch to another scene first.')).toBeTruthy();
    const sees = screen.getByRole('switch', { name: 'Players can see it' });
    expect(sees.getAttribute('aria-checked')).toBe('true');
    expect(sees.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('The live scene is always shown to players.')).toBeTruthy();
    expect(screen.queryByText('Hidden')).toBeNull();
  });

  it('asks in place before replacing a map, and says when the players will see it at once', () => {
    const file = new File(['{}'], 'crypt-2.ggvtt');
    both();
    pick('Crypt');
    fireEvent.change(screen.getByTestId('scene-replace-input'), { target: { files: [file] } });
    const ask = screen.getByTestId('scene-replace-confirm');
    expect(ask.textContent).toContain("Replace Crypt's map with crypt-2.ggvtt?");
    expect(ask.textContent).not.toContain('Players see the new map at once.');
    expect(republish).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByText('Cancel'));
    expect(screen.getByTestId('scene-picked')).toBeTruthy();
    fireEvent.change(screen.getByTestId('scene-replace-input'), { target: { files: [file] } });
    fireEvent.click(screen.getByTestId('scene-replace-yes'));
    expect(republish).toHaveBeenCalledWith('b', file);
    pick('Web Gallery');
    fireEvent.change(screen.getByTestId('scene-replace-input'), { target: { files: [file] } });
    expect(screen.getByTestId('scene-replace-confirm').textContent).toContain('Players see the new map at once.');
  });

  it('holds Import and Replace back while one is under way', () => {
    useSceneLibrary.setState({ busy: true, uploading: 'import' });
    both();
    pick('Crypt');
    expect(screen.getByTestId('scene-import').textContent).toBe('Importing…');
    expect(off('scene-import')).toBe(true);
    expect(off('scene-replace')).toBe(true);
  });
});

describe('what a failed scene action says', () => {
  it('is a sentence, never the exception', () => {
    expect(sceneError('rename', new Error('no such scene'))).toBe('The scene could not be renamed. Try again in a moment.');
    expect(sceneError('import', new TypeError('incorrect header check'))).toBe(
      'That map could not be imported. Check that the file is a map saved from the editor, then try again.',
    );
    expect(sceneError('replace', new Error('That map file is too large — the server caps uploads at 20MB.'))).toBe('The map could not be replaced. The file is over the 20 MB limit.');
    expect(sceneError('remove', new Error(UNREACHABLE))).toBe('The scene could not be deleted. The table did not answer. Check your connection and try again.');
  });

  it('toasts a Prepare that failed, and lets it be pressed again', async () => {
    useSessionStore.setState({ token: 'tok', session: { ...session(), scenes: [{ id: 'b', name: 'Crypt', mapId: 'm2' }] } });
    prefetch.mockRejectedValueOnce(new Error('Map fetch failed: 500'));
    await prepareScene('b', 'm9');
    expect(useToasts.getState().toast?.message).toBe('Could not get Crypt ready. Try again in a moment.');
    expect(usePreparedScenes.getState().pending).toEqual({});
    expect(usePreparedScenes.getState().ready.b).not.toBe('m9');
  });
});
