// A thumbnail asks for its art only once its tile nears the screen: a library or picker of a
// hundred tiles no longer queues a download and decode for every one as it opens.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

const load = vi.fn((_id: string) => new Promise(() => {}));
vi.mock('@/assets/textureLoader', () => ({
  resolveTexture: () => ({ width: 1 }),
  load: (id: string) => load(id),
}));

import { PackThumbnailCanvas } from './PackThumbnailCanvas';

/** An IntersectionObserver the test drives: `show` reports an observed element on screen. */
const observers: { cb: IntersectionObserverCallback; el?: Element; on: boolean }[] = [];
class FakeObserver {
  private rec: (typeof observers)[number];
  constructor(cb: IntersectionObserverCallback) {
    this.rec = { cb, on: true };
    observers.push(this.rec);
  }
  observe(el: Element) {
    this.rec.el = el;
  }
  disconnect() {
    this.rec.on = false;
  }
}
const show = (i: number) => {
  const o = observers[i];
  if (o.on) o.cb([{ isIntersecting: true, target: o.el! } as IntersectionObserverEntry], {} as IntersectionObserver);
};

afterEach(() => {
  vi.unstubAllGlobals();
  observers.length = 0;
  load.mockClear();
});

describe('PackThumbnailCanvas', () => {
  it('asks for art not decoded yet only when its tile comes on screen, and once', () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    render(
      <>
        <PackThumbnailCanvas textureId="p:a" />
        <PackThumbnailCanvas textureId="p:b" />
      </>,
    );
    expect(load).not.toHaveBeenCalled();
    act(() => show(1));
    expect(load.mock.calls.map((c) => c[0])).toEqual(['p:b']);
    act(() => show(1));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('asks at once where nothing can tell it the tile is on screen', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<PackThumbnailCanvas textureId="p:a" />);
    expect(load.mock.calls.map((c) => c[0])).toEqual(['p:a']);
  });
});
