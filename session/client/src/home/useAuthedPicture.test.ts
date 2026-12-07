import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useAuthedPicture } from './useAuthedPicture';

let made = 0;
const created = vi.fn(() => `blob:picture-${++made}`);
const revoked = vi.fn();

beforeEach(() => {
  made = 0;
  created.mockClear();
  revoked.mockClear();
  // jsdom has neither; this file's own environment, so nothing else sees them.
  URL.createObjectURL = created;
  URL.revokeObjectURL = revoked;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answer = (ok: boolean) => vi.fn(async () => ({ ok, blob: async () => new Blob(['x']) }) as unknown as Response);

describe('useAuthedPicture', () => {
  it('fetches with the token in the header and releases the URL when the row goes', async () => {
    const fetchMock = answer(true);
    vi.stubGlobal('fetch', fetchMock);
    const { result, unmount } = renderHook(() => useAuthedPicture('http://x/api/maps/m1/thumbnail', 'dm-token'));
    await waitFor(() => expect(result.current).toBe('blob:picture-1'));
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('http://x/api/maps/m1/thumbnail');
    expect(init.headers).toEqual({ Authorization: 'Bearer dm-token' });
    unmount();
    expect(revoked).toHaveBeenCalledWith('blob:picture-1');
  });

  it('releases the old picture when the source changes', async () => {
    vi.stubGlobal('fetch', answer(true));
    const { result, rerender } = renderHook(({ src }) => useAuthedPicture(src, 'seat-token'), { initialProps: { src: 'http://x/a' } });
    await waitFor(() => expect(result.current).toBe('blob:picture-1'));
    rerender({ src: 'http://x/b' });
    expect(result.current).toBeNull();
    expect(revoked).toHaveBeenCalledWith('blob:picture-1');
    await waitFor(() => expect(result.current).toBe('blob:picture-2'));
  });

  it('is null on a refused picture, and asks nothing without a source or a token', async () => {
    const fetchMock = answer(false);
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useAuthedPicture('http://x/a', 't'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(result.current).toBeNull();
    renderHook(() => useAuthedPicture(null, 't'));
    renderHook(() => useAuthedPicture('http://x/a', null));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(created).not.toHaveBeenCalled();
  });
});
