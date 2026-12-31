// The Look columns of the Floor and Wall tools: what the tool draws with. A colour tile, the
// style presets in the caption's dropdown, the texture or wall-set strip, From library.
//
// Every control acts on the picked room, area or level when one is picked, else on the
// floors the strip targets (the picked floors, else the layer's), the way the dock always
// has. The wall set and tint go first to the wall or floor edge in node mode, else the picked
// walls and floors, as their own; with nothing picked under the Wall tool, to the next wall
// drawn. Drags in a colour picker preview live and land as one undo step when it closes.

import { useMemo, useRef } from 'react';
import type { DockColumnProps } from '@/editor/registry/types';
import { ChevronDown } from 'lucide-react';
import { HexColorPicker } from 'react-colorful';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store/store';
import { selectSelectedIds } from '@/store/selectors';
import { LayerWallLookCommand, PresetApplyCommand } from '@/store/commands';
import { undoManager } from '@/store/undoManager';
import type { DungeonLayer, DungeonStyle, RoomLook } from '@/store/types';
import { DUNGEON_STYLE_PRESETS, matchPresetId, type MapStylePreset } from '@/store/presetRegistry';
import { STYLE_TO_LOOK_KEY } from '@dnd/core/src/shared/wallLook';
import { getCatalogEntry } from '@dnd/core/src/assets/packCatalog';
import {
  AddTile,
  DockColumn,
  Tile,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@dnd/ui';
import { PackThumbnailCanvas } from '@/editor/PackThumbnailCanvas';
import { notify } from '@dnd/ui/toast';
import { MIXED_SWATCH } from '@/editor/models/selectionModel';
import { ClearWaterSwatch } from '@/editor/ClearWaterSwatch';
import { TileStrip, WaterColumn } from '@/editor/families/terrain/MaterialsColumn';
import {
  clearWaterPicked,
  floorCandidates,
  floorColourGesture,
  floorColourValue,
  floorTargetsOf,
  pickedFloorTexture,
  pickClearWater,
  pickFloorTexture,
  pickWallSet,
  wallSetCandidates,
  wallSetLabel,
  wallSetThumb,
} from '@/editor/models/assetStrip';
import { lookGesture, resolvedLookOf, setLook, targetName, useLookTarget, type LookTarget } from '@/editor/models/roomLook';
import { activeDungeonLayer } from './layerStyle';
import {
  drawingNextWall,
  lookFloors,
  lookPickLook,
  lookWalls,
  nextWallLook,
  nextWallTintGesture,
  setNextWallSet,
  setWallsSet,
  wallTintGesture,
} from './wallLook';
import { openAssets } from './openAssets';

/** Tiles in a strip: the four the mockup shows, so the dock keeps its width across tools. */
const STRIP_TILES = 4;

function useActiveLayer(): DungeonLayer | null {
  return useStore(useShallow((s) => activeDungeonLayer(s)));
}

/* ── Style presets ─────────────────────────────────────── */

/** The keys of a preset a room, area or level can pin: those its look shares with a layer style. */
function presetLook(preset: MapStylePreset): Partial<RoomLook> {
  const out: Record<string, unknown> = {};
  for (const [styleKey, value] of Object.entries(preset.dungeonStyle)) {
    const lookKey = STYLE_TO_LOOK_KEY[styleKey as keyof DungeonStyle];
    if (lookKey && value !== undefined) out[lookKey] = value;
  }
  return out as Partial<RoomLook>;
}

function presetWorn(look: Partial<Record<keyof RoomLook, unknown>> | null, preset: MapStylePreset): boolean {
  if (!look) return false;
  const keys = Object.entries(presetLook(preset));
  return keys.length > 0 && keys.every(([k, v]) => look[k as keyof RoomLook] === v);
}

function applyPreset(target: LookTarget | null, layer: DungeonLayer | null, preset: MapStylePreset): void {
  if (target) {
    setLook(target, presetLook(preset));
    notify.action(`Applied '${preset.label}' to ${targetName(useStore.getState(), target)}`, {
      label: 'Undo',
      onClick: () => undoManager.undo(),
      icon: 'palette',
    });
    return;
  }
  if (!layer) return;
  undoManager.execute(new PresetApplyCommand(`Apply preset: ${preset.label}`, layer.id, preset, structuredClone(layer.style)));
  notify.action(`Applied '${preset.label}'`, { label: 'Undo', onClick: () => undoManager.undo(), icon: 'palette' });
}

/** The caption's dropdown: the five styles, the one worn checked. */
function PresetMenu() {
  const layer = useActiveLayer();
  const target = useLookTarget();
  const targetLook = useStore(useShallow((s) => (target ? resolvedLookOf(s, target) : null)));
  const worn = target
    ? DUNGEON_STYLE_PRESETS.find((p) => presetWorn(targetLook, p))?.id
    : layer
      ? matchPresetId(layer.style)
      : undefined;
  const label = DUNGEON_STYLE_PRESETS.find((p) => p.id === worn)?.label ?? 'Styles';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={!layer && !target}
        render={
          <Button variant="ghost" className="h-5 gap-1 px-1 text-[11px] text-text-2" aria-label={`Style presets, ${label}`} />
        }
      >
        {label}
        <ChevronDown aria-hidden strokeWidth={1.75} className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={worn ?? ''}
          onValueChange={(id: string) => {
            const preset = DUNGEON_STYLE_PRESETS.find((p) => p.id === id);
            if (preset) applyPreset(target, layer, preset);
          }}
        >
          {DUNGEON_STYLE_PRESETS.map((p) => (
            <DropdownMenuRadioItem key={p.id} value={p.id}>
              {p.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ── Colour tile ───────────────────────────────────────── */

interface Gesture {
  preview: (colour: string) => void;
  commit: () => void;
}

/** A tile showing a colour; it opens a picker, previews every tick and lands one undo step on close. */
function ColourTile({ name, value, gesture, testId }: { name: string; value: string; gesture: Gesture; testId: string }) {
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) gesture.commit();
      }}
    >
      <PopoverTrigger render={<Tile name={name} color={value} aria-label={name} data-testid={testId} />} />
      <PopoverContent side="top" align="start" className="w-auto">
        <HexColorPicker color={value} onChange={gesture.preview} />
      </PopoverContent>
    </Popover>
  );
}

/** A look gesture on the picked scope, rebuilt when the selection moves to another. */
function useScopeGesture(target: LookTarget | null, key: 'floorTint' | 'wallTextureTint'): Gesture | null {
  return useMemo(() => {
    if (!target) return null;
    const g = lookGesture(target);
    return { preview: (c) => g.preview({ [key]: c }), commit: () => g.commit() };
  }, [target, key]);
}

/* ── Floor ─────────────────────────────────────────────── */

/** The floors a pick changes, kept current: the picked floors, else the active layer's. */
function useFloorTargets() {
  const layers = useStore((s) => s.layers);
  const activeLayerId = useStore((s) => s.ui.activeLayerId);
  const selectedIds = useStore(selectSelectedIds);
  // Hidden by solo counts as hidden: re-read when solo moves.
  useStore((s) => s.ui.solo);
  return floorTargetsOf(layers, activeLayerId, selectedIds);
}

function FloorColourTile() {
  const target = useLookTarget();
  const targets = useFloorTargets();
  // Which floors count as textured depends on the packs, which arrive after boot.
  useStore((s) => s.packs.installedPacks);
  const scopeColour = useStore((s) => (target ? (resolvedLookOf(s, target)?.floorTint ?? '#ffffff') : null));
  const scopeGesture = useScopeGesture(target, 'floorTint');
  const floors = useRef<ReturnType<typeof floorColourGesture> | null>(null);
  floors.current ??= floorColourGesture();
  const { colour, mixed } = floorColourValue(targets);
  const gesture: Gesture = scopeGesture ?? {
    preview: (c) => floors.current?.preview(c),
    commit: () => floors.current?.commit(),
  };
  return (
    <ColourTile name="Colour" value={scopeColour ?? (mixed ? MIXED_SWATCH : colour)} gesture={gesture} testId="design-floor-colour" />
  );
}

/** `offersWater`: the Floor tool's own strip, which offers Clear water after the textures. */
function FloorStrip({ offersWater }: { offersWater: boolean }) {
  const layer = useActiveLayer();
  const recent = useStore((s) => s.assets.recentlyUsed);
  const targets = useFloorTargets();
  // Pack thumbnails arrive after boot; re-read the catalogue when the pack list moves.
  useStore((s) => s.packs.installedPacks);
  const target = useLookTarget();
  const scopeTexture = useStore((s) => (target ? resolvedLookOf(s, target)?.floorTextureId : undefined));
  const picked = target ? scopeTexture || undefined : pickedFloorTexture(targets);
  const ids = floorCandidates(recent, picked, layer?.style.defaultTextureId).slice(0, STRIP_TILES);
  const inHand = useStore((s) => s.tools.settings.floorClearWater);
  // A room, area or level picked takes a texture as its look; clear water is a piece, not a look.
  const water = !target && clearWaterPicked(targets, inHand);
  return (
    <>
      {ids.map((id) => {
        const name = getCatalogEntry(id)?.label ?? id;
        return (
          <Tile key={id} name={name} aria-label={name} active={!water && id === picked} disabled={!layer && !target} onClick={() => pickFloorTexture(id)}>
            <PackThumbnailCanvas textureId={id} fit="cover" />
          </Tile>
        );
      })}
      {offersWater ? (
        <Tile
          name="Clear water"
          aria-label="Clear water"
          data-tip="Clear water: tints what is under it"
          data-testid="design-floor-clear-water"
          active={water}
          disabled={!layer || !!target}
          onClick={pickClearWater}
        >
          <ClearWaterSwatch />
        </Tile>
      ) : null}
    </>
  );
}

export function FloorLook({ tool }: Partial<DockColumnProps>) {
  return (
    // It gives way with the Water column beside it when the dock runs out of room, down to two tiles, and scrolls.
    <DockColumn title="Look" control={<PresetMenu />} data-column="look" data-testid="design-floor-look" className="min-w-[139px] shrink-[999]">
      <TileStrip label="Floor look">
        <FloorColourTile />
        <FloorStrip offersWater={tool?.id === 'floor'} />
        <AddTile name="From library" onClick={() => openAssets('floor')} />
      </TileStrip>
    </DockColumn>
  );
}

/** The Water brush's preset tiles, while Clear water is in hand. */
export function FloorWater() {
  const inHand = useStore((s) => s.tools.settings.floorClearWater);
  return inHand ? <WaterColumn /> : null;
}

/* ── Wall ──────────────────────────────────────────────── */

/** The walls and floors a wall look goes to (node mode's, else the picked) and the first one's look, kept current; null with none. */
function useLookWall() {
  return useStore(
    useShallow((s) => {
      const walls = lookWalls(s);
      const floors = lookFloors(s);
      if (walls.length === 0 && floors.length === 0) return null;
      const look = lookPickLook(s);
      return { ids: walls.map((w) => w.id).join(','), floorIds: floors.map((f) => f.id).join(','), setId: look?.setId, tint: look?.tint };
    }),
  );
}

/** Under the Wall tool with nothing picked, the next wall's set and tint, kept current; else null. */
function useNextWall() {
  return useStore(useShallow((s) => (drawingNextWall(s) ? nextWallLook(s) : null)));
}

const idList = (ids: string | undefined) => (ids ? ids.split(',') : []);

/** The wall tint, shown only when the walls are drawn from a set (a plain line has none to tint). */
function WallTintTile({ layer }: { layer: DungeonLayer | null }) {
  const wall = useLookWall();
  const wallIds = wall?.ids;
  const floorIds = wall?.floorIds;
  const wallGesture = useMemo(
    () => (wallIds || floorIds ? wallTintGesture(idList(wallIds), idList(floorIds)) : null),
    [wallIds, floorIds],
  );
  const next = useNextWall();
  const nextGesture = useMemo(() => (next ? nextWallTintGesture() : null), [next]);
  const target = useLookTarget();
  const scope = useStore(useShallow((s) => (target ? resolvedLookOf(s, target) : null)));
  const scopeGesture = useScopeGesture(target, 'wallTextureTint');
  // The layer's own tint: patched live while the picker moves, one LayerWallLook step on close.
  const start = useRef<string | null>(null);
  const layerGesture: Gesture | null = layer
    ? {
        preview: (c) => {
          start.current ??= layer.style.wallTextureTint;
          useStore.getState().updateLayer(layer.id, { style: { ...liveStyle(layer.id), wallTextureTint: c } } as Partial<DungeonLayer>);
        },
        commit: () => {
          const from = start.current;
          start.current = null;
          const now = liveStyle(layer.id)?.wallTextureTint;
          if (from === null || now === undefined || now === from) return;
          undoManager.execute(new LayerWallLookCommand('Wall tint', layer.id, { wallTextureTint: now }, { wallTextureTint: from }));
        },
      }
    : null;
  // A level's tint tints the sets of its layers even when the level names no set itself.
  // The wall in node mode or the picked walls and floors first: their own set and tint, not the layer's.
  const shows = wall
    ? Boolean(wall.setId)
    : target
      ? Boolean(scope?.wallTextureSetId) || target.kind === 'level'
      : next
        ? Boolean(next.setId)
        : Boolean(layer?.style.wallTextureSetId);
  const gesture = wallGesture ?? scopeGesture ?? nextGesture ?? layerGesture;
  if (!shows || !gesture) return null;
  const value = (wall ? wall.tint : target ? scope?.wallTextureTint : next ? next.tint : layer?.style.wallTextureTint) ?? '#ffffff';
  return <ColourTile name="Tint" value={value} gesture={gesture} testId="design-wall-tint" />;
}

function liveStyle(layerId: string): DungeonStyle | undefined {
  const l = useStore.getState().layers.find((x) => x.id === layerId);
  return l && l.type === 'dungeon' ? (l as DungeonLayer).style : undefined;
}

function WallSetStrip({ layer }: { layer: DungeonLayer | null }) {
  const recent = useStore((s) => s.assets.recentlyUsed);
  useStore((s) => s.packs.installedPacks);
  const target = useLookTarget();
  const wall = useLookWall();
  const next = useNextWall();
  const scopeSet = useStore((s) => (target ? resolvedLookOf(s, target)?.wallTextureSetId : undefined));
  const current = wall ? wall.setId : target ? scopeSet || undefined : next ? next.setId : layer?.style.wallTextureSetId;
  const sets = wallSetCandidates(recent, current).slice(0, STRIP_TILES);
  return (
    <>
      {sets.map((set) => {
        const name = wallSetLabel(set);
        const thumb = wallSetThumb(set);
        return (
          <Tile
            key={set}
            name={name}
            aria-label={name}
            active={set === current}
            disabled={!layer && !target && !wall}
            onClick={() => {
              const s = useStore.getState();
              const walls = lookWalls(s);
              const floors = lookFloors(s);
              if (walls.length > 0 || floors.length > 0) setWallsSet(walls, set, floors);
              else if (target) setLook(target, { wallTextureSetId: set });
              else if (drawingNextWall(s)) setNextWallSet(set);
              else if (layer) pickWallSet(layer, set);
            }}
          >
            {thumb ? <PackThumbnailCanvas textureId={thumb} fit="cover" /> : null}
          </Tile>
        );
      })}
    </>
  );
}

export function WallLook() {
  const layer = useActiveLayer();
  return (
    <DockColumn title="Look" control={<PresetMenu />} data-column="look" data-testid="design-wall-look">
      <WallTintTile layer={layer} />
      <WallSetStrip layer={layer} />
      <AddTile name="From library" onClick={() => openAssets('wall')} />
    </DockColumn>
  );
}
