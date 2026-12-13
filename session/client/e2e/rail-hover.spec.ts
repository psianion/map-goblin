// @play — hovering a party-rail portrait must not flicker the map. The pill slid in from past
// the window's right edge, the page grew a pixel wider, a scrollbar came and went, and the map's
// canvas was resized (cleared) twice per hover. Written, not run, in the builder step.
import type { Page } from '@playwright/test';
import { expect, startTable, test } from './fixtures';

interface Sample {
  scrollWidth: number;
  clientWidth: number;
  clientHeight: number;
  canvasWidth: number;
  canvasHeight: number;
}

/** The page's size and the map canvas's size on every animation frame for `ms`. */
async function sampleFrames(page: Page, ms: number): Promise<Sample[]> {
  return page.evaluate(
    (span) =>
      new Promise<Sample[]>((resolve) => {
        const out: Sample[] = [];
        const start = performance.now();
        const tick = () => {
          const root = document.documentElement;
          const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="game-canvas"] canvas');
          out.push({
            scrollWidth: root.scrollWidth,
            clientWidth: root.clientWidth,
            clientHeight: root.clientHeight,
            canvasWidth: canvas?.width ?? -1,
            canvasHeight: canvas?.height ?? -1,
          });
          if (performance.now() - start < span) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

test.describe('@play party rail hover', () => {
  test('hovering each portrait leaves the page and the map canvas the same size', async ({ hostSession, joinAsPlayer }) => {
    const player = await joinAsPlayer('Bram');
    await startTable(hostSession.page, player, 'Bram');
    await expect(player.locator('[data-testid="game-canvas"] canvas')).toBeVisible({ timeout: 30_000 });
    const seats = player.getByTestId('rail-seat');
    await expect(seats.first()).toBeVisible();

    // Off the rail first, so every hover below starts from the pill being closed.
    await player.mouse.move(400, 300);
    const [settled] = await sampleFrames(player, 0);
    const count = await seats.count();
    for (let i = 0; i < count; i++) {
      await player.mouse.move(400, 300);
      const sampling = sampleFrames(player, 400);
      await seats.nth(i).hover();
      const frames = await sampling;
      for (const f of frames) {
        expect(f.scrollWidth).toBeLessThanOrEqual(f.clientWidth);
        expect(f).toEqual(settled);
      }
    }
  });
});
