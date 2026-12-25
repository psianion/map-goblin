import { cn } from '@dnd/ui';

/** `Goblin Skirmisher 2` as its name and its number, or null for a name that ends in none. */
function splitNumber(name: string): { base: string; number: string } | null {
  const m = / (\d{1,9})$/.exec(name);
  return m ? { base: name.slice(0, m.index), number: m[1]! } : null;
}

/**
 * A token's name in a narrow place. Cut short, a numbered name keeps its number
 * ("Goblin Skirmi… 2"): the number is what tells three goblins apart.
 */
export function NumberedName({ name, className }: { name: string; className?: string }) {
  const split = splitNumber(name);
  if (!split) return <span className={cn('truncate', className)}>{name}</span>;
  return (
    <span className={cn('flex min-w-0', className)} title={name}>
      <span className="truncate">{split.base}</span>
      <span className="shrink-0 whitespace-pre"> {split.number}</span>
    </span>
  );
}
