/**
 * An org's name is shown in invitation emails, to people who are not yet members. So it holds no link or email
 * address a mail client would make clickable, and no character that hides or reorders text (./client-names.ts).
 * Checked on create and on rename; names stored before this rule are shown as they are, cut short.
 */
import { HIDDEN } from './client-names';

/** A scheme, `www.`, an `@`, or a dotted host such as `example.com` or `evil.example/restore`. */
const LINK = /:\/\/|\bwww\.|@|[\p{L}\p{N}-]\.\p{L}{2,}/iu;

/** Why an org may not be named `name`, or undefined if it may. */
export function orgNameRefusal(name: string): string | undefined {
  if (HIDDEN.test(name)) return 'An organization name must not contain control, format or invisible characters.';
  if (LINK.test(name)) return 'An organization name must not contain a link, a web address or an email address.';
  return undefined;
}
