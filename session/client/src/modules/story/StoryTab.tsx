import { useMemo, useRef, useState } from 'react';
import { roomLabel } from '@dnd/core/src/shared/prep';
import { CAPTION_MAX, HANDOUTS_MAX, HANDOUT_TEXT_MAX, TITLE_MAX, type Handout, type StoryState } from '@dnd/mechanics/story';
import { Button, Caption, Chip, IconKeyButton, Input, PrimaryButton, Seg, cn } from '@dnd/ui';
import { EyeOff, FlipHorizontal2, Lock, Pencil, Trash2 } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import { useModuleState, useSessionStore } from '../../session/store';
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

/** Board 17, left: audience, the title card, a room's read-aloud with Share, the journal. */
export function StoryBody() {
  const story = useStory();
  const roster = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const players = withoutSupersededSeats(roster).filter((p) => p.role === 'player');
  const audience = useStoryAudience();
  useKeptAudience(players);
  const [title, setTitle] = useState('');
  const longTitle = title.trim().length > TITLE_MAX;
  const [titleMode, setTitleMode] = useState<'over' | 'full'>('over');
  const { prep, loading, error, retry } = useScenePrep();
  const rooms = useMapRooms();
  const keyed = useMemo(() => (prep?.rooms ?? []).filter((k) => k.readAloud.trim()), [prep]);
  const [roomId, setRoomId] = useState('');
  const room = keyed.find((k) => k.roomId === roomId) ?? keyed[0];
  const nameOf = (id: string): string => {
    const r = rooms.get(id);
    return (r && roomLabel(r)) || 'Room';
  };
  const handoutName = (id: string): string => story.handouts.find((h) => h.id === id)?.caption ?? 'Handout';

  return (
    <div className="flex flex-col gap-2.5" data-testid="story-body">
      <section className="flex flex-col gap-1">
        <Caption>Handouts go to</Caption>
        <Seg
          aria-label="Audience"
          options={[
            { value: 'all', label: 'Everyone', testId: 'story-audience-all' },
            { value: 'chosen', label: 'Chosen', testId: 'story-audience-chosen' },
          ]}
          value={audience.mode}
          onValueChange={(v) => setAudience({ mode: v as 'all' | 'chosen' })}
        />
        {audience.mode === 'chosen' && (
          <div className="flex flex-wrap gap-1">
            {players.length === 0 && <span className="text-xs text-text-3">No players yet.</span>}
            {players.map((p) => (
              <Chip
                key={p.identityId}
                pressed={audience.chosen.includes(p.identityId)}
                onPressedChange={(on) =>
                  setAudience({ chosen: on ? [...audience.chosen, p.identityId] : audience.chosen.filter((id) => id !== p.identityId) })
                }
              >
                {p.name}
              </Chip>
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <Caption>Title card</Caption>
        <Input
          value={title}
          maxLength={TITLE_MAX}
          aria-invalid={longTitle}
          placeholder="Chapter two: The Web Gallery"
          aria-label="Title card"
          data-testid="story-title"
          onChange={(e) => setTitle(e.target.value)}
        />
        {longTitle && <p className="text-xs text-danger">A title is at most {TITLE_MAX} characters. This one has {title.trim().length}.</p>}
        <Seg
          aria-label="Title card mode"
          options={[
            { value: 'over', label: 'Over map' },
            { value: 'full', label: 'Full screen' },
          ]}
          value={titleMode}
          onValueChange={(v) => setTitleMode(v as 'over' | 'full')}
        />
        <div className="flex gap-1">
          <PrimaryButton className="h-6 px-2.5 text-xs" disabled={!title.trim() || longTitle} data-testid="story-title-show" onClick={() => send('title-show', { text: title.trim(), mode: titleMode })}>
            Show
          </PrimaryButton>
          <Button variant="outline" size="sm" disabled={!story.titleCard} data-testid="story-title-hide" onClick={() => send('title-hide', {})}>
            Hide
          </Button>
          <span className="self-center text-xs text-text-3">{EVERYONE_SEES}</span>
        </div>
        {story.titleCard && (
          <span className="text-xs text-text-3" data-testid="story-title-count">
            {stillUpText(stillUp(story.titleCard, withoutSupersededSeats(roster)))}
          </span>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <Caption>Read-aloud</Caption>
        {loading ? (
          <p className="text-xs text-text-3">Loading…</p>
        ) : error ? (
          <div className="flex flex-col items-start gap-1.5" role="alert">
            <p className="text-xs text-danger">Could not load this scene's read-aloud text.</p>
            <Button variant="outline" size="sm" data-testid="story-prep-retry" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : keyed.length === 0 ? (
          <p className="text-xs text-text-3">No room on this scene has read-aloud text.</p>
        ) : (
          <>
            <select
              aria-label="Room"
              data-testid="story-room"
              className="h-7 rounded-control border border-line bg-panel px-1.5 text-xs text-text"
              value={room?.roomId ?? ''}
              onChange={(e) => setRoomId(e.target.value)}
            >
              {keyed.map((k) => (
                <option key={k.roomId} value={k.roomId}>
                  {nameOf(k.roomId)}
                </option>
              ))}
            </select>
            {room && <p className="line-clamp-3 border-l-2 border-line-strong pl-2 text-xs whitespace-pre-wrap text-text-2">{room.readAloud}</p>}
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                data-testid="story-share"
                disabled={!room}
                onClick={() => room && send('share-readaloud', { roomId: room.roomId, ...(sceneId ? { sceneId } : {}) })}
              >
                Share
              </Button>
              <span className="text-xs text-text-3">{EVERYONE_SEES}</span>
            </div>
          </>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <Caption>Journal</Caption>
        <ul className="flex flex-col gap-0.5 text-xs text-text-2" data-testid="story-journal">
          {story.journal.length === 0 && <li className="text-text-3">Nothing shared yet.</li>}
          {[...story.journal].reverse().map((j) => (
            <li key={j.id} className="flex gap-2">
              <time className="font-mono text-text-3">{clock(j.sharedAt)}</time>
              <span className="truncate">
                {j.kind === 'handout' ? handoutName(j.ref) : j.kind === 'readaloud' ? `Read-aloud · ${nameOf(j.ref)}` : `Title · ${j.ref}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** A handout picture at thumbnail size, whole; nothing while it loads or when there is none. */
function HandoutThumb({ assetId, alt, className }: { assetId: string | undefined; alt: string; className: string }) {
  const url = usePortraitUrl(assetId ?? null);
  if (!url) return null;
  return <img src={url} alt={alt} data-testid="handout-thumb" className={cn('w-full object-contain', className)} />;
}

/** A tile fills the strip's height and no more: the picture gives way to the rows under it. */
function HandoutCard({ h, shown }: { h: Handout; shown: StoryState['shown'] }) {
  const isShown = shown?.handoutId === h.id;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reading, setReading] = useState(false);
  const side = useSides(h);
  const nobody = useNobodyChosen();
  const show = (mode: 'card' | 'full') => {
    const audience = currentAudience();
    if (audience) send('show', { handoutId: h.id, audience, mode });
  };
  return (
    <li className="flex w-52 shrink-0 flex-col gap-1 rounded-control border border-line p-1.5" data-testid="handout-card" data-shown={isShown || undefined}>
      <button
        type="button"
        className="relative min-h-0 flex-1 overflow-hidden rounded-control bg-panel-2 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        onClick={() => setReading(true)}
      >
        {side.assetId ? (
          <HandoutThumb assetId={side.assetId} alt={h.caption} className="absolute inset-0 h-full" />
        ) : (
          <span className="absolute inset-0 px-2 py-1.5 text-left text-xs whitespace-pre-wrap text-text-3">{h.text}</span>
        )}
      </button>
      <div className="flex h-[26px] shrink-0 items-center gap-0.5">
        <span className="min-w-0 flex-1 truncate text-xs text-text">{h.caption}</span>
        {side.turn && (
          <Tip label="Turn over">
            <IconKeyButton size={26} icon={FlipHorizontal2} label="Turn over" data-testid="handout-turn" onClick={side.turn} />
          </Tip>
        )}
        {h.card && (
          <Tip label="Edit in Handouts">
            <IconKeyButton size={26} icon={Pencil} label="Edit in Handouts" data-testid="handout-edit" onClick={() => void openHandouts(h.card)} />
          </Tip>
        )}
      </div>
      {confirmDelete ? (
        <div className="flex h-[26px] shrink-0 items-center gap-1" data-testid="handout-delete-confirm">
          <Button variant="destructive" size="xs" data-testid="handout-delete-yes" onClick={() => send('handout-delete', { id: h.id })}>
            Delete
          </Button>
          <Button variant="ghost" size="xs" onClick={() => setConfirmDelete(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex h-[26px] shrink-0 items-center gap-1">
          {h.gmOnly ? (
            <Button variant="outline" size="xs" data-testid="handout-open" onClick={() => setReading(true)}>
              Open
            </Button>
          ) : (
            <>
              <Button variant="outline" size="xs" disabled={nobody} data-testid="handout-show" onClick={() => show('card')}>
                Show
              </Button>
              <Button variant="outline" size="xs" disabled={nobody} data-testid="handout-full" onClick={() => show('full')}>
                Full screen
              </Button>
            </>
          )}
          <span className="ml-auto flex">
            {isShown && (
              <Tip label="Hide">
                <IconKeyButton size={26} icon={EyeOff} label="Hide" data-testid="handout-hide" onClick={() => send('hide', {})} />
              </Tip>
            )}
            <Tip label="Delete">
              <IconKeyButton size={26} icon={Trash2} label="Delete" data-testid="handout-delete" onClick={() => setConfirmDelete(true)} />
            </Tip>
          </span>
        </div>
      )}
      {nobody && !h.gmOnly && (
        <span className="h-4 shrink-0 text-xs text-text-3" data-testid="handout-nobody">
          Pick who sees it
        </span>
      )}
      {(h.back || h.gmOnly) && (
        <span className="flex h-4 shrink-0 items-center gap-1 text-xs text-text-3" data-testid="handout-side">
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
      {reading && <HandoutReader handout={h} startTurned={side.onBack} onClose={() => setReading(false)} />}
    </li>
  );
}

/** Board 17, right: the handouts with Add, Show and Hide. */
export function StoryStrip() {
  const story = useStory();
  const seats = withoutSupersededSeats(useSessionStore((s) => s.session?.players ?? NO_PLAYERS));
  useKeptAudience(seats.filter((p) => p.role === 'player'));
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
  return (
    <div className="flex gap-2">
      <ul className="flex gap-2" data-testid="handouts">
        {story.handouts.map((h) => (
          <HandoutCard key={h.id} h={h} shown={story.shown} />
        ))}
      </ul>
      {adding ? (
        <form
          className="flex w-56 shrink-0 flex-col gap-1 overflow-y-auto"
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
          <Input value={caption} maxLength={CAPTION_MAX} placeholder="Caption" aria-label="Handout caption" onChange={(e) => setCaption(e.target.value)} />
          <HandoutThumb assetId={assetId ?? undefined} alt="Handout image" className="h-16 shrink-0" />
          <Button type="button" variant="outline" size="sm" className="self-start" disabled={uploading} data-testid="handout-image" onClick={() => fileRef.current?.click()}>
            {uploading ? 'Uploading…' : assetId ? 'Replace image' : 'Add image'}
          </Button>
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
          <textarea
            value={text}
            placeholder="What the handout says"
            aria-label="Handout text"
            rows={3}
            className="rounded-control border border-line bg-panel px-2 py-1 text-xs text-text"
            onChange={(e) => setText(e.target.value)}
          />
          {problem ? (
            <p role="alert" className="text-xs text-danger" data-testid="handout-problem">
              {problem}
            </p>
          ) : (
            missing && <p className="text-xs text-text-3">Needs a caption, and a picture or some text.</p>
          )}
          <div className="flex gap-1">
            <PrimaryButton type="submit" className="h-6 px-2.5 text-xs" disabled={!ready}>
              Add
            </PrimaryButton>
            <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex shrink-0 flex-col items-start gap-1">
          <div className="flex gap-1.5">
            <Button variant="outline" size="sm" data-testid="handout-add" disabled={full} onClick={() => setAdding(true)}>
              Add handout
            </Button>
            <Button variant="outline" size="sm" data-testid="handout-make" onClick={() => void openHandouts()}>
              Make in Handouts
            </Button>
          </div>
          {full && (
            <p className="w-0 min-w-full text-xs text-text-3" data-testid="handouts-full">
              {fullWords}
            </p>
          )}
        </div>
      )}
      {story.shown && (
        <div className="flex shrink-0 flex-col items-start gap-0.5" data-testid="story-showing">
          <Button variant="ghost" size="sm" onClick={() => send('hide', {})}>
            Hide from everyone
          </Button>
          <span className="px-2.5 text-xs text-text-3" data-testid="story-showing-count">
            {stillUpText(stillUp(story.shown, seats))}
          </span>
        </div>
      )}
    </div>
  );
}
