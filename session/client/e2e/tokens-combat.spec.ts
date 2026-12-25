// @play — table v2 tokens and combat (plan section 7). Written against the shared fixtures
// (`hostSession`: a DM page at a live table whose campaign has two PC token types, Bram and
// Yara, and a starting room; `joinAsPlayer(name)`: a second page seated as that player).
// Unrun until step T.
import { DEMO_CELL, expect, startTable, test, tokenPoint, worldPoint } from './fixtures';

test.describe('@play tokens and combat', () => {
  test('a picked PC stands in the party start area once the DM starts the table', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    await startTable(page, await joinAsPlayer('Sam'), 'Bram');
    await page.keyboard.press('3');
    await expect(page.getByTestId('tokens-tab')).toBeVisible();
    await page.getByTestId('tokens-view-library').click();
    await page.getByTestId('tokens-filter-pc').click();
    await expect(page.getByTestId('token-tile')).toHaveCount(2);
    await expect(page.getByTestId('token-tile').filter({ hasText: 'Bram' })).toContainText('on the map');
  });

  test('a player’s picked PC shows on both rails once the table starts, and no card offers Claim', async ({ hostSession, joinAsPlayer }) => {
    const player = await joinAsPlayer('Bram');
    await startTable(hostSession.page, player, 'Bram');
    await expect(hostSession.page.getByTestId('rail-seat').filter({ hasText: 'Bram' })).toBeVisible();
    await expect(player.getByTestId('rail-seat').first().getByTestId('rail-you')).toBeVisible();
    await expect.poll(() => tokenPoint(player, 'Bram').then(() => true, () => false)).toBe(true);
    await player.getByTestId('game-canvas').click({ position: await tokenPoint(player, 'Bram') });
    await expect(player.getByTestId('token-card-claim')).toHaveCount(0);
  });

  test('token card HP and conditions, and Alt-drag places hidden', async ({ hostSession }) => {
    const { page } = hostSession;
    // The Invite card lies over the middle of the map, where the token's card opens, until it is put away.
    await page.getByTestId('invite-card-hide').click();
    await page.keyboard.press('3');
    await page.getByTestId('tokens-view-library').click();
    await page.getByTestId('token-new').click();
    await page.getByTestId('token-type-name').fill('Ogre');
    await page.getByTestId('token-type-kind-monster').click();
    await page.getByTestId('token-type-hp').fill('59');
    await page.getByTestId('token-type-save').click();

    const tile = page.getByTestId('token-tile').filter({ hasText: 'Ogre' });
    const canvas = page.getByTestId('game-canvas');
    await page.keyboard.down('Alt');
    await tile.dragTo(canvas, { targetPosition: await worldPoint(page, DEMO_CELL.x, DEMO_CELL.y) });
    await page.keyboard.up('Alt');

    // Picked where the token actually stands, not where the drop aimed: the drop snaps to a
    // cell, and a map light may sit at the aimed pixel (a token under the pointer wins anyway).
    await expect.poll(async () => (await tokenPoint(page, 'Ogre').catch(() => null)) !== null).toBe(true);
    await canvas.click({ position: await tokenPoint(page, 'Ogre') });
    const card = page.getByTestId('token-card');
    await expect(card).toBeVisible();
    await expect(card.getByRole('img', { name: 'Hidden from players' })).toBeVisible();
    await expect(page.getByTestId('token-card-hide')).toHaveText('Show to players');
    await page.getByTestId('token-card-amount').fill('10');
    await page.getByTestId('token-card-damage').click();
    await expect(page.getByTestId('token-card-hp')).toHaveText('49 / 59');
    await page.getByTestId('token-card-condition-add').click();
    await page.getByTestId('token-card-condition-restrained').click();
    await expect(page.getByTestId('token-card-condition-restrained')).toHaveAttribute('data-pressed', '');
  });

  test('encounter: start, Next, damage with half on save, an effect ticks, End turn as player', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    const player = await joinAsPlayer('Bram');
    await startTable(page, player, 'Bram');
    // Nobody picked Yara, so she is not on the map: the DM puts her there, and the order has two.
    await page.evaluate(() => {
      type Store = { session: { modules: { tokens: { library: Record<string, { id: string; name: string }> } } } | null; sendCommand(m: string, a: string, p: unknown): void };
      const store = (window as unknown as { __sessionStore: { getState(): Store } }).__sessionStore.getState();
      const yara = Object.values(store.session!.modules.tokens.library).find((d) => d.name === 'Yara')!;
      store.sendCommand('tokens', 'place-pc', { defId: yara.id });
    });
    await expect.poll(() => tokenPoint(page, 'Yara').then(() => true, () => false)).toBe(true);
    await page.keyboard.press('4');
    await page.getByTestId('encounter-start').click();
    // Its button is there before a fight too, off: waited for on the fight's own zone.
    await expect(page.getByTestId('encounter-begin')).toBeVisible();
    await page.getByTestId('encounter-roll-npcs').click();
    await page.getByTestId('encounter-begin').click();
    await expect(page.getByTestId('turn-bar')).toBeVisible();
    await expect(page.getByTestId('turn-round')).toHaveText('Round 1');
    await expect(page.getByTestId('encounter-round')).toHaveText('Round 1');

    // Damage with half on save to the selection.
    // Picked from the rail, the turn order: the map may sit under the dock at this point. A PC
    // opens its rail card, and its token is the selection.
    await page.getByTestId('rail-seat').filter({ hasText: 'Bram' }).first().click();
    await expect(page.getByTestId('rail-card')).toBeVisible();
    // The player holds Bram, so End turn can reach them later (Owner left the token card).
    await page.evaluate(() => {
      type Store = {
        session: { activeSceneId: string; players: { identityId: string; name: string; role: string }[]; modules: { tokens: { byScene: Record<string, Record<string, { id: string; name: string }>> } } } | null;
        sendCommand(m: string, a: string, p: unknown): void;
      };
      const store = (window as unknown as { __sessionStore: { getState(): Store } }).__sessionStore.getState();
      const s = store.session!;
      const bram = Object.values(s.modules.tokens.byScene[s.activeSceneId]!).find((t) => t.name === 'Bram')!;
      const seat = s.players.find((p) => p.role === 'player' && p.name === 'Bram')!;
      store.sendCommand('tokens', 'assign', { id: bram.id, identityId: seat.identityId });
    });
    await page.getByTestId('encounter-amount').fill('9');
    await page.getByTestId('encounter-body').getByRole('switch', { name: 'Half on save' }).click();
    await page.getByTestId('encounter-damage').click();

    // An effect timer on the selection ticks when the round turns.
    await page.getByTestId('effect-name').fill('Bless');
    await page.getByTestId('effect-rounds').fill('2');
    await page.getByTestId('effect-add').click();
    await expect(page.getByTestId('effect-row').first()).toContainText('2 rd');
    const rows = await page.getByTestId('order-row').count();
    for (let i = 0; i < rows; i++) await page.getByTestId('turn-next').click();
    await expect(page.getByTestId('encounter-round')).toHaveText('Round 2');
    await expect(page.getByTestId('effect-row').first()).toContainText('1 rd');

    // The player whose turn it is ends it.
    const endTurn = player.getByTestId('turn-end-turn');
    for (let i = 0; i < rows && !(await endTurn.isVisible()); i++) await page.getByTestId('turn-next').click();
    await endTurn.click();
    await expect(endTurn).toBeHidden();
  });
});

// Table fix pass F21 and F23.
test.describe('@play arming and the round', () => {
  test('arming a token folds the dock behind a chip, and Esc puts it down', async ({ hostSession }) => {
    const { page } = hostSession;
    await page.keyboard.press('3');
    await page.getByTestId('tokens-view-library').click();
    await page.getByTestId('token-tile').first().click();
    await expect(page.getByTestId('armed-chip')).toContainText('click the map, Alt hides it, Esc stops');
    await expect(page.locator('[data-testid^="dock-body-"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('armed-chip')).toHaveCount(0);
  });

  test('the Encounter row reads Round 1 once the order is locked', async ({ hostSession, joinAsPlayer }) => {
    const { page } = hostSession;
    await startTable(page, await joinAsPlayer('Sam'), 'Bram');
    await page.keyboard.press('4');
    await page.getByTestId('encounter-start').click();
    await expect(page.getByTestId('dock-context')).toHaveText('Rolling initiative');
    await page.getByTestId('encounter-begin').click();
    await expect(page.getByTestId('dock-context')).toContainText('Round 1');
  });
});
