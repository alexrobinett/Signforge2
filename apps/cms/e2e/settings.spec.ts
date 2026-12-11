import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import {
  accountMenu,
  axe,
  choose,
  createOrg,
  d1,
  createOrgFromAccountMenu,
  disabledOnServer,
  holdFirst,
  hydrated,
  orgSwitcher,
  shots,
  signInAs,
  tool,
  toolResponse,
} from './helpers';
import { ANTHROPIC_STUB_KEY, ANTHROPIC_STUB_MODELS, API_LOG, ENDPOINT_STUB_KEY, ENDPOINT_STUB_MODELS } from './servers';

/** This spec's own client addresses, so its sign-ins have their own rate limits. */
const OWNER_ADDRESS = '192.0.2.31';
const INVITEE_ADDRESS = '192.0.2.32';

/** The invitation link in the newest invite email the dev API printed for `email`. */
async function invitePathFor(email: string): Promise<string> {
  const pattern = new RegExp(
    `\\[email\\] to ${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: You were invited to an organization on SignForge\\n[\\s\\S]*?(/accept-invitation/[a-z0-9_]+)`,
    'g',
  );
  let path: string | undefined;
  await expect(async () => {
    path = [...readFileSync(API_LOG, 'utf8').matchAll(pattern)].at(-1)?.[1];
    expect(path).toBeTruthy();
  }).toPass({ timeout: 10_000 });
  return path!;
}

/** Holds every request to the app's server functions (the loaders' reads) from now until `release`. */
async function holdReads(page: Page) {
  const held: Route[] = [];
  let waiting = { n: Number.POSITIVE_INFINITY, done: () => {} };
  const hold = (route: Route) => {
    held.push(route);
    if (held.length >= waiting.n) waiting.done();
  };
  await page.route('**/_serverFn/**', hold);
  /** Resolves once `n` reads are held. */
  const holding = (n: number) =>
    new Promise<void>((done) => {
      waiting = { n, done };
      if (held.length >= n) done();
    });
  /** Lets them go; resolves once each has its whole answer and the page has drawn two frames since. */
  const release = async () => {
    await page.unroute('**/_serverFn/**', hold);
    for (const route of held) await route.fulfill({ response: await route.fetch() });
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
  };
  return { holding, release };
}

const settingsNav = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
/** Scroll so `section` starts at the top of the viewport, for a screenshot of it. */
const toTop = (section: Locator) => section.evaluate((el) => el.scrollIntoView({ block: 'start' }));

