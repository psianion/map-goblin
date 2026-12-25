// Table v2: the DM dock's Story tab, in zones: who handouts go to, the handouts with Show and Hide
// on each card (the form for a new one takes their place), the title card, a room's read-aloud with
// Share, and the journal behind one button.

import { useMemo, useRef, useState } from 'react';
import { roomLabel } from '@dnd/core/src/shared/prep';
import { CAPTION_MAX, HANDOUTS_MAX, HANDOUT_TEXT_MAX, TITLE_MAX, type Handout, type StoryState } from '@dnd/mechanics/story';
import { Button, Chip, IconKeyButton, Input, PrimaryButton, SecondaryButton, Seg, cn } from '@dnd/ui';
import { BookOpen, EyeOff, FlipHorizontal2, Image as ImageIcon, ImagePlus, Lock, Pencil, Plus, Trash2 } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import { useModuleState, useSessionStore } from '../../session/store';
import { DockPopover } from '../../shell/dock/DockPopover';
import { CARD, CARD_ON, CardRow, ColumnList, NOTE, Reason, SEG_WIDE, SMALL_PRIMARY, Zone, Zones } from '../../shell/dock/parts';
import { STORY_CARDS, STORY_COLUMNS, STORY_ZONES } from '../../shell/dock/rules';
import { useWhenHidden } from '../../shell/dock/useWhenHidden';
import { usePortraitUrl } from '../../shell/portrait';
import { withoutSupersededSeats } from '../../shell/top/roster';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { uploadArt } from '../tokens/portrait';
import { Tip } from '../sound/SoundTiles';
import { useMapRooms, useScenePrep } from '../triggers/scenePrep';
import { EVERYONE_SEES, currentAudience, setAudience, stillUp, stillUpText, useKeptAudience, useNobodyChosen, useStoryAudience } from './audience';
import { HandoutReader } from './HandoutReader';
import { openHandouts } from './openHandouts';
import { useSides } from './sides';

const send = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('story', action, payload);

const EMPTY: StoryState = { handouts: [], shown: null, titleCard: null, journal: [] };
/** One empty roster while the session is on its way, so the store never sees a fresh array per read. */
const NO_PLAYERS: readonly PlayerInfo[] = [];

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

function useStory(): StoryState {
  return useModuleState<StoryState>('story') ?? EMPTY;
}

export function StoryBody() {
  const roster = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const seats = withoutSupersededSeats(roster);
  const players = seats.filter((p) => p.role === 'player');
  useKeptAudience(players);
  return (
    <Zones data-testid="story-body">
      <GoTo players={players} />
      <Handouts seats={seats} />
      <TitleCard seats={seats} />
      <ReadAloud />
      <Journal />
    </Zones>
  );
}

function GoTo({ players }: { players: PlayerInfo[] }) {
  const audience = useStoryAudience();
  return (
    <Zone label="Handouts go to" size={STORY_ZONES.goTo}>
      <Seg
        aria-label="Audience"
        className={SEG_WIDE}
        options={[
          { value: 'all', label: 'Everyone', testId: 'story-audience-all' },
          { value: 'chosen', label: 'Chosen', testId: 'story-audience-chosen' },
        ]}
        value={audience.mode}
        onValueChange={(v) => setAudience({ mode: v as 'all' | 'chosen' })}
      />
      {audience.mode === 'chosen' &&
        (players.length === 0 ? (
          <Reason>No players yet.</Reason>
        ) : (
          <ColumnList size={STORY_COLUMNS.players} className="mt-0.5" data-testid="story-players">
            {players.map((p) => (
              <li key={p.identityId} className="rounded-pill">
                <Chip
                  pressed={audience.chosen.includes(p.identityId)}
                  onPressedChange={(on) =>
                    setAudience({ chosen: on ? [...audience.chosen, p.identityId] : audience.chosen.filter((id) => id !== p.identityId) })
                  }
                >
                  <span className="max-w-[7rem] truncate leading-4">{p.name}</span>
                </Chip>
              </li>
            ))}
          </ColumnList>
        ))}
    </Zone>
  );
}

