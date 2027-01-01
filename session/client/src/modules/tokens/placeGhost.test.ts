import { act } from '@testing-library/react';
import { Container, Graphics } from 'pixi.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { COPY_RINGS, type Token } from '@dnd/mechanics/tokens';
import { useActiveTool } from '../../session/tools';
import { TOKEN_DEF_DRAG, useTokenInteraction } from './drag';
import { def, seat, sent, token, tokensState } from './playTestSeat';
import { drawnTokens, mountTokenLayer } from './TokenRenderer';

// jsdom has no 2D canvas: the labels are plain containers.
vi.mock('pixi.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pixi.js')>();
  class StandInText extends actual.Container {
    anchor = { set: () => {} };
  }
  return { ...actual, Text: StandInText };
});

const library = [
  def({ id: 'gob', name: 'Goblin' }),
  def({ id: 'ogre', name: 'Ogre', size: 'large', ring: '#aa0000' }),
  def({ id: 'bram', name: 'Bram', kind: 'pc', disposition: 'friendly' }),
];

describe('the preview of a token being placed', () => {
  let unmount = () => {};
  let canvas: HTMLCanvasElement;
  let layer: Container;
  let spy: ReturnType<typeof seat>;
  const onScene = (...tokens: Token[]) => act(() => void (spy = seat({ tokens: tokensState(tokens, library) })));

  beforeEach(() => {
    onScene();
    canvas = document.createElement('canvas');
    const overlay = new Container();
    // One screen pixel is one cell.
    const engine = {
      canvas: () => canvas,
      screenToWorld: (x: number, y: number) => ({ x, y }),
      ticker: () => ({ add: () => {}, remove: () => {} }),
    } as unknown as RenderEngine;
    unmount = mountTokenLayer(engine, { worldContainer: new Container(), layerContainer: new Container(), overlayContainer: overlay } as never);
    layer = overlay.getChildByLabel('tokenLayer') as Container;
  });
  afterEach(() => {
    unmount();
    useTokenInteraction.setState({ placingDefId: null, draggedDefId: null, placeFlipped: false, hoveredId: null });
    useActiveTool.getState().setActiveTool(null);
  });

  const ghost = () => layer.getChildByLabel('ghost');
  const at = () => [ghost()!.x, ghost()!.y];
  const hidden = () => ghost()!.getChildByLabel('hidden-badge') !== null;
  const arm = (id: string | null, hide = false) => useTokenInteraction.getState().setPlacing(id, hide);
  const pointer = (type: string, x = 0, y = 0, init: PointerEventInit = {}) =>
    canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerType: 'mouse', ...init }));
  const drag = (type: string, x = 0, y = 0, altKey = false) =>
    canvas.dispatchEvent(
      Object.assign(new MouseEvent(type, { clientX: x, clientY: y, altKey, cancelable: true }), {
        dataTransfer: { types: [TOKEN_DEF_DRAG], dropEffect: 'none', getData: () => useTokenInteraction.getState().draggedDefId ?? '' },
      }),
    );
  /** Whether the preview draws a ring of this colour. */
  const ringed = (hex: string) =>
    ghost()!.children.some(
      (c) => c instanceof Graphics && c.context.instructions.some((i) => i.action === 'stroke' && i.data.style.color === parseInt(hex.slice(1), 16)),
    );

  it('follows the pointer on the square the token will land on, and builds nothing as it moves', () => {
    pointer('pointermove', 3.2, 4.9);
    expect(ghost()).toBeNull();
    arm('gob');
    expect(ghost()).toBeNull();
    pointer('pointermove', 3.2, 4.9);
    const built = ghost();
    expect(at()).toEqual([3.5, 4.5]);
    pointer('pointermove', 7.9, 1.1);
    expect(at()).toEqual([7.5, 1.5]);
    expect(ghost()).toBe(built);
    // A large token sits on a crossing.
    arm('ogre');
    pointer('pointermove', 3.2, 4.9);
    expect(at()).toEqual([3, 5]);
    expect(ringed('#aa0000')).toBe(true);
  });

  it('wears the ring the next copy gets, counted over the whole scene, and takes the next one as a copy lands', () => {
    arm('gob');
    pointer('pointermove', 1, 1);
    expect(COPY_RINGS.some(ringed)).toBe(false);
    onScene(token({ id: 'a', name: 'Goblin', levelId: 'cellar' }));
    expect(ringed(COPY_RINGS[0])).toBe(true);
    onScene(token({ id: 'a', name: 'Goblin' }), token({ id: 'b', name: 'Goblin 2' }));
    expect(ringed(COPY_RINGS[1])).toBe(true);
  });

  it('carries the name the copy will take, so a face with no art reads as the placed token will', () => {
    onScene(token({ id: 'a', name: 'Goblin' }), token({ id: 'b', name: 'Goblin 2' }));
    arm('gob');
    pointer('pointermove', 1, 1);
    expect(ghost()!.children.some((c) => (c as { text?: string }).text === 'G3')).toBe(true);
  });

  it('carries the hidden badge for a monster and not for a character; Alt, held or on the arming click, turns that round', () => {
    arm('gob');
    pointer('pointermove', 1, 1);
    expect(hidden()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' }));
    expect(hidden()).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
    expect(hidden()).toBe(true);
    arm('gob', true);
    pointer('pointermove', 1, 1);
    expect(hidden()).toBe(false);
    arm('bram');
    pointer('pointermove', 1, 1);
    expect(hidden()).toBe(false);
    pointer('pointermove', 1, 1, { altKey: true });
    expect(hidden()).toBe(true);
  });

  it('places a monster hidden on a plain click and shown with Alt; a character the other way round', () => {
    arm('gob');
    pointer('pointerdown', 2.2, 2.2);
    pointer('pointerdown', 4.2, 2.2, { altKey: true });
    arm('bram');
    pointer('pointerdown', 6.2, 2.2);
    expect(sent(spy)).toEqual([
      ['tokens', 'place', { defId: 'gob', x: 2.2, y: 2.2, hidden: true }],
      ['tokens', 'place', { defId: 'gob', x: 4.2, y: 2.2 }],
      ['tokens', 'place', { defId: 'bram', x: 6.2, y: 2.2 }],
    ]);
  });

  it('goes when put down, when a tool is armed, and when the pointer leaves the map; a touch has none', () => {
    const show = () => {
      pointer('pointermove', 1, 1);
      expect(ghost()).not.toBeNull();
    };
    arm('gob');
    show();
    pointer('pointerleave');
    expect(ghost()).toBeNull();
    show();
    useActiveTool.getState().setActiveTool('measure');
    expect(ghost()).toBeNull();
    pointer('pointermove', 2, 2);
    expect(ghost()).toBeNull();
    useActiveTool.getState().setActiveTool(null);
    show();
    pointer('pointermove', 2, 2, { pointerType: 'touch' });
    expect(ghost()).toBeNull();
    show();
    arm(null);
    expect(ghost()).toBeNull();
  });

  it('follows a dragged tile and goes as it drops or leaves; a character already on the map has none', () => {
    useTokenInteraction.setState({ draggedDefId: 'gob' });
    drag('dragover', 3.2, 4.9);
    expect(at()).toEqual([3.5, 4.5]);
    expect(hidden()).toBe(true);
    drag('dragover', 3.2, 4.9, true);
    expect(hidden()).toBe(false);
    drag('dragleave');
    expect(ghost()).toBeNull();
    drag('dragover', 5.2, 4.9);
    drag('drop', 5.2, 4.9);
    expect(ghost()).toBeNull();
    expect(sent(spy)).toEqual([['tokens', 'place', { defId: 'gob', x: 5.2, y: 4.9, hidden: true }]]);

    useTokenInteraction.setState({ draggedDefId: 'bram' });
    drag('dragover', 1, 1);
    expect(ghost()).not.toBeNull();
    drag('dragleave');
    onScene(token({ id: 'b', name: 'Bram', defId: 'bram', kind: 'pc' }));
    drag('dragover', 1, 1);
    expect(ghost()).toBeNull();
  });

  it('is never a token: not listed, and not hovered', () => {
    arm('gob');
    pointer('pointermove', 1, 1);
    pointer('pointermove', 1.2, 1.2);
    expect(ghost()).not.toBeNull();
    expect(drawnTokens()).toEqual([]);
    expect(useTokenInteraction.getState().hoveredId).toBeNull();
  });
});