test('an owner sets defaults, alerts and members; an invited editor joins and can only read them', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const ownerEmail = `e2e-settings-owner-${stamp}@example.com`;
  const editorEmail = `e2e-settings-editor-${stamp}@example.com`;

  await signInAs(page, ownerEmail, OWNER_ADDRESS);
  await createOrg(page, 'Northside Library', OWNER_ADDRESS);

  // General: from the sidebar, /settings opens General.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings\/general$/);
  await hydrated(page);
  // Brand kits are a section of their own, not a page of Settings (#381).
  await expect(settingsNav(page).getByText('General')).toBeVisible();
  await expect(settingsNav(page).getByText('Brand kits')).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('Northside Library Co');
  await page.getByLabel('Time zone').selectOption('Europe/London');
  await choose(page.getByRole('combobox', { name: 'Locale' }), 'British English, en-GB');
  await page.getByText('Set hours').click();
  await expect(page.getByLabel('Keep audit log entries for')).toHaveValue('365');
  await page.getByLabel('Keep audit log entries for').fill('90');
  // Each change saves itself (#366): the choices at once, a typed field once it is left.
  await page.getByLabel('Keep audit log entries for').blur();
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await axe(page);
  await shots(page, '40-settings-general');
  await page.reload();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Northside Library Co');
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/London');
  await expect(page.getByRole('combobox', { name: 'Locale' })).toHaveText('British English, en-GB');
  await expect(page.getByLabel('Keep audit log entries for')).toHaveValue('90');

  // Screens & groups: the offline alert waits 30 minutes.
  // After a reload, a click before hydration is lost: the router never sees it (CI, 2026-11-19).
  await hydrated(page);
  await settingsNav(page).getByRole('link', { name: 'Screens & groups' }).click();
  // The body is hydrated already from the page before, so wait for the navigation itself.
  await expect(page).toHaveURL(/\/settings\/screens$/);
  await page.getByLabel('Alert after').fill('30');
  await page.getByLabel('From').fill('03:00');
  await page.getByLabel('From').blur();
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await axe(page);
  await shots(page, '41-settings-screens');
  await page.reload();
  await expect(page.getByLabel('Alert after')).toHaveValue('30');
  await expect(page.getByLabel('From')).toHaveValue('03:00');

  // An agent changes the threshold while the page is open; the person's save is refused, not
  // written over it, and a reload shows the agent's value. The page's own session stands in for it.
  await hydrated(page);
  const agent = await toolResponse(page, 'update_org_settings', { unreachableAfterMinutes: 45 });
  expect(agent.status(), await agent.text()).toBe(200);
  await page.getByLabel('Alert after').fill('20');
  await page.getByLabel('Alert after').blur();
  await expect(page.getByText('This changed since you opened it.')).toBeVisible();
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByLabel('Alert after')).toHaveValue('45');
  // A value it would refuse, left: marked there, and not sent (#366).
  await page.getByLabel('Alert after').fill('2');
  await page.getByLabel('Alert after').blur();
  await expect(page.getByLabel('Alert after')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Alert after')).toHaveAccessibleDescription(/A whole number of minutes, 5 to 1,440\./);
  await expect(page.getByText('Not saved: fix the marked field')).toBeVisible();
  await page.getByLabel('Alert after').fill('30');
  await page.getByLabel('Alert after').blur();
  await expect(page.getByText(/^Saved \d/)).toBeVisible();

  // Notifications: everyone hears when a screen goes offline.
  await settingsNav(page).getByRole('link', { name: 'Notifications' }).click();
  await expect(page).toHaveURL(/\/settings\/notifications$/);
  await expect(page.getByText('After 30 minutes; one alert each way')).toBeVisible();
  // Slack and the webhook can be chosen once they are set.
  await expect(page.getByLabel('Slack for: A screen goes offline, and when it is back')).toBeDisabled();
  await choose(page.getByRole('combobox', { name: 'Who hears: A screen goes offline, and when it is back' }), 'Everyone');
  await page.getByLabel('Email for: An agent is refused').uncheck();
  // Each choice saved itself (#366); the form says so once the last is written, so a reload reads them.
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Who hears: A screen goes offline, and when it is back' })).toHaveText('Everyone');
  await expect(page.getByLabel('Email for: An agent is refused')).not.toBeChecked();

  // Slack, by an incoming-webhook URL, which is never shown again.
  await hydrated(page);
  const slackUrl = 'https://hooks.slack.com/services/T0E2E0000/B0E2E0000/e2eSecretPart000000000';
  await page.getByLabel('Slack incoming-webhook URL').fill(slackUrl);
  await page.getByRole('button', { name: 'Connect Slack' }).click();
  await expect(page.getByText('Slack connected')).toBeVisible();
  await expect(page.getByText(/Connected by/).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText('e2eSecretPart');

  // A webhook: its signing secret is shown once, then gone.
  await page.getByLabel('Webhook URL', { exact: true }).fill('https://ops.example.com/hooks/signforge');
  await page.getByRole('button', { name: 'Add webhook' }).click();
  const secretBox = page.getByRole('region', { name: "The webhook's signing secret" });
  await expect(secretBox).toContainText(/whsec_[A-Za-z0-9_-]{43}/);
  const secret = (await secretBox.locator('code').textContent()) ?? '';
  await axe(page);
  await shots(page, '42-settings-notifications');
  await secretBox.getByRole('button', { name: 'I have saved it' }).click();
  await expect(secretBox).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('ops.example.com')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(secret);

  // A new URL, kept and not shown: the field is empty once it is saved.
  await hydrated(page);
  await page.getByText('Manage').nth(1).click();
  const webhookField = page.getByLabel('Webhook URL', { exact: true });
  await webhookField.fill('https://ops2.example.com/hooks/signforge');
  await page.getByRole('button', { name: 'Save URL' }).click();
  await expect(page.getByText('ops2.example.com')).toBeVisible();
  await expect(webhookField).toHaveValue('');

  // Offline alerts go to both; a test email shows in the log.
  await hydrated(page);
  await page.getByLabel('Slack for: A screen goes offline, and when it is back').check();
  await page.getByLabel('Webhook for: A screen goes offline, and when it is back').check();
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await page.getByRole('button', { name: 'Email me a test' }).click();
  await expect(page.getByText('Test sent.')).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('list', { name: 'Recent deliveries' })).toContainText('Delivered', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByLabel('Slack for: A screen goes offline, and when it is back')).toBeChecked();
  await expect(page.getByLabel('Webhook for: A screen goes offline, and when it is back')).toBeChecked();
  await toTop(page.getByRole('region', { name: 'Recent deliveries' }));
  await axe(page);
  await shots(page, '42b-settings-notifications-log');

  // Removing Slack asks once more, then it is unset and its rule's box is disabled.
  await hydrated(page);
  await page.getByText('Manage').first().click();
  await page.getByRole('button', { name: 'Remove Slack' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('Slack removed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Slack' })).toBeVisible();
  await expect(page.getByLabel('Slack for: A screen goes offline, and when it is back')).toBeDisabled();

  // A new screen starts in the org's time zone (the empty fleet shows the pairing form).
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Screens' }).click();
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/London');

  // Members: invite an editor.
  await page.goto('/settings/members');
  await hydrated(page);
  await page.getByLabel('Emails, separated by commas').fill(editorEmail);
  await choose(page.getByRole('combobox', { name: 'Role', exact: true }), 'Editor');
  await page.getByRole('button', { name: 'Send invites' }).click();
  await expect(page.getByText('Invite sent')).toBeVisible();
  const waiting = page.getByRole('region', { name: 'Waiting for a reply' });
  await expect(waiting).toContainText(editorEmail);
  await axe(page);
  await shots(page, '43-settings-members');

  // The invitee follows the link, signs in, and joins as an editor.
  const invitee = await (await browser.newContext()).newPage();
  await signInAs(invitee, editorEmail, INVITEE_ADDRESS);
  await invitee.goto(await invitePathFor(editorEmail));
  await expect(invitee.getByRole('heading', { name: 'Join Northside Library Co' })).toBeVisible();
  await hydrated(invitee);
  await axe(invitee);
  await shots(invitee, '44-accept-invitation');
  await invitee.getByRole('button', { name: 'Accept' }).click();
  await expect(invitee).toHaveURL(/\/$/);

  // An editor reads the settings but cannot change them, or anyone's role.
  await invitee.goto('/settings/general');
  await expect(invitee.getByLabel('Name', { exact: true })).toBeDisabled();
  await expect(invitee.getByLabel('Keep audit log entries for')).toBeDisabled();
  await expect(invitee.getByLabel('Keep audit log entries for')).toHaveValue('90');
  await expect(invitee.getByText('Only owners can change these.')).toBeVisible();
  await expect(invitee.getByText(/^Saved|Changes save as you make them/)).toHaveCount(0);
  await invitee.goto('/settings/members');
  await expect(invitee.getByRole('heading', { name: 'Members & roles' })).toBeVisible();
  await expect(invitee.getByRole('region', { name: 'People' })).toContainText(editorEmail);
  await expect(invitee.getByRole('region', { name: 'Invite' })).toHaveCount(0);
  await expect(invitee.getByRole('combobox')).toHaveCount(0);
  await expect(invitee.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await expect(invitee.getByLabel('Editors can publish')).toBeDisabled();
  // AI model (#261): read, with no key form, while the org uses the demo model.
  await invitee.goto('/settings/ai');
  await expect(invitee.getByRole('heading', { name: 'AI model' })).toBeVisible();
  await expect(invitee.getByText('Only an owner can add a key.')).toBeVisible();
  await expect(invitee.getByLabel('API key', { exact: true })).toHaveCount(0);
  await invitee.goto('/settings/members');
  await toTop(invitee.getByRole('region', { name: 'Who publishes' }));
  await axe(invitee);
  await shots(invitee, '49-settings-who-publishes-editor');

  // Who publishes (Q7): the owner stops editors publishing, and the editor's publish control goes.
  const publishOption = async (count: number) => {
    await invitee.reload();
    await hydrated(invitee);
    await invitee.keyboard.press('ControlOrMeta+k');
    const menu = invitee.getByRole('dialog', { name: 'Command menu' });
    await expect(menu.getByRole('combobox', { name: 'Search pages, screens and actions' })).toBeFocused();
    // A takeover is sent at once, so it is offered only to one who may publish (#253, #358); no raw tool is ever listed.
    await invitee.keyboard.type('take over');
    await expect(menu.getByRole('option', { name: 'Take over screens now…' })).toHaveCount(count);
    await expect(menu.getByRole('option', { name: /update_screen|publish_manifest_to_screen/ })).toHaveCount(0);
    await invitee.keyboard.press('Escape');
  };
  await publishOption(1);
  await page.reload();
  await hydrated(page);
  await page.getByLabel('Editors can publish').uncheck();
  await expect(page.getByRole('region', { name: 'Who publishes' }).getByText(/^Saved \d/)).toBeVisible();
  await expect(
    page
      .getByRole('row', { name: /Publish to screens/ })
      .getByRole('cell')
      .nth(1)
      .getByLabel('No'),
  ).toBeVisible();
  await toTop(page.getByRole('region', { name: 'Who publishes' }));
  await axe(page);
  await shots(page, '48-settings-who-publishes');
  await publishOption(0);
  const refused = await toolResponse(invitee, 'publish_manifest_to_screen', { screenId: 'scr_none', manifestId: 'f'.repeat(64) });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ error: 'forbidden', message: 'Only owners publish in this organization' });
  // Choosing what every screen plays goes with publishing (M3-18): no Publish and no Play on every screen.
  const made = await toolResponse(invitee, 'save_playlist', { name: 'Editor loop' });
  const { playlist } = await made.json();
  expect((await toolResponse(invitee, 'set_default_playlist', { playlistId: playlist.id })).status()).toBe(403);
  await invitee.goto(`/playlists/${playlist.id}`);
  await hydrated(invitee);
  await expect(invitee.getByRole('heading', { name: 'Editor loop', level: 1 })).toBeVisible();
  await expect(invitee.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
  await expect(invitee.getByRole('button', { name: 'Play on every screen' })).toHaveCount(0);
  await page.reload();
  await hydrated(page);
  await page.getByLabel('Editors can publish').check();
  await expect(page.getByRole('region', { name: 'Who publishes' }).getByText(/^Saved \d/)).toBeVisible();
  await publishOption(1);

  // The owner makes them a viewer, then removes them.
  await page.reload();
  await hydrated(page);
  const people = page.getByRole('region', { name: 'People' });
  await choose(people.getByRole('combobox', { name: new RegExp(`Role for ${editorEmail.split('@')[0]}`) }), 'Viewer');
  await expect(page.getByText('Role changed')).toBeVisible();
  await people.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Removed')).toBeVisible();
  await expect(people).not.toContainText(editorEmail);
  await invitee.close();

  // Your account: name and theme.
  // The account is the account menu's, not the settings' navigation's (UX audit C6).
  await expect(settingsNav(page).getByRole('link')).toHaveText([
    'General',
    'Members & roles',
    'Screens & groups',
    'Notifications',
    'AI model',
    'Connected agents (MCP)',
  ]);
  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Your account' }).click();
  await hydrated(page);
  await page.getByLabel('Name', { exact: true }).fill('Maria Okafor');
  // Saved once the field is left (#366).
  const named = page.waitForResponse((r) => r.url().includes('/api/auth/update-user'));
  await page.getByLabel('Name', { exact: true }).blur();
  expect((await named).status()).toBe(200);
  await expect(page.getByText('This browser')).toBeVisible();
  await page.getByText('Dark', { exact: true }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByText('Light', { exact: true }).click();
  await axe(page);
  await shots(page, '45-account');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings/members');
  await hydrated(page);
  await axe(page);
  await shots(page, '46-settings-members-phone');
  // Scrolled, not changed: the axe run above covered it.
  await toTop(page.getByRole('region', { name: 'Who publishes' }));
  await shots(page, '50-settings-who-publishes-phone');
  await page.goto('/settings/notifications');
  await axe(page);
  await shots(page, '47-settings-notifications-phone');
  await toTop(page.getByRole('region', { name: 'Who hears about what' }));
  await shots(page, '47b-settings-notifications-rules-phone');
  await toTop(page.getByRole('region', { name: 'Recent deliveries' }));
  await shots(page, '47c-settings-notifications-log-phone');
});

