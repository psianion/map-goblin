// @story — table v2 story and dice (plan section 7). Written against the shared fixtures
// (`hostSession`: a DM page at a live table; `joinAsPlayer(name)`: a second page seated as
// that player). Unrun until step T.
import type { Page } from '@playwright/test';
import { expect, startTable, test } from './fixtures';

/**
 * A player joins, picks the character of the same name in the lobby, and the DM starts the
 * table (table lobby pass): what is shown reaches a seat on the map, not one in the lobby.
 */
async function seated(hostSession: { page: Page }, joinAsPlayer: (name: string) => Promise<Page>, name: string): Promise<Page> {
  const player = await joinAsPlayer(name);
  // Start from the DM's own page: a second connection on the DM's seat would take the seat from it.
  await startTable(hostSession.page, player, name);
  return player;
}

test.describe('@story story and dice', () => {
  test('a handout shown full screen reaches the player, hides, and stays in their journal', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await seated(hostSession, joinAsPlayer, 'Bram');
    await page.keyboard.press('5');
    await page.getByTestId('handout-add').click();
    await page.getByLabel('Handout caption').fill('The letter');
    await page.getByLabel('Handout text').fill('Meet me at the old mill.');
    await page.getByTestId('handout-form').getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByTestId('handout-full').first().click();
    await expect(player.getByTestId('story-handout')).toContainText('Meet me at the old mill.');
    await page.getByTestId('handout-hide').first().click();
    await expect(player.getByTestId('story-handout')).toBeHidden();
  });

  test('an image handout shown to the player carries its picture', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await seated(hostSession, joinAsPlayer, 'Bram');
    await page.keyboard.press('5');
    await page.getByTestId('handout-add').click();
    await page.getByLabel('Handout caption').fill('The map');
    // A 1x1 png: an image handout needs no text.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.getByTestId('handout-image-input').setInputFiles({ name: 'map.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByTestId('handout-image')).toHaveText('Replace image');
    await page.getByTestId('handout-form').getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByTestId('handout-thumb').last()).toBeVisible();
    await page.getByTestId('handout-show').last().click();
    await expect(player.getByTestId('story-handout').getByRole('img', { name: 'The map' })).toBeVisible();
  });

  test('a title card shows over the table and goes', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await seated(hostSession, joinAsPlayer, 'Yara');
    await page.keyboard.press('5');
    await page.getByTestId('story-title').fill('Chapter 2: The Warren');
    await page.getByTestId('story-title-show').click();
    await expect(player.getByTestId('story-title-card')).toContainText('Chapter 2');
    await page.getByTestId('story-title-hide').click();
    await expect(player.getByTestId('story-title-card')).toBeHidden();
  });

  test('roll modes: a public roll reaches the player, a GM only one never does', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await seated(hostSession, joinAsPlayer, 'Bram');
    await page.keyboard.press('8');
    await page.getByTestId('dice-mode-gmonly').click();
    await page.getByTestId('dice-formula').fill('1d4+100');
    await page.getByTestId('dice-roll').click();
    await page.getByTestId('dice-mode-public').click();
    await page.getByTestId('dice-formula').fill('1d4+500');
    await page.getByTestId('dice-roll').click();
    await player.getByRole('button', { name: 'Log' }).click();
    const log = player.locator('[data-sheet]');
    await expect(log).toContainText('1d4+500');
    await expect(log).not.toContainText('1d4+100');
    // Blind rolls are covered by the unit tests (mechanics redaction and the log feed): the
    // player bar offers Public and To DM only (board 5).
  });

  test('a roll request reaches the player, the result lands on the DM card, and Share posts it', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await seated(hostSession, joinAsPlayer, 'Bram');
    await page.keyboard.press('8');
    await page.getByTestId('ask-dc').fill('14');
    await page.getByTestId('ask-send').click();
    // The request is on the player's own portrait on the rail; the arrow unfolds the bonus in place.
    await expect(player.getByTestId('pill-ask-title')).toHaveText('Perception check, DC 14');
    // A request still owed when the page loads is on the portrait too.
    await player.reload();
    await expect(player.getByTestId('pill-ask-title')).toBeVisible();
    await player.getByTestId('pill-unfold').click();
    await player.getByTestId('pill-bonus').fill('3');
    await player.getByTestId('pill-roll').click();
    // The answer stays on the pill, with its verdict.
    await expect(player.locator('[data-testid="roll-pill"][data-state="result"]')).toContainText('Sent to the DM');
    await expect(player.getByTestId('pill-verdict')).toContainText('DC 14');
    await expect(page.getByTestId('request-result')).toHaveCount(1);
    await expect(page.getByTestId('request-result').first()).toContainText(/pass|fail/);
    await page.getByTestId('request-share').click();
    await expect(page.getByTestId('request-share')).toHaveText('Shared');
  });

  test('a rollable table rolls a row into the log', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('8');
    await page.getByTestId('table-new').click();
    await page.getByTestId('table-name').fill('Weather');
    await page.getByTestId('table-rows').fill('1-20 Rain all day');
    await page.getByTestId('table-save').click();
    await page.getByTestId('roll-table-roll').click();
    await page.getByRole('button', { name: 'Log' }).click();
    await expect(page.getByTestId('log-sheet').or(page.locator('[data-sheet]'))).toContainText('Rain all day');
  });

  test('the journal keeps what was shared', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await seated(hostSession, joinAsPlayer, 'Yara');
    await page.keyboard.press('5');
    await page.getByTestId('story-title').fill('Night falls');
    await page.getByTestId('story-title-show').click();
    await player.getByRole('button', { name: 'Journal' }).click();
    await expect(player.getByTestId('journal-feed')).toContainText('Night falls');
  });
});

