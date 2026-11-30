import { PROTOCOL_VERSION } from '@dnd/core/src/shared/protocol';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHEET_CHARACTER } from '../modules/rolls/beyond20.fixtures';
import { parseSheetCharacter } from '../modules/rolls/sheetCharacter';
import { useDetectedSheet } from '../session/detectedSheet';
import { useSessionStore } from '../session/store';
import { SheetLinkPrompt } from './SheetLinkPrompt';

const ME: PlayerInfo = { identityId: 'me', name: 'Willow', role: 'player', connected: true };
const SHEET = { name: 'Thalia Brightwood', url: 'https://www.dndbeyond.com/characters/1' };
const SHEET_B = { name: 'Grum the Unwise', url: 'https://www.dndbeyond.com/characters/2' };

function session(modules: SessionState['modules']): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'sc-1',
    scenes: [],
    players: [ME],
    modules,
  };
}

/** A claimed token with no sheet yet — the only shape the prompt shows for. */
const unbound = (): SessionState['modules'] => ({
  tokens: {
    library: {},
    byScene: { 'sc-1': { a: { id: 'a', name: 'Karlach', x: 1, y: 1, ownerId: 'me' } } },
  },
});

beforeEach(() => {
  useDetectedSheet.setState({ sheet: null, dismissed: new Set(), character: null });
  useSessionStore.setState({ session: null, you: ME, sendCommand: vi.fn() });
});
afterEach(() => cleanup());