test('a role select or an invitation button keeps keyboard focus while its change runs, and a second change meanwhile is ignored (#126)', async ({
  page,
  browser,
}) => {
  // A control disabled while its own action ran lost focus to the page (Chromium moves it to body),
  // so the next Tab started from the top. Each answer is held until the test lets it go.
  const stamp = Date.now();
  const editorEmail = `e2e-settings-focus-editor-${stamp}@example.com`;
  const waitingEmail = `e2e-settings-focus-waiting-${stamp}@example.com`;
  await signInAs(page, `e2e-settings-focus-owner-${stamp}@example.com`, '192.0.2.37');
  await createOrg(page, 'Northside Library', '192.0.2.37');
  await page.goto('/settings/members');
  await hydrated(page);
  await page.getByLabel('Emails, separated by commas').fill(`${editorEmail}, ${waitingEmail}`);
  await page.getByRole('button', { name: 'Send invites' }).click();
  await expect(page.getByText('2 invites sent')).toBeVisible();
  const invitee = await browser.newContext();
  const joining = await invitee.newPage();
  await signInAs(joining, editorEmail, '192.0.2.38');
  await joining.goto(await invitePathFor(editorEmail));
  await hydrated(joining);
  await joining.getByRole('button', { name: 'Accept' }).click();
  await expect(joining).toHaveURL(/\/$/);
  await invitee.close();

  // The role, by keyboard: Editor to Viewer. The select shows where it is going until the page has
  // read the members again; a change meanwhile (to Owner) is ignored, while the write runs and
  // while the page reads (review of #143, 1).
  await page.reload();
  await hydrated(page);
  const role = page.getByRole('region', { name: 'People' }).getByRole('combobox', { name: new RegExp(`Role for ${editorEmail.split('@')[0]}`) });
  // Enabled once its part of the page has hydrated (#136), after body[data-hydrated].
  await expect(role).toBeEnabled();
  await expect(role).toHaveText('Editor');
  /** A role from the open menu, by keyboard, its option focused before Enter so the choice is surely made. */
  const chooseByKeys = async (option: string, keys: string[]) => {
    await expect(role).toBeFocused();
    await page.keyboard.press('Enter');
    for (const key of keys) await page.keyboard.press(key);
    await expect(page.getByRole('option', { name: option })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toHaveCount(0);
  };
  const roleChange = await holdFirst(page, '/api/auth/organization/update-member-role');
  await role.focus();
  await chooseByKeys('Viewer', ['ArrowDown']);
  const roleAnswer = await roleChange.arrived;
  await expect(role).toBeFocused();
  await expect(role).toHaveAttribute('aria-disabled', 'true');
  await expect(role).toHaveText('Viewer');
  await chooseByKeys('Owner', ['Home']);
  await expect(role).toHaveText('Viewer');
  const reads = await holdReads(page);
  await roleAnswer.continue();
  await reads.holding(1);
  await expect(page.getByText('Role changed')).toBeVisible();
  await expect(role).toHaveAttribute('aria-disabled', 'true');
  await expect(role).toHaveText('Viewer');
  await chooseByKeys('Owner', ['Home']);
  await expect(role).toHaveText('Viewer');
  await reads.release();
  await expect(role).not.toHaveAttribute('aria-disabled');
  await expect(role).toBeFocused();
  await expect(role).toHaveText('Viewer');
  expect(roleChange.calls()).toBe(1);

  // Resend, by keyboard: a second Enter while it runs sends nothing more. Minutes after the invitation, the API
  // refuses it and the page says why.
  const waiting = page.getByRole('region', { name: 'Waiting for a reply' }).getByRole('listitem').filter({ hasText: waitingEmail });
  const resend = waiting.getByRole('button', { name: 'Resend' });
  const resending = await holdFirst(page, '/api/auth/organization/invite-member');
  await resend.focus();
  await page.keyboard.press('Enter');
  const resendAnswer = await resending.arrived;
  await expect(resend).toBeFocused();
  await expect(resend).toHaveAttribute('aria-disabled', 'true');
  await expect(waiting.getByRole('button', { name: 'Revoke' })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await resendAnswer.continue();
  await expect(page.getByText(/sent an invitation to this organization in the last 5 minutes/)).toBeVisible();
  await expect(resend).not.toHaveAttribute('aria-disabled');
  await expect(resend).toBeFocused();
  expect(resending.calls()).toBe(1);

  // The 5 minutes ended, as the test cannot wait for them: Resend sends it again.
  await d1(`UPDATE limit_counts SET resets_at = 0 WHERE instr(key, 'invite-again:') = 1 AND instr(key, ':${waitingEmail.toLowerCase()}') > 0`);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Invite sent again')).toBeVisible();

  await page.reload();
  await hydrated(page);
  await expect(role).toHaveText('Viewer');
  await expect(waiting).toBeVisible();

  // Removing them, its answer held: the dialog says it is waiting, and Escape closes it, focus back
  // on the page, the removal going on and the row saying so (re-check of #143, 3).
  const row = page.getByRole('region', { name: 'People' }).getByRole('listitem').filter({ hasText: editorEmail });
  await row.getByRole('button', { name: 'Remove' }).click();
  const dialog = page.getByRole('alertdialog');
  const removal = await holdFirst(page, '/api/auth/organization/remove-member');
  await dialog.getByRole('button', { name: 'Remove' }).click();
  const removeAnswer = await removal.arrived;
  await expect(dialog.getByRole('status')).toHaveText('Removing… Waiting for SignForge to answer. You can close this; it goes on.');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(row.getByRole('button', { name: 'Removing…' })).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.closest('[role="alertdialog"]') ?? null)).toBeNull();
  await removeAnswer.continue();
  await expect(page.getByText('Removed', { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('the last owner cannot step down: the members page says why, and they stay owner (#292)', async ({ page }) => {
  const ownerEmail = `e2e-settings-last-owner-${Date.now()}@example.com`;
  await signInAs(page, ownerEmail, '192.0.2.182');
  await createOrg(page, 'Northside Library', '192.0.2.182');
  await page.goto('/settings/members');
  await hydrated(page);
  const role = page.getByRole('region', { name: 'People' }).getByRole('combobox', { name: new RegExp(`Role for ${ownerEmail.split('@')[0]}`) });
  await expect(role).toBeEnabled();
  await choose(role, 'Editor');
  await expect(page.getByRole('alert').filter({ hasText: /without an owner/ })).toBeVisible();
  await expect(role).toHaveText('Owner');
  await page.reload();
  await hydrated(page);
  await expect(role).toHaveText('Owner');
});

test("an edit typed while its save runs is kept: the next addresses to invite, and General's retention (review of #143, 4)", async ({ page }) => {
  // The invite form cleared itself once sent, and General remounted on the version its save made:
  // either wiped what was typed while the save ran.
  const stamp = Date.now();
  await signInAs(page, `e2e-settings-kept-${stamp}@example.com`, '192.0.2.39');
  await createOrg(page, 'Northside Library', '192.0.2.39');
  await page.goto('/settings/members');
  await hydrated(page);
  const emails = page.getByLabel('Emails, separated by commas');
  await expect(emails).toBeEnabled();
  const first = `e2e-kept-first-${stamp}@example.com`;
  const next = `e2e-kept-next-${stamp}@example.com`;
  await emails.fill(first);
  const inviting = await holdFirst(page, '/api/auth/organization/invite-member');
  await emails.press('Enter');
  const inviteAnswer = await inviting.arrived;
  await emails.fill(next);
  await emails.press('Enter');
  await inviteAnswer.continue();
  await expect(page.getByText('Invite sent')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send invites' })).not.toHaveAttribute('aria-disabled');
  await expect(emails).toHaveValue(next);
  expect(inviting.calls()).toBe(1);
  const waiting = page.getByRole('region', { name: 'Waiting for a reply' });
  await expect(waiting).toContainText(first);
  await expect(waiting).not.toContainText(next);

  await page.goto('/settings/general');
  await hydrated(page);
  const retention = page.getByLabel('Keep audit log entries for');
  const timezone = page.getByLabel('Time zone');
  await expect(retention).toBeEnabled();
  await retention.fill('100');
  const saving = await holdFirst(page, '/api/tools/update_org_settings');
  await retention.blur();
  const saveAnswer = await saving.arrived;
  await retention.fill('120');
  // Someone else sets the time zone once this save is written, before the page reads again.
  const reads = await holdReads(page);
  await saveAnswer.continue();
  await reads.holding(1);
  await tool(page, 'update_org_settings', { timezone: 'Europe/London' });
  await reads.release();
  // The page has drawn its reload when the time zone, untouched here, shows the other change
  // (re-check of #143, 6); the retention typed meanwhile is kept.
  await expect(timezone).toHaveValue('Europe/London');
  await expect(retention).toHaveValue('120');

  // Saved again, it sends only the retention, on the version this page saved: the time zone set
  // since makes it a conflict, shown, never an overwrite of it (re-check of #143, 1).
  const sent = page.waitForRequest('**/api/tools/update_org_settings');
  await retention.blur();
  expect(Object.keys((await sent).postDataJSON()).sort()).toEqual(['auditRetentionDays', 'ifVersion']);
  await expect(page.getByRole('alert').filter({ hasText: 'This changed since you opened it.' })).toBeVisible();
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(retention).toHaveValue('100');
  await expect(timezone).toHaveValue('Europe/London');
  await page.reload();
  await hydrated(page);
  await expect(timezone).toHaveValue('Europe/London');
  await expect(retention).toHaveValue('100');
});

test('edits belong to the org they were made in: after a switch, a late answer for the old org changes nothing in the new one (re-check of #143, 2)', async ({
  page,
}) => {
  // Display hours edited while a General save ran in one org followed a switch, and the next org
  // saved them as its own.
  await signInAs(page, `e2e-settings-orgs-${Date.now()}@example.com`, '192.0.2.47');
  await createOrg(page, 'Alpha Market', '192.0.2.47');
  await createOrgFromAccountMenu(page, 'Beta Market');
  const switcher = orgSwitcher(page);
  await expect(switcher).toContainText('Beta Market');
  const switchTo = async (name: string) => {
    await switcher.click();
    await page.getByRole('menuitemradio', { name }).click();
    await expect(switcher).toContainText(name);
  };
  await switchTo('Alpha Market');

  await page.goto('/settings/general');
  await hydrated(page);
  const retention = page.getByLabel('Keep audit log entries for');
  await expect(retention).toBeEnabled();
  await retention.fill('100');
  // Alpha's save is written; its answer is held on its way back.
  const saving = await holdFirst(page, '/api/tools/update_org_settings');
  await retention.blur();
  const saveAnswer = await saving.arrived;
  const written = await saveAnswer.fetch();
  await page.getByText('Set hours', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Set hours' })).toBeChecked();

  await switchTo('Beta Market');
  await saveAnswer.fulfill({ response: written });
  await expect(page.getByRole('radio', { name: 'Always on' })).toBeChecked();
  await expect(retention).toHaveValue('365');
  await retention.fill('200');
  const sent = page.waitForRequest('**/api/tools/update_org_settings');
  await retention.blur();
  expect(Object.keys((await sent).postDataJSON()).sort()).toEqual(['auditRetentionDays', 'ifVersion']);
  await expect(page.getByText(/^Saved \d/)).toBeVisible();

  await page.reload();
  await hydrated(page);
  await expect(retention).toHaveValue('200');
  await expect(page.getByRole('radio', { name: 'Always on' })).toBeChecked();
  await switchTo('Alpha Market');
  await expect(retention).toHaveValue('100');
  await expect(page.getByRole('radio', { name: 'Always on' })).toBeChecked();
});

test("each settings page saves on the version the last save made, and a conflict's Reload drops only its own page's edit (third re-check of #143, #366)", async ({
  page,
}) => {
  // The pages share one settings version. A save moved only its own edits to the version it made,
  // so the next page's save was refused as changed since.
  await signInAs(page, `e2e-settings-pages-${Date.now()}@example.com`, '192.0.2.48');
  await createOrg(page, 'Northside Library', '192.0.2.48');
  await page.goto('/settings/general');
  await hydrated(page);
  const retention = page.getByLabel('Keep audit log entries for');
  await expect(retention).toBeEnabled();
  await retention.fill('111');
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  // Leaving the field for Screens & groups saves it; that page's change then saves on the version it made.
  const general = page.waitForRequest('**/api/tools/update_org_settings');
  await settingsNav(page).getByRole('link', { name: 'Screens & groups' }).click();
  expect((await general).postDataJSON()).toMatchObject({ auditRetentionDays: 111 });
  const minutes = page.getByLabel('Alert after');
  await expect(minutes).toBeEnabled();
  await minutes.fill('17');
  const screens = page.waitForRequest('**/api/tools/update_org_settings');
  await minutes.blur();
  expect(Object.keys((await screens).postDataJSON()).sort()).toEqual(['ifVersion', 'unreachableAfterMinutes']);
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'This changed since you opened it.' })).toHaveCount(0);

  // Someone else sets the time zone while General is open: its next save is refused, and its Reload drops only
  // General's edit.
  await settingsNav(page).getByRole('link', { name: 'General' }).click();
  await expect(retention).toHaveValue('111');
  await tool(page, 'update_org_settings', { timezone: 'Europe/London' });
  await retention.fill('222');
  await retention.blur();
  await expect(page.getByRole('alert').filter({ hasText: 'This changed since you opened it.' })).toBeVisible();
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(retention).toHaveValue('111');
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/London');
  await settingsNav(page).getByRole('link', { name: 'Screens & groups' }).click();
  await expect(minutes).toHaveValue('17');
});

test('Keep it waits for a webhook removal that has been sent, and says so (review of #143, 5)', async ({ page }) => {
  // Keep it closed the confirmation while the removal it could no longer stop went on.
  await signInAs(page, `e2e-settings-keep-${Date.now()}@example.com`, '192.0.2.40');
  await createOrg(page, 'Northside Library', '192.0.2.40');
  await page.goto('/settings/notifications');
  await hydrated(page);
  await expect(page.getByLabel('Webhook URL', { exact: true })).toBeEnabled();
  await page.getByLabel('Webhook URL', { exact: true }).fill('https://example.com/hooks/e2e-keep-it');
  await page.getByRole('button', { name: 'Add webhook' }).click();
  await expect(page.getByText('Webhook saved')).toBeVisible();
  await page.getByRole('button', { name: 'I have saved it' }).click();
  await page.getByRole('listitem').filter({ hasText: 'example.com' }).getByText('Manage').click();
  await page.getByRole('button', { name: 'Remove Webhook' }).click();
  const asking = page.getByText('Stop sending alerts to Webhook?');
  await expect(asking).toBeVisible();

  const removing = await holdFirst(page, '/api/tools/remove_alert_channel');
  await page.getByRole('button', { name: 'Remove', exact: true }).focus();
  await page.keyboard.press('Enter');
  const removeAnswer = await removing.arrived;
  const keep = page.getByRole('button', { name: 'Keep it' });
  await page.keyboard.press('Tab');
  await expect(keep).toBeFocused();
  await expect(keep).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(asking).toBeVisible();
  await expect(page.getByRole('button', { name: 'Removing…' })).toBeVisible();

  // It holds up only its own page: General still saves (re-check of #143, 3).
  await settingsNav(page).getByRole('link', { name: 'General' }).click();
  const retention = page.getByLabel('Keep audit log entries for');
  await expect(retention).toBeEnabled();
  await retention.fill('95');
  const sent = page.waitForRequest('**/api/tools/update_org_settings');
  await retention.blur();
  await sent;
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await removeAnswer.continue();
  await expect(page.getByText('Webhook removed')).toBeVisible();
  await settingsNav(page).getByRole('link', { name: 'Notifications' }).click();
  await expect(page.getByRole('button', { name: 'Add webhook' })).toBeVisible();
});

test("a refused sign-out of another session says why, on that session's row (review of #143, 6)", async ({ page, browser }) => {
  const email = `e2e-settings-sessions-${Date.now()}@example.com`;
  await signInAs(page, email, '192.0.2.45');
  await createOrg(page, 'Northside Library', '192.0.2.45');
  const elsewhere = await browser.newContext();
  await signInAs(await elsewhere.newPage(), email, '192.0.2.46');
  await page.goto('/account');
  await hydrated(page);
  const other = page
    .getByRole('region', { name: "Where you're signed in" })
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: 'Sign out' }) });
  await expect(other).toHaveCount(1);
  await page.route('**/api/auth/revoke-session', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'FORBIDDEN', message: 'That session cannot be signed out from here.' }),
    }),
  );
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByRole('alert')).toHaveText('That session cannot be signed out from here.');
  await expect(other.getByRole('button', { name: 'Sign out' })).not.toHaveAttribute('aria-disabled');
  await elsewhere.close();
});