/** A handout picture at thumbnail size, whole; nothing while it loads or when there is none. */
function HandoutThumb({ assetId, alt, className }: { assetId: string | undefined; alt: string; className: string }) {
  const url = usePortraitUrl(assetId ?? null);
  if (!url) return null;
  return <img src={url} alt={alt} data-testid="handout-thumb" className={cn('w-full object-contain', className)} />;
}

/**
 * One handout: its picture or first words (a press opens it in the reader), its name, which side is
 * up, and its buttons. The one the players are being shown says so and carries Hide in Show's place.
 */
function HandoutCard({ h, shown, seats }: { h: Handout; shown: StoryState['shown']; seats: PlayerInfo[] }) {
  const showing = shown?.handoutId === h.id ? shown : null;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reading, setReading] = useState(false);
  useWhenHidden(() => {
    setConfirmDelete(false);
    setReading(false);
  });
  const side = useSides(h);
  const nobody = useNobodyChosen();
  const show = (mode: 'card' | 'full') => {
    const audience = currentAudience();
    if (audience) send('show', { handoutId: h.id, audience, mode });
  };
  return (
    <li className={cn(CARD, 'justify-between', showing && CARD_ON)} data-testid="handout-card" data-shown={!!showing || undefined}>
      <div className="flex min-h-0 gap-2">
        <button
          type="button"
          aria-label={`Read ${h.caption}`}
          className="relative h-14 w-[3.25rem] shrink-0 overflow-hidden rounded-control border border-line bg-panel-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          onClick={() => setReading(true)}
        >
          {side.assetId ? (
            <HandoutThumb assetId={side.assetId} alt={h.caption} className="absolute inset-0 h-full" />
          ) : (
            <span aria-hidden className="absolute inset-0 overflow-hidden p-[0.3125rem] text-left text-[0.375rem] leading-[0.5rem] whitespace-pre-wrap text-text-3">
              {h.text}
            </span>
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-xs leading-[0.9375rem] font-medium break-words text-text" title={h.caption}>
            {h.caption}
          </span>
          {(h.back || h.gmOnly) && (
            <span className={cn(NOTE, 'flex items-center gap-1')} data-testid="handout-side">
              {side.gmOnly ? (
                <>
                  <Lock aria-hidden strokeWidth={1.75} className="size-3" /> GM only
                </>
              ) : side.onBack ? (
                'Back, for players'
              ) : (
                'Front, for players'
              )}
            </span>
          )}
          {nobody && !h.gmOnly && (
            <span className={NOTE} data-testid="handout-nobody">
              Pick who sees it
            </span>
          )}
        </div>
      </div>
      {showing && (
        <span className={cn(NOTE, 'truncate text-text-2')} data-testid="story-showing-count">
          Showing · {stillUpText(stillUp(showing, seats)).replace(/^[SN]/, (c) => c.toLowerCase())}
        </span>
      )}
      {confirmDelete ? (
        <div className="flex items-center gap-1" data-testid="handout-delete-confirm">
          <Button variant="destructive" size="sm" className="px-2" data-testid="handout-delete-yes" onClick={() => send('handout-delete', { id: h.id })}>
            Delete it
          </Button>
          <SecondaryButton className="px-2" onClick={() => setConfirmDelete(false)}>
            Cancel
          </SecondaryButton>
        </div>
      ) : (
        <div className="flex items-center gap-1">
          {showing && (
            <SecondaryButton icon={h.back || h.card ? undefined : EyeOff} className="px-2" data-testid="handout-hide" onClick={() => send('hide', {})}>
              Hide
            </SecondaryButton>
          )}
          {h.gmOnly ? (
            <SecondaryButton className="px-2" data-testid="handout-open" onClick={() => setReading(true)}>
              Open
            </SecondaryButton>
          ) : (
            <>
              {!showing && (
                <SecondaryButton className="px-2" disabled={nobody} data-testid="handout-show" onClick={() => show('card')}>
                  Show
                </SecondaryButton>
              )}
              <SecondaryButton className="px-2" disabled={nobody} data-testid="handout-full" onClick={() => show('full')}>
                Full screen
              </SecondaryButton>
            </>
          )}
          <span className="ml-auto flex">
            {side.turn && (
              <Tip label="Turn over">
                <IconKeyButton size={26} icon={FlipHorizontal2} className="size-6" label="Turn over" data-testid="handout-turn" onClick={side.turn} />
              </Tip>
            )}
            {h.card && (
              <Tip label="Edit in Handouts">
                <IconKeyButton size={26} icon={Pencil} className="size-6" label="Edit in Handouts" data-testid="handout-edit" onClick={() => void openHandouts(h.card)} />
              </Tip>
            )}
            <Tip label="Delete">
              <IconKeyButton size={26} icon={Trash2} className="size-6" label="Delete" data-testid="handout-delete" onClick={() => setConfirmDelete(true)} />
            </Tip>
          </span>
        </div>
      )}
      {reading && <HandoutReader handout={h} startTurned={side.onBack} onClose={() => setReading(false)} />}
    </li>
  );
}

/** A form field's name with how much of its limit is used. */
function Counted({ label, used, max }: { label: string; used: number; max: number }) {
  return (
    <span className="flex items-center justify-between text-xs leading-[0.875rem] text-text-2">
      {label}
      <span className={cn('font-mono text-[0.625rem] tabular-nums', used > max ? 'text-danger' : 'text-text-3')}>
        {used} / {max}
      </span>
    </span>
  );
}

/** The handouts with their two buttons, or the form for a new one in their place. */
function Handouts({ seats }: { seats: PlayerInfo[] }) {
  const story = useStory();
  const [adding, setAdding] = useState(false);
  const [caption, setCaption] = useState('');
  const [text, setText] = useState('');
  const [assetId, setAssetId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const full = story.handouts.length >= HANDOUTS_MAX;
  const fullWords = `A campaign holds at most ${HANDOUTS_MAX} handouts. Delete one first.`;
  const problem = full
    ? fullWords
    : caption.trim().length > CAPTION_MAX
      ? `A caption is at most ${CAPTION_MAX} characters. This one has ${caption.trim().length}.`
      : text.trim().length > HANDOUT_TEXT_MAX
        ? `The text is at most ${HANDOUT_TEXT_MAX} characters. This one has ${text.trim().length}.`
        : null;
  const missing = !caption.trim() || (!text.trim() && !assetId);
  const ready = !problem && !missing && !uploading;
  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      setAssetId(await uploadArt(file));
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'That picture could not be uploaded.');
    } finally {
      setUploading(false);
    }
  };

  if (!adding) {
    return (
      <Zone label="Handouts" size={STORY_ZONES.handouts}>
        <div className="flex min-h-0 flex-1 gap-2.5">
          <div className="flex w-28 shrink-0 flex-col gap-1.5">
            <SecondaryButton icon={Plus} className="px-1" data-testid="handout-add" disabled={full} onClick={() => setAdding(true)}>
              Add handout
            </SecondaryButton>
            <SecondaryButton className="px-1" data-testid="handout-make" onClick={() => void openHandouts()}>
              Make in Handouts
            </SecondaryButton>
            {full && <Reason data-testid="handouts-full">{fullWords}</Reason>}
          </div>
          {story.handouts.length === 0 ? (
            <Reason className="mt-1">No handouts yet.</Reason>
          ) : (
            <CardRow size={STORY_CARDS.handout} data-testid="handouts">
              {story.handouts.map((h) => (
                <HandoutCard key={h.id} h={h} shown={story.shown} seats={seats} />
              ))}
            </CardRow>
          )}
        </div>
      </Zone>
    );
  }
  return (
    <Zone label="Handouts" hint="New handout" size={STORY_ZONES.newHandout}>
      <form
        className="flex min-h-0 flex-1 gap-3.5"
        data-testid="handout-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          send('handout-upsert', { caption: caption.trim(), ...(text.trim() ? { text: text.trim() } : {}), ...(assetId ? { assetId } : {}) });
          setCaption('');
          setText('');
          setAssetId(null);
          setAdding(false);
        }}
      >
        <div className="flex w-[7.875rem] shrink-0 flex-col justify-between">
          <div
            className={cn(
              'flex h-[5.75rem] flex-col items-center justify-center gap-[0.3125rem] overflow-hidden rounded-float border text-text-3',
              assetId ? 'border-line bg-panel-2' : 'border-dashed border-line-strong',
            )}
          >
            {assetId ? (
              <HandoutThumb assetId={assetId} alt="Handout image" className="h-full" />
            ) : (
              <>
                <ImageIcon aria-hidden strokeWidth={1.75} className="size-[1.125rem]" />
                <span className={NOTE}>No picture yet</span>
              </>
            )}
          </div>
          <SecondaryButton type="button" icon={ImagePlus} disabled={uploading} data-testid="handout-image" onClick={() => fileRef.current?.click()}>
            {uploading ? 'Uploading…' : assetId ? 'Replace image' : 'Add image'}
          </SecondaryButton>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            data-testid="handout-image-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Emptied, so picking the same file again after a failure is a change too.
              e.target.value = '';
              void pickImage(file);
            }}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div className="flex flex-col gap-[0.1875rem]">
            <Counted label="Caption" used={caption.trim().length} max={CAPTION_MAX} />
            <Input value={caption} maxLength={CAPTION_MAX} aria-label="Handout caption" onChange={(e) => setCaption(e.target.value)} />
          </div>
          <div className="flex flex-col gap-[0.1875rem]">
            <Counted label="Text" used={text.trim().length} max={HANDOUT_TEXT_MAX} />
            <textarea
              value={text}
              placeholder="What the handout says"
              aria-label="Handout text"
              className="h-[3.625rem] w-full resize-none overflow-y-auto rounded-control border border-line bg-panel px-2 py-[0.3125rem] text-xs leading-4 text-text outline-none placeholder:text-text-3 focus-visible:border-line-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
              onChange={(e) => setText(e.target.value)}
            />
          </div>
        </div>
        <div className="flex w-24 shrink-0 flex-col gap-1.5">
          <PrimaryButton type="submit" className={SMALL_PRIMARY} disabled={!ready}>
            Add
          </PrimaryButton>
          <SecondaryButton type="button" onClick={() => setAdding(false)}>
            Cancel
          </SecondaryButton>
          {problem ? (
            <div role="alert">
              <Reason danger data-testid="handout-problem">
                {problem}
              </Reason>
            </div>
          ) : (
            missing && <Reason>Needs a caption, and a picture or some text.</Reason>
          )}
        </div>
      </form>
    </Zone>
  );
}

