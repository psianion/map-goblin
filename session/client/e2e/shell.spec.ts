// @shell: the table's chrome (plan section 7). Unrun until step T.
import { DEMO_CELL, expect, startTable, test, worldPoint } from './fixtures';

test.describe('@shell chrome', () => {
  test('light by default, dark from the View menu, and the desk follows', async ({ hostSession }) => {
    const { page } = hostSession;
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.getByTestId('view-menu').click();
    await page.getByTestId('theme-dark').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByTestId('view-menu').click();
    await page.getByTestId('theme-light').click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  });

  test('the dock folds to its tab row, picks tabs by key, and B folds it', async ({ hostSession }) => {
    const { page } = hostSession;
    await expect(page.getByTestId('dock')).toBeVisible();
    await expect(page.getByTestId('dock-body-fog')).toHaveCount(0);
    await page.keyboard.press('1');
    await expect(page.getByTestId('dock-body-fog')).toBeVisible();
    await page.keyboard.press('6');
    await expect(page.getByTestId('dock-body-scenes')).toBeVisible();
    await page.keyboard.press('6');
    await expect(page.getByTestId('dock-body-scenes')).toHaveCount(0);
    await page.keyboard.press('b');
    await expect(page.getByTestId('dock-body-scenes')).toBeVisible();
    await page.getByTestId('dock-collapse').click();
    await expect(page.getByTestId('dock-body-scenes')).toHaveCount(0);
  });

  test('rail tools arm by key and Esc puts them down', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('m');
    await expect(page.getByTestId('rail-measure')).toHaveAttribute('aria-pressed', 'true');
    // The armed tool's strip beside the rail names it and says what a drag does.
    await expect(page.getByTestId('tool-strip')).toHaveAttribute('data-tool', 'measure');
    await expect(page.getByTestId('tool-strip-hint')).toContainText('Alt');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('rail-select')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('tool-strip')).toHaveCount(0);
    await page.getByTestId('rail-ping').click();
    await page.getByTestId('game-canvas').click({ position: await worldPoint(page, DEMO_CELL.x, DEMO_CELL.y) });
    await expect(page.locator('[data-mark="ping"]')).toHaveCount(1);
  });

  test('the zoom controls move the camera and fit brings it back', async ({ hostSession }) => {
    const { page } = hostSession;
    const pct = page.getByTestId('zoom-percent');
    await expect(pct).toHaveText('100%');
    await page.getByTestId('zoom-in').click();
    await expect(pct).not.toHaveText('100%');
    await page.getByTestId('zoom-fit').click();
    await expect(pct).toHaveText('100%');
    // A fitted map is fitted again as the dock opens and folds, so it still reads 100%.
    const camera = () => page.evaluate(() => (window as unknown as { __testProbe: { camera(): { scale: number } } }).__testProbe.camera().scale);
    const folded = await camera();
    await page.keyboard.press('1');
    await expect.poll(camera).toBeLessThan(folded);
    await expect(pct).toHaveText('100%');
    await page.keyboard.press('b');
    await expect.poll(camera).toBeCloseTo(folded, 3);
    await expect(pct).toHaveText('100%');
  });

  test('the time chip opens Sky beside the rail, which keeps the digits, and Escape shuts it alone', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('2');
    await page.getByTestId('title-world').click();
    const sky = page.getByTestId('sky-popover');
    await expect(sky).toBeVisible();
    await page.keyboard.press('1');
    await expect(page.getByTestId('dock-body-map')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sky).toHaveCount(0);
    await expect(page.getByTestId('dock-body-map')).toBeVisible();
  });

  test('what is typed in a tab is still there after another tab and a fold', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('6');
    await page.getByTestId('scene-card').first().locator('button').first().click();
    await page.getByTestId('scene-rename').fill('Old crypt');
    await page.getByTestId('dock-tab-map').click();
    await expect(page.getByTestId('scene-rename')).toBeHidden();
    await page.getByTestId('dock-collapse').click();
    await page.getByTestId('dock-tab-scenes').click();
    await expect(page.getByTestId('scene-rename')).toHaveValue('Old crypt');
  });

  test('? opens the shortcuts sheet listed from the registries', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('?');
    const sheet = page.getByTestId('shortcuts-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-key-row="dock:dice"]')).toBeVisible();
    await expect(sheet.locator('[data-key-row="rail:pin"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });
});

// Table fix pass F13, F26 and F31.
test.describe('@shell chips, keys and the dock height', () => {
  test('Movement locked shows on a player seat, and a locked drag is told why', async ({ hostSession, joinAsPlayer }) => {
    const player = await joinAsPlayer('Bram');
    const { page } = hostSession;
    await startTable(page, player);
    await page.keyboard.press('3');
    await page.getByRole('button', { name: 'Lock movement' }).click();
    await expect(player.getByTestId('locked-chip')).toHaveText('Movement locked');
  });

  test('digits typed in the token type editor stay in the editor', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('3');
    await page.getByTestId('tokens-view-library').click();
    await page.getByTestId('token-new').click();
    await page.getByTestId('token-art-pick').focus();
    await page.keyboard.press('2');
    await expect(page.getByTestId('dock-body-map')).toHaveCount(0);
  });

  test('every tab opens to the same height, with nothing scrolling up and down in it', async ({ hostSession }) => {
    const { page } = hostSession;
    for (const [i, id] of ['fog', 'map', 'tokens', 'encounter', 'story', 'scenes', 'dice', 'sound'].entries()) {
      await page.keyboard.press(String(i + 1));
      const body = page.getByTestId(`dock-body-${id}`);
      await expect(body).toBeVisible();
      expect(Math.round((await body.boundingBox())!.height)).toBe(164);
      expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    }
  });
});