test("settings fields that save or show at once, or hold a URL or an email, are disabled in the server's HTML, until the page has hydrated (#136)", async ({
  page,
}) => {
  // A page hydrates after the app (body[data-hydrated]): a controlled field changed in between was
  // set back by React, the change lost (a member's role saved again as it was); a form submitted
  // in between was the browser's own submit.
  const email = `e2e-settings-server-${Date.now()}@example.com`;
  await signInAs(page, email, '192.0.2.35');
  await createOrg(page, 'Northside Library', '192.0.2.35');
  const pages: [path: string, names: string[]][] = [
    ['/settings/general', ['Name', 'Always on', 'Set hours']],
    ['/settings/screens', ['From', 'Alert after']],
    ['/settings/members', ['Emails, separated by commas', 'Send invites', `Role for ${email}`]],
    [
      '/settings/notifications',
      ['Slack incoming-webhook URL', 'Connect Slack', 'Webhook URL', 'Add webhook', 'Email for: A screen goes offline, and when it is back'],
    ],
    ['/account', ['Name', 'Light', 'Dark', 'System']],
  ];
  for (const [path, names] of pages) {
    // A role's select is drawn twice, a menu and the native one, each with the `aria-label`.
    const drawn = (n: string) => (n.startsWith('Role for') ? [true, true] : [true]);
    expect(await disabledOnServer(page, path, names), path).toEqual(Object.fromEntries(names.map((n) => [n, drawn(n)])));
  }
  // Rendered by the server, they are enabled once the page has hydrated.
  await page.goto('/settings/general');
  await hydrated(page);
  await expect(page.getByRole('radio', { name: 'Set hours' })).toBeEnabled();
  await page.goto('/settings/members');
  await hydrated(page);
  await expect(page.getByRole('combobox', { name: `Role for ${email}` })).toBeEnabled();
  await expect(page.getByLabel('Emails, separated by commas')).toBeEnabled();
  await page.goto('/settings/notifications');
  await hydrated(page);
  await expect(page.getByLabel('Webhook URL', { exact: true })).toBeEnabled();
  await page.goto('/account');
  await hydrated(page);
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeEnabled();
});

