import type { PairHandoffResponse } from '@signforge/contract';
import { overLimit } from './labels';
import { screenView } from './screens';
import { defineTool, type PairDirectory, ToolError } from './tool';
import { outputs } from './outputs';
import { inputs } from './inputs';

const notOpen = (code: string) => new ToolError('not_found', `pairing code ${code} is not open: check it, or restart the screen for a new one`);

/** The default pairing server's answer for a code, as this claim's refusal when it is not the screen. */
async function handOff(directory: PairDirectory, code: string, token: string | undefined): Promise<PairHandoffResponse | undefined> {
  const answer = await directory.handoff(code, token);
  if (answer === 'not-open') return undefined;
  if (answer === 'token-required')
    throw new ToolError('rate_limited', "the default pairing server takes typed codes only from the screen's QR code for now: open the link in the QR code");
  if (answer === 'rate-limited') throw new ToolError('rate_limited', 'too many pairing claims reached the default pairing server; wait a minute and try again');
  if (answer === 'unavailable') throw new ToolError('unavailable', 'the default pairing server could not be reached; try again');
  return answer;
}

const claimScreen = defineTool({
  name: 'claim_screen',
  description:
    "Pair a screen: claim the code it shows, creating the screen in this organization with the given name and settings. The screen collects its credential on its next poll (within seconds) and starts playing what is published to it. A code works once, for 15 minutes. Claims are rate limited, right or wrong, so a code cannot be guessed. A code from SignForge's default pairing server works too; pass the token from the screen's QR code link when you have it. Pass an idempotencyKey so a retry cannot pair twice. Returns { screen }.",
  scope: 'screens:manage',
  minRole: 'editor',
  mutates: true,
  // A pairing code can be planted in content an agent reads, and the device it pairs gets every publish (review of #419).
  people: true,
  idempotent: true,
  needs: ['rateLimit'],
  input: inputs.claim_screen,
  output: outputs.claim_screen,
  example: { code: 'ABC234', name: 'Lobby', timezone: 'Europe/London', orientation: 'landscape' },
  target: (_input, output) => (output ? { kind: 'screen', id: output.screen.id } : undefined),
  handler: async ({ org, input, write, blobs, services: { rateLimit, pairDirectory } }) => {
    // Counted before the code is looked at, so right and wrong guesses cost the same.
    if (!(await rateLimit('pairing_claim'))) throw new ToolError('rate_limited', 'too many pairing claims; wait a minute and try again');
    const now = Date.now();
    // One answer for unknown, expired and already claimed: a claim learns nothing about other orgs' codes.
    const local = await org.pairing.open(input.code, now);
    // Not ours: the default pairing server may have given it out (docs/proposals/screen-server.md).
    const handedIn = local || !pairDirectory ? undefined : await handOff(pairDirectory, input.code, input.token);
    const kind = local ?? handedIn?.kind;
    if (!kind) throw notOpen(input.code);
    const screen = write(
      org.screens.stage.insert({
        name: input.name,
        kind,
        timezone: input.timezone,
        orientation: input.orientation,
        locale: input.locale ?? null,
        displayHoursJson: input.displayHours ? JSON.stringify(input.displayHours) : null,
        placeJson: input.place ? JSON.stringify(input.place) : null,
      }),
    );
    // After the screen: the code references it. Fails the whole batch if another claim won the code.
    write(
      handedIn
        ? org.pairing.stage.handedIn({ code: input.code, handoffHash: handedIn.handoffHash, kind, screenId: screen.id, now })
        : org.pairing.stage.claim(input.code, screen.id, now),
    );
    const labels = input.labels ?? {};
    if (Object.keys(labels).length) {
      const change = { set: labels, remove: [] };
      const over = overLimit(await org.screens.labels.list(), [{ screenId: screen.id, ...change }]);
      if (over) throw over;
      write(await org.screens.labels.stage.update([screen.id], change, { newScreen: true }));
    }
    return { screen: await screenView(org, screen, blobs, Date.now(), [], undefined, labels) };
  },
  // A guard failed the batch: another claim took the code (or it expired) since `open`, or another change took the org past its label keys.
  refuseFailedCommit: async ({ org, input }) =>
    (await org.pairing.open(input.code, Date.now()))
      ? // Only the org's keys can have moved: no other change reaches the new screen. Any id not stored stands for it.
        input.labels && overLimit(await org.screens.labels.list(), [{ screenId: 'scr_claimed', set: input.labels, remove: [] }])
      : notOpen(input.code),
});

export const pairingTools = [claimScreen];
