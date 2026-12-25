// The token picture editor (plan 3.4): a picture inside the token's circle, moved by drag and
// zoomed by wheel, pinch or slider, a ring colour, and the token as it reads on the map. Save
// draws the crop at 512 px, uploads it, and hands the asset id and ring to the caller, which
// sends `pc-update` or `library-upsert`. Used in the lobby, a player's own token card and the
// DM's Tokens tab, where it is the dock's Picture zone.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PrimaryButton, SecondaryButton, SliderRow, Swatch, cn } from '@dnd/ui';
import { ImagePlus } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import { Reason, SMALL_PRIMARY, Zone } from '../../shell/dock/parts';
import { TYPE_ZONES } from '../../shell/dock/rules';
import { useUiScale } from '../../shell/uiScale';
import { CENTRED, MAX_ZOOM, NO_RING, RING_COLOURS, clampCrop, coverRect, encodeArt, type Crop } from './artCrop';
import { PICTURE_TYPES as TYPES, openPicture, useCropDrag, type Picture } from './cropDrag';
import { usePortrait, uploadArt } from './portrait';
import { initials } from './TokenRenderer';

const VIEW_PX = 208;
/** The picture in the dock, at 100% UI scale. */
const DOCK_VIEW_PX = 76;
/** A medium token at the table's opening zoom. */
const MAP_PX = 48;
const NO_RING_SLASH =
  'linear-gradient(to top right, transparent calc(50% - 0.75px), var(--text-3) calc(50% - 0.75px), var(--text-3) calc(50% + 0.75px), transparent calc(50% + 0.75px))';

export interface TokenArt {
  imageAssetId: string | null;
  ring: string;
}

/** The page's own text size against 16 px: the crop is worked out in pixels, the dock around it is in rem. */
function useRootScale(): number {
  useUiScale();
  return parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
}

/** The picture at `size`, cropped and ringed the way the map draws the token. */
function Disc({ picture, crop, ring, name, size, className }: { picture: Picture | null; crop: Crop; ring: string; name: string; size: number; className?: string }) {
  const r = picture ? coverRect(picture.img.naturalWidth, picture.img.naturalHeight, crop, size) : null;
  const ringed = ring !== NO_RING;
  return (
    <span
      className={cn('relative block shrink-0 overflow-hidden rounded-pill bg-[#111827]', className)}
      style={{ width: size, height: size }}
    >
      {picture && r ? (
        <img
          src={picture.url}
          alt=""
          draggable={false}
          className="pointer-events-none absolute top-0 left-0 max-w-none select-none"
          style={{ width: r.w, height: r.h, transform: `translate(${r.x}px, ${r.y}px)` }}
        />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center font-semibold text-white" style={{ fontSize: size * 0.32 }}>
          {initials(name)}
        </span>
      )}
      {/* The map's two rings: the colour at the edge, the claimed seat's white just inside. */}
      {ringed && (
        <>
          <span aria-hidden className="pointer-events-none absolute inset-0 rounded-pill" style={{ boxShadow: `inset 0 0 0 ${Math.max(2, size * 0.06)}px ${ring}` }} />
          <span
            aria-hidden
            className="pointer-events-none absolute rounded-pill"
            style={{ inset: size * 0.0525, boxShadow: `inset 0 0 0 ${Math.max(1, size * 0.035)}px #ffffff` }}
          />
        </>
      )}
    </span>
  );
}