test('a form that holds a URL or an email, submitted before the page has hydrated, posts: the page comes back with none of it in its URL', async ({
  page,
  browser,
}) => {
  // As a GET, the browser's own submit put a Slack or webhook URL, or invitees' emails, in the
  // page's URL: the address bar, history, a Referer and the Worker's request logs (#139's review).
  await signInAs(page, `e2e-settings-post-${Date.now()}@example.com`, '192.0.2.36');
  await createOrg(page, 'Northside Library', '192.0.2.36');
  // Without script the page stays as the server sent it, as before hydration. Its fieldsets' gate
  // is taken off, so the form submits as one would that the gate did not hold.
  const context = await browser.newContext({ javaScriptEnabled: false });
  await context.addCookies(await page.context().cookies());
  const early = await context.newPage();
  await early.route(/\/settings\/(notifications|members|ai)$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replaceAll('<fieldset disabled=""', '<fieldset') });
  });
  const forms = [
    { path: '/settings/notifications', field: 'Webhook URL', button: 'Add webhook', value: 'https://example.com/hooks/tok_SECRET136' },
    { path: '/settings/members', field: 'Emails, separated by commas', button: 'Send invites', value: 'sam-secret136@example.com' },
    { path: '/settings/ai', field: 'API key', button: 'Save key', value: 'sk-ant-SECRET136-0000000000000000' },
  ];
  for (const { path, field, button, value } of forms) {
    await early.goto(path);
    await early.getByLabel(field, { exact: true }).fill(value);
    const sent = early.waitForRequest((r) => r.isNavigationRequest());
    await early.getByRole('button', { name: button }).click();
    const request = await sent;
    // Sent in the body, and answered with the page again, by GET.
    expect(request.method(), path).toBe('POST');
    expect(request.postData(), path).toContain(encodeURIComponent(value));
    const answer = await request.response();
    expect(answer?.status(), path).toBe(303);
    expect(answer?.headers().location, path).toBe(path);
    await expect(early.getByLabel(field, { exact: true })).toHaveValue('');
    expect(new URL(early.url()).pathname + new URL(early.url()).search, path).toBe(path);
  }
  await context.close();
  // Account and sign-in post too; their answer echoes nothing.
  for (const path of ['/account', '/sign-in?redirect=%2Fscreens']) {
    const res = await page.request.post(path, { form: { name: 'Sam', email: 'sam@example.com', code: '123456' }, maxRedirects: 0 });
    expect(res.status(), path).toBe(303);
    expect(res.headers().location, path).toBe(path);
    expect(await res.text(), path).toBe('');
  }
});

