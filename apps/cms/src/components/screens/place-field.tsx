/**
 * A screen's place (#241), in the pairing form and the screen's settings: a place picked from `find_places`, shown with
 * its time zone, changed by searching again or cleared. A place in another time zone than the screen's offers that zone;
 * nothing switches unless the person takes it. State and actions: `typeScreenPlace` and `chooseScreenPlace`
 * (src/state/screens.ts).
 */
import type { ScreenPlace } from '@signforge/compiler/weather';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { placeName } from '~/lib/live-data';
import { useAppStore } from '~/state/provider';
import { placeSearchOf, type PlaceFor } from '~/state/screens';

const zoneWords = (zone: string) => zone.replaceAll('_', ' ');

export function PlaceField({
  form,
  id,
  place,
  timezone,
  onUseZone,
}: {
  form: PlaceFor;
  id: string;
  place: ScreenPlace | null;
  /** The screen's time zone as the form has it now. */
  timezone: string;
  onUseZone: (timezone: string) => void;
}) {
  const search = useAppStore((s) => placeSearchOf(s.screens, form));
  const typePlace = useAppStore((s) => s.typeScreenPlace);
  const choose = useAppStore((s) => s.chooseScreenPlace);
  return (
    <div className="grid gap-2">
      <label htmlFor={`${id}-place`} className="text-sm font-medium">
        Place
      </label>
      {place && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>
            <span className="font-medium">{place.name}</span> <span className="text-muted-foreground">· {zoneWords(place.timezone)}</span>
          </span>
          <Button type="button" variant="link" size="sm" className="h-auto px-0 underline" onClick={() => choose(form, null)}>
            Clear place
          </Button>
        </div>
      )}
      {place && place.timezone !== timezone && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted px-3 py-2 text-sm">
          <span>
            {place.name} is in {zoneWords(place.timezone)}; this screen's time zone is {zoneWords(timezone)}.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => onUseZone(place.timezone)}>
            Use {zoneWords(place.timezone)}
          </Button>
        </div>
      )}
      <Input
        id={`${id}-place`}
        type="search"
        autoComplete="off"
        value={search.query}
        placeholder={place ? 'Search for another place' : 'Search for a city or town'}
        onChange={(e) => typePlace(form, e.target.value)}
        aria-describedby={`${id}-place-help`}
      />
      <p id={`${id}-place-help`} className="text-xs text-muted-foreground">
        Where the screen is. Weather spots on "Each screen's place" show its forecast here, from the next publish. Optional.
      </p>
      {/* Kept in the accessibility tree while empty (hidden from sight only), so its first message is announced. */}
      <p role="status" className="text-sm text-muted-foreground empty:sr-only">
        {search.searching ? 'Looking…' : search.places?.length === 0 ? 'No place by that name.' : ''}
      </p>
      {search.error && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {search.error}
        </p>
      )}
      {!search.searching && search.places && search.places.length > 0 && (
        <ul aria-label="Places found" className="flex flex-col gap-1.5">
          {search.places.map((p) => (
            <li key={p.id}>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-10 w-full justify-start py-2 text-left whitespace-normal"
                onClick={() => choose(form, p)}
              >
                {placeName(p)}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