export function TokenArtEditor({
  name,
  imageAssetId,
  ring: initialRing,
  defaultRing,
  onSave,
  onCancel,
  commitRef,
  layout,
  bare,
  children,
}: {
  name: string;
  imageAssetId: string | null;
  /** The token's ring today; absent starts on `defaultRing`. */
  ring?: string;
  /** The seat's colour. */
  defaultRing: string;
  onSave: (art: TokenArt) => void;
  onCancel?: () => void;
  /** For a caller with a Save of its own: holds a function that uploads whatever is unsaved here and answers it, or null while nothing is. */
  commitRef?: { current: (() => Promise<TokenArt>) | null };
  /** `row`: for the dock, inside its `Zones`: a Picture zone, the caller's `children` zones, then one with Save and Cancel. */
  layout?: 'row';
  /** No Save or Cancel of its own: the caller's Save takes what is open here through `commitRef`. */
  bare?: boolean;
  children?: React.ReactNode;
}) {
  const rootScale = useRootScale();
  const viewPx = layout === 'row' ? DOCK_VIEW_PX * rootScale : VIEW_PX;
  const current = usePortrait(imageAssetId);
  const [picked, setPicked] = useState<{ file: File; img: HTMLImageElement } | null>(null);
  const [pickedUrl, setPickedUrl] = useState('');
  const [loaded, setLoaded] = useState<Picture | null>(null);
  const [crop, setCrop] = useState<Crop>(CENTRED);
  // Untouched, the ring follows `defaultRing` (a kind or player changed beside the editor).
  const [chosenRing, setRing] = useState(initialRing);
  const ring = chosenRing ?? defaultRing;
  // A new picture, or the old one moved: either way Save draws and uploads a new one.
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // The token's own picture, until another is chosen.
  useEffect(() => {
    if (!current) return;
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (live) setLoaded({ url: current, img });
    };
    img.src = current;
    return () => {
      live = false;
    };
  }, [current]);

  // The chosen file's URL, let go with the choice. A dock tab out of sight stops its effects but
  // keeps the choice, so coming back opens a new URL on the same file before it is painted.
  useLayoutEffect(() => {
    if (!picked) return;
    const url = URL.createObjectURL(picked.file);
    setPickedUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [picked]);

  // Nothing to draw in the pass before a first choice has its URL.
  const picture: Picture | null = !picked ? loaded : pickedUrl ? { url: pickedUrl, img: picked.img } : null;
  const move = (next: (c: Crop) => Crop) => {
    if (!picture) return;
    setCrop((c) => clampCrop(picture.img.naturalWidth, picture.img.naturalHeight, next(c)));
    setChanged(true);
  };
  const { viewRef, onPointerDown, onPointerMove, onPointerUp } = useCropDrag(move, !!picture, viewPx);

  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!TYPES.includes(file.type)) return void notify.error('Choose a PNG, JPEG or WebP picture.');
    openPicture(file).then(
      (opened) => {
        // Loaded: the picture itself no longer needs the URL it was opened through.
        URL.revokeObjectURL(opened.url);
        setPicked({ file, img: opened.img });
        setCrop(CENTRED);
        setChanged(true);
      },
      () => notify.error('That picture could not be opened.'),
    );
  };

  const draw = async (): Promise<TokenArt> => {
    const id = changed && picture ? await uploadArt(await encodeArt(picture.img, crop)) : imageAssetId;
    return { imageAssetId: id, ring };
  };

  // The caller's own Save keeps what is open here: a new or moved picture, or another ring.
  // A layout effect, because a Save pressed as soon as the picture shows must find it.
  const unsaved = changed || ring !== (initialRing ?? defaultRing);
  useLayoutEffect(() => {
    if (!commitRef) return;
    commitRef.current = unsaved
      ? async () => {
          setSaving(true);
          try {
            return await draw();
          } finally {
            setSaving(false);
          }
        }
      : null;
    return () => {
      commitRef.current = null;
    };
  });

  const save = async () => {
    setSaving(true);
    try {
      onSave(await draw());
      setChanged(false);
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'That picture could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const view = (
    <div
      ref={viewRef}
      role="img"
      aria-label={picture ? 'Token picture. Drag to move it, scroll or pinch to zoom.' : 'No picture yet'}
      data-testid="token-art-view"
      className={cn('touch-none rounded-pill', picture ? 'cursor-grab active:cursor-grabbing' : '')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <Disc picture={picture} crop={crop} ring={ring} name={name} size={viewPx} className="shadow-e" />
    </div>
  );
  const zoom = (
    <SliderRow
      label="Zoom"
      className={cn('w-full', layout === 'row' && 'gap-x-1', layout === 'row' && !picture && '[&>label]:opacity-[0.38] [&>span]:opacity-[0.38]')}
      value={crop.zoom}
      min={1}
      max={MAX_ZOOM}
      step={0.01}
      disabled={!picture}
      format={(z) => `${Math.round(z * 100)}%`}
      onValueChange={(zoom) => move((c) => ({ ...c, zoom }))}
    />
  );
  const pickButton = (
    <SecondaryButton icon={ImagePlus} disabled={saving} className={layout === 'row' ? 'self-start' : undefined} data-testid="token-art-pick" onClick={() => fileRef.current?.click()}>
      {!picture ? 'Choose a picture' : layout === 'row' ? 'Choose another' : 'Choose another picture'}
    </SecondaryButton>
  );
  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept={TYPES.join(',')}
      className="hidden"
      data-testid="token-art-file"
      onChange={(e) => {
        pick(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );
  const cancelButton = onCancel && (
    <SecondaryButton disabled={saving} data-testid="token-art-cancel" onClick={onCancel}>
      Cancel
    </SecondaryButton>
  );
  const saveButton = (
    <PrimaryButton disabled={saving} className={layout === 'row' ? SMALL_PRIMARY : undefined} data-testid="token-art-save" onClick={() => void save()}>
      {saving ? 'Saving…' : 'Save'}
    </PrimaryButton>
  );

  const swatch = cn('rounded-pill', layout === 'row' && 'dock-swatch');
  const rings = (
    <div className="flex flex-col gap-1.5">
      <span className={cn('text-[12px] text-text-2', layout === 'row' && 'leading-[0.9375rem]')}>Ring</span>
      <div
        className={layout === 'row' ? 'grid grid-cols-[repeat(6,max-content)] gap-1.5' : 'flex flex-wrap gap-1.5'}
        role="group"
        aria-label="Ring colour"
      >
        {RING_COLOURS.map((c) => (
          <Swatch
            key={c}
            color={c}
            label={`Ring ${c}`}
            aria-pressed={ring === c}
            data-testid={`token-art-ring-${c.slice(1)}`}
            className={cn(swatch, ring === c && 'ring-[1.5px] ring-ink ring-offset-2 ring-offset-panel')}
            onClick={() => setRing(c)}
          />
        ))}
        <Swatch
          label="No ring"
          aria-pressed={ring === NO_RING}
          data-testid="token-art-ring-none"
          className={cn(swatch, ring === NO_RING && 'ring-[1.5px] ring-ink ring-offset-2 ring-offset-panel')}
          style={{ backgroundImage: NO_RING_SLASH }}
          onClick={() => setRing(NO_RING)}
        />
      </div>
    </div>
  );

  if (layout === 'row') {
    return (
      <>
        <Zone label="Picture" size={TYPE_ZONES.picture}>
          <div className="flex min-h-0 flex-1 gap-2.5" data-testid="token-art-editor" data-layout="row">
            <div className="flex w-[4.75rem] shrink-0 flex-col items-center justify-between">
              {view}
              {zoom}
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-between">
              {rings}
              <div className="flex flex-col gap-1">
                {pickButton}
                {!picture && <Reason>Zoom needs a picture.</Reason>}
              </div>
            </div>
            {fileInput}
          </div>
        </Zone>
        {children}
        {!bare && (
          <Zone label={name} size={TYPE_ZONES.save}>
            {saveButton}
            {cancelButton}
          </Zone>
        )}
      </>
    );
  }

  return (
    <div className="flex w-full max-w-[320px] flex-col gap-3" data-testid="token-art-editor">
      <div className="flex flex-col items-center gap-2">
        {view}
        <span className="text-[11px] text-text-3">
          {picture ? 'Drag to move. Scroll or pinch to zoom.' : 'PNG, JPEG or WebP.'}
        </span>
      </div>

      {zoom}

      {rings}

      <div className="flex items-center gap-3">
        <div
          className="flex size-[72px] shrink-0 items-center justify-center rounded-float border border-line bg-panel-2"
          style={{ backgroundImage: 'linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px)', backgroundSize: '24px 24px', backgroundPosition: '-1px -1px' }}
          data-testid="token-art-preview"
          title="On the map"
        >
          <Disc picture={picture} crop={crop} ring={ring} name={name} size={MAP_PX} />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] text-text-2">On the map</span>
          {pickButton}
        </div>
        {fileInput}
      </div>

      {children}
      {!bare && (
        <div className="flex justify-end gap-1.5">
          {cancelButton}
          {saveButton}
        </div>
      )}
    </div>
  );
}