test('an owner saves an Anthropic key, tests it against the stub, chooses models and a ceiling; the key never comes back (#261)', async ({ page }) => {
  await signInAs(page, `e2e-settings-ai-${Date.now()}@example.com`, '192.0.2.151');
  await createOrg(page, 'Quay Street Bakery', '192.0.2.151');
  await page.goto('/settings/ai');
  await hydrated(page);
  await expect(page.getByText('the agent uses SignForge’s demo model', { exact: false })).toBeVisible();
  await axe(page);
  await shots(page, '96-settings-ai-demo');

  // A key the provider refuses is saved, and its test says why.
  const key = page.getByLabel('API key', { exact: true });
  await key.fill('sk-ant-e2e-not-the-stub-key-0000000000-Zz99');
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText('••••••••Zz99')).toBeVisible();
  await expect(page.getByText('Not tested yet')).toBeVisible();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Anthropic refused the key' })).toBeVisible();

  // The right key: the test lists the models, which become the choices.
  const replace = page.getByLabel('Replace the API key');
  await replace.fill(ANTHROPIC_STUB_KEY);
  await page.getByRole('button', { name: 'Save provider' }).click();
  await expect(page.getByText(`••••••••${ANTHROPIC_STUB_KEY.slice(-4)}`)).toBeVisible();
  await expect(replace).toHaveValue('');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText(/^Connected, checked/)).toBeVisible();
  await choose(page.getByRole('combobox', { name: 'Fast model' }), ANTHROPIC_STUB_MODELS[0]!);
  await choose(page.getByRole('combobox', { name: 'Capable model' }), ANTHROPIC_STUB_MODELS[1]!);
  await page.getByLabel('Daily ceiling for the whole organization').fill('300');
  // Each choice saved as it was made; the ceiling once it is left (#366).
  const ceiling = page.waitForRequest((r) => r.url().endsWith('/api/tools/save_ai_provider') && r.postDataJSON().dailyTurnCeiling === 300);
  await page.getByLabel('Daily ceiling for the whole organization').blur();
  expect((await (await ceiling).response())?.status()).toBe(200);
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  // A choice that gets no answer is said with Try again, which saves it (#479).
  await page.route('**/api/tools/save_ai_provider', (route) => route.abort('internetdisconnected'));
  await choose(page.getByRole('combobox', { name: 'Capable model' }), ANTHROPIC_STUB_MODELS[0]!);
  const failed = page.getByRole('alert').filter({ hasText: 'Could not reach SignForge' });
  await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible();
  await page.unroute('**/api/tools/save_ai_provider');
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await expect(failed).toHaveCount(0);
  await choose(page.getByRole('combobox', { name: 'Capable model' }), ANTHROPIC_STUB_MODELS[1]!);
  await expect(page.getByText(/^Saved \d/)).toBeVisible();

  // Kept, and the key is in no page, read or audit row.
  await page.reload();
  await hydrated(page);
  await expect(page.getByRole('combobox', { name: 'Fast model' })).toHaveText(ANTHROPIC_STUB_MODELS[0]!);
  await expect(page.getByLabel('Daily ceiling for the whole organization')).toHaveValue('300');
  expect(await page.content()).not.toContain(ANTHROPIC_STUB_KEY);
  expect(JSON.stringify(await tool(page, 'get_ai_provider', {}))).not.toContain(ANTHROPIC_STUB_KEY);
  expect(JSON.stringify(await tool(page, 'list_audit_log', {}))).not.toContain(ANTHROPIC_STUB_KEY);
  await axe(page);
  await shots(page, '97-settings-ai-key');

  // Remove asks first, then the org is back on the demo model.
  await page.getByRole('button', { name: 'Remove key' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('the agent uses SignForge’s demo model', { exact: false })).toBeVisible();
  expect(await tool(page, 'get_ai_provider', {})).toEqual({ provider: null });
});

