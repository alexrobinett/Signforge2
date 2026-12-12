// A new org's first publish from the Schedule (#243): with no default playlist chosen, Take over and
// Play on this screen (narrower than every screen at all hours) ask for one first, nothing preselected
// (#848): each choice says what plays outside the entry and on other screens, and they wait for it. Save
// and publish makes the one chosen the default, publishes, and reaches the screen, which plays it, instead
// of compiling no manifest and leaving it blank. Axe at desktop and phone.
import { expect, test, type Page } from '@playwright/test';
import { axe, choose, createOrg, hydrated, shots, signInAs, testScreenToPair, tool, toolResponse } from './helpers';

/** This spec's own client address, so its sign-ins have their own rate limits. */
const ADDRESS = '192.0.2.181';

/** What the player in the tab says it plays (`window.__sf`). */
const playing = (tab: Page) =>
  tab.evaluate(() => {
    const s = (window as Window & { __sf?: { pairing: string; playlist: string } }).__sf;
    return s ? { pairing: s.pairing, playlist: s.playlist } : undefined;
  });

test('a new org with no default playlist plays a playlist on its screen: the publish makes it the default and reaches the screen', async ({
  page,
  browser,
}) => {
  await signInAs(page, `e2e-first-publish-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Juniper Row', ADDRESS);
  const { templates } = await tool(page, 'list_templates', { status: 'approved' });
  const clock = templates.find((t: { key: string }) => t.key === 'clock' || t.key.endsWith('/clock')).versions.at(-1).id;
  const { spot } = await tool(page, 'save_spot', {
    name: 'Opening',
    kind: 'template',
    templateVersionId: clock,
    durationMs: 10_000,
    data: { greeting: 'Opening' },
  });
  const {
    playlist: { id: opening },
  } = await tool(page, 'save_playlist', { name: 'Opening week', transition: { type: 'cut' }, spotIds: [spot.id] });

  // A test screen, paired by its code, as the Screens page pairs one. No default playlist is chosen.
  const { screen, code } = await testScreenToPair(browser);
  // Claimed from this spec's own address: `tool` posts from the one every spec shares, and claims
  // are limited per address (10 a minute), which the specs running beside this one use up.
  const claimed = await toolResponse(page, 'claim_screen', { code, name: 'Door', timezone: 'UTC', orientation: 'landscape' });
  expect(claimed.status(), await claimed.text()).toBe(200);
  const { screen: paired } = (await claimed.json()) as { screen: { id: string } };

  await page.goto(`/screens/${paired.id}`);
  await hydrated(page);
  // A takeover asks for the default with nothing preselected (#848): its own playlist is a choice, named so, and it waits.
  await page.getByRole('button', { name: 'Take over this screen…' }).click();
  const takeover = page.getByRole('dialog', { name: 'Take over screens' });
  await choose(takeover.getByRole('combobox', { name: 'Playlist', exact: true }), 'Opening week');
  const takeoverChoice = takeover.getByRole('combobox', { name: 'Default playlist', exact: true });
  await expect(takeoverChoice.filter({ visible: true })).toHaveText('Choose a default…');
  await expect(takeover.getByRole('button', { name: 'Take over now' })).toBeDisabled();
  await expect(takeover.getByText('Take over now waits for your choice.', { exact: true })).toBeVisible();
  // Waiting is said by the choice, not as an error before the person has done anything (review of #848).
  await expect(takeover.getByRole('alert')).toHaveCount(0);
  await expect(
    takeover.getByText(/: after the takeover ends at \d\d:\d\d on \d{1,2} [A-Z][a-z]{2}, and on screens it doesn't reach\. Until there is one/),
  ).toBeVisible();
  await choose(takeoverChoice, "Opening week (this entry's playlist)");
  await expect(
    takeover.getByText(
      /^Opening week plays on every screen at every hour nothing else is scheduled: not only on Door until \d\d:\d\d on \d{1,2} [A-Z][a-z]{2}\./,
    ),
  ).toBeVisible();
  await expect(takeover.getByRole('button', { name: 'Take over now' })).toBeEnabled();
  await takeover.getByRole('button', { name: 'Cancel' }).click();

  // A name with no break in it wraps inside the notice at a phone's width, not past the dialog (review of #453).
  const unbroken = 'Q'.repeat(100);
  await tool(page, 'save_playlist', { name: unbroken, transition: { type: 'cut' }, spotIds: [spot.id] });
  await page.reload();
  await hydrated(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Play on this screen…' }).click();
  const narrow = page.getByRole('dialog', { name: 'Schedule a playlist' });
  await choose(narrow.getByRole('combobox', { name: 'Playlist', exact: true }), unbroken);
  await choose(narrow.getByRole('combobox', { name: 'Default playlist', exact: true }), `${unbroken} (this entry's playlist)`);
  const notice = narrow.getByText('plays on every screen at every hour nothing else is scheduled', { exact: false });
  await expect(notice).toBeVisible();
  const [box, frame] = await Promise.all([notice.boundingBox(), narrow.boundingBox()]);
  expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width);
  expect(await notice.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  // And what the screen will play, which names it too.
  const week = narrow.getByRole('region', { name: 'What this screen will play' });
  expect(await week.evaluate((w) => w.scrollWidth <= w.clientWidth)).toBe(true);
  await axe(page);
  await narrow.getByRole('button', { name: 'Done' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });

  // So does Play on this screen: an entry on one screen is narrower than a default. Save and publish waits for a choice.
  await page.getByRole('button', { name: 'Play on this screen…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule a playlist' });
  await choose(dialog.getByRole('combobox', { name: 'Playlist', exact: true }), 'Opening week');
  const choice = dialog.getByRole('combobox', { name: 'Default playlist', exact: true });
  await expect(choice.filter({ visible: true })).toHaveText('Choose a default…');
  await expect(dialog.getByRole('button', { name: 'Save and publish' })).toBeDisabled();
  // At every hour on one screen there are no times to be outside of: every other screen.
  await expect(dialog.getByText('Choose what every screen plays when nothing is scheduled: on every screen but Door.')).toBeVisible();
  // None says what it means: nothing reaches any screen.
  await choose(choice, 'No default for now');
  await expect(dialog.getByText('No screen plays anything until there is a default playlist', { exact: false })).toBeVisible();
  await choose(choice, "Opening week (this entry's playlist)");
  await expect(
    dialog.getByText('Opening week plays on every screen at every hour nothing else is scheduled: not only on Door.', { exact: false }),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save and publish' })).toBeEnabled();
  await axe(page);
  await shots(page, '58-first-publish-default');
  await page.setViewportSize({ width: 390, height: 844 });
  await axe(page);
  await shots(page, '58-first-publish-default-phone');
  await page.setViewportSize({ width: 1280, height: 900 });

  // As chosen: it is made the default, then the entry is published, and reaches the screen; the toast names the default.
  await dialog.getByRole('button', { name: 'Save and publish' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: /Published v\d+ to 1 screen/ })).toContainText('Opening week is now the default playlist');
  await expect(dialog).toBeHidden();
  const { playlists } = await tool(page, 'list_playlists', {});
  expect(playlists.find((p: { id: string }) => p.id === opening)).toMatchObject({ isDefault: true });
  // The screen plays it: a manifest was compiled and reached it.
  await expect.poll(async () => (await playing(screen))?.playlist ?? '', { timeout: 30_000 }).toBe(opening);

  // The audit log has the person's choice, under the What filter for a default playlist change.
  await page.goto('/audit?what=set_default_playlist');
  await hydrated(page);
  await expect(page.getByRole('row', { name: /Made the default/ })).toBeVisible();
  await screen.context().close();
});

test('a default never published goes live only when the person ticks it: not with an entry for another playlist, with a takeover that ticks it (#393)', async ({
  page,
}) => {
  await signInAs(page, `e2e-unpublished-default-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Larch Lane', ADDRESS);
  // An empty Schedule offers the step that unblocks it, as a line and a button, not a dashed box (#674 B8); its
  // disabled buttons say why, and Publish, with nothing to send, is marked so.
  await page.goto('/schedule');
  await hydrated(page);
  const empty = page.getByRole('region', { name: 'Nothing scheduled' });
  expect(await empty.evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe('0px');
  await expect(empty.getByRole('link', { name: 'Make a playlist' })).toHaveAttribute('href', '/playlists');
  await expect(page.getByRole('button', { name: 'Schedule a playlist' })).toHaveAccessibleDescription('Make a playlist first.');
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveAccessibleDescription('Make a playlist first.');
  const { templates } = await tool(page, 'list_templates', { status: 'approved' });
  const clock = templates.find((t: { key: string }) => t.key === 'clock' || t.key.endsWith('/clock')).versions.at(-1).id;
  const made = async (name: string) => {
    const { spot } = await tool(page, 'save_spot', { name, kind: 'template', templateVersionId: clock, durationMs: 10_000, data: { greeting: name } });
    return (await tool(page, 'save_playlist', { name, transition: { type: 'cut' }, spotIds: [spot.id] })).playlist.id as string;
  };
  const allDay = await made('All day');
  await made('Lunch');
  await page.reload();
  await hydrated(page);
  await expect(empty.getByRole('link', { name: 'Choose a default playlist' })).toHaveAttribute('href', '/playlists');
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveAccessibleDescription('Nothing in the schedule to publish.');
  // The default, chosen and never published.
  await tool(page, 'set_default_playlist', { playlistId: allDay });
  const published = async () => (await tool(page, 'get_playlist', { playlistId: allDay })).playlist.published;

  await page.goto('/schedule');
  await hydrated(page);
  // An entry for another playlist: the dialog says the default is not published, and leaves it so unless ticked.
  await page.getByRole('button', { name: 'Schedule a playlist' }).click();
  const entry = page.getByRole('dialog', { name: 'Schedule a playlist' });
  await choose(entry.getByRole('combobox', { name: 'Playlist', exact: true }), 'Lunch');
  await expect(entry.getByText('All day is the default playlist but is not published yet')).toBeVisible();
  const box = entry.getByRole('checkbox', { name: 'Publish All day too, with its unpublished spots' });
  await expect(box).not.toBeChecked();
  // One run of words, not three flex items spaced by the label's gap (#674 B6): the name sits in the sentence, inline.
  expect(
    await entry
      .locator('label')
      .filter({ hasText: 'Publish All day too' })
      .locator('bdi')
      .evaluate((b) => getComputedStyle(b).display),
  ).toBe('inline');
  await axe(page);
  await entry.getByRole('button', { name: 'Save and publish' }).click();
  await expect(entry).toBeHidden();
  await expect(page.getByRole('region', { name: 'Entries' }).getByRole('listitem').first()).toContainText('Published');
  expect(await published()).toBe(false);

  // A takeover, the box ticked: the default goes live with it.
  await page.getByRole('button', { name: 'Take over screens' }).click();
  const takeover = page.getByRole('dialog', { name: 'Take over screens' });
  await choose(takeover.getByRole('combobox', { name: 'Playlist', exact: true }), 'Lunch');
  await takeover.getByRole('checkbox', { name: 'Publish All day too, with its unpublished spots' }).check();
  await takeover.getByRole('button', { name: 'Take over now' }).click();
  await expect(takeover).toBeHidden();
  await expect.poll(published).toBe(true);
});
