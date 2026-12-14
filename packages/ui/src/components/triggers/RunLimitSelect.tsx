import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#shadcn/components/ui/select";

const NO_LIMIT = "none";
const CHOICES = [1, 2, 3, 5, 10, 20];
/** For new triggers: parallel agents cost money, and a busy repository can send many events at once. */
export const DEFAULT_RUN_LIMIT = 3;

const label = (limit: number | null) => (limit === null ? "No limit" : `${limit} at once`);

/** How many runs of a trigger may be active at the same time; the rest wait in its queue. */
export default function RunLimitSelect({
  id,
  value,
  disabled,
  className = "",
  onChange,
}: {
  id?: string;
  value: number | null;
  disabled?: boolean;
  className?: string;
  onChange(limit: number | null): void;
}) {
  const choices = value === null || CHOICES.includes(value) ? CHOICES : [...CHOICES, value].sort((a, b) => a - b);
  return (
    <Select
      value={value === null ? NO_LIMIT : String(value)}
      disabled={disabled}
      onValueChange={(next) => onChange(next === NO_LIMIT ? null : Number(next))}
    >
      <SelectTrigger id={id} aria-label="Runs at once" className={className}>
        <SelectValue>{label(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {choices.map((choice) => (
          <SelectItem key={choice} value={String(choice)}>
            {label(choice)}
          </SelectItem>
        ))}
        <SelectItem value={NO_LIMIT}>{label(null)}</SelectItem>
      </SelectContent>
    </Select>
  );
}