test('an owner saves an OpenAI-compatible endpoint, its address checked, tests it against the stub and sees what it supports (#262)', async ({ page }) => {
  await signInAs(page, `e2e-settings-endpoint-${Date.now()}@example.com`, '192.0.2.152');
  await createOrg(page, 'Lantern Lane Grocers', '192.0.2.152');
  await page.goto('/settings/ai');
  await hydrated(page);
  await page.getByRole('radio', { name: 'OpenAI-compatible endpoint' }).check();
  const address = page.getByLabel('Endpoint address');
  await expect(address).toBeVisible();

  // An address that is not public https is refused where it enters, and nothing is saved.
  await address.fill('http://models.example.com/v1');
  await page.getByLabel('API key', { exact: true }).fill(ENDPOINT_STUB_KEY);
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'the endpoint must be https' })).toBeVisible();
  expect(await tool(page, 'get_ai_provider', {})).toEqual({ provider: null });

  // A public https base: saved with what its owner says it supports. Images only, so Fill says it cannot run.
  await address.fill('https://models.example.com/v1/');
  await page.getByLabel('Its models take images').check();
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText('https://models.example.com/v1', { exact: true })).toBeVisible();
  await expect(page.getByText('Images: yes · JSON-schema output: no')).toBeVisible();
  await expect(page.getByText('Fill from a flyer, photo or link needs both')).toBeVisible();

  // The stub's /v1/models takes the key, and its models become the choices.
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText(/^Connected, checked/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Fast model' }).click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['Not chosen', ...ENDPOINT_STUB_MODELS]);
  await page.keyboard.press('Escape');

  // Both features: Fill's note goes. The saved key is kept, as the address did not change.
  await page.getByLabel('It returns output to a JSON schema (response_format json_schema)').check();
  await page.getByRole('button', { name: 'Save provider' }).click();
  await expect(page.getByText('Images: yes · JSON-schema output: yes')).toBeVisible();
  await expect(page.getByText('Fill from a flyer, photo or link needs both')).toHaveCount(0);

  // A new address needs the key again.
  await page.getByLabel('Endpoint address').fill('https://elsewhere.example.net/v1');
  await page.getByRole('button', { name: 'Save provider' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'a new baseUrl needs the apiKey again' })).toBeVisible();
  expect(await tool(page, 'get_ai_provider', {})).toMatchObject({ provider: { baseUrl: 'https://models.example.com/v1' } });

  // A key the endpoint refuses, at a new address, says so in the endpoint's words.
  await page.getByLabel('Replace the API key').fill('sk-e2e-not-the-endpoint-key-0000000000-Zz99');
  await page.getByRole('button', { name: 'Save provider' }).click();
  await expect(page.getByText('https://elsewhere.example.net/v1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The endpoint refused the key' })).toBeVisible();

  expect(await page.content()).not.toContain(ENDPOINT_STUB_KEY);
  expect(JSON.stringify(await tool(page, 'list_audit_log', {}))).not.toContain(ENDPOINT_STUB_KEY);
  await axe(page);
  await shots(page, '98-settings-ai-endpoint');
});

