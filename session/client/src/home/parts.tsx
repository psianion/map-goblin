// The components the table's home, opened campaign, host and join pages share: the theme
// switch, the way back, the state chip, the code box, the pictures and the footer.

import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Button, Tooltip, TooltipContent, TooltipTrigger, cn, useTheme } from '@dnd/ui';
import { ArrowLeft, Moon, Sun } from '@dnd/ui/icons';
import { navigate } from '../router';
import { startDiscordSignIn } from '../session/auth';
import { inviteLink } from '../shell/top/inviteCode';
import { BIG_INK, BIG_OUTLINE, DOTS, FOCUS, SMALL_DOTS, moveInPlace, onAppLink } from './look';
import { useAuthedPicture } from './useAuthedPicture';

const SOURCE_URL = 'https://github.com/psianion/map-goblin';

/** An icon-only control, or a mark, and its name, shown on hover and on focus. */
export function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const label = theme === 'dark' ? 'Light mode' : 'Dark mode';
  return (
    <Tip label={label}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        data-testid="home-theme-toggle"
        onClick={toggle}
        className={cn('size-11 border border-transparent text-text-2 hover:border-line hover:bg-panel hover:text-text [&_svg]:size-4', FOCUS)}
      >
        {theme === 'dark' ? <Sun aria-hidden strokeWidth={1.75} /> : <Moon aria-hidden strokeWidth={1.75} />}
      </Button>
    </Tip>
  );
}

/** "All games": back to the home page. */
export function BackHome() {
  return (
    <a
      href="/"
      data-testid="home-back"
      onClick={onAppLink('/', moveInPlace)}
      className={cn('inline-flex min-h-11 items-center gap-2 self-start rounded-key text-[13px] text-text-2 hover:text-text', FOCUS)}
    >
      <ArrowLeft aria-hidden strokeWidth={1.75} className="size-4" />
      All games
    </a>
  );
}

/** The small label over a card's title: "Live now" with its dot, or a plain state. */
export function StateChip({ live, children }: { live?: boolean; children: ReactNode }) {
  return (
    <span
      data-testid="state-chip"
      className="inline-flex items-center gap-1.5 self-start rounded-key border border-line-strong px-[7px] py-1 font-mono text-[10px] leading-none tracking-[0.08em] text-text-2 uppercase"
    >
      {live && <span aria-hidden className="size-1.5 rounded-pill bg-ink" />}
      {children}
    </span>
  );
}

/** A status line still waiting on its server: a bar the width of a short sentence. */
export function StatusSkeleton() {
  return (
    <span data-testid="status-checking" className="my-0.5 block h-3 w-32 animate-pulse rounded-key bg-panel-3 motion-reduce:animate-none">
      <span className="sr-only">Checking</span>
    </span>
  );
}

/** Six characters, upper-cased as they are typed, to `/join/CODE`. `large` is the first visit's. */
export function CodeForm({ large }: { large?: boolean }) {
  const [code, setCode] = useState('');
  const whole = code.length === 6;
  const label = (
    <label htmlFor="home-code" className="text-[12px] text-text-2">
      Invite code
    </label>
  );
  const input = (
    <input
      id="home-code"
      value={code}
      maxLength={6}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s/g, ''))}
      className={cn(
        'box-border rounded-control border border-line-strong bg-panel font-mono text-text uppercase outline-none',
        FOCUS,
        large ? 'h-14 min-w-0 flex-1 px-4 text-[22px] tracking-[0.3em]' : 'h-11 w-[136px] px-3 text-[15px] tracking-[0.14em]',
      )}
    />
  );
  const join = (
    <Button type="submit" disabled={!whole} className={large ? cn(BIG_INK, 'h-14 px-6 text-[15px]') : BIG_OUTLINE}>
      Join
    </Button>
  );
  return (
    <form
      data-testid="home-code-form"
      className={large ? 'flex flex-col gap-1.5' : 'flex items-end gap-2'}
      onSubmit={(e) => {
        e.preventDefault();
        if (whole) navigate(`/join/${code}`);
      }}
    >
      {large ? (
        <>
          {label}
          <span className="flex gap-2">
            {input}
            {join}
          </span>
        </>
      ) : (
        <>
          <span className="flex flex-col gap-1.5">
            {label}
            {input}
          </span>
          {join}
        </>
      )}
    </form>
  );
}

/** Puts the table's join link on the clipboard and says so on the button for a moment. */
export function CopyLink({ code, label, className, testId }: { code: string; label: string; className: string; testId: string }) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 1600);
    return () => clearTimeout(t);
  }, [said]);
  return (
    <Button
      type="button"
      data-testid={testId}
      className={className}
      onClick={() => {
        const done = navigator.clipboard?.writeText(inviteLink(code));
        if (!done) return setSaid('Could not copy');
        void done.then(
          () => setSaid('Copied'),
          () => setSaid('Could not copy'),
        );
      }}
    >
      <span aria-live="polite">{said ?? label}</span>
    </Button>
  );
}

/** A picture fetched with a token, or the dotted ground while there is none. */
export function AuthedPicture({ src, token, className, small }: { src: string | null; token: string | null; className?: string; small?: boolean }) {
  const url = useAuthedPicture(src, token);
  return (
    <span aria-hidden data-testid="home-picture" data-image={url ? 'true' : undefined} className={cn('block overflow-hidden', small ? SMALL_DOTS : DOTS, className)}>
      {url && <img src={url} alt="" className="size-full object-cover" />}
    </span>
  );
}

/** The page's foot: games live on this browser, and Discord brings a DM's campaigns across. */
export function HomeFooter({ firstVisit, discord }: { firstVisit: boolean; discord: boolean }) {
  const signIn = (
    <button type="button" data-testid="home-discord" onClick={() => startDiscordSignIn({ dm: true })} className={cn('rounded-key text-text-2 underline', FOCUS)}>
      Sign in with Discord
    </button>
  );
  return (
    <footer data-testid="home-footer" className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-line pt-4 text-[12px] leading-[1.5] text-text-3">
      {firstVisit ? (
        <span data-testid="home-footer-note">
          Games are remembered on this browser.
          {discord && <> Played on another browser? {signIn} to bring your campaigns here.</>}
        </span>
      ) : (
        <span data-testid="home-footer-note">
          Games are remembered on this browser.
          {discord && <> {signIn} to bring your campaigns to another one.</>}
        </span>
      )}
      <a href={SOURCE_URL} target="_blank" rel="noreferrer" data-testid="home-source" className={cn('shrink-0 rounded-key text-text-2 underline', FOCUS)}>
        Source code
      </a>
    </footer>
  );
}
