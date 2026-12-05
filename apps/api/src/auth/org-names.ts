/**
 * An org's name is shown in invitation emails, to people who are not yet members. It holds no character that hides or
 * reorders text or breaks a line (./client-names.ts): that is refused on create and on rename. A name that reads as a
 * link or an address, such as `Node.js Meetup`, is a fine name, but a mail client would make it clickable, so an
 * invitation leaves it out (`invitedOrgLine`): it is shown as plain text everywhere else.
 */
import { HIDDEN } from './client-names';

/** A scheme, `www.`, an `@`, or a dotted host such as `example.com` or `evil.example/restore`. */
const LINK = /:\/\/|\bwww\.|@|[\p{L}\p{N}-]\.\p{L}{2,}/iu;

/** Longest an org's name is shown in an invitation email, in characters as a person counts them. */
const INVITE_ORG_NAME_MAX = 60;

/** Why an org may not be named `name`, or undefined if it may. */
export function orgNameRefusal(name: string): string | undefined {
  if (HIDDEN.test(name)) return 'An organization name must not contain control, format or invisible characters.';
  return undefined;
}

/**
 * The org's name as an invitation shows it: cut to `INVITE_ORG_NAME_MAX` characters, never inside one, and left out if
 * it could be a link or holds a character a name stored before the rule may.
 */
export function invitedOrgLine(name: string): string {
  if (orgNameRefusal(name) || LINK.test(name)) return '';
  const characters = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name)].map((s) => s.segment);
  const short = characters.length > INVITE_ORG_NAME_MAX ? `${characters.slice(0, INVITE_ORG_NAME_MAX - 1).join('')}…` : name;
  return `Organization: ${short}\n\n`;
}