function TitleCard({ seats }: { seats: PlayerInfo[] }) {
  const { titleCard } = useStory();
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<'over' | 'full'>('over');
  const long = title.trim().length > TITLE_MAX;
  return (
    <Zone label="Title card" size={STORY_ZONES.title}>
      <div className="flex min-h-0 flex-1 flex-col justify-between">
        <Input
          className="min-w-0 text-ellipsis"
          value={title}
          maxLength={TITLE_MAX}
          aria-invalid={long}
          placeholder="Chapter two: The Web Gallery"
          aria-label="Title card"
          data-testid="story-title"
          onChange={(e) => setTitle(e.target.value)}
        />
        <Seg
          aria-label="Title card mode"
          className={SEG_WIDE}
          options={[
            { value: 'over', label: 'Over map' },
            { value: 'full', label: 'Full screen' },
          ]}
          value={mode}
          onValueChange={(v) => setMode(v as 'over' | 'full')}
        />
        <div className="flex items-center gap-1.5">
          <PrimaryButton className={SMALL_PRIMARY} disabled={!title.trim() || long} data-testid="story-title-show" onClick={() => send('title-show', { text: title.trim(), mode })}>
            Show
          </PrimaryButton>
          <SecondaryButton disabled={!titleCard} data-testid="story-title-hide" onClick={() => send('title-hide', {})}>
            Hide
          </SecondaryButton>
          {!titleCard && <span className={cn(NOTE, 'min-w-0 truncate')}>None is up</span>}
        </div>
        {titleCard && <Reason data-testid="story-title-count">{stillUpText(stillUp(titleCard, seats))}</Reason>}
        {long ? <Reason danger>{`A title is at most ${TITLE_MAX} characters. This one has ${title.trim().length}.`}</Reason> : <Reason>{EVERYONE_SEES}</Reason>}
      </div>
    </Zone>
  );
}

