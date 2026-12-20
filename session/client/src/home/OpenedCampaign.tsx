// A campaign opened in place (`/campaign/:id`): its row on the home page grows into this card.
// The scenes to open on as picture tiles, a .ggvtt file or a blank map, where the party starts,
// the invite code while the table is live, and "Open the table". It takes over what the host
// wizard's Campaign, Map and Invite steps did.

import { useEffect, useRef, useState } from 'react';
import { MAP_FILE_ACCEPT } from '@dnd/core/src/shared/mapFile';
import { useStore } from '@dnd/core/src/store/store';
import { Button, Caption, SliderRow, Tile, cn } from '@dnd/ui';
import { Check, FilePlus2, Flag, ImagePlus, LocateFixed, Plus, Trash2 } from '@dnd/ui/icons';
import { setServerUrl } from '../endpoints';
import { CENTRED, MAX_ZOOM, clampCrop, coverRect, encodeArt, type ArtSize, type Crop } from '../modules/tokens/artCrop';
import { PICTURE_TYPES, openPicture, useCropDrag, type Picture } from '../modules/tokens/cropDrag';
import { startingRoomsOf, type StartingRoomOption, type StartingRoomPicker } from '../pages/startingRoom';
import { Recordings } from '../replay/Recordings';
import { navigate } from '../router';
import {
  deleteCampaignCover,
  fetchActiveSession,
  fetchMapDoc,
  listScenes,
  putCampaignCover,
  removeSeat,
  startSession,
  uploadMapFile,
  type SceneMeta,
  type StartingPoint,
} from '../session/auth';
import { forgetDmToken, freshDmToken, storedCampaigns } from '../session/dmTokens';
import { readMapFile } from '../session/mapFile';
import { useSessionStore } from '../session/store';
import { passRanOut } from './actions';
import { BIG_INK, BIG_OUTLINE, FOCUS, WARM, assetSrc, campaignStatusText, counted, morphName, onAppLink, pendingScene, pickedPendingScene, settleIn, thumbnailSrc } from './look';
import { AuthedPicture, CopyLink, StateChip, StatusSkeleton, Tip } from './parts';
import type { HomeSavedSeat } from '@dnd/core/src/shared/home';
import type { CampaignRow } from './useHomeStatus';

/** The start tiles that are points, not rooms (table fix pass F18). */
const PARTY_START = '@party';
const MAP_CENTRE = '@centre';

/** A blank map: the editor's own default document, under a plain name. */
function blankMapText(): string {
  const core = useStore.getState();
  core.resetToDefault();
  const doc = core.getSerializableState();
  return JSON.stringify({ ...doc, mapSettings: { ...doc.mapSettings, name: 'Blank map' } });
}