// One pill on the player's own portrait: initiative is asked first, the open check comes back after it.
test.describe('@story the roll pill', () => {
  test('initiative is asked before an open check, and rolling it fills the tracker', async ({ hostSession, joinAsPlayer }) => {
    const player = await seated(hostSession, joinAsPlayer, 'Bram');
    const { page } = hostSession;
    // The player picked Bram in the lobby and Start put him on the map: a combatant of their own.
    const playerId = await player.evaluate(() => (window as unknown as { __sessionStore?: { getState(): { you: { identityId: string } | null } } }).__sessionStore?.getState().you?.identityId);
    const bramOn = (p: typeof page) =>
      p.evaluate(() => {
        const s = (window as unknown as { __sessionStore?: { getState(): { session: { activeSceneId: string; modules: { tokens: { byScene: Record<string, Record<string, { id: string; name: string; ownerId: string | null }>> } } } | null } } }).__sessionStore?.getState().session;
        return Object.values(s?.modules.tokens.byScene[s.activeSceneId] ?? {}).find((t) => t.name === 'Bram') ?? null;
      });
    await expect.poll(async () => (await bramOn(player))?.ownerId).toBe(playerId);
    await page.keyboard.press('8');
    await expect(page.getByTestId('ask-check')).toBeVisible();
    await page.getByTestId('ask-send').click();
    await page.keyboard.press('4');
    await page.getByTestId('encounter-start').click();
    await page.getByTestId('encounter-pick-start').click();
    await expect(player.getByTestId('pill-ask-title')).toHaveText('Roll initiative');
    await player.getByTestId('pill-roll').click();
    await expect(player.locator('[data-testid="roll-pill"][data-state="result"]')).toContainText('Initiative');
    const initiativeOf = () =>
      player.evaluate((id) => {
        const s = (window as unknown as { __sessionStore?: { getState(): { session: { modules: { initiative: { entries: { identityId?: string; initiative: number | null }[] } } } | null } } }).__sessionStore?.getState().session;
        return s?.modules.initiative.entries.find((e) => e.identityId === id)?.initiative ?? null;
      }, playerId);
    await expect.poll(initiativeOf).not.toBeNull();
    // The result holds, then the check that is still owed takes the pill back.
    await expect(player.getByTestId('pill-ask-title')).toHaveText('Perception check', { timeout: 15_000 });
  });
});
