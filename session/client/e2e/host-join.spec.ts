// @host: the host flow and joining (plan section 7). Unrun until step T.
import { ADMIN_PASS, DEMO_MAP, SERVER_URL, expect, holdDmPass, joinTable, mintHandoff, standUpOutdoorCave, standUpTable, test } from './fixtures';

test.describe('@host host and join', () => {
  test('the pass, a new campaign, its library and starting room, back through the home page, and in to the Invite card', async ({ page }) => {
    await page.goto('/host?e2e=1');
    await expect(page.getByTestId('host-connect')).toBeVisible();
    await page.locator('#server-url').fill(SERVER_URL);
    await page.locator('#admin-pass').fill(ADMIN_PASS());
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('host-campaign')).toBeVisible();
    await page.locator('#campaign-name').fill('Host spec');
    await page.getByRole('button', { name: 'Create campaign' }).click();

    await expect(page.getByTestId('campaign-opened')).toBeVisible();
    await page.locator('#map-file').setInputFiles(DEMO_MAP);
    await expect(page.getByTestId('library-card')).toHaveCount(1);
    await expect(page.getByTestId('host-starting-room')).toBeVisible();
    await expect(page.getByTestId('host-starting-room')).toContainText('Where the party starts');
    await page.getByTestId('start-room').first().click();

    // Back to every game, and into the campaign again from its row.
    await page.getByTestId('home-back').click();
    await page.getByTestId('campaign-row').filter({ hasText: 'Host spec' }).getByTestId('campaign-host').click();
    await expect(page.getByTestId('campaign-opened')).toBeVisible();
    await page.getByTestId('library-card').first().click();
    await page.getByTestId('start-room').first().click();
    await page.getByTestId('host-open').click();

    await expect(page.locator('[data-page="table"]')).toBeVisible();
    const card = page.getByTestId('invite-card');
    await expect(card.getByTestId('invite-code')).toHaveText(/^[A-Z0-9]{6}$/);
    await expect(card.getByTestId('invite-qr')).toBeVisible();
  });

  test('a handoff from the canvas opens the campaign it names', async ({ page }) => {
    // No live table: with one open the handoff resumes it instead (F1, `live-table.spec.ts`).
    const table = await standUpOutdoorCave('Handoff spec');
    const res = await fetch(`${SERVER_URL}/api/campaigns/${table.campaignId}/handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${table.token}` },
    });
    const minted = (await res.json()) as { code?: string; error?: string };
    expect(res.status, `handoff mint: ${minted.error ?? ''}`).toBe(200);
    const code = minted.code!;
    await page.goto(`/host?e2e=1#handoff=${code}`);
    await expect(page.getByTestId('campaign-opened')).toBeVisible();
    await expect(page.getByTestId('campaign-opened')).toContainText('Handoff spec');
    expect(new URL(page.url()).hash).toBe('');
  });

  test('a player joins into the lobby, then sees the table once the DM starts it', async ({ hostSession, newContext }) => {
    const player = await (await newContext()).newPage();
    await joinTable(player, hostSession.inviteCode, 'Pia');
    await expect(hostSession.page.getByTestId('presence-avatar')).toHaveCount(2);
    await expect(player.getByTestId('lobby')).toBeVisible();
    await hostSession.page.getByTestId('lobby-start').click();
    await expect(player.getByTestId('title-card')).toBeVisible();
  });
});

// Table fix pass F18 and F2: the wizard offers Party start on a map that has one, and a player
// who comes back to the link is offered "Continue as".
test.describe('@host party start and Continue as', () => {
  test('a map with a party start offers that tile first, and the outline tiles beside it', async ({ page }) => {
    const table = await standUpOutdoorCave(`Party start ${Date.now().toString(36)}`);
    await holdDmPass(page, table);
    const code = await mintHandoff(table, table.sceneId);
    await page.goto(`/host?e2e=1#handoff=${code}`);
    await expect(page.getByTestId('start-party')).toBeVisible();
    await expect(page.getByTestId('start-centre')).toHaveCount(0);
    await page.getByTestId('start-party').click();
    await page.getByTestId('host-open').click();
    await expect(page.getByTestId('invite-qr')).toBeVisible();
  });

  test('a returning browser is offered "Continue as" with the name it used', async ({ page }) => {
    const table = await standUpTable(`Continue ${Date.now().toString(36)}`);
    await joinTable(page, table.inviteCode, 'Pim');
    const again = await page.context().newPage();
    await again.goto(`/join/${table.inviteCode}?e2e=1`);
    await expect(again.getByTestId('join-continue')).toContainText('Pim');
  });
});
