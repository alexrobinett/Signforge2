/**
 * A template's fit report (#456). Its own entry point, so templates that do not report keep their bundles byte for byte.
 */
import type { TemplateMessage } from '@signforge/contract';
import { PROTOCOL_VERSION } from '@signforge/contract/frame';

/**
 * Say that the template drew `fields`' text at `scale` of its size, 0 to 1, to fit them. Call it after `ready`: from
 * `play`, as Alert does. A field's latest report wins, so report 1 for a field that fits again. Playback ignores it;
 * the editor warns on a field below 0.6, so its author can shorten the copy before publishing.
 */
export function reportFit(fields: string[], scale: number): void {
  const m: TemplateMessage = { sf: PROTOCOL_VERSION, type: 'fit', fields, scale };
  parent.postMessage(m, '*');
}
