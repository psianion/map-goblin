import { useState, type ReactNode } from 'react';
import { cn } from '@dnd/ui';

/**
 * A seat's Discord picture, or `fallback` (initials, the seat colour) when it has none or the
 * picture does not load. Decorative: the seat's name always sits beside it.
 */
export function DiscordAvatar({ src, fallback, className }: { src?: string; fallback: ReactNode; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      data-testid="discord-avatar"
      className={cn('shrink-0 rounded-pill bg-panel-2 object-cover', className)}
      onError={() => setFailed(true)}
    />
  );
}