/** A room's outline drawn into its start tile, so the DM picks the room by its shape. */
function RoomOutline({ ring }: { ring: [number, number][] }) {
  const xs = ring.map(([x]) => x);
  const ys = ring.map(([, y]) => y);
  const [minX, minY] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(Math.max(...xs) - minX, 1), Math.max(Math.max(...ys) - minY, 1)];
  const pad = Math.max(w, h) * 0.1;
  return (
    <svg
      aria-hidden
      data-testid="start-room-outline"
      viewBox={`${minX - pad} ${minY - pad} ${w + pad * 2} ${h + pad * 2}`}
      preserveAspectRatio="xMidYMid meet"
      className="absolute inset-1 text-text-2"
    >
      <polygon points={ring.map(([x, y]) => `${x},${y}`).join(' ')} fill="currentColor" fillOpacity={0.18} stroke="currentColor" strokeWidth={1.25} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

const SECTION_TITLE = 'm-0 text-[13px] font-medium text-text';
const DASHED_TILE = cn(
  'flex min-h-[120px] flex-col items-center justify-center gap-1.5 rounded-float border border-dashed border-line-strong bg-transparent p-2 text-[12px] font-medium text-text-2 hover:border-ink hover:bg-panel hover:text-text disabled:opacity-[0.38]',
  FOCUS,
);

/** A scene to open on: its picture and its name, over two lines at most; the whole name on hover and focus. */
function SceneTile({ scene, server, token, picked, disabled, onPick }: { scene: SceneMeta; server: string; token: string; picked: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <Tip label={scene.name}>
      <button
        type="button"
        data-testid="library-card"
        aria-pressed={picked}
        disabled={disabled}
        onClick={onPick}
        className={cn(
          'relative flex flex-col overflow-hidden rounded-float border bg-panel p-0 text-left text-text transition-[border-color,box-shadow] duration-150',
          picked ? 'border-ink shadow-[0_0_0_1px_var(--ink)]' : 'border-line hover:border-line-strong',
          FOCUS,
        )}
      >
        <AuthedPicture src={scene.thumbnail ? thumbnailSrc(server, scene.mapId) : null} token={token} className="aspect-[4/3] w-full border-b border-line" />
        <span data-testid="scene-name" className="line-clamp-2 px-2.5 pt-2 pb-2.5 text-[12px] leading-[1.35] font-medium break-words">
          {scene.name}
        </span>
        {picked && (
          <span aria-hidden className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-pill bg-ink text-on-ink">
            <Check strokeWidth={2.5} className="size-3" />
          </span>
        )}
      </button>
    </Tip>
  );
}

const SEAT_CHOICE = cn('h-7 shrink-0 rounded-control px-2.5 text-[12px] font-medium disabled:opacity-[0.38]', FOCUS);

/**
 * The campaign's saved player seats: who plays whom, and who is at the table now. The DM can
 * remove a seat; the row asks first, in place, and the seat leaves the list once the server agrees.
 */
function SavedSeats({ seats, token, onRemoved }: { seats: HomeSavedSeat[] | undefined; token: string | null; onRemoved: (id: string) => void }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const keep = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);

  const remove = async (id: string): Promise<void> => {
    if (!token) return;
    setRemoving(true);
    try {
      await removeSeat(id, token);
      onRemoved(id);
    } catch (e) {
      setFailed({ id, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setRemoving(false);
      setAsking(null);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="campaign-seats">
      <h2 className={SECTION_TITLE}>Seats</h2>
      {seats === undefined &&
        [0, 1, 2].map((n) => (
          <span key={n} aria-hidden data-testid="campaign-seats-checking" className="flex items-center gap-3">
            <span className="size-9 shrink-0 animate-pulse rounded-pill bg-panel-3 motion-reduce:animate-none" />
            <span className="h-3 w-36 animate-pulse rounded-key bg-panel-3 motion-reduce:animate-none" />
          </span>
        ))}
      {seats?.length === 0 && <p className="m-0 text-[13px] leading-[1.5] text-text-2">Nobody has taken a seat yet. Players who join show up here.</p>}
      {seats && seats.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {seats.map((seat, i) => (
            <li key={seat.id ?? `${seat.name}-${i}`} data-testid="campaign-seat" data-at-table={seat.atTable ? 'true' : undefined} className="flex items-center gap-3">
              <span
                aria-hidden
                className={cn(
                  'flex size-9 shrink-0 items-center justify-center rounded-pill border-2 bg-panel-2 text-[14px] font-medium text-text',
                  seat.atTable ? 'border-ink' : 'border-line-strong',
                )}
              >
                {(seat.characterName ?? seat.name).trim().slice(0, 1).toUpperCase()}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] text-text">{seat.characterName ? `${seat.name} plays ${seat.characterName}` : seat.name}</span>
                {failed && failed.id === seat.id && (
                  <span role="alert" className="text-[12px] text-danger">
                    {failed.message}
                  </span>
                )}
              </span>
              {seat.id && asking === seat.id ? (
                <span
                  className="flex shrink-0 items-center gap-2"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !removing) setAsking(null);
                  }}
                >
                  <span className="text-[12px] text-text-2">{seat.atTable ? 'At the table now. Remove?' : 'Remove this seat?'}</span>
                  <button
                    ref={keep}
                    type="button"
                    data-testid="campaign-seat-keep"
                    disabled={removing}
                    onClick={() => setAsking(null)}
                    className={cn(SEAT_CHOICE, 'border border-line-strong bg-panel text-text hover:bg-panel-2')}
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    data-testid="campaign-seat-confirm"
                    disabled={removing}
                    onClick={() => void remove(seat.id!)}
                    className={cn(SEAT_CHOICE, 'border-0 bg-danger text-on-ink hover:opacity-90')}
                  >
                    Remove
                  </button>
                </span>
              ) : (
                <>
                  <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-text-3">
                    {seat.atTable && <span aria-hidden className="size-1.5 rounded-pill bg-ink" />}
                    {seat.atTable ? 'At the table' : seat.characterName ? 'Seat saved' : 'No character yet'}
                  </span>
                  {seat.id && (
                    <Tip label={`Remove ${seat.name}'s seat`}>
                      <button
                        type="button"
                        data-testid="campaign-seat-remove"
                        aria-label={`Remove ${seat.name}'s seat`}
                        disabled={!token || removing}
                        onClick={() => {
                          setFailed(null);
                          setAsking(seat.id!);
                        }}
                        className={cn('flex size-7 shrink-0 items-center justify-center rounded-control text-text-3 hover:text-text disabled:opacity-[0.38]', FOCUS)}
                      >
                        <Trash2 aria-hidden strokeWidth={1.75} className="size-3.5" />
                      </button>
                    </Tip>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {seats && seats.length > 0 && (
        <p className="m-0 text-[12px] leading-[1.5] text-text-3">Removing a seat frees its character. The player can join again with the invite code.</p>
      )}
    </div>
  );
}

/**
 * The cover is 16:9, saved as WebP at 1280 by 720 (JPEG where the browser cannot encode WebP), the
 * quality stepped down to stay under the 2 MB cap.
 */
const COVER_ASPECT = 16 / 9;
const COVER_ART: ArtSize = { width: 1280, height: 720, qualities: [0.9, 0.8, 0.7, 0.6, 0.5], fallbackType: 'image/jpeg' };
/** A cover call refused for the DM's pass (`DmPassRefused` in session/auth), told apart by name. */
const passRefused = (e: unknown): boolean => e instanceof Error && e.name === 'DmPassRefused';

const COVER_ICON = cn('flex size-9 items-center justify-center rounded-control border border-line-strong bg-panel text-text hover:bg-panel-2 disabled:opacity-[0.38]', FOCUS);

/**
 * The picture the DM chose, in a 16:9 frame: drag to place it, wheel, pinch or slider to zoom.
 * Save draws it at 1280 by 720, uploads it as the cover and hands back its asset id.
 */
function CoverCropper({
  picture,
  campaignId,
  token,
  onSaved,
  onCancel,
  onPassRanOut,
}: {
  picture: Picture;
  campaignId: string;
  token: string;
  onSaved: (id: string) => void;
  onCancel: () => void;
  onPassRanOut: () => void;
}) {
  const [crop, setCrop] = useState<Crop>(CENTRED);
  const [frame, setFrame] = useState({ w: 720, h: 405 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { naturalWidth: w, naturalHeight: h } = picture.img;
  const move = (next: (c: Crop) => Crop) => setCrop((c) => clampCrop(w, h, next(c), COVER_ASPECT));
  const { viewRef, ...drag } = useCropDrag(move, !saving, frame.w, frame.h);

  // The frame follows the card's width; a drag is measured against what is on screen.
  useEffect(() => {
    const el = viewRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      if (el.clientWidth > 0) setFrame({ w: el.clientWidth, h: el.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewRef]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { coverAssetId } = await putCampaignCover(campaignId, token, await encodeArt(picture.img, crop, COVER_ART));
      onSaved(coverAssetId);
    } catch (e) {
      if (passRefused(e)) return onPassRanOut();
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  const r = coverRect(w, h, crop, frame.w, frame.h);
  return (
    <div data-testid="campaign-cover-crop" className="flex flex-col gap-3 px-8 pt-6 max-sm:px-5">
      <div
        ref={viewRef}
        role="img"
        aria-label="Cover picture. Drag to move it, scroll or pinch to zoom."
        data-testid="campaign-cover-frame"
        className="relative aspect-video w-full max-w-[720px] cursor-grab touch-none overflow-hidden rounded-float border border-line bg-panel-2 active:cursor-grabbing"
        {...drag}
      >
        <img
          src={picture.url}
          alt=""
          draggable={false}
          className="pointer-events-none absolute top-0 left-0 max-w-none select-none"
          style={{ width: r.w, height: r.h, transform: `translate(${r.x}px, ${r.y}px)` }}
        />
      </div>
      <div className="flex max-w-[720px] flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <SliderRow label="Zoom" className="w-[220px]" value={crop.zoom} min={1} max={MAX_ZOOM} step={0.01} disabled={saving} format={(z) => `${Math.round(z * 100)}%`} onValueChange={(zoom) => move((c) => ({ ...c, zoom }))} />
          <span className="text-[12px] text-text-3">Drag to move. Scroll or pinch to zoom.</span>
        </div>
        <div className="flex gap-2">
          <Button type="button" data-testid="campaign-cover-cancel" disabled={saving} onClick={onCancel} className={BIG_OUTLINE}>
            Cancel
          </Button>
          <Button type="button" data-testid="campaign-cover-save" disabled={saving} onClick={() => void save()} className={BIG_INK}>
            {saving ? 'Saving…' : 'Save cover'}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" data-testid="campaign-cover-error" className="m-0 text-[13px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The campaign's cover at the top of its card, for its DM: the picture as a wide banner with
 * Replace and Remove, or a place to add one. A picture chosen turns this into the cropper, in place.
 */
function CampaignCover({
  campaignId,
  server,
  token,
  coverAssetId,
  onChange,
  onPassRanOut,
}: {
  campaignId: string;
  server: string;
  token: string;
  coverAssetId: string | null;
  onChange: (id: string | null) => void;
  /** The server no longer takes the DM's pass: the page's own "sign in again" takes over. */
  onPassRanOut: () => void;
}) {
  const [picture, setPicture] = useState<Picture | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const keep = useRef<HTMLButtonElement>(null);

  useEffect(
    () => () => {
      if (picture) URL.revokeObjectURL(picture.url);
    },
    [picture],
  );
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);

  const pick = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!PICTURE_TYPES.includes(file.type)) return setError('Choose a PNG, JPEG or WebP picture.');
    openPicture(file).then(setPicture, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteCampaignCover(campaignId, token);
      onChange(null);
    } catch (e) {
      if (passRefused(e)) onPassRanOut();
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };

  const fileField = (
    <input
      ref={fileInput}
      type="file"
      accept={PICTURE_TYPES.join(',')}
      className="hidden"
      data-testid="campaign-cover-file"
      onChange={(e) => {
        pick(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );

  if (picture) {
    return (
      <CoverCropper
        picture={picture}
        campaignId={campaignId}
        token={token}
        onSaved={(id) => {
          setPicture(null);
          onChange(id);
        }}
        onCancel={() => setPicture(null)}
        onPassRanOut={onPassRanOut}
      />
    );
  }

  if (!coverAssetId) {
    return (
      <div className="px-8 pt-6 max-sm:px-5">
        <button
          type="button"
          data-testid="campaign-cover-add"
          onClick={() => fileInput.current?.click()}
          className={cn(
            'flex h-16 w-full items-center justify-center gap-2 rounded-float border border-dashed border-line-strong bg-transparent text-[13px] font-medium text-text-2 hover:border-ink hover:bg-panel hover:text-text',
            FOCUS,
          )}
        >
          <ImagePlus aria-hidden strokeWidth={1.75} className="size-4" />
          Add a cover
        </button>
        {fileField}
        {error && (
          <p role="alert" data-testid="campaign-cover-error" className="m-0 pt-3 text-[13px] text-danger">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div data-testid="campaign-cover" className="px-8 pt-6 max-sm:px-5">
      {/* The whole picture at 16:9, as framed in the cropper and on its left edge; the controls beside it, or under it on a phone. */}
      <div className="flex items-end gap-3 max-sm:flex-col max-sm:items-start">
        <AuthedPicture src={assetSrc(server, coverAssetId)} token={token} className="aspect-video w-full min-w-0 max-w-[512px] rounded-float border border-line" />
        <div className="flex shrink-0 items-center gap-1.5">
          {asking ? (
            <span
              className="flex items-center gap-2 rounded-control border border-line bg-panel py-1 pr-1 pl-3"
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !busy) setAsking(false);
              }}
            >
              <span className="text-[12px] text-text-2">Remove the cover?</span>
              <button ref={keep} type="button" data-testid="campaign-cover-keep" disabled={busy} onClick={() => setAsking(false)} className={cn(SEAT_CHOICE, 'border border-line-strong bg-panel text-text hover:bg-panel-2')}>
                Keep
              </button>
              <button type="button" data-testid="campaign-cover-confirm" disabled={busy} onClick={() => void remove()} className={cn(SEAT_CHOICE, 'border-0 bg-danger text-on-ink hover:opacity-90')}>
                Remove
              </button>
            </span>
          ) : (
            <>
              <Tip label="Replace the cover">
                <button type="button" data-testid="campaign-cover-replace" aria-label="Replace the cover" onClick={() => fileInput.current?.click()} className={COVER_ICON}>
                  <ImagePlus aria-hidden strokeWidth={1.75} className="size-4" />
                </button>
              </Tip>
              <Tip label="Remove the cover">
                <button
                  type="button"
                  data-testid="campaign-cover-remove"
                  aria-label="Remove the cover"
                  onClick={() => {
                    setError(null);
                    setAsking(true);
                  }}
                  className={COVER_ICON}
                >
                  <Trash2 aria-hidden strokeWidth={1.75} className="size-4" />
                </button>
              </Tip>
            </>
          )}
        </div>
      </div>
      {fileField}
      {error && (
        <p role="alert" data-testid="campaign-cover-error" className="m-0 pt-3 text-[13px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** The line under the campaign's name: how it stands, and how many seats it keeps. */
function headerLine(row: CampaignRow, saved: HomeSavedSeat[] | undefined, leftTable: number): string | null {
  // A seat removed while at the table has left it; only how many are there is said.
  const now = row.status.kind === 'live' && leftTable > 0 ? { ...row.status, atTable: row.status.atTable.slice(leftTable) } : row.status;
  const status = campaignStatusText(now);
  if (status === null) return null;
  const seats = saved?.length ? ` ${counted(saved.length, 'seat', 'seats')} saved.` : '';
  return `${status}.${seats}`;
}

/**
 * `row` is the campaign as the home page knows it (null when this browser does not hold it).
 * The card asks the campaign's server for its scenes and its live table itself, so a reload, a
 * Discord return or the canvas's handoff all land here the same way.
 */
export function OpenedCampaign({
  campaignId,
  row,
  removed,
  onSeatRemoved,
  onCoverChanged,
}: {
  campaignId: string;
  row: CampaignRow | null;
  /** Seats removed since the home page last asked the server, held by the page. */
  removed: ReadonlySet<string>;
  onSeatRemoved: (id: string) => void;
  /** The cover set (its asset id) or removed (null) here, held by the page like `removed`. */
  onCoverChanged: (id: string | null) => void;
}) {
  const [stored] = useState(() => storedCampaigns().find((c) => c.campaignId === campaignId) ?? null);
  const [token, setToken] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [liveCode, setLiveCode] = useState<string | null>(null);
  const [scenes, setScenes] = useState<SceneMeta[] | null>(null);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [rooms, setRooms] = useState<StartingRoomOption[]>([]);
  const [levels, setLevels] = useState<StartingRoomPicker['levels']>([]);
  const [startRoomId, setStartRoomId] = useState('');
  const [partyStart, setPartyStart] = useState<StartingRoomPicker['partyStart']>(undefined);
  const [centre, setCentre] = useState<StartingRoomPicker['centre']>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [spent, setSpent] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLElement>(null);
  const name = row?.name ?? stored?.name ?? '';
  const server = stored?.server ?? row?.server ?? '';

  useEffect(() => settleIn(card.current), []);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** A scene picked: its start tiles, read off the referee's own copy so rooms carry outlines. */
  async function choose(id: string, held: string): Promise<void> {
    setSceneId(id);
    const picker = startingRoomsOf(await fetchMapDoc(id, held));
    setRooms(picker.rooms);
    setLevels(picker.levels);
    setPartyStart(picker.partyStart);
    setCentre(picker.centre);
    // The map's party start first; then its starting room; a map with neither starts at its
    // centre rather than in the dark.
    setStartRoomId(picker.partyStart ? PARTY_START : picker.defaultRoomId || (picker.rooms.length === 0 && picker.centre ? MAP_CENTRE : ''));
  }

  // The pass, the live table and the scenes, once per campaign opened.
  useEffect(() => {
    if (!stored) return;
    let live = true;
    const pick = pendingScene(campaignId);
    void (async () => {
      try {
        setServerUrl(stored.server);
        const held = await freshDmToken(campaignId);
        if (!live) return;
        if (!held) {
          forgetDmToken(campaignId);
          setSpent(true);
          throw new Error(passRanOut(stored.name));
        }
        setToken(held);
        const active = await fetchActiveSession(campaignId, held).catch(() => null);
        if (!live) return;
        setLiveCode(active?.inviteCode ?? null);
        setLoaded(true);
        const list = (await listScenes(campaignId, held)).scenes;
        if (!live) return;
        setScenes(list);
        // The canvas named a scene for a table that is not running: it is picked already.
        if (pick && !active) await choose(pick, held);
        pickedPendingScene();
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [campaignId, stored]);

  /** Until its own call answers, the home page's word on whether the table is live. */
  const code = loaded ? liveCode : row?.status.kind === 'live' ? (row.inviteCode ?? null) : null;
  const known = loaded || (row !== null && row.status.kind !== 'checking');

  const pickScene = (id: string) =>
    run(async () => {
      if (token) await choose(id, token);
    });

  const uploadText = (text: string) =>
    run(async () => {
      if (!token) return;
      const uploaded = await uploadMapFile(campaignId, token, text);
      setScenes((await listScenes(campaignId, token)).scenes);
      await choose(uploaded.sceneId, token);
    });

  const enter = (held: string, inviteCode: string) => {
    const store = useSessionStore.getState();
    store.setInviteCode(inviteCode);
    store.connect(held);
    navigate('/table');
  };

  /** A scene picked opens (or moves) the table onto it; a live table with none picked is entered as it is. */
  const openTable = () =>
    run(async () => {
      if (!token) return;
      if (!sceneId) {
        if (code) enter(token, code);
        return;
      }
      const point: StartingPoint | undefined =
        startRoomId === PARTY_START && partyStart
          ? { sceneId, x: partyStart.x, y: partyStart.y, ...(partyStart.levelId ? { levelId: partyStart.levelId } : {}) }
          : startRoomId === MAP_CENTRE && centre
            ? { sceneId, x: centre.x, y: centre.y }
            : undefined;
      const isRoom = startRoomId !== '' && startRoomId !== PARTY_START && startRoomId !== MAP_CENTRE;
      const startingRoom = isRoom ? { sceneId, roomId: startRoomId } : undefined;
      const opened = await startSession(campaignId, token, startingRoom, sceneId, point);
      enter(token, opened.inviteCode);
    });

  const roomTile = (r: StartingRoomOption) => (
    <Tile key={r.id} name={r.label} active={startRoomId === r.id} data-testid="start-room" data-room-id={r.id} data-level-id={r.levelId} onClick={() => setStartRoomId(r.id)}>
      {r.outline && <RoomOutline ring={r.outline} />}
    </Tile>
  );

  if (!stored) {
    return (
      <section ref={card} data-testid="campaign-missing" style={{ viewTransitionName: morphName(campaignId) }} className="flex flex-col gap-3 rounded-float border border-line bg-panel p-8 shadow max-sm:p-5">
        <h1 className="m-0 text-[24px] leading-[1.2] font-medium tracking-[-0.01em]">This campaign is not on this browser</h1>
        <p className="m-0 max-w-[60ch] text-[14px] leading-[1.55] text-text-2">Sign in as its DM to open it here.</p>
        <a href="/host" onClick={onAppLink('/host')} className={cn(BIG_OUTLINE, 'inline-flex items-center self-start')}>
          Sign in as the DM
        </a>
      </section>
    );
  }

  // Removed seats stay gone until the home page asks the server again.
  const seats = row?.seats?.filter((s) => !s.id || !removed.has(s.id));
  const leftTable = row?.seats?.filter((s) => s.atTable && !!s.id && removed.has(s.id)).length ?? 0;
  const status = row ? headerLine(row, seats, leftTable) : null;
  const openable = !!token && !busy && (!!sceneId || !!code);

  return (
    <>
      <section
        ref={card}
        aria-labelledby="campaign-title"
        data-testid="campaign-opened"
        data-campaign-id={campaignId}
        data-morph={morphName(campaignId)}
        style={{ viewTransitionName: morphName(campaignId) }}
        className="rounded-float border border-line bg-panel shadow"
      >
        <header className="border-b border-line">
          {/* Known once the campaign's server has answered the home page (its seats come with it). */}
          {token && row?.seats !== undefined && (
            <CampaignCover
              campaignId={campaignId}
              server={server}
              token={token}
              coverAssetId={row.coverAssetId ?? null}
              onChange={onCoverChanged}
              onPassRanOut={() => {
                // As when the pass is found spent on opening: forgotten, and the DM is asked to sign in again.
                forgetDmToken(campaignId);
                setToken(null);
                setSpent(true);
                setError(passRanOut(stored.name));
              }}
            />
          )}
          <div className="flex flex-wrap items-end justify-between gap-4 px-8 pt-7 pb-6 max-sm:px-5">
            <div className="flex min-w-0 flex-col gap-3">
              {known && <StateChip live={!!code}>{code ? 'Live now' : 'Not started'}</StateChip>}
              <h1 id="campaign-title" className="m-0 text-[32px] leading-[1.15] font-medium tracking-[-0.015em] break-words max-sm:text-[26px]">
                {name}
              </h1>
            </div>
            <span className="text-[13px] text-text-3" data-testid="campaign-status">
              {row && row.status.kind === 'checking' ? <StatusSkeleton /> : status}
            </span>
          </div>
        </header>

        <div className="grid md:grid-cols-2">
          <div className="flex flex-col gap-3.5 border-line px-8 pt-6 pb-8 max-md:border-b max-sm:px-5 md:border-r">
            <h2 className={SECTION_TITLE}>Open on this scene</h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3" data-testid="host-library">
              {token && scenes?.map((s) => <SceneTile key={s.id} scene={s} server={server} token={token} picked={sceneId === s.id} disabled={busy} onPick={() => void pickScene(s.id)} />)}
              {!scenes && !error && [0, 1].map((n) => <span key={n} aria-hidden className="min-h-[120px] animate-pulse rounded-float bg-panel-3 motion-reduce:animate-none" />)}
              <button type="button" data-testid="host-upload" disabled={busy || !token} onClick={() => fileInput.current?.click()} className={DASHED_TILE}>
                <Plus aria-hidden strokeWidth={1.75} className="size-4" />
                Bring a .ggvtt file
              </button>
              <button type="button" data-testid="host-blank" disabled={busy || !token} onClick={() => void uploadText(blankMapText())} className={DASHED_TILE}>
                <FilePlus2 aria-hidden strokeWidth={1.75} className="size-4" />
                Blank map
              </button>
              <input
                ref={fileInput}
                id="map-file"
                type="file"
                accept={MAP_FILE_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void readMapFile(file).then(uploadText, (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
                }}
              />
            </div>
            <p className="m-0 text-[12px] leading-[1.5] text-text-3">Scenes come from the maps you published to this campaign.</p>

            {sceneId && (
              <div className="flex flex-col gap-2 pt-2" data-testid="host-starting-room">
                <Caption>Where the party starts</Caption>
                <div className="flex flex-wrap gap-2">
                  {partyStart && (
                    <Tile name="Party start" active={startRoomId === PARTY_START} onClick={() => setStartRoomId(PARTY_START)} data-testid="start-party">
                      <Flag aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-2" />
                    </Tile>
                  )}
                  {!partyStart && rooms.length === 0 && centre && (
                    <Tile name="Centre of the map" active={startRoomId === MAP_CENTRE} onClick={() => setStartRoomId(MAP_CENTRE)} data-testid="start-centre">
                      <LocateFixed aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-2" />
                    </Tile>
                  )}
                  <Tile name="Start dark" active={startRoomId === ''} onClick={() => setStartRoomId('')} data-testid="start-room-none" />
                  {levels.length <= 1 && rooms.map(roomTile)}
                </div>
                {levels.length > 1 &&
                  levels.map((level) => (
                    <div key={level.id} className="flex flex-col gap-2" data-testid="start-room-level" data-level-id={level.id}>
                      <Caption>{level.name}</Caption>
                      <div className="flex flex-wrap gap-2">{rooms.filter((r) => r.levelId === level.id).map(roomTile)}</div>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-[22px] px-8 pt-6 pb-8 max-sm:px-5">
            <div className="flex flex-col gap-2" data-testid="host-invite">
              <h2 className={SECTION_TITLE}>Invite</h2>
              {code ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-panel-2 px-4 py-3.5">
                    <code data-testid="invite-code" className="font-mono text-[28px] tracking-[0.22em] text-text">
                      {code}
                    </code>
                    <CopyLink code={code} label="Copy link" testId="invite-copy" className={cn(BIG_OUTLINE, 'px-4 text-[13px]')} />
                  </div>
                  <p className="m-0 text-[12px] leading-[1.5] text-text-3">Players type this code on the table home page, or follow the link.</p>
                </>
              ) : (
                <p data-testid="invite-later" className="m-0 rounded-control border border-dashed border-line-strong px-4 py-3.5 text-[13px] leading-[1.5] text-text-2">
                  Players get a code as soon as the table is open.
                </p>
              )}
            </div>

            {row && <SavedSeats seats={seats} token={token} onRemoved={onSeatRemoved} />}

            <div className="mt-auto flex flex-col gap-2 pt-2">
              {error && (
                <p role="alert" data-testid="host-error" className="m-0 text-[13px] text-danger">
                  {error}
                  {spent && (
                    <>
                      {' '}
                      <a href="/host" onClick={onAppLink('/host')} className={cn('rounded-key text-text underline', FOCUS)}>
                        Sign in as the DM
                      </a>
                    </>
                  )}
                </p>
              )}
              <Button type="button" data-testid="host-open" {...WARM} disabled={!openable} onClick={() => void openTable()} className={cn(BIG_INK, 'h-[52px] w-full text-[15px]')}>
                {busy ? 'Opening…' : 'Open the table'}
              </Button>
              {!code && !sceneId && token && <p className="m-0 text-[12px] text-text-3">Pick a scene to open the table on.</p>}
            </div>
          </div>
        </div>
      </section>
      {token && <Recordings campaignId={campaignId} token={token} />}
    </>
  );
}
