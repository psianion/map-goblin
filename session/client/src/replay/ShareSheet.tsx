// The Share panel (replay-editor plan §4.1): what players will and will not see, the players' cut
// played on this page, and the link once there is one. It stands where the Chapters and the Log do.

import { useEffect, useState, type ReactNode } from 'react';
import { Button, Caption, FloatBox, IconKeyButton, Input, PanelHeader, PrimaryButton, SecondaryButton, Switch } from '@dnd/ui';
import { Check, Copy, X, type LucideIcon } from '@dnd/ui/icons';
import { editsBetween } from '@dnd/mechanics/record/edits';
import { closeSheet } from '../shell/sheets/registry';
import { usePlayer } from './player';
import { linkOf, shareNight, stopSharing, type ShareInfo } from './share';
import { Tip } from './Tip';

const SEE = [
  'The story as you edited it, with your cards and chapter names',
  'The floors the party was on, as far as they explored',
  'Every roll and handout the whole party was shown',
  "Everyone's character name and picture",
];
const NOT = [
  'Monsters that were hidden or under fog',
  'Hit points and armour class the table never showed',
  'Traps, and secret doors nobody found',
  'Your pins and hidden rolls',
  'Rolls and handouts only one player was shown',
  'Maps you never opened, and rooms nobody saw',
  "Your players' Discord names and pictures",
];

const ROW = 'border-t border-line px-3 py-3';

