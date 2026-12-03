import { Input } from '~/components/ui/input';

/** What everyone in the org sees an account as, in place of its address (#726). */
export function NicknameField({ id, value, onChange, label }: { id: string; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="flex max-w-sm flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        value={value}
        maxLength={60}
        placeholder="Front desk calendar"
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(e.target.value)}
        className="md:text-md"
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        Everyone sees this name. Only editors and owners see the account’s address.
      </p>
    </div>
  );
}
