import { useState, type ReactNode } from 'react';
import { Button, Caption, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dnd/ui';
import { resetScene, resetSession } from '../../session/auth';
import { followNewSession, useSessionStore } from '../../session/store';

interface ResetConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testId: string;
  title: string;
  lead: ReactNode;
  goes: string;
  stays: string;
  confirmLabel: string;
  /** Resolves once done; a throw is shown in the box as it is. */
  onConfirm: () => Promise<void>;
}

/**
 * The table reset confirm box: what goes, what stays, and a red button. Cancel holds the
 * focus so a stray Enter never resets; the box stays put while the server works.
 */
function ResetConfirm({ open, onOpenChange, testId, title, lead, goes, stays, confirmLabel, onConfirm }: ResetConfirmProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = (next: boolean) => {
    if (busy) return;
    if (!next) setError(null);
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="w-[360px]" data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{lead}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <Caption>Goes</Caption>
          <p className="text-xs text-text-2" data-testid={`${testId}-goes`}>
            {goes}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Caption>Stays</Caption>
          <p className="text-xs text-text-2" data-testid={`${testId}-stays`}>
            {stays}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" autoFocus disabled={busy} onClick={() => close(false)}>
            Cancel
          </Button>
          <Button
            className="bg-danger text-on-ink hover:bg-danger hover:opacity-90"
            data-testid={`${testId}-confirm`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
                setBusy(false);
                onOpenChange(false);
              } catch (e) {
                setBusy(false);
                setError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Reset this map (table reset, Part A): the live map back to the map as published, the table to the lobby. */
export function ResetMapDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const name = useSessionStore((s) => {
    const session = s.session;
    return session?.scenes.find((sc) => sc.id === session.activeSceneId)?.name ?? null;
  });
  return (
    <ResetConfirm
      open={open}
      onOpenChange={onOpenChange}
      testId="reset-map"
      title="Reset this map?"
      lead={
        <>
          {name ?? 'This map'} goes back to the map as you published it. The table goes back to the lobby, so the next
          group picks characters and starts in the party start area.
        </>
      }
      goes="Explored fog, opened doors, lights you changed, fired traps and encounters, every token on this map (player characters too) and every journal card you have published."
      stays="Your party start area, placed sounds, DM pins and fog settings."
      confirmLabel="Reset map"
      onConfirm={async () => {
        const { session, token } = useSessionStore.getState();
        if (!session?.activeSceneId || !token) throw new Error('Not connected to a table.');
        await resetScene(session.activeSceneId, token);
      }}
    />
  );
}

/**
 * Reset session (table reset, Part B): every map back to Start, this session ended and a new
 * one opened. The DM's seat moves straight into the new lobby, where the Invite card shows the new link.
 */
export function ResetSessionDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <ResetConfirm
      open={open}
      onOpenChange={onOpenChange}
      testId="reset-session"
      title="Reset the session?"
      lead="Every map goes back to how it stood when you pressed Start. This session ends for everyone, and a new one opens in the lobby with a new invite link."
      goes="Everything played since Start: explored fog, opened doors, changed lights, fired traps and encounters, moved tokens and published journal cards. Every player character is removed, every saved seat is cleared, and the old invite link stops working."
      stays="Your setup as it was at Start (lights, doors, placed monsters, fog), the characters in your library and this session's replay."
      confirmLabel="Reset session"
      onConfirm={async () => {
        const { session, token } = useSessionStore.getState();
        if (!session || !token) throw new Error('Not connected to a table.');
        const next = await resetSession(session.sessionId, token);
        followNewSession(next.inviteCode);
      }}
    />
  );
}