function List({ title, icon: Icon, lines }: { title: string; icon: LucideIcon; lines: readonly string[] }) {
  return (
    <div className={`flex flex-col gap-2 ${ROW}`}>
      <Caption>{title}</Caption>
      <ul className="flex flex-col gap-1.5">
        {lines.map((words) => (
          <li key={words} className="flex gap-2 text-xs leading-snug text-text-2">
            <Icon aria-hidden strokeWidth={1.75} className="mt-px size-3.5 shrink-0 text-text-3" />
            <span>{words}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Words on the left, what to press on the right. */
const Act = ({ words, children }: { words: ReactNode; children: ReactNode }) => (
  <div className={`flex items-center gap-3 text-xs ${ROW}`}>
    <span className="min-w-0 flex-1 leading-snug text-text-2">{words}</span>
    <span className="flex shrink-0 items-center gap-1.5">{children}</span>
  </div>
);

function CutSwitch() {
  const cut = usePlayer((s) => s.cut);
  const words =
    cut === 'loading' ? 'Getting it ready. A long night takes a moment.' : cut === 'failed' ? 'It could not be made. Try again.' : 'Play the night here exactly as they will get it.';
  return (
    <label className="flex items-center gap-3 border-t border-line px-3 py-2.5">
      <span className="min-w-0 flex-1 text-xs">
        <b className="font-medium text-text">Players' cut</b>
        <span className="mt-0.5 block leading-snug text-text-3" role="status" data-testid="share-cut-words">
          {words}
        </span>
      </span>
      <Switch
        aria-label="Players' cut"
        data-testid="share-cut"
        checked={cut === 'on' || cut === 'loading'}
        onCheckedChange={(on) => void usePlayer.getState().showCut(on)}
      />
    </label>
  );
}

function TheLink({ share }: { share: ShareInfo }) {
  const link = linkOf(share);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 1600);
    return () => clearTimeout(t);
  }, [said]);
  const at = new Date(share.updatedAt);
  const when = `${at.toLocaleDateString([], { day: 'numeric', month: 'long' })}, ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  const copy = () => {
    const done = navigator.clipboard?.writeText(link);
    if (!done) return setSaid('Could not copy');
    void done.then(
      () => setSaid('Copied'),
      () => setSaid('Could not copy'),
    );
  };
  return (
    <div className="flex flex-col gap-2 px-3 py-3">
      <Caption>The link</Caption>
      <div className="flex items-center gap-1.5">
        <Input
          readOnly
          aria-label="The link"
          data-testid="share-link"
          className="h-7 min-w-0 font-mono text-[11px] text-text-2"
          value={link.replace(/^https?:\/\//, '')}
          onFocus={(e) => e.target.select()}
        />
        <Tip words={said ?? 'Copy link'}>
          <IconKeyButton size={28} icon={said === 'Copied' ? Check : Copy} label="Copy link" data-testid="share-copy" onClick={copy} />
        </Tip>
      </div>
      <p className="text-xs leading-snug text-text-3">
        {share.updatedAt > share.createdAt ? 'Updated' : 'Shared'} {when}. Anyone who has the link can watch.
      </p>
    </div>
  );
}

export function ShareSheet() {
  const share = usePlayer((s) => s.share);
  const edits = usePlayer((s) => s.edits);
  const lastSeq = usePlayer((s) => s.sitting?.lastSeq ?? 0);
  const [doing, setDoing] = useState<'share' | 'stop' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const run = async (what: 'share' | 'stop', act: () => Promise<string | null>) => {
    setDoing(what);
    setFailed(null);
    setFailed(await act());
    setDoing(null);
    setSure(false);
  };
  const changed = share ? editsBetween(share.edits, edits) : 0;
  const wentOn = share !== null && lastSeq > share.lastSeq;
  const problem = failed && (
    <p role="alert" className={`text-xs leading-snug text-danger ${ROW}`} data-testid="share-failed">
      {failed}
    </p>
  );
  return (
    <FloatBox
      className="absolute top-16 right-16 z-30 flex max-h-[calc(100%-9rem)] w-80 flex-col overflow-hidden p-0 max-sm:right-2 max-sm:left-2 max-sm:w-auto"
      data-testid="share-sheet"
      data-chrome
      data-sheet
      role="complementary"
      aria-label="Share"
    >
      <PanelHeader title="Share" className="shrink-0">
        <Tip words="Close Share">
          <IconKeyButton size={26} icon={X} label="Close Share" onClick={closeSheet} />
        </Tip>
      </PanelHeader>
      <div className="min-h-0 overflow-y-auto">
        {share ? (
          <>
            <TheLink share={share} />
            {share.unmatched > 0 && (
              <div className={ROW}>
                <div className="rounded-control border border-line bg-panel-2 px-2.5 py-2 text-xs leading-snug" data-testid="share-unmatched">
                  <b className="font-medium text-text">
                    {share.unmatched} {share.unmatched === 1 ? 'edit does' : 'edits do'} not apply to the players' cut
                  </b>
                  <p className="mt-0.5 text-text-2">
                    {share.unmatched === 1 ? 'It changes a moment your players never saw, so the link leaves it out.' : 'They change moments your players never saw, so the link leaves them out.'}
                  </p>
                </div>
              </div>
            )}
            {(changed > 0 || wentOn) && (
              <Act
                words={
                  <>
                    <b className="block font-medium text-text" data-testid="share-changed">
                      {changed > 0 ? `${changed} ${changed === 1 ? 'edit' : 'edits'} since you shared` : 'The night went on since you shared'}
                    </b>
                    {changed > 0 ? 'The link still plays the old ones.' : 'The link still ends where it did.'}
                  </>
                }
              >
                <PrimaryButton disabled={doing !== null} data-testid="share-update" onClick={() => void run('share', () => shareNight(true))}>
                  {doing === 'share' ? 'Updating' : 'Update link'}
                </PrimaryButton>
              </Act>
            )}
            <CutSwitch />
            {problem}
            <Act words={sure ? 'Nobody who has the link can watch again.' : 'The link stops working for everyone.'}>
              {sure && (
                <Button variant="ghost" size="sm" onClick={() => setSure(false)}>
                  Keep it
                </Button>
              )}
              <SecondaryButton
                className="text-danger hover:text-danger"
                disabled={doing !== null}
                data-testid="share-stop"
                onClick={() => (sure ? void run('stop', stopSharing) : setSure(true))}
              >
                Stop sharing
              </SecondaryButton>
            </Act>
          </>
        ) : (
          <>
            <p className="px-3 py-3 text-xs leading-snug text-text-2">You get a link to this night. Anyone who has it can watch, without signing in.</p>
            <List title="Players will see" icon={Check} lines={SEE} />
            <List title="Players will not see" icon={X} lines={NOT} />
            <CutSwitch />
            {problem}
            <div className={`flex items-center gap-2 ${ROW}`}>
              <PrimaryButton disabled={doing !== null} data-testid="share-night" onClick={() => void run('share', () => shareNight(false))}>
                {doing === 'share' ? 'Making the link' : 'Share this night'}
              </PrimaryButton>
            </div>
          </>
        )}
      </div>
    </FloatBox>
  );
}