describe('SheetLinkPrompt', () => {
  it('renders nothing with no sheet stashed', () => {
    useSessionStore.setState({ session: session(unbound()) });
    render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  it('renders nothing when the claimed token already has a sheet (first-sheet-sticks)', () => {
    useDetectedSheet.getState().stash(SHEET);
    useSessionStore.setState({
      session: session({
        tokens: {
          library: {},
          byScene: { 'sc-1': { a: { id: 'a', name: 'Karlach', x: 1, y: 1, ownerId: 'me', sheet: SHEET } } },
        },
      }),
    });
    render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  it('renders nothing once dismissed for that sheet', () => {
    useDetectedSheet.getState().stash(SHEET);
    useDetectedSheet.getState().dismiss(SHEET.name);
    useSessionStore.setState({ session: session(unbound()) });
    render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  it('offers to link, names the target token, and sends tokens:update on confirm', () => {
    const sendCommand = vi.fn();
    useDetectedSheet.getState().stash(SHEET);
    useSessionStore.setState({ session: session(unbound()), sendCommand });
    render(<SheetLinkPrompt />);
    expect(screen.getByText('Link Thalia Brightwood to Karlach?')).toBeTruthy();

    fireEvent.click(screen.getByTestId('sheet-link-confirm'));
    expect(sendCommand).toHaveBeenCalledWith('tokens', 'update', { id: 'a', sheet: SHEET });
  });

  it('links a player character with the lobby’s own command, and everything the sheet last said', () => {
    const sendCommand = vi.fn();
    const heard = parseSheetCharacter(SHEET_CHARACTER)!;
    useDetectedSheet.setState({ sheet: { name: 'Nettle', id: '4711', url: 'https://www.dndbeyond.com/characters/4711' }, character: heard });
    useSessionStore.setState({
      session: session({
        tokens: { library: {}, byScene: { 'sc-1': { a: { id: 'a', name: 'Nettle', kind: 'pc', x: 1, y: 1, ownerId: 'me' } } } },
      }),
      sendCommand,
    });
    render(<SheetLinkPrompt />);
    fireEvent.click(screen.getByTestId('sheet-link-confirm'));
    expect(sendCommand.mock.calls.filter(([m]) => m === 'tokens')).toHaveLength(1);
    expect(sendCommand).toHaveBeenCalledWith(
      'tokens',
      'pc-link-sheet',
      expect.objectContaining({ sheet: heard.sheet, hp: { max: 22, current: 22 }, ac: 15, speed: 25 }),
    );
  });

  it('links a player character from a roll alone, with the sheet and nothing it did not say', () => {
    const sendCommand = vi.fn();
    useDetectedSheet.getState().stash({ name: 'Nettle', id: '4711' });
    useSessionStore.setState({
      session: session({
        tokens: { library: {}, byScene: { 'sc-1': { a: { id: 'a', name: 'Nettle', kind: 'pc', x: 1, y: 1, ownerId: 'me' } } } },
      }),
      sendCommand,
    });
    render(<SheetLinkPrompt />);
    fireEvent.click(screen.getByTestId('sheet-link-confirm'));
    expect(sendCommand).toHaveBeenCalledWith('tokens', 'pc-link-sheet', { sheet: { name: 'Nettle', id: '4711' } });
  });

  it('dismisses without sending anything on "Not now", and stays gone', () => {
    const sendCommand = vi.fn();
    useDetectedSheet.getState().stash(SHEET);
    useSessionStore.setState({ session: session(unbound()), sendCommand });
    render(<SheetLinkPrompt />);

    fireEvent.click(screen.getByTestId('sheet-link-dismiss'));
    expect(sendCommand).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  // ── A character that follows one sheet hears another ───────────────────────

  const followsA = (): SessionState['modules'] => ({
    tokens: {
      library: {},
      byScene: { 'sc-1': { a: { id: 'a', name: 'Moss', kind: 'pc', x: 1, y: 1, ownerId: 'me', sheet: { name: 'Thalia', id: 'A' } } } },
    },
  });

  it('offers to switch a character to another open sheet, and sends the link with replace on confirm', () => {
    const sendCommand = vi.fn();
    const heard = parseSheetCharacter({ ...SHEET_CHARACTER, name: 'Nettle', id: 'B' })!;
    useDetectedSheet.setState({ sheet: { name: 'Nettle', id: 'B' }, character: heard });
    useSessionStore.setState({ session: session(followsA()), sendCommand });
    render(<SheetLinkPrompt />);
    expect(screen.getByText("Switch Moss to Nettle's sheet?")).toBeTruthy();
    expect(screen.getByTestId('sheet-link-confirm').textContent).toBe('Switch');

    fireEvent.click(screen.getByTestId('sheet-link-confirm'));
    expect(sendCommand.mock.calls.filter(([m]) => m === 'tokens')).toHaveLength(1);
    expect(sendCommand).toHaveBeenCalledWith('tokens', 'pc-link-sheet', expect.objectContaining({ sheet: heard.sheet, replace: true }));
  });

  it('switches on a roll alone, with the sheet and nothing it did not say', () => {
    const sendCommand = vi.fn();
    useDetectedSheet.getState().stash({ name: 'Nettle', id: 'B' });
    useSessionStore.setState({ session: session(followsA()), sendCommand });
    render(<SheetLinkPrompt />);
    fireEvent.click(screen.getByTestId('sheet-link-confirm'));
    expect(sendCommand).toHaveBeenCalledWith('tokens', 'pc-link-sheet', { sheet: { name: 'Nettle', id: 'B' }, replace: true });
  });

  it('says nothing for the sheet the character already follows, or a sheet with no id to tell it by', () => {
    useSessionStore.setState({ session: session(followsA()) });
    useDetectedSheet.getState().stash({ name: 'Thalia', id: 'A' });
    const { rerender } = render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
    useDetectedSheet.getState().stash({ name: 'Nettle' });
    rerender(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  it('"Not now" puts the switch away for that sheet for the visit, and sends nothing', () => {
    const sendCommand = vi.fn();
    useDetectedSheet.getState().stash({ name: 'Nettle', id: 'B' });
    useSessionStore.setState({ session: session(followsA()), sendCommand });
    const { rerender } = render(<SheetLinkPrompt />);
    fireEvent.click(screen.getByTestId('sheet-link-dismiss'));
    expect(sendCommand).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
    // Hearing the same sheet again does not bring it back; another sheet does.
    useDetectedSheet.getState().stash({ name: 'Nettle', id: 'B' });
    rerender(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
    useDetectedSheet.getState().stash({ name: 'Grum', id: 'C' });
    rerender(<SheetLinkPrompt />);
    expect(screen.getByText("Switch Moss to Grum's sheet?")).toBeTruthy();
  });

  it('leaves a familiar with an older link alone', () => {
    useDetectedSheet.getState().stash({ name: 'Nettle', id: 'B' });
    useSessionStore.setState({
      session: session({ tokens: { library: {}, byScene: { 'sc-1': { a: { id: 'a', name: 'Karlach', x: 1, y: 1, ownerId: 'me', sheet: { name: 'Thalia', id: 'A' } } } } } }),
    });
    render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  // ── Two claimed tokens (PC + familiar) — the review-found loop ────────────

  const twoTokens = (aSheet?: typeof SHEET): SessionState['modules'] => ({
    tokens: {
      library: {},
      byScene: {
        'sc-1': {
          a: { id: 'a', name: 'Karlach', x: 1, y: 1, ownerId: 'me', ...(aSheet ? { sheet: aSheet } : {}) },
          b: { id: 'b', name: 'Familiar', x: 2, y: 2, ownerId: 'me' },
        },
      },
    },
  });

  it('does not re-offer the same sheet for a second claimed token once the first holds it', () => {
    useDetectedSheet.getState().stash(SHEET);
    useSessionStore.setState({ session: session(twoTokens(SHEET)) });
    render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();
  });

  it('unlinking the first token brings the prompt back for the same sheet', () => {
    useDetectedSheet.getState().stash(SHEET);
    // Karlach's binding was just cleared (MePanel's Unlink) — same detected sheet, no token
    // holds it any more.
    useSessionStore.setState({ session: session(twoTokens(undefined)) });
    render(<SheetLinkPrompt />);
    expect(screen.getByText('Link Thalia Brightwood to Karlach?')).toBeTruthy();
  });

  it('a different detected sheet still prompts for the second token', () => {
    useDetectedSheet.getState().stash(SHEET_B);
    useSessionStore.setState({ session: session(twoTokens(SHEET)) });
    render(<SheetLinkPrompt />);
    expect(screen.getByText('Link Grum the Unwise to Familiar?')).toBeTruthy();
  });

  // ── Per-key dismissal (review gap 5b) ──────────────────────────────────────

  it('dismissing one detected sheet does not hide the prompt for a different one', () => {
    useDetectedSheet.getState().stash(SHEET);
    useDetectedSheet.getState().dismiss('Thalia Brightwood');
    useSessionStore.setState({ session: session(unbound()) });
    const { rerender } = render(<SheetLinkPrompt />);
    expect(screen.queryByTestId('sheet-link-prompt')).toBeNull();

    useDetectedSheet.getState().stash(SHEET_B);
    rerender(<SheetLinkPrompt />);
    expect(screen.getByText('Link Grum the Unwise to Karlach?')).toBeTruthy();
  });
});
