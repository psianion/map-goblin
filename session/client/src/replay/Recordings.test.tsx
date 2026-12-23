// The host page's recordings: one line per evening, newest first, each linking to its sitting.
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { navigate } from '../router';
import { Recordings } from './Recordings';

const MIN = 60_000;
const sitting = (n: number, firstAt: number, playedMs: number) => ({ n, firstSeq: n * 10, lastSeq: n * 10 + 9, firstAt, lastAt: firstAt + playedMs, playedMs });
const record = (sessionId: string, active: boolean, sittings?: unknown[]) => ({ sessionId, createdAt: 0, active, rows: 5, firstAt: 1_000, lastAt: 1_000 + 5 * MIN, playedMs: 4 * MIN, sittings });

const show = async (list: unknown[]) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(list))));
  render(<Recordings campaignId="c1" token="t" />);
  return (await screen.findAllByTestId('host-recording')) as HTMLAnchorElement[];
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('lists the sittings of every record, newest first, and marks the last one of an open table live', async () => {
  const lines = await show([
    record('old', false, [sitting(1, 50 * MIN, 48 * MIN)]),
    record('now', true, [sitting(1, 10 * MIN, 30 * MIN), sitting(2, 900 * MIN, 72 * MIN)]),
    record('quiet', false, []),
  ]);
  expect(lines.map((l) => l.getAttribute('href'))).toEqual(['/replay/now?sitting=2', '/replay/old?sitting=1', '/replay/now?sitting=1']);
  expect(lines[0]!.textContent).toContain('1 h 12 min');
  expect(lines.map((l) => l.textContent!.includes('live'))).toEqual([true, false, false]);
  fireEvent.click(lines[0]!);
  expect(window.location.pathname + window.location.search).toBe('/replay/now?sitting=2');
});

it('shows a record from an older server as one line', async () => {
  const lines = await show([record('s1', true)]);
  expect(lines.map((l) => l.getAttribute('href'))).toEqual(['/replay/s1']);
  expect(lines[0]!.textContent).toContain('4 min');
});

it('leaves the sitting behind on the way to another page, and keeps the rest of the address', () => {
  window.history.replaceState(null, '', '/replay/now?e2e=1&sitting=2');
  navigate('/host');
  expect(window.location.search).toBe('?e2e=1');
  navigate('/table');
  expect(window.location.search).toBe('?e2e=1');
});