const useRoomName = () => {
  const rooms = useMapRooms();
  return (id: string): string => {
    const r = rooms.get(id);
    return (r && roomLabel(r)) || 'Room';
  };
};

function ReadAloud() {
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const { prep, loading, error, retry } = useScenePrep();
  const keyed = useMemo(() => (prep?.rooms ?? []).filter((k) => k.readAloud.trim()), [prep]);
  const [roomId, setRoomId] = useState('');
  const room = keyed.find((k) => k.roomId === roomId) ?? keyed[0];
  const nameOf = useRoomName();
  return (
    <Zone label="Read-aloud" size={STORY_ZONES.read}>
      {loading ? (
        <Reason>Loading…</Reason>
      ) : error ? (
        <div className="flex flex-col items-start gap-1.5" role="alert">
          <Reason danger>Could not load this scene's read-aloud text.</Reason>
          <SecondaryButton data-testid="story-prep-retry" onClick={retry}>
            Try again
          </SecondaryButton>
        </div>
      ) : !room ? (
        <Reason>No room on this scene has read-aloud text.</Reason>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-between">
          <ColumnList size={STORY_COLUMNS.rooms} aria-label="Room" data-testid="story-rooms">
            {keyed.map((k) => (
              <li key={k.roomId} className="rounded-pill">
                <Chip className="px-2" pressed={k.roomId === room.roomId} data-testid={`story-room-${k.roomId}`} onPressedChange={() => setRoomId(k.roomId)}>
                  <span className="max-w-[9rem] truncate leading-4" title={nameOf(k.roomId)}>
                    {nameOf(k.roomId)}
                  </span>
                </Chip>
              </li>
            ))}
          </ColumnList>
          <div className="border-l-2 border-line-strong pl-2">
            <p className="line-clamp-3 text-xs leading-4 whitespace-pre-wrap text-text-2">{room.readAloud}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <SecondaryButton data-testid="story-share" onClick={() => send('share-readaloud', { roomId: room.roomId, ...(sceneId ? { sceneId } : {}) })}>
              Share
            </SecondaryButton>
            <span className={cn(NOTE, 'min-w-0 truncate')}>{EVERYONE_SEES}</span>
          </div>
        </div>
      )}
    </Zone>
  );
}