test("after someone else's change and Reload, the model choices show what is there now, and the next change keeps it (review of #466)", async ({ page }) => {
  const [M0, M1] = ANTHROPIC_STUB_MODELS as [string, string];
  await signInAs(page, `e2e-settings-ai-reload-${Date.now()}@example.com`, '192.0.2.199');
  await createOrg(page, 'Linden Lane Bakery', '192.0.2.199');
  await page.goto('/settings/ai');
  await hydrated(page);
  await page.getByLabel('API key', { exact: true }).fill(ANTHROPIC_STUB_KEY);
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText(`••••••••${ANTHROPIC_STUB_KEY.slice(-4)}`)).toBeVisible();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText(/^Connected, checked/)).toBeVisible();
  await choose(page.getByRole('combobox', { name: 'Fast model' }), M0);
  // It says so quietly, where the choices are.
  await expect(page.getByText(/^Saved \d/)).toBeVisible();

  // Someone else chooses the other fast model; this tab, on the version it read, chooses a capable model: refused.
  await tool(page, 'save_ai_provider', { provider: 'anthropic', fastModel: M1 });
  await choose(page.getByRole('combobox', { name: 'Capable model' }), M1);
  const conflict = page.getByRole('alert').filter({ hasText: 'This changed since you opened it.' });
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByRole('combobox', { name: 'Fast model' })).toHaveText(M1);

  // The next change builds on theirs.
  const next = page.waitForResponse((r) => r.url().endsWith('/api/tools/save_ai_provider'));
  await page.getByLabel('Daily ceiling for the whole organization').fill('50');
  await page.getByLabel('Daily ceiling for the whole organization').blur();
  expect((await next).status()).toBe(200);
  expect((await tool(page, 'get_ai_provider', {})).provider).toMatchObject({ fastModel: M1, dailyTurnCeiling: 50 });
});