/** What has been shared so far, newest first, over the dock when it is asked for. */
function Journal() {
  const story = useStory();
  const scenes = useSessionStore((s) => s.session?.scenes);
  const nameOf = useRoomName();
  const count = story.journal.length;
  /** An entry's own name, and under it what it is and where it came from. */
  const words = (j: StoryState['journal'][number]): { name: string; from: string } => {
    if (j.kind === 'title') return { name: j.ref, from: 'Title card' };
    if (j.kind === 'readaloud') {
      const scene = scenes?.find((s) => s.id === j.sceneId)?.name;
      return { name: nameOf(j.ref), from: scene ? `Read-aloud on ${scene}` : 'Read-aloud' };
    }
    const h = story.handouts.find((x) => x.id === j.ref);
    return h ? { name: h.caption, from: h.from ? `Handout · ${h.from}` : 'Handout' } : { name: 'A handout', from: 'Deleted since' };
  };
  return (
    <Zone label="Journal" size={STORY_ZONES.journal}>
      <DockPopover
        label="Journal"
        about={count > 0 && `${count} shared, newest first`}
        align="end"
        data-testid="story-journal"
        button={
          <SecondaryButton icon={BookOpen} className="px-1" data-testid="story-journal-open">
            Open
          </SecondaryButton>
        }
      >
        {count === 0 ? (
          <p className="px-3.5 py-2.5 text-xs leading-4 text-text-2">Nothing shared yet. Handouts, title cards and read-aloud you share are kept here.</p>
        ) : (
          <ul className="flex max-h-72 flex-col overflow-y-auto py-1">
            {[...story.journal].reverse().map((j) => {
              const { name, from } = words(j);
              return (
                <li key={j.id} className="flex items-baseline gap-3 px-3.5 py-1.5" data-testid="story-journal-entry">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-xs leading-4 font-medium text-text" title={name}>
                      {name}
                    </span>
                    <span className={cn(NOTE, 'truncate')} title={from}>
                      {from}
                    </span>
                  </span>
                  <time className="shrink-0 font-mono text-[0.6875rem] leading-4 text-text-3">{clock(j.sharedAt)}</time>
                </li>
              );
            })}
          </ul>
        )}
      </DockPopover>
      <Reason data-testid="story-journal-count">{count === 0 ? 'Nothing shared yet.' : `${count} shared`}</Reason>
    </Zone>
  );
}
